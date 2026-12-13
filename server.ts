import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "path";
import { createServer as createViteServer } from "vite";
import axios from "axios";
import fs from "fs";
import multer from "multer";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import qrcode from "qrcode";

// ─── API v1 (JWT + SQLite) ─────────────────────────────────────────────────────
import apiV1 from "./api/v1/index.js";
// @ts-ignore – database.js has no TS declarations
import db from "./database.js";
import { setWAClient } from "./services/wa-notify.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const _require = createRequire(import.meta.url);
const { Client, LocalAuth } = _require("whatsapp-web.js");

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.set("trust proxy", 1);
app.use(cors());
app.use(express.json());

app.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

const UPLOADS_DIR = path.resolve(__dirname, "uploads");
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function addLog(action: string, actor: string, details: string) {
  db.logs.add(action, actor, details).catch((err: unknown) => {
    console.error("[Log] Failed to write audit log:", err);
  });
}

// ─── WhatsApp Service (whatsapp-web.js) ────────────────────────────────────────
type WAStatus = "INITIALIZING" | "QR_READY" | "CONNECTED" | "DISCONNECTED";

let waStatus: WAStatus = "INITIALIZING";
let waQrDataUrl: string | null = null;
let waInfo: { pushname?: string; wid?: string } = {};
let waGroupsCache: { id: string; name: string; participants: number }[] = [];
let waGroupsCachedAt: number = 0;
let waLastQrLogAt: number = 0;
let waInitializing: boolean = false;

const waClient = new Client({
  authStrategy: new LocalAuth({ dataPath: path.join(process.cwd(), ".wwebjs_auth") }),
  webVersionCache: {
    type: "none",
  },
  puppeteer: {
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-accelerated-2d-canvas",
      "--no-first-run",
      "--no-zygote",
      "--disable-gpu",
    ],
  },
});

waClient.on("qr", async (qr: string) => {
  const now = Date.now();
  if (now - waLastQrLogAt > 30000) {
    console.log("[WhatsApp] QR Code received – scan to connect.");
    waLastQrLogAt = now;
  }
  waStatus = "QR_READY";
  try {
    waQrDataUrl = await qrcode.toDataURL(qr);
  } catch (err: unknown) {
    console.error("[WhatsApp] Failed to generate QR data URL:", err);
    waQrDataUrl = null;
  }
});

waClient.on("authenticated", () => {
  console.log("[WhatsApp] Authenticated.");
});

waClient.on("ready", () => {
  console.log("[WhatsApp] Client ready and connected!");
  waStatus = "CONNECTED";
  waQrDataUrl = null;
  const info = (waClient as any).info;
  if (info) {
    waInfo = {
      pushname: info.pushname,
      wid: info.wid?.user,
    };
  }
  setWAClient(waClient);
  addLog("WA_CONNECTED", "System", `WhatsApp connected as ${waInfo.pushname || waInfo.wid || "unknown"}`);

  setTimeout(async () => {
    try {
      const groups = await getGroupsDirect();
      if (groups.length > 0) {
        waGroupsCache = groups;
        waGroupsCachedAt = Date.now();
        console.log(`[WhatsApp] Pre-cached ${waGroupsCache.length} groups via Store.`);
      } else {
        console.log("[WhatsApp] Store returned 0 groups on ready (may still be loading).");
      }
    } catch (err: unknown) {
      console.error("[WhatsApp] Failed to pre-cache groups via Store:", String(err));
    }
  }, 5000);
});

waClient.on("disconnected", (reason: string) => {
  console.log("[WhatsApp] Client disconnected:", reason);
  waStatus = "DISCONNECTED";
  waQrDataUrl = null;
  waInfo = {};
  waGroupsCache = [];
  waGroupsCachedAt = 0;
  setWAClient(null);
  addLog("WA_DISCONNECTED", "System", `WhatsApp disconnected: ${reason}`);

  setTimeout(() => {
    startWAClient();
  }, 10000);
});

waClient.on("auth_failure", (msg: string) => {
  console.error("[WhatsApp] Authentication failure:", msg);
  waStatus = "DISCONNECTED";
  waQrDataUrl = null;
});

function startWAClient() {
  if (waInitializing || waStatus === "CONNECTED") return;
  waInitializing = true;
  waStatus = "INITIALIZING";
  waClient.initialize()
    .catch((err: unknown) => {
      console.error("[WhatsApp] Initialization error:", err);
      waStatus = "DISCONNECTED";
    })
    .finally(() => {
      waInitializing = false;
    });
}

console.log("[WhatsApp] Initializing client...");
startWAClient();

// ─── File Upload ───────────────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    cb(null, `${uniqueSuffix}-${safeName}`);
  },
});

const ALLOWED_UPLOAD_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/3gpp",
]);

const ALLOWED_UPLOAD_EXTS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".mp4",
  ".webm",
  ".mov",
  ".3gp",
]);

const upload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024 }, // 15MB (photos & videos only)
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const mimeOk = ALLOWED_UPLOAD_MIMES.has((file.mimetype || "").toLowerCase());
    const extOk = ALLOWED_UPLOAD_EXTS.has(ext);
    if (mimeOk && extOk) {
      cb(null, true);
    } else {
      cb(
        new Error(
          "Hanya file foto (JPG, PNG, WEBP, GIF) dan video (MP4, MOV, WEBM) yang diperbolehkan."
        )
      );
    }
  },
});

app.post("/api/upload", (req, res) => {
  upload.single("file")(req, res, (err: any) => {
    if (err) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({ message: "Ukuran file maksimal 15MB" });
      }
      return res.status(400).json({ message: err.message || "Gagal mengunggah file" });
    }
    if (!req.file) {
      return res.status(400).json({ message: "No file uploaded" });
    }
    res.json({
      url: `/uploads/${req.file.filename}`,
      name: req.file.originalname,
      mimeType: req.file.mimetype,
      size: req.file.size,
    });
  });
});

app.use("/uploads", express.static(UPLOADS_DIR));

// ─── Built-in Short Link Redirects ─────────────────────────────────────────────
/** Short ticket link: /t/1410 → /?ticketId=1410 */
app.get("/t/:id", (req, res) => {
  const id = encodeURIComponent(req.params.id);
  res.redirect(302, `/?ticketId=${id}`);
});

/** Short URL redirector: /s/aB3x9K → original long URL (e.g. Google Maps) */
app.get("/s/:code", async (req, res) => {
  try {
    const targetUrl = await db.shortLinks.resolve(req.params.code);
    if (!targetUrl) {
      return res.status(404).send("Short link tidak ditemukan.");
    }
    res.redirect(302, targetUrl);
  } catch (err) {
    console.error("[ShortLink] Resolve error:", err);
    res.status(500).send("Gagal membuka short link.");
  }
});

// ─── URL Resolver Helper ───────────────────────────────────────────────────────
async function resolveUrl(url: string): Promise<string> {
  if (!url) return url;

  const isShortened =
    url.includes("goo.gl") ||
    url.includes("maps.app.goo.gl") ||
    url.includes("bit.ly") ||
    url.includes("t.co") ||
    url.includes("tinyurl.com");

  if (!isShortened) return url;

  try {
    const response = await axios.get(url, {
      maxRedirects: 5,
      validateStatus: (status) => status >= 200 && status < 400,
    });
    return response.request?.res?.responseUrl || url;
  } catch (err: unknown) {
    console.error("URL Resolve error:", err);
    return url;
  }
}

app.get("/api/resolve-url", async (req, res) => {
  const { url } = req.query;
  if (!url || typeof url !== "string") {
    return res.status(400).json({ message: "URL is required" });
  }
  try {
    const resolvedUrl = await resolveUrl(url);
    res.json({ url: resolvedUrl });
  } catch {
    res.status(500).json({ message: "Failed to resolve URL" });
  }
});

// ─── WhatsApp Monitoring API ───────────────────────────────────────────────────
app.get("/api/whatsapp/status", (_req, res) => {
  res.json({ status: waStatus, info: waInfo });
});

async function getGroupsDirect(): Promise<{ id: string; name: string; participants: number }[]> {
  const script = `(async () => {
    var w = window;

    var getModelsArr = function(coll) {
      if (!coll) return [];
      if (Array.isArray(coll.models)) return coll.models;
      if (typeof coll.getModelsArray === 'function') return coll.getModelsArray();
      if (typeof coll.toArray === 'function') return coll.toArray();
      return [];
    };

    var getAttr = function(m, key) {
      if (m == null) return undefined;
      if (typeof m.get === 'function') { var v = m.get(key); if (v !== undefined) return v; }
      return m[key];
    };

    var isGroupId = function(cid) {
      if (!cid) return false;
      if (typeof cid === 'string') return cid.endsWith('@g.us');
      if (cid._serialized) return cid._serialized.endsWith('@g.us');
      if (cid.server) return cid.server === 'g.us';
      return false;
    };

    var serializeId = function(cid) {
      if (!cid) return '';
      if (typeof cid === 'string') return cid;
      if (cid._serialized) return cid._serialized;
      return (cid.user || '') + '@' + (cid.server || '');
    };

    var idbOpen = function(dbName) {
      return new Promise(function(resolve) {
        try {
          var req = indexedDB.open(dbName);
          req.onerror = function() { resolve(null); };
          req.onsuccess = function(e) { resolve(e.target.result); };
        } catch(err) { resolve(null); }
      });
    };

    var idbGetAll = function(db, storeName) {
      return new Promise(function(resolve) {
        try {
          if (!db.objectStoreNames.contains(storeName)) { resolve([]); return; }
          var tx = db.transaction(storeName, 'readonly');
          var req = tx.objectStore(storeName).getAll();
          req.onsuccess = function(e) { resolve(e.target.result || []); };
          req.onerror = function() { resolve([]); };
        } catch(err) { resolve([]); }
      });
    };

    var mapGroup = function(c) {
      var parts = 0;
      if (Array.isArray(c.participants)) parts = c.participants.length;
      else if (c.groupMetadata && Array.isArray(c.groupMetadata.participants)) parts = c.groupMetadata.participants.length;
      return { id: serializeId(c.id), name: c.name || c.formattedTitle || c.subject || '', participants: parts };
    };

    if (w.Store) {
      var chatModels = getModelsArr(w.Store.Chat);
      var groupsA = chatModels.filter(function(c) {
        return getAttr(c, 'isGroup') || isGroupId(getAttr(c, 'id'));
      }).map(function(c) {
        var id = getAttr(c, 'id');
        var name = getAttr(c, 'name') || getAttr(c, 'formattedTitle') || getAttr(c, 'subject') || '';
        var partColl = getAttr(c, 'participants');
        var participants = partColl ? (getModelsArr(partColl).length || partColl.length || 0) : 0;
        return { id: serializeId(id), name: name, participants: participants };
      });
      if (groupsA.length > 0) return groupsA;
    }

    var mdb = await idbOpen('model-storage');
    if (mdb) {
      var mStores = Array.from(mdb.objectStoreNames);

      if (mStores.indexOf('chat') !== -1) {
        var chats = await idbGetAll(mdb, 'chat');
        var groups = chats.filter(function(c) { return isGroupId(c.id); });
        if (groups.length > 0) { mdb.close(); return groups.map(mapGroup); }
      }

      var gmStores = ['GroupMetadata', 'groupMetadata', 'group-metadata', 'groupMetadatas'];
      for (var i = 0; i < gmStores.length; i++) {
        if (mStores.indexOf(gmStores[i]) !== -1) {
          var metas = await idbGetAll(mdb, gmStores[i]);
          if (metas.length > 0) {
            mdb.close();
            return metas.map(function(g) {
              var parts = Array.isArray(g.participants) ? g.participants.length : 0;
              return { id: serializeId(g.id), name: g.subject || g.name || '', participants: parts };
            });
          }
        }
      }

      var cStores = ['Contact', 'contact'];
      for (var j = 0; j < cStores.length; j++) {
        if (mStores.indexOf(cStores[j]) !== -1) {
          var contacts = await idbGetAll(mdb, cStores[j]);
          var cgroups = contacts.filter(function(c) { return isGroupId(c.id); });
          if (cgroups.length > 0) {
            mdb.close();
            return cgroups.map(function(c) {
              return { id: serializeId(c.id), name: c.name || c.pushname || c.verifiedName || '', participants: 0 };
            });
          }
          break;
        }
      }
      mdb.close();
    }

    var wdb = await idbOpen('wawc');
    if (wdb) {
      var wStores = Array.from(wdb.objectStoreNames);
      var toTry = ['chat', 'Chat', 'contact', 'Contact'];
      for (var k = 0; k < toTry.length; k++) {
        if (wStores.indexOf(toTry[k]) !== -1) {
          var items = await idbGetAll(wdb, toTry[k]);
          var wgroups = items.filter(function(c) { return isGroupId(c.id); });
          if (wgroups.length > 0) { wdb.close(); return wgroups.map(mapGroup); }
        }
      }
      wdb.close();
    }

    return [];
  })()`;

  return (waClient as any).pupPage.evaluate(script);
}

app.get("/api/whatsapp/qr", (_req, res) => {
  if (waStatus !== "QR_READY") {
    return res.status(404).json({ error: "No QR code available", status: waStatus });
  }
  if (!waQrDataUrl) {
    return res.status(503).json({ error: "QR code not yet generated", status: waStatus });
  }
  res.json({ qr: waQrDataUrl, status: waStatus });
});

app.get("/api/whatsapp/groups", async (req, res) => {
  if (waStatus !== "CONNECTED") {
    return res.status(503).json({ error: "WhatsApp not connected", status: waStatus });
  }
  const CACHE_TTL_MS = 5 * 60 * 1000;
  const forceRefresh = req.query.refresh === "1";
  const cacheAge = Date.now() - waGroupsCachedAt;

  if (!forceRefresh && waGroupsCache.length > 0 && cacheAge < CACHE_TTL_MS) {
    return res.json({ groups: waGroupsCache, cached: true, cachedAgoSec: Math.floor(cacheAge / 1000) });
  }

  try {
    const groups = await getGroupsDirect();
    if (groups.length > 0) {
      waGroupsCache = groups;
      waGroupsCachedAt = Date.now();
      return res.json({ groups: waGroupsCache, cached: false });
    }
    if (waGroupsCache.length > 0) {
      return res.json({ groups: waGroupsCache, cached: true, stale: true, cachedAgoSec: Math.floor(cacheAge / 1000), warning: "Store returned empty, using cached data" });
    }
    return res.json({ groups: [], cached: false, warning: "No groups found yet. WA Store may still be loading." });
  } catch (err: unknown) {
    console.error("[WhatsApp] getGroupsDirect error:", String(err));
    if (waGroupsCache.length > 0) {
      return res.json({ groups: waGroupsCache, cached: true, stale: true, cachedAgoSec: Math.floor(cacheAge / 1000) });
    }
    return res.status(503).json({ error: "Failed to read groups from WA Store.", details: String(err) });
  }
});

app.get("/api/whatsapp/debug-store", async (_req, res) => {
  if (waStatus !== "CONNECTED") {
    return res.status(503).json({ error: "WhatsApp not connected", status: waStatus });
  }
  const debugScript = `(async () => {
    var w = window;

    var idbStoreNames = function(dbName) {
      return new Promise(function(resolve) {
        try {
          var req = indexedDB.open(dbName);
          req.onerror = function() { resolve([]); };
          req.onsuccess = function(e) {
            var db = e.target.result;
            var names = Array.from(db.objectStoreNames);
            db.close();
            resolve(names);
          };
        } catch(err) { resolve([]); }
      });
    };

    var idbCount = function(dbName, storeName) {
      return new Promise(function(resolve) {
        try {
          var req = indexedDB.open(dbName);
          req.onerror = function() { resolve(-1); };
          req.onsuccess = function(e) {
            var db = e.target.result;
            if (!db.objectStoreNames.contains(storeName)) { db.close(); resolve(0); return; }
            var tx = db.transaction(storeName, 'readonly');
            var countReq = tx.objectStore(storeName).count();
            countReq.onsuccess = function(e2) { db.close(); resolve(e2.target.result); };
            countReq.onerror = function() { db.close(); resolve(-1); };
          };
        } catch(err) { resolve(-1); }
      });
    };

    var modelStorageStores = await idbStoreNames('model-storage');
    var wawcStores = await idbStoreNames('wawc');

    var counts = {};
    var keyStores = ['chat', 'Contact', 'contact', 'GroupMetadata', 'groupMetadata'];
    for (var i = 0; i < keyStores.length; i++) {
      var sn = keyStores[i];
      if (modelStorageStores.indexOf(sn) !== -1) {
        counts['model-storage/' + sn] = await idbCount('model-storage', sn);
      }
      if (wawcStores.indexOf(sn) !== -1) {
        counts['wawc/' + sn] = await idbCount('wawc', sn);
      }
    }

    var WWebJS = w.WWebJS;
    return {
      storeAvailable: !!w.Store,
      WWebJSAvailable: !!WWebJS,
      WWebJSKeys: WWebJS ? Object.keys(WWebJS) : [],
      waRelatedGlobals: Object.keys(w).filter(function(k) {
        return k.startsWith('WA') || k === 'Store' || k.startsWith('wa') || k === 'mR' || k === 'require';
      }),
      idbModelStorageStores: modelStorageStores,
      idbWawcStores: wawcStores,
      recordCounts: counts
    };
  })()`;

  try {
    const info = await (waClient as any).pupPage.evaluate(debugScript);
    res.json(info);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.post("/api/whatsapp/logout", async (_req, res) => {
  try {
    await waClient.logout();
    waStatus = "INITIALIZING";
    waQrDataUrl = null;
    waInfo = {};
    addLog("WA_LOGOUT", "System", "WhatsApp logged out");
    res.json({ success: true, message: "Logged out from WhatsApp" });
  } catch (err) {
    res.status(500).json({ error: "Failed to logout", details: String(err) });
  }
});

app.post("/api/whatsapp/restart", async (_req, res) => {
  try {
    waStatus = "INITIALIZING";
    waQrDataUrl = null;
    waInfo = {};
    await waClient.destroy();
    setTimeout(() => {
      startWAClient();
    }, 2000);
    addLog("WA_RESTART", "System", "WhatsApp client restarted");
    res.json({ success: true, message: "WhatsApp client restarting..." });
  } catch (err) {
    res.status(500).json({ error: "Failed to restart", details: String(err) });
  }
});

// ─── API v1 Routes (JWT-protected, SQLite-backed) ──────────────────────────────
app.use("/api/v1", apiV1);

// ─── Cleanup Task (SQLite + uploads) ───────────────────────────────────────────
async function cleanupOldData() {
  try {
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
    const cutoff = threeMonthsAgo.toISOString().slice(0, 19).replace("T", " ");

    const delResult = await db.run(
      `DELETE FROM tickets WHERE created_at < ?`,
      [cutoff]
    );
    const deletedTickets = delResult.affectedRows;
    if (deletedTickets > 0) {
      console.log(`[Cleanup] Deleted ${deletedTickets} old ticket(s).`);
    }

    const appSettings = await db.settings.get();
    const retentionDays = appSettings.mediaRetentionDays || 60;
    const retentionDate = new Date();
    retentionDate.setDate(retentionDate.getDate() - retentionDays);

    fs.readdir(UPLOADS_DIR, (err, files) => {
      if (err) {
        console.error("[Cleanup] Error reading uploads directory:", err);
        return;
      }

      files.forEach((file) => {
        const filePath = path.join(UPLOADS_DIR, file);
        fs.stat(filePath, (statErr, stats) => {
          if (statErr) return;
          if (stats.mtime < retentionDate) {
            fs.unlink(filePath, () => {});
          }
        });
      });
    });
  } catch (err) {
    console.error("[Cleanup] Failed:", err);
  }
}

cleanupOldData();
setInterval(cleanupOldData, 24 * 60 * 60 * 1000);

// ─── Graceful Shutdown ─────────────────────────────────────────────────────────
async function shutdown(signal: string) {
  console.log(`\n[Server] Received ${signal}, closing SQLite connection...`);
  await db.close();
  process.exit(0);
}
process.on("SIGINT", () => { void shutdown("SIGINT"); });
process.on("SIGTERM", () => { void shutdown("SIGTERM"); });

// ─── Vite / Static Frontend ────────────────────────────────────────────────────
async function startServer() {
  // Ensure SQLite DB & default seed are initialized on startup
  await db.ping();
  console.log(`[DB] Connected to SQLite (${db.dbFile})`);

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`WhatsApp status: ${waStatus}`);
  });
}

startServer();
