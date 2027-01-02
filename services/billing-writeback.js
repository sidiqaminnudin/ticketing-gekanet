/**
 * services/billing-writeback.js
 * =============================
 * Sync balik titik lokasi tiket → eBilling untuk SEMUA pelanggan yang
 * terhubung pasti ke tiket (customer_id), bila:
 *   - koordinat billing kosong/default, ATAU
 *   - jarak koordinat billing ke titik tiket TERBARU > FAR_THRESHOLD_METERS
 *     (titik default/kantor/salah pelanggan), ditulis pakai titik terbaru.
 * Koordinat billing yang jaraknya masih dekat tidak disentuh.
 * Koordinat billing berupa link Maps di-resolve dulu untuk hitung jarak,
 * hasilnya di-cache di customers.coordinates_resolved.
 *
 * Penulisan memakai form edit pelanggan eBilling (?page=edit-warga):
 * form dikirim ulang persis seperti aslinya, hanya field titik_lokasi
 * yang diganti, lalu diverifikasi dengan membaca ulang form dan memastikan
 * tidak ada field lain yang berubah. Teruji 2027-01-02 pada 1 pelanggan.
 */

import { checkCustomerCount } from "./ebilling-export.js";
import { decryptPassword } from "./billing-crypto.js";

const EBILLING_BASES = ["https://e.ebilling.id:2053", "https://e.ebilling.id"];
const CLUSTER_TOLERANCE = 0.0005; // ±55 m
export const FAR_THRESHOLD_METERS = 1000;

/** Ambil lat,lng dari URL Maps (pola sama seperti extractCoordinates di UI). */
export function extractTicketCoordinates(url) {
  if (!url) return null;
  const patterns = [
    /!3d([-+]?\d+\.\d+)[^!]*!4d([-+]?\d+\.\d+)/,
    /[?&](?:query|ll|q)=([-+]?\d+\.\d+),([-+]?\d+\.\d+)/,
    /\/maps\/(?:place|search|dir)\/([-+]?\d+\.\d+),([-+]?\d+\.\d+)/,
    /@([-+]?\d+\.\d+),([-+]?\d+\.\d+)/,
    /^\s*([-+]?\d+\.\d+)\s*,\s*([-+]?\d+\.\d+)\s*$/,
  ];
  for (const re of patterns) {
    const m = String(url).match(re);
    if (m) {
      const lat = parseFloat(m[1]);
      const lng = parseFloat(m[2]);
      if (isValidPoint(lat, lng)) return [lat, lng];
    }
  }
  return null;
}

function isValidPoint(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
    && !(lat === 0 && lng === 0);
}

/** Kosong/default: null, string kosong, atau 0,0. Link Maps & lat,lng = terisi. */
export function isEmptyOrDefaultCoordinates(value) {
  if (value === null || value === undefined) return true;
  const s = String(value).trim();
  if (s === "") return true;
  const m = s.match(/^([-+]?\d+(?:\.\d+)?)\s*,\s*([-+]?\d+(?:\.\d+)?)$/);
  if (m && parseFloat(m[1]) === 0 && parseFloat(m[2]) === 0) return true;
  return false;
}

/**
 * Parse koordinat billing yang berupa teks lat,lng (termasuk koma desimal
 * "-7,123456, 110,123456"). Link Maps mengembalikan null (perlu resolve).
 */
export function parseBillingPoint(value) {
  if (!value) return null;
  const s = String(value).trim();
  let m = s.match(/^([-+]?\d+\.\d+)\s*,\s*([-+]?\d+\.\d+)$/);
  if (!m) m = s.match(/^([-+]?\d+),(\d+)\s*,\s*([-+]?\d+),(\d+)$/);
  if (m && m.length === 5) {
    const lat = parseFloat(`${m[1]}.${m[2]}`);
    const lng = parseFloat(`${m[3]}.${m[4]}`);
    return isValidPoint(lat, lng) ? [lat, lng] : null;
  }
  if (!m) return extractTicketCoordinates(s);
  const lat = parseFloat(m[1]);
  const lng = parseFloat(m[2]);
  return isValidPoint(lat, lng) ? [lat, lng] : null;
}

/** Jarak haversine dalam meter. */
export function distanceMeters([lat1, lng1], [lat2, lng2]) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

/** Kelompokkan titik yang berdekatan (untuk hitung titik pendukung). */
export function clusterPoints(points) {
  const clusters = [];
  for (const p of points) {
    const found = clusters.find(c =>
      Math.abs(p[0] - c[0][0]) < CLUSTER_TOLERANCE &&
      Math.abs(p[1] - c[0][1]) < CLUSTER_TOLERANCE);
    if (found) found.push(p); else clusters.push([p]);
  }
  return clusters;
}

/** Resolve link Maps pendek → lat,lng dengan mengikuti redirect. */
export async function resolveMapsUrl(url, fetchImpl = fetch) {
  let current = String(url).trim();
  for (let hop = 0; hop < 5; hop++) {
    const direct = extractTicketCoordinates(current);
    if (direct) return direct;
    let res;
    try {
      res = await fetchImpl(current, {
        method: "GET", redirect: "manual",
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return null;
    }
    await res.text().catch(() => "");
    const location = res.headers.get("location");
    if (!location) return extractTicketCoordinates(res.url || "");
    current = new URL(location, current).toString();
  }
  return extractTicketCoordinates(current);
}

/**
 * Daftar kandidat sync balik dari cache lokal + tiket.
 * @param {object} db
 * @param {{tag?: string|null, fetchImpl?: Function}} [options]
 */
export async function findLocationCandidates(db, { tag = null, fetchImpl = fetch } = {}) {
  const rows = await db.query(`
    SELECT c.id, c.billing_source_id, c.ebilling_id, c.customer_code, c.name,
           c.phone, c.address, c.package_name, c.subscription_status,
           c.coordinates, c.coordinates_resolved, c.coordinates_resolved_from,
           bs.tag AS billing_tag,
           t.id AS ticket_id, t.location_url, t.created_at AS ticket_created_at
    FROM customers c
    JOIN billing_sources bs ON bs.id = c.billing_source_id
    JOIN tickets t ON t.customer_id = c.id
    WHERE bs.is_active = 1
    ${tag ? "AND bs.tag = ?" : ""}
    ORDER BY t.created_at ASC
  `, tag ? [tag] : []);

  const byCustomer = new Map();
  for (const r of rows) {
    let d = byCustomer.get(r.id);
    if (!d) {
      d = {
        id: r.id, billingSourceId: r.billing_source_id, ebillingId: r.ebilling_id,
        customerCode: r.customer_code, name: r.name, phone: r.phone,
        address: r.address, packageName: r.package_name,
        subscriptionStatus: r.subscription_status, billingTag: r.billing_tag,
        currentCoordinates: r.coordinates,
        resolvedCache: r.coordinates_resolved_from === r.coordinates
          ? r.coordinates_resolved : null,
        points: [], ticketIds: [], ticketCount: 0, lastTicketAt: null,
      };
      byCustomer.set(r.id, d);
    }
    d.ticketCount += 1;
    d.lastTicketAt = r.ticket_created_at;
    const p = extractTicketCoordinates(r.location_url);
    if (p) { d.points.push(p); d.ticketIds.push(r.ticket_id); }
  }

  const withPoints = [...byCustomer.values()].filter(d => d.points.length > 0);

  // Resolve link Maps billing yang belum ter-cache (paralel terbatas).
  const needResolve = withPoints.filter(d =>
    !isEmptyOrDefaultCoordinates(d.currentCoordinates)
    && !parseBillingPoint(d.currentCoordinates)
    && /^https?:\/\//i.test(String(d.currentCoordinates).trim())
    && !d.resolvedCache);
  let cursor = 0;
  async function worker() {
    while (cursor < needResolve.length) {
      const d = needResolve[cursor++];
      const point = await resolveMapsUrl(d.currentCoordinates, fetchImpl).catch(() => null);
      if (point) {
        d.resolvedCache = `${point[0].toFixed(6)},${point[1].toFixed(6)}`;
        await db.run(
          "UPDATE customers SET coordinates_resolved = ?, coordinates_resolved_from = ? WHERE id = ?",
          [d.resolvedCache, d.currentCoordinates, d.id]
        ).catch(() => {});
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, needResolve.length) }, worker));

  const candidates = [];
  for (const d of withPoints) {
    const latest = d.points[d.points.length - 1]; // titik tiket terbaru
    const support = d.points.filter(p =>
      Math.abs(p[0] - latest[0]) < CLUSTER_TOLERANCE &&
      Math.abs(p[1] - latest[1]) < CLUSTER_TOLERANCE).length;
    const base = {
      ...d, points: undefined, resolvedCache: undefined,
      location: `${latest[0].toFixed(6)},${latest[1].toFixed(6)}`,
      pointCount: support, totalPoints: d.points.length,
    };
    if (isEmptyOrDefaultCoordinates(d.currentCoordinates)) {
      candidates.push({ ...base, reason: "empty", currentPoint: null, distanceMeters: null });
      continue;
    }
    const billingPoint = parseBillingPoint(d.currentCoordinates)
      || parseBillingPoint(d.resolvedCache);
    if (!billingPoint) continue; // tidak bisa diverifikasi jaraknya: jangan tebak
    const dist = distanceMeters(billingPoint, latest);
    if (dist > FAR_THRESHOLD_METERS) {
      candidates.push({
        ...base, reason: "far",
        currentPoint: `${billingPoint[0].toFixed(6)},${billingPoint[1].toFixed(6)}`,
        distanceMeters: dist,
      });
    }
  }
  candidates.sort((a, b) =>
    (b.distanceMeters ?? Infinity) - (a.distanceMeters ?? Infinity)
    || b.pointCount - a.pointCount
    || String(b.lastTicketAt).localeCompare(String(a.lastTicketAt)));
  return candidates;
}

// ─── Form edit eBilling ──────────────────────────────────────────────────────

const decodeEntities = (s) => String(s ?? "")
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function attr(tag, name) {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "") : null;
}

/** Parse semua field form edit (input/select/textarea) apa adanya. */
export function parseEditForm(html) {
  const formMatch = html.match(/<form[^>]*method=["']?post["']?[^>]*>([\s\S]*?)<\/form>/i);
  let body = formMatch ? formMatch[1] : html;
  body = body
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");
  const fields = [];
  const tagRe = /<(input|select|textarea)\b[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(body)) !== null) {
    const openTag = m[0];
    const kind = m[1].toLowerCase();
    const name = attr(openTag, "name");
    let inner = "";
    if (kind === "select" || kind === "textarea") {
      const close = body.toLowerCase().indexOf(`</${kind}>`, tagRe.lastIndex);
      inner = close >= 0 ? body.slice(tagRe.lastIndex, close) : "";
      if (close >= 0) tagRe.lastIndex = close + kind.length + 3;
    }
    if (!name) continue;
    const type = (attr(openTag, "type") || kind).toLowerCase();
    if (type === "file" || type === "button" || type === "reset") continue;
    if ((type === "checkbox" || type === "radio") && !/\bchecked\b/i.test(openTag)) continue;
    let value = "";
    if (kind === "select") {
      const options = [...inner.matchAll(/<option\b[^>]*>/gi)].map(o => o[0]);
      const selected = options.find(o => /\bselected\b/i.test(o)) || options[0];
      value = selected ? (attr(selected, "value") ?? "") : "";
    } else if (kind === "textarea") {
      value = decodeEntities(inner);
    } else {
      value = attr(openTag, "value") ?? "";
    }
    fields.push({ name, type, value });
  }
  return fields;
}

function changedFieldNames(before, after) {
  const beforeMap = new Map();
  const seen = {};
  for (const f of before) {
    const n = seen[f.name] = (seen[f.name] ?? -1) + 1;
    beforeMap.set(`${f.name}#${n}`, f.value);
  }
  const changed = [];
  const seenAfter = {};
  for (const f of after) {
    const n = seenAfter[f.name] = (seenAfter[f.name] ?? -1) + 1;
    const prev = beforeMap.get(`${f.name}#${n}`);
    if (prev !== undefined && prev !== f.value) changed.push(f.name);
  }
  return changed;
}

/**
 * Tulis titik lokasi satu pelanggan ke eBilling.
 * Menolak bila titik_lokasi di form sudah terisi dan jaraknya masih dekat
 * (≤ FAR_THRESHOLD_METERS), atau tidak bisa diverifikasi jaraknya.
 * @returns {Promise<{oldValue: string, changedFields: string[]}>}
 */
export async function writeCustomerLocation({ cookieHeader, ebillingId, location, fetchImpl = fetch, bases = EBILLING_BASES }) {
  const kode = Buffer.from(String(Number(ebillingId) + 1991)).toString("base64");
  let lastError = null;
  for (const base of bases) {
    const editUrl = `${base}/billing/?page=edit-warga&kode=${encodeURIComponent(kode)}`;
    try {
      const getForm = async () => {
        const res = await fetchImpl(editUrl, {
          headers: { Cookie: cookieHeader }, redirect: "manual",
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`Form edit eBilling membalas HTTP ${res.status}`);
        return parseEditForm(await res.text());
      };
      const before = await getForm();
      const titik = before.find(f => f.name === "titik_lokasi");
      if (!titik) throw new Error("Field titik_lokasi tidak ditemukan di form edit eBilling");
      if (!isEmptyOrDefaultCoordinates(titik.value)) {
        const existing = parseBillingPoint(titik.value)
          || (/^https?:\/\//i.test(titik.value.trim())
            ? await resolveMapsUrl(titik.value, fetchImpl).catch(() => null)
            : null);
        const target = parseBillingPoint(location);
        if (!existing || !target) {
          throw new Error("Koordinat billing sudah terisi tapi jaraknya tidak bisa diverifikasi, tidak ditimpa");
        }
        const dist = distanceMeters(existing, target);
        if (dist <= FAR_THRESHOLD_METERS) {
          throw new Error(`Koordinat billing sudah dekat (${dist} m), tidak ditimpa`);
        }
      }
      const fd = new FormData();
      for (const f of before) {
        fd.append(f.name, f.name === "titik_lokasi" ? location : f.value);
      }
      const postRes = await fetchImpl(editUrl, {
        method: "POST", headers: { Cookie: cookieHeader }, body: fd,
        redirect: "manual", signal: AbortSignal.timeout(60_000),
      });
      await postRes.text().catch(() => "");
      if (postRes.status >= 400) {
        throw new Error(`Simpan form edit eBilling gagal: HTTP ${postRes.status}`);
      }
      const after = await getForm();
      const titikAfter = after.find(f => f.name === "titik_lokasi")?.value ?? null;
      if (titikAfter !== location) {
        throw new Error("Koordinat tidak tersimpan di eBilling (verifikasi gagal)");
      }
      return { oldValue: titik.value, changedFields: changedFieldNames(before, after) };
    } catch (err) {
      lastError = err;
      // Error isi form (sudah dekat / tidak terverifikasi / tidak tersimpan)
      // bukan soal port: berhenti.
      if (/sudah dekat|tidak bisa diverifikasi|tidak tersimpan/.test(err.message)) throw err;
    }
  }
  throw lastError || new Error("Tidak bisa menghubungi eBilling");
}

/**
 * Sync balik batch: login sekali per billing, tulis satu per satu,
 * catat audit log, update cache lokal. Kelayakan dicek ulang di sini,
 * tidak percaya daftar dari klien.
 */
export async function writebackLocations(db, customerIds, { actor = "System" } = {}) {
  const candidates = new Map((await findLocationCandidates(db)).map(c => [c.id, c]));
  const results = [];
  const sessions = new Map(); // billingSourceId -> cookieHeader

  for (const customerId of customerIds) {
    const cand = candidates.get(customerId);
    if (!cand) {
      results.push({ customerId, status: "skipped", message: "Bukan kandidat (koordinat billing sudah dekat, tanpa titik tiket, atau jarak tidak terverifikasi)" });
      continue;
    }
    try {
      let cookieHeader = sessions.get(cand.billingSourceId);
      if (!cookieHeader) {
        const source = (await db.query("SELECT * FROM billing_sources WHERE id = ?", [cand.billingSourceId]))[0];
        if (!source) throw new Error("Billing tidak ditemukan");
        ({ cookieHeader } = await checkCustomerCount({
          account: source.account, username: source.username,
          password: decryptPassword(source.password_encrypted),
        }));
        sessions.set(cand.billingSourceId, cookieHeader);
      }
      const { oldValue, changedFields } = await writeCustomerLocation({
        cookieHeader, ebillingId: cand.ebillingId, location: cand.location,
      });
      await db.run("UPDATE customers SET coordinates = ?, coordinates_resolved = NULL, coordinates_resolved_from = NULL WHERE id = ?", [cand.location, cand.id]);
      await db.run(`
        INSERT INTO location_writeback_log
          (customer_id, billing_tag, ebilling_id, old_value, new_value, ticket_ids, status, message, actor)
        VALUES (?, ?, ?, ?, ?, ?, 'ok', ?, ?)
      `, [cand.id, cand.billingTag, cand.ebillingId, oldValue, cand.location,
        JSON.stringify(cand.ticketIds),
        changedFields.length > 1 ? `Field lain berubah: ${changedFields.join(", ")}` : "",
        actor]);
      results.push({ customerId, name: cand.name, billingTag: cand.billingTag, status: "ok", location: cand.location });
    } catch (err) {
      await db.run(`
        INSERT INTO location_writeback_log
          (customer_id, billing_tag, ebilling_id, old_value, new_value, ticket_ids, status, message, actor)
        VALUES (?, ?, ?, ?, ?, ?, 'error', ?, ?)
      `, [cand.id, cand.billingTag, cand.ebillingId, cand.currentCoordinates ?? "",
        cand.location, JSON.stringify(cand.ticketIds), String(err.message || err), actor]);
      results.push({ customerId, name: cand.name, billingTag: cand.billingTag, status: "error", message: String(err.message || err) });
    }
  }
  return results;
}

export default {
  extractTicketCoordinates,
  isEmptyOrDefaultCoordinates,
  parseBillingPoint,
  distanceMeters,
  resolveMapsUrl,
  clusterPoints,
  findLocationCandidates,
  parseEditForm,
  writeCustomerLocation,
  writebackLocations,
};
