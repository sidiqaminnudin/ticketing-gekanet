/**
 * database.js
 * ============
 * SQLite database connection layer powered by Node's built-in `node:sqlite`.
 *
 * Environment variables (.env):
 *   DB_FILE = ./data/ticketing.db   (default SQLite database file path)
 *
 * Usage:
 *   import db from "./database.js";
 *
 *   const rows     = await db.query("SELECT * FROM tickets WHERE status = ?", ["open"]);
 *   const users    = await db.users.findAll();
 *   const tickets  = await db.tickets.findAll({ role: "technician", userId: "2" });
 *   const settings = await db.settings.get();
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const _require  = createRequire(import.meta.url);

// ─── Load .env ────────────────────────────────────────────────────────────────
function loadEnv(filePath = path.join(__dirname, ".env")) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;
    const key   = trimmed.slice(0, eqIndex).trim();
    let   value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}
loadEnv();

// ─── Config ───────────────────────────────────────────────────────────────────
const DRIVER = "sqlite";
const rawDbFile = process.env.DB_FILE || path.join(__dirname, "data", "ticketing.db");
const SQLITE_FILE = rawDbFile === ":memory:"
  ? ":memory:"
  : path.isAbsolute(rawDbFile)
    ? rawDbFile
    : path.resolve(__dirname, rawDbFile);

// ─── SQLite singleton ─────────────────────────────────────────────────────────
let _sqlite = null;

function getSqlite() {
  if (_sqlite) return _sqlite;

  if (SQLITE_FILE !== ":memory:") {
    const dir = path.dirname(SQLITE_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const { DatabaseSync } = _require("node:sqlite");
  _sqlite = new DatabaseSync(SQLITE_FILE);
  _sqlite.exec("PRAGMA foreign_keys = ON;");
  _sqlite.exec("PRAGMA busy_timeout = 5000;");
  if (SQLITE_FILE !== ":memory:") {
    _sqlite.exec("PRAGMA journal_mode = WAL;");
  }

  initSchema(_sqlite);
  return _sqlite;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL UNIQUE,
      description TEXT    NOT NULL DEFAULT '',
      created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT    NOT NULL UNIQUE,
      password_hash TEXT    NOT NULL,
      role_id       INTEGER NOT NULL,
      name          TEXT    NOT NULL,
      phone         TEXT    NULL DEFAULT NULL,
      is_active     INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (role_id) REFERENCES roles (id) ON UPDATE CASCADE ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_users_role_id  ON users (role_id);
    CREATE INDEX IF NOT EXISTS idx_users_username ON users (username);

    CREATE TRIGGER IF NOT EXISTS trg_users_updated_at
    AFTER UPDATE ON users
    FOR EACH ROW
    WHEN NEW.updated_at = OLD.updated_at
    BEGIN
      UPDATE users SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
    END;

    CREATE TABLE IF NOT EXISTS tickets (
      id                     INTEGER PRIMARY KEY AUTOINCREMENT,
      external_id            INTEGER GENERATED ALWAYS AS (id) VIRTUAL,
      created_at             TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at             TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at           TEXT    NULL DEFAULT NULL,
      type                   TEXT    NOT NULL DEFAULT 'maintenance'
                               CHECK (type IN ('installation', 'maintenance', 'dismantle')),
      status                 TEXT    NOT NULL DEFAULT 'open'
                               CHECK (status IN ('open', 'in-progress', 'completed', 'cancelled')),
      customer_name          TEXT    NOT NULL DEFAULT '',
      customer_id            INTEGER NULL DEFAULT NULL,
      billing_tag            TEXT    NULL DEFAULT NULL,
      address                TEXT    NOT NULL DEFAULT '',
      location_url           TEXT    NULL DEFAULT NULL,
      phone                  TEXT    NOT NULL DEFAULT '',
      issue                  TEXT    NULL DEFAULT NULL,
      package_name           TEXT    NULL DEFAULT NULL,
      notes                  TEXT    NULL DEFAULT NULL,
      attachment_url         TEXT    NULL DEFAULT NULL,
      attachment_name        TEXT    NULL DEFAULT NULL,
      report                 TEXT    NULL DEFAULT NULL,
      technician_notes       TEXT    NULL DEFAULT NULL,
      report_attachment_url  TEXT    NULL DEFAULT NULL,
      report_attachment_name TEXT    NULL DEFAULT NULL,
      billing_entered        INTEGER NOT NULL DEFAULT 0,
      created_by             TEXT    NOT NULL DEFAULT 'system',
      FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tickets_status     ON tickets (status);
    CREATE INDEX IF NOT EXISTS idx_tickets_type       ON tickets (type);
    CREATE INDEX IF NOT EXISTS idx_tickets_created_at ON tickets (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tickets_created_by ON tickets (created_by);

    CREATE TRIGGER IF NOT EXISTS trg_tickets_updated_at
    AFTER UPDATE ON tickets
    FOR EACH ROW
    WHEN NEW.updated_at = OLD.updated_at
    BEGIN
      UPDATE tickets SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
    END;

    CREATE TABLE IF NOT EXISTS ticket_technicians (
      ticket_id   INTEGER NOT NULL,
      user_id     INTEGER NOT NULL,
      assigned_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (ticket_id, user_id),
      FOREIGN KEY (ticket_id) REFERENCES tickets (id) ON DELETE CASCADE ON UPDATE CASCADE,
      FOREIGN KEY (user_id)   REFERENCES users (id)   ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_tt_user_id   ON ticket_technicians (user_id);
    CREATE INDEX IF NOT EXISTS idx_tt_ticket_id ON ticket_technicians (ticket_id);

    CREATE TABLE IF NOT EXISTS ticket_attachments (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id     INTEGER NOT NULL,
      url           TEXT    NOT NULL,
      original_name TEXT    NOT NULL DEFAULT '',
      mime_type     TEXT    NOT NULL DEFAULT '',
      created_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (ticket_id) REFERENCES tickets (id) ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_ta_ticket_id ON ticket_attachments (ticket_id);

    CREATE TABLE IF NOT EXISTS settings (
      key         TEXT PRIMARY KEY,
      value       TEXT NOT NULL DEFAULT '',
      description TEXT NULL DEFAULT NULL,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TRIGGER IF NOT EXISTS trg_settings_updated_at
    AFTER UPDATE ON settings
    FOR EACH ROW
    WHEN NEW.updated_at = OLD.updated_at
    BEGIN
      UPDATE settings SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE key = OLD.key;
    END;

    CREATE TABLE IF NOT EXISTS logs (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      action    TEXT    NOT NULL,
      actor     TEXT    NOT NULL DEFAULT 'System',
      details   TEXT    NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs (timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_logs_action    ON logs (action);

    CREATE TABLE IF NOT EXISTS short_links (
      code       TEXT PRIMARY KEY,
      target_url TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_short_links_target ON short_links (target_url);

    -- ── Integrasi eBilling (docs/integrasi-ebilling.md) ─────────────────────
    -- Satu baris per aplikasi billing (GEKA, GECONNECT, ...). Password
    -- terenkripsi AES-256-GCM (services/billing-crypto.js), kunci dari env
    -- BILLING_SECRET_KEY. is_active 0/1, timestamp ISO-8601 UTC (TEXT).
    CREATE TABLE IF NOT EXISTS billing_sources (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      tag                 TEXT    NOT NULL UNIQUE,
      account             TEXT    NOT NULL,
      username            TEXT    NOT NULL,
      password_encrypted  TEXT    NOT NULL,
      is_active           INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      customer_count      INTEGER NULL DEFAULT NULL,
      last_checked_at     TEXT    NULL DEFAULT NULL,
      last_synced_at      TEXT    NULL DEFAULT NULL,
      last_sync_status    TEXT    NULL DEFAULT NULL,
      last_sync_message   TEXT    NULL DEFAULT NULL,
      created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TRIGGER IF NOT EXISTS trg_billing_sources_updated_at
    AFTER UPDATE ON billing_sources
    FOR EACH ROW
    WHEN NEW.updated_at = OLD.updated_at
    BEGIN
      UPDATE billing_sources SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
    END;

    -- Salinan lokal pelanggan eBilling (allowlist parser; kolom
    -- password/secret/KTP/link pembayaran tidak pernah masuk).
    -- Kunci unik (billing_source_id, ebilling_id): "ID Pelanggan"
    -- (customer_code) tidak unik sempurna di eBilling.
    CREATE TABLE IF NOT EXISTS customers (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      billing_source_id   INTEGER NOT NULL,
      ebilling_id         INTEGER NOT NULL,
      customer_code       TEXT    NULL DEFAULT NULL,
      name                TEXT    NOT NULL,
      phone               TEXT    NULL DEFAULT NULL,
      phone2              TEXT    NULL DEFAULT NULL,
      address             TEXT    NULL DEFAULT NULL,
      package_name        TEXT    NULL DEFAULT NULL,
      subscription_status TEXT    NULL DEFAULT NULL,
      router_name         TEXT    NULL DEFAULT NULL,
      location_name       TEXT    NULL DEFAULT NULL,
      coordinates         TEXT    NULL DEFAULT NULL,
      registered_at       TEXT    NULL DEFAULT NULL,
      last_payment_at     TEXT    NULL DEFAULT NULL,
      synced_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      UNIQUE (billing_source_id, ebilling_id),
      FOREIGN KEY (billing_source_id) REFERENCES billing_sources (id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_customers_name   ON customers (LOWER(name));
    CREATE INDEX IF NOT EXISTS idx_customers_phone  ON customers (phone);
    CREATE INDEX IF NOT EXISTS idx_customers_code   ON customers (customer_code);
    CREATE INDEX IF NOT EXISTS idx_customers_source ON customers (billing_source_id);

    -- Audit sync balik titik lokasi tiket → eBilling (hanya bila kosong).
    CREATE TABLE IF NOT EXISTS location_writeback_log (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id   INTEGER NULL,
      billing_tag   TEXT    NOT NULL,
      ebilling_id   INTEGER NOT NULL,
      old_value     TEXT    NULL DEFAULT NULL,
      new_value     TEXT    NOT NULL,
      ticket_ids    TEXT    NOT NULL DEFAULT '[]',
      status        TEXT    NOT NULL,
      message       TEXT    NOT NULL DEFAULT '',
      actor         TEXT    NOT NULL DEFAULT 'System',
      created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_writeback_log_created ON location_writeback_log (created_at DESC);
  `);

  ensureTicketColumns(db);
  ensureCustomerColumns(db);
  normalizeExistingTimestamps(db);
  seedDefaults(db);
}

/**
 * Normalize legacy SQLite CURRENT_TIMESTAMP strings ("YYYY-MM-DD HH:MM:SS", UTC
 * without timezone suffix) to ISO-8601 UTC ("YYYY-MM-DDTHH:MM:SSZ") so browsers
 * convert them accurately to local time (WIB) and ORDER BY sorts consistently.
 */
function normalizeExistingTimestamps(db) {
  db.exec(`
    UPDATE tickets  SET created_at   = replace(created_at,   ' ', 'T') || 'Z' WHERE created_at   GLOB '????-??-?? ??:??:??*';
    UPDATE tickets  SET updated_at   = replace(updated_at,   ' ', 'T') || 'Z' WHERE updated_at   GLOB '????-??-?? ??:??:??*';
    UPDATE tickets  SET completed_at = replace(completed_at, ' ', 'T') || 'Z' WHERE completed_at GLOB '????-??-?? ??:??:??*';
    UPDATE logs     SET timestamp    = replace(timestamp,    ' ', 'T') || 'Z' WHERE timestamp    GLOB '????-??-?? ??:??:??*';
    UPDATE users    SET created_at   = replace(created_at,   ' ', 'T') || 'Z' WHERE created_at   GLOB '????-??-?? ??:??:??*';
    UPDATE users    SET updated_at   = replace(updated_at,   ' ', 'T') || 'Z' WHERE updated_at   GLOB '????-??-?? ??:??:??*';
    UPDATE settings SET updated_at   = replace(updated_at,   ' ', 'T') || 'Z' WHERE updated_at   GLOB '????-??-?? ??:??:??*';
  `);
}

function nowIso() {
  return new Date().toISOString();
}

function toIsoUtc(ts) {
  if (!ts) return undefined;
  if (ts instanceof Date) return ts.toISOString();
  const s = String(ts).trim();
  if (!s) return undefined;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    return `${s.replace(" ", "T")}Z`;
  }
  return s;
}

/** Add attachment columns automatically if opening an older SQLite DB file. */
function ensureTicketColumns(db) {
  const existing = new Set(
    db.prepare("PRAGMA table_info(tickets)").all().map((c) => c.name)
  );
  const additions = [
    ["attachment_url", "TEXT NULL DEFAULT NULL"],
    ["attachment_name", "TEXT NULL DEFAULT NULL"],
    ["report_attachment_url", "TEXT NULL DEFAULT NULL"],
    ["report_attachment_name", "TEXT NULL DEFAULT NULL"],
    // Integrasi eBilling: tautan pelanggan + tag billing (snapshot teks).
    ["customer_id", "INTEGER NULL DEFAULT NULL REFERENCES customers (id) ON DELETE SET NULL"],
    ["billing_tag", "TEXT NULL DEFAULT NULL"],
  ];
  for (const [col, def] of additions) {
    if (!existing.has(col)) {
      db.exec(`ALTER TABLE tickets ADD COLUMN ${col} ${def}`);
    }
  }
  // Index dibuat di sini (setelah kolom dipastikan ada) agar DB lama
  // tanpa customer_id/billing_tag tidak gagal saat initSchema.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tickets_customer_id ON tickets (customer_id);
    CREATE INDEX IF NOT EXISTS idx_tickets_billing_tag ON tickets (billing_tag);
  `);
}

function ensureCustomerColumns(db) {
  const existing = new Set(
    db.prepare("PRAGMA table_info(customers)").all().map((c) => c.name)
  );
  const additions = [
    // Hasil resolve link Maps di coordinates (untuk hitung jarak sync balik).
    // coordinates_resolved_from = nilai coordinates asal; cache hanya dipakai
    // bila masih sama dengan coordinates saat ini.
    ["coordinates_resolved", "TEXT NULL DEFAULT NULL"],
    ["coordinates_resolved_from", "TEXT NULL DEFAULT NULL"],
  ];
  for (const [col, def] of additions) {
    if (!existing.has(col)) {
      db.exec(`ALTER TABLE customers ADD COLUMN ${col} ${def}`);
    }
  }
}

function seedDefaults(db) {
  // 1. Seed roles
  const roleCount = db.prepare("SELECT COUNT(*) AS c FROM roles").get().c;
  if (!roleCount) {
    db.exec(`
      INSERT INTO roles (id, name, description) VALUES
        (1, 'admin',      'Admin / CS – manages tickets and users'),
        (2, 'technician', 'Field technician – handles assigned tickets'),
        (3, 'vendor',     'Vendor / external contractor – handles assigned tickets'),
        (4, 'supervisor', 'Supervisor / NOC – monitors all activity'),
        (5, 'superuser',  'Super-user – full system access');
    `);
  }

  // 2. Seed default users
  const userCount = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
  if (!userCount) {
    const insertUser = db.prepare(
      `INSERT INTO users (username, password_hash, role_id, name, phone)
       VALUES (?, ?, ?, ?, ?)`
    );
    const seedUsers = [
      ["admin",      "password", 1, "Admin User",      null],
      ["tech1",      "password", 2, "Budi Technician", null],
      ["tech2",      "password", 2, "Andi Technician", null],
      ["vendor1",    "password", 3, "Vendor Lapangan", null],
      ["pengawas",   "password", 4, "Siti Pengawas",   null],
      ["superuser",  "password", 5, "Super User",      null],
      ["superadmin", "password", 5, "Super Admin",     null],
    ];
    for (const row of seedUsers) insertUser.run(...row);
  }

  // 3. Seed default settings (key-value)
  const defaults = getDefaultSettings();
  const insertSetting = db.prepare(
    `INSERT OR IGNORE INTO settings (key, value, description) VALUES (?, ?, ?)`
  );
  const rows = [
    ["whatsapp_group",        defaults.whatsappGroup,             "WhatsApp group ID or number for notifications"],
    ["template_installation", defaults.templateInstallation,      "WA message template for installation tickets"],
    ["template_maintenance",  defaults.templateMaintenance,       "WA message template for maintenance tickets"],
    ["template_dismantle",    defaults.templateDismantle,         "WA message template for dismantle tickets"],
    ["template_closed",       defaults.templateClosed,            "WA message template for closed tickets"],
    ["media_retention_days",  String(defaults.mediaRetentionDays),"Number of days to retain uploaded media files"],
  ];
  for (const row of rows) insertSetting.run(...row);

  // 4. Upgrade unbadged professional template headers to include distinct color + bracket badges
  const headerUpgrades = [
    ["template_installation", "*TIKET PEMASANGAN #{id}*", "🟦 *[PASANG BARU] #{id}*"],
    ["template_maintenance",  "*TIKET MAINTENANCE #{id}*", "🟥 *[MAINTENANCE] #{id}*"],
    ["template_dismantle",    "*TIKET DISMANTLE #{id}*",   "🟨 *[DISMANTLE] #{id}*"],
    ["template_closed",       "*TIKET SELESAI #{id}*",     "🟩 *[TIKET DITUTUP] #{id}*"],
  ];
  const getSettingStmt = db.prepare("SELECT value FROM settings WHERE key = ?");
  const updateSettingStmt = db.prepare("UPDATE settings SET value = ? WHERE key = ?");
  for (const [key, oldHeader, newHeader] of headerUpgrades) {
    const existing = getSettingStmt.get(key);
    if (existing && typeof existing.value === "string" && existing.value.startsWith(oldHeader)) {
      updateSettingStmt.run(newHeader + existing.value.slice(oldHeader.length), key);
    }
  }
}

// ─── Core query helpers ───────────────────────────────────────────────────────
/** node:sqlite only accepts string/number/bigint/null/Uint8Array bind values. */
function sanitizeParams(params) {
  return params.map((v) => {
    if (typeof v === "boolean") return v ? 1 : 0;
    if (v instanceof Date) return v.toISOString();
    if (v === undefined) return null;
    return v;
  });
}

/**
 * Execute a parameterised SQLite query using `?` placeholders.
 * For SELECT / WITH / PRAGMA / RETURNING queries, returns an array of rows.
 *
 * @param {string} sql
 * @param {any[]}  params
 * @returns {Promise<any[]>}
 */
async function query(sql, params = []) {
  const db = getSqlite();
  const values = sanitizeParams(params);
  const prepared = db.prepare(sql);
  const returnsRows =
    /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);

  if (returnsRows) {
    return prepared.all(...values);
  }

  const info = prepared.run(...values);
  return /** @type {any} */ ({
    affectedRows: info.changes,
    rowCount: info.changes,
    lastInsertRowid: info.lastInsertRowid,
  });
}

/**
 * Execute a non-returning SQLite statement (INSERT/UPDATE/DELETE) and return change metadata.
 *
 * @param {string} sql
 * @param {any[]}  params
 * @returns {Promise<{ affectedRows: number, rowCount: number, lastInsertRowid: number | bigint }>}
 */
async function run(sql, params = []) {
  const db = getSqlite();
  const values = sanitizeParams(params);
  const info = db.prepare(sql).run(...values);
  return {
    affectedRows: info.changes,
    rowCount: info.changes,
    lastInsertRowid: info.lastInsertRowid,
  };
}

/**
 * Execute queries inside a SQLite transaction.
 * @param {(q: typeof query) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function transaction(fn) {
  const db = getSqlite();
  db.exec("BEGIN");
  try {
    const result = await fn(query);
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// ─── RBAC roles ───────────────────────────────────────────────────────────────
const ROLES = {
  admin:      "admin",
  technician: "technician",
  vendor:     "vendor",
  supervisor: "supervisor",
  superuser:  "superuser",
};

// ─── Users API ────────────────────────────────────────────────────────────────
const users = {
  async findByCredentials(username, password) {
    const rows = await query(
      `SELECT u.id, u.username, u.name, u.phone, u.is_active, r.name AS role
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.username = ? AND u.password_hash = ?
       LIMIT 1`,
      [username, password]
    );
    return rows[0] || null;
  },

  async findAll() {
    return query(
      `SELECT u.id, u.username, u.name, u.phone, u.is_active, r.name AS role, u.created_at
       FROM users u
       JOIN roles r ON r.id = u.role_id
       ORDER BY u.name`
    );
  },

  async findTechnicians() {
    return query(
      `SELECT u.id, u.username, u.name, u.phone, u.is_active, r.name AS role
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE r.name IN ('technician', 'vendor')
       ORDER BY u.name`
    );
  },

  async findById(id) {
    const rows = await query(
      `SELECT u.id, u.username, u.name, u.phone, u.is_active, r.name AS role, u.created_at
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?
       LIMIT 1`,
      [id]
    );
    return rows[0] || null;
  },

  async create({ username, password, role, name, phone = null }) {
    const roleRows = await query("SELECT id FROM roles WHERE name = ? LIMIT 1", [role]);
    if (!roleRows.length) throw new Error(`Unknown role: ${role}`);
    const roleId = roleRows[0].id;

    const now = nowIso();
    const rows = await query(
      `INSERT INTO users (username, password_hash, role_id, name, phone, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       RETURNING id, username, name, phone, is_active, created_at`,
      [username, password, roleId, name, phone || null, now, now]
    );
    return { ...rows[0], role };
  },

  async update(id, data) {
    const sets   = [];
    const params = [];

    if (data.username !== undefined) { sets.push("username = ?");  params.push(data.username); }
    if (data.password)               { sets.push("password_hash = ?"); params.push(data.password); }
    if (data.name  !== undefined)    { sets.push("name = ?");      params.push(data.name); }
    if (data.phone !== undefined)    { sets.push("phone = ?");     params.push(data.phone || null); }
    if (data.is_active !== undefined){ sets.push("is_active = ?"); params.push(data.is_active ? 1 : 0); }

    if (data.role !== undefined) {
      const roleRows = await query("SELECT id FROM roles WHERE name = ? LIMIT 1", [data.role]);
      if (!roleRows.length) throw new Error(`Unknown role: ${data.role}`);
      sets.push("role_id = ?");
      params.push(roleRows[0].id);
    }

    if (!sets.length) return users.findById(id);

    sets.push("updated_at = ?");
    params.push(nowIso(), id);
    await query(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`, params);
    return users.findById(id);
  },

  async delete(id) {
    const result = await run("DELETE FROM users WHERE id = ?", [id]);
    return result.affectedRows > 0;
  },
};

// ─── Tickets API ──────────────────────────────────────────────────────────────
const tickets = {
  async findAll({ userId, role } = {}) {
    const isRestricted = role === "technician" || role === "vendor";

    const base = `
      SELECT
        t.*,
        group_concat(tt.user_id, ',') AS assigned_technician_ids
      FROM tickets t
      LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
    `;

    if (isRestricted && userId) {
      const rows = await query(
        `${base}
         WHERE (
           t.status = 'open'
           AND NOT EXISTS (
             SELECT 1 FROM ticket_technicians te WHERE te.ticket_id = t.id
           )
         ) OR EXISTS (
           SELECT 1 FROM ticket_technicians te
           WHERE te.ticket_id = t.id AND te.user_id = ?
         )
         GROUP BY t.id
         ORDER BY t.created_at DESC`,
        [userId]
      );
      return rows.map(normaliseTicket);
    }

    const rows = await query(`${base} GROUP BY t.id ORDER BY t.created_at DESC`);
    return rows.map(normaliseTicket);
  },

  async findById(id) {
    const rows = await query(
      `SELECT t.*, group_concat(tt.user_id, ',') AS assigned_technician_ids
       FROM tickets t
       LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
       WHERE t.id = ?
       GROUP BY t.id
       LIMIT 1`,
      [id]
    );
    return rows.length ? normaliseTicket(rows[0]) : null;
  },

  async create(data) {
    return transaction(async (q) => {
      const now = nowIso();
      const customerId = data.customerId ?? data.customer_id ?? null;
      const rawBillingTag = data.billingTag ?? data.billing_tag ?? null;
      const billingTag = rawBillingTag
        ? String(rawBillingTag).trim().toUpperCase() || null
        : null;
      const rows = await q(
        `INSERT INTO tickets (
           created_at, updated_at,
           type, status,
           customer_name, customer_id, billing_tag,
           address, location_url, phone,
           issue, package_name, notes,
           attachment_url, attachment_name,
           billing_entered, created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING id`,
        [
          now,
          now,
          data.type   || "maintenance",
          data.status || "open",
          String(data.customerName || "").trim().toUpperCase(),
          customerId === "" ? null : customerId,
          billingTag,
          String(data.address || "").trim().toUpperCase(),
          data.locationUrl  || null,
          data.phone        || "",
          data.issue ? String(data.issue).trim().toUpperCase() : null,
          data.package      || data.packageName || null,
          data.notes        || null,
          data.attachmentUrl  || null,
          data.attachmentName || null,
          data.billingEntered ? 1 : 0,
          data.createdBy    || "system",
        ]
      );

      const ticketId = rows[0].id;
      const assignedIds = buildAssignedIds(data);
      for (const uid of assignedIds) {
        await q(
          `INSERT OR IGNORE INTO ticket_technicians (ticket_id, user_id) VALUES (?, ?)`,
          [ticketId, uid]
        );
      }

      return tickets.findById(ticketId);
    });
  },

  async update(id, data) {
    return transaction(async (q) => {
      const sets   = [];
      const params = [];

      const fieldMap = {
        status:               "status",
        type:                 "type",
        customerName:         "customer_name",
        address:              "address",
        locationUrl:          "location_url",
        phone:                "phone",
        issue:                "issue",
        package:              "package_name",
        packageName:          "package_name",
        notes:                "notes",
        attachmentUrl:        "attachment_url",
        attachmentName:       "attachment_name",
        report:               "report",
        technicianNotes:      "technician_notes",
        reportAttachmentUrl:  "report_attachment_url",
        reportAttachmentName: "report_attachment_name",
        billingEntered:       "billing_entered",
        completedAt:          "completed_at",
        customerId:           "customer_id",
        customer_id:          "customer_id",
        billingTag:           "billing_tag",
        billing_tag:          "billing_tag",
      };

      const seenCols = new Set();
      for (const [jsKey, sqlCol] of Object.entries(fieldMap)) {
        if (data[jsKey] !== undefined && !seenCols.has(sqlCol)) {
          seenCols.add(sqlCol);
          sets.push(`${sqlCol} = ?`);
          if (jsKey === "customerId" || jsKey === "customer_id") {
            params.push(data[jsKey] === "" ? null : data[jsKey]);
          } else if (jsKey === "billingTag" || jsKey === "billing_tag") {
            params.push(
              data[jsKey] ? String(data[jsKey]).trim().toUpperCase() || null : null
            );
          } else if (jsKey === "billingEntered") {
            params.push(data[jsKey] ? 1 : 0);
          } else if (jsKey === "completedAt") {
            params.push(data[jsKey] ? new Date(data[jsKey]).toISOString() : null);
          } else if (
            (jsKey === "customerName" || jsKey === "address" || jsKey === "issue") &&
            typeof data[jsKey] === "string"
          ) {
            params.push(data[jsKey].trim().toUpperCase());
          } else {
            params.push(data[jsKey] ?? null);
          }
        }
      }

      if (data.status === "completed" && data.completedAt === undefined) {
        sets.push("completed_at = ?");
        params.push(nowIso());
      }

      if (sets.length) {
        sets.push("updated_at = ?");
        params.push(nowIso(), id);
        await q(`UPDATE tickets SET ${sets.join(", ")} WHERE id = ?`, params);
      }

      if (data.assignedTechnicianIds !== undefined || data.technicianId !== undefined) {
        await q("DELETE FROM ticket_technicians WHERE ticket_id = ?", [id]);
        const assignedIds = buildAssignedIds(data);
        for (const uid of assignedIds) {
          await q(
            `INSERT OR IGNORE INTO ticket_technicians (ticket_id, user_id) VALUES (?, ?)`,
            [id, uid]
          );
        }
      }

      return tickets.findById(id);
    });
  },

  async delete(id) {
    const result = await run("DELETE FROM tickets WHERE id = ?", [id]);
    return result.affectedRows > 0;
  },
};

// ─── Settings API (Key-Value) ─────────────────────────────────────────────────
const settings = {
  async getMap() {
    const rows = await query("SELECT key, value FROM settings ORDER BY key");
    const map = {};
    for (const r of rows) map[r.key] = r.value;
    return map;
  },

  async getByKey(key) {
    const rows = await query("SELECT value FROM settings WHERE key = ? LIMIT 1", [key]);
    return rows[0]?.value ?? "";
  },

  async get() {
    const defaults = getDefaultSettings();
    const map = await settings.getMap();
    return {
      whatsappGroup:        map.whatsapp_group        ?? defaults.whatsappGroup,
      templateInstallation: map.template_installation ?? defaults.templateInstallation,
      templateMaintenance:  map.template_maintenance  ?? defaults.templateMaintenance,
      templateDismantle:    map.template_dismantle    ?? defaults.templateDismantle,
      templateClosed:       map.template_closed       ?? defaults.templateClosed,
      mediaRetentionDays:   Number(map.media_retention_days ?? defaults.mediaRetentionDays) || 60,
    };
  },

  async set(key, value, description = null) {
    const now = nowIso();
    await query(
      `INSERT INTO settings (key, value, description, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET
         value       = excluded.value,
         description = COALESCE(excluded.description, settings.description),
         updated_at  = excluded.updated_at`,
      [key, String(value ?? ""), description, now]
    );
  },

  async save(data) {
    const current = await settings.get();
    const merged  = { ...current, ...data };
    const now = nowIso();

    const entries = [
      ["whatsapp_group",        merged.whatsappGroup        ?? ""],
      ["template_installation", merged.templateInstallation ?? ""],
      ["template_maintenance",  merged.templateMaintenance  ?? ""],
      ["template_dismantle",    merged.templateDismantle    ?? ""],
      ["template_closed",       merged.templateClosed       ?? ""],
      ["media_retention_days",  String(merged.mediaRetentionDays || 60)],
    ];

    await transaction(async (q) => {
      for (const [k, v] of entries) {
        await q(
          `INSERT INTO settings (key, value, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET
             value      = excluded.value,
             updated_at = excluded.updated_at`,
          [k, v, now]
        );
      }
    });

    return settings.get();
  },
};

// ─── Logs API ─────────────────────────────────────────────────────────────────
const logs = {
  async findAll(limit = 500) {
    return query(
      `SELECT id, timestamp, action, actor, details
       FROM logs
       ORDER BY timestamp DESC, id DESC
       LIMIT ?`,
      [limit]
    );
  },

  async add(action, actor, details) {
    await query(
      "INSERT INTO logs (timestamp, action, actor, details) VALUES (?, ?, ?, ?)",
      [nowIso(), action, actor || "System", details || ""]
    );

    // Keep only the 500 newest rows
    await query(
      `DELETE FROM logs WHERE id NOT IN (
         SELECT id FROM logs ORDER BY timestamp DESC, id DESC LIMIT 500
       )`
    );
  },
};

// ─── Short Links API (Built-in URL Shortener) ─────────────────────────────────
const SHORT_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function generateShortCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let code = "";
  for (let i = 0; i < length; i++) {
    code += SHORT_ALPHABET[bytes[i] % SHORT_ALPHABET.length];
  }
  return code;
}

const shortLinks = {
  /** Return an existing short code for targetUrl or create a new unique 6-char code. */
  async getOrCreate(targetUrl) {
    const cleanUrl = String(targetUrl || "").trim();
    if (!cleanUrl) return null;

    const existing = await query(
      "SELECT code FROM short_links WHERE target_url = ? LIMIT 1",
      [cleanUrl]
    );
    if (existing.length) return existing[0].code;

    for (let attempt = 0; attempt < 8; attempt++) {
      const code = generateShortCode(6);
      try {
        await run(
          "INSERT INTO short_links (code, target_url) VALUES (?, ?)",
          [code, cleanUrl]
        );
        return code;
      } catch (err) {
        // Retry if code collision; if target_url raced, return existing
        const race = await query(
          "SELECT code FROM short_links WHERE target_url = ? LIMIT 1",
          [cleanUrl]
        );
        if (race.length) return race[0].code;
      }
    }
    throw new Error("Failed to generate unique short link code");
  },

  /** Resolve a short code back to its target URL. */
  async resolve(code) {
    const rows = await query(
      "SELECT target_url FROM short_links WHERE code = ? LIMIT 1",
      [code]
    );
    return rows[0]?.target_url ?? null;
  },
};

// ─── Internal helpers ─────────────────────────────────────────────────────────
function normaliseTicket(row) {
  const ids = row.assigned_technician_ids
    ? String(row.assigned_technician_ids).split(",").filter(Boolean)
    : [];

  return {
    id:                    String(row.id),
    externalId:            row.external_id ?? row.id,
    displayId:             row.external_id ?? row.id,
    createdAt:             toIsoUtc(row.created_at) || "",
    updatedAt:             toIsoUtc(row.updated_at),
    completedAt:           toIsoUtc(row.completed_at),
    type:                  row.type,
    status:                row.status,
    customerName:          row.customer_name,
    customerId:            row.customer_id ?? null,
    billingTag:            row.billing_tag ?? null,
    address:               row.address,
    locationUrl:           row.location_url    || undefined,
    phone:                 row.phone           || "",
    issue:                 row.issue           || undefined,
    package:               row.package_name    || undefined,
    notes:                 row.notes           || undefined,
    attachmentUrl:         row.attachment_url  || undefined,
    attachmentName:        row.attachment_name || undefined,
    report:                row.report          || undefined,
    technicianNotes:       row.technician_notes       || undefined,
    reportAttachmentUrl:   row.report_attachment_url  || undefined,
    reportAttachmentName:  row.report_attachment_name || undefined,
    billingEntered:        Boolean(row.billing_entered),
    createdBy:             row.created_by || undefined,
    assignedTechnicianIds: ids,
  };
}

function buildAssignedIds(data) {
  const set = new Set();
  if (data.technicianId) set.add(String(data.technicianId));
  if (Array.isArray(data.assignedTechnicianIds)) {
    for (const id of data.assignedTechnicianIds) set.add(String(id));
  }
  return set;
}

function getDefaultSettings() {
  return {
    whatsappGroup: "",
    templateInstallation:
      "🟦 *[PASANG BARU] #{id}*\n" +
      "────────────────────\n\n" +
      "*Detail Pelanggan:*\n" +
      "• *Nama:* {customerName}\n" +
      "• *Kontak:* {phone}\n" +
      "• *Alamat:* {address}\n" +
      "{location}\n\n" +
      "*Paket Layanan:*\n" +
      "{detail}\n" +
      "{technician}\n" +
      "{notes}\n\n" +
      "*Tautan Tiket:*\n" +
      "{link}",
    templateMaintenance:
      "🟥 *[MAINTENANCE] #{id}*\n" +
      "────────────────────\n\n" +
      "*Detail Pelanggan:*\n" +
      "• *Nama:* {customerName}\n" +
      "• *Kontak:* {phone}\n" +
      "• *Alamat:* {address}\n" +
      "{location}\n\n" +
      "*Deskripsi Kendala:*\n" +
      "{detail}\n" +
      "{technician}\n" +
      "{notes}\n\n" +
      "*Tautan Tiket:*\n" +
      "{link}",
    templateDismantle:
      "🟨 *[DISMANTLE] #{id}*\n" +
      "────────────────────\n\n" +
      "*Detail Pelanggan:*\n" +
      "• *Nama:* {customerName}\n" +
      "• *Kontak:* {phone}\n" +
      "• *Alamat:* {address}\n" +
      "{location}\n\n" +
      "*Alasan Dismantle:*\n" +
      "{detail}\n" +
      "{technician}\n" +
      "{notes}\n\n" +
      "*Tautan Tiket:*\n" +
      "{link}",
    templateClosed:
      "🟩 *[TIKET DITUTUP] #{id}*\n" +
      "────────────────────\n\n" +
      "*Detail Pelanggan:*\n" +
      "• *Nama:* {customerName}\n" +
      "• *Alamat:* {address}\n\n" +
      "*Laporan Penyelesaian:*\n" +
      "• *Jenis:* {type}\n" +
      "• *Teknisi:* {technician}\n" +
      "• *Tindakan:* {report}\n" +
      "{notes}\n\n" +
      "*Tautan Tiket:*\n" +
      "{link}",
    mediaRetentionDays: 60,
  };
}

// ─── Health check ─────────────────────────────────────────────────────────────
async function ping() {
  try {
    await query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

// ─── Graceful shutdown ────────────────────────────────────────────────────────
async function close() {
  if (_sqlite) {
    try { _sqlite.close(); } catch { /* already closed */ }
    _sqlite = null;
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────
const db = {
  query,
  run,
  transaction,
  ping,
  close,

  users,
  tickets,
  settings,
  logs,
  shortLinks,

  driver: DRIVER,
  dbFile: SQLITE_FILE,
  ROLES,
};

export default db;
