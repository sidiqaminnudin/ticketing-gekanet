/**
 * api/v1/routes/billing-sources.ts
 * =================================
 * Kelola sumber billing eBilling (Pengaturan → Billing).
 * Lihat docs/integrasi-ebilling.md (§4.0, §6).
 *
 * Endpoints:
 *   GET    /api/v1/billing-sources        — Daftar billing (admin/superuser)
 *   GET    /api/v1/billing-sources/tags   — Daftar tag saja (semua user login,
 *                                           untuk dropdown tag di form tiket)
 *   POST   /api/v1/billing-sources        — Tambah billing {tag,account,username,password}
 *   PATCH  /api/v1/billing-sources/:id    — Edit (password opsional; kosong = tetap)
 *   DELETE /api/v1/billing-sources/:id    — Hapus (ditolak bila ada customers)
 *   POST   /api/v1/billing-sources/:id/test — Uji login, kembalikan total pelanggan
 *   POST   /api/v1/billing-sources/:id/sync — Sinkron sekarang {force?: boolean}
 *
 * Password billing disimpan terenkripsi (services/billing-crypto.js) dan
 * TIDAK PERNAH dikembalikan API.
 *
 * Versi SQLite (node:sqlite): placeholder ?, is_active 0/1 di database
 * (boolean di respons API), timestamp ISO-8601 UTC.
 */

import { Router, Response } from "express";
import { requireAuth, requireRole, AuthRequest } from "../middleware/auth.js";

// @ts-ignore
import db from "../../../database.js";
// @ts-ignore
import { encryptPassword } from "../../../services/billing-crypto.js";
// @ts-ignore
import { syncBillingSource, testBillingSource } from "../../../services/billing-sync.js";

const router = Router();

const ok = (res: Response, data: unknown) =>
  res.json({ status: "success", data });

const fail = (res: Response, status: number, message: string) =>
  res.status(status).json({ status: "error", message });

const adminOnly = [requireAuth, requireRole(["admin", "superuser"])];

const PUBLIC_COLS = `
  id, tag, account, username, is_active, customer_count,
  last_checked_at, last_synced_at, last_sync_status, last_sync_message,
  created_at, updated_at
`;

function mapSource(row: any): any {
  if (!row) return row;
  return {
    id: row.id,
    tag: row.tag,
    account: row.account,
    username: row.username,
    isActive: Boolean(row.is_active),
    customerCount: row.customer_count,
    lastCheckedAt: row.last_checked_at,
    lastSyncedAt: row.last_synced_at,
    lastSyncStatus: row.last_sync_status,
    lastSyncMessage: row.last_sync_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Deteksi pelanggaran UNIQUE (tag duplikat) dari node:sqlite. */
function isUniqueViolation(err: any): boolean {
  return (
    err?.errcode === 2067 || // SQLITE_CONSTRAINT_UNIQUE
    err?.errcode === 1555 || // SQLITE_CONSTRAINT_PRIMARYKEY
    /UNIQUE constraint failed/i.test(String(err?.message ?? ""))
  );
}

async function findSource(id: string): Promise<any | null> {
  const rows = await db.query(
    `SELECT * FROM billing_sources WHERE id = ?`,
    [id]
  );
  return rows[0] ?? null;
}

// ─── GET /api/v1/billing-sources/tags ─────────────────────────────────────────
// Harus sebelum /:id agar "tags" tidak tertangkap sebagai id.
router.get("/tags", requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const rows = await db.query(
      `SELECT tag, is_active FROM billing_sources ORDER BY tag`
    );
    ok(res, rows.map((r: any) => ({ tag: r.tag, isActive: Boolean(r.is_active) })));
  } catch (err) {
    console.error("[API] GET /billing-sources/tags error:", err);
    fail(res, 500, "Failed to fetch billing tags.");
  }
});

// ─── GET /api/v1/billing-sources ──────────────────────────────────────────────
router.get("/", ...adminOnly, async (_req: AuthRequest, res: Response) => {
  try {
    const rows = await db.query(
      `SELECT ${PUBLIC_COLS} FROM billing_sources ORDER BY tag`
    );
    ok(res, rows.map(mapSource));
  } catch (err) {
    console.error("[API] GET /billing-sources error:", err);
    fail(res, 500, "Failed to fetch billing sources.");
  }
});

// ─── POST /api/v1/billing-sources ─────────────────────────────────────────────
router.post("/", ...adminOnly, async (req: AuthRequest, res: Response) => {
  const { tag, account, username, password } = req.body ?? {};
  if (!tag || !account || !username || !password) {
    fail(res, 400, "tag, account, username, and password are required.");
    return;
  }
  try {
    const now = new Date().toISOString();
    const rows = await db.query(
      `INSERT INTO billing_sources
         (tag, account, username, password_encrypted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       RETURNING ${PUBLIC_COLS}`,
      [String(tag).trim().toUpperCase(), String(account).trim(),
       String(username).trim(), encryptPassword(String(password)), now, now]
    );
    await db.query(
      `INSERT INTO logs (timestamp, action, actor, details)
       VALUES (?, 'BILLING_SOURCE_CREATE', ?, ?)`,
      [now, req.user!.username, `Added billing source ${rows[0].tag}`]
    );
    res.status(201).json({ status: "success", data: mapSource(rows[0]) });
  } catch (err: any) {
    if (isUniqueViolation(err)) {
      fail(res, 409, `Tag "${tag}" sudah dipakai billing lain.`);
      return;
    }
    console.error("[API] POST /billing-sources error:", err);
    fail(res, 500, err?.message || "Failed to create billing source.");
  }
});

// ─── PATCH /api/v1/billing-sources/:id ────────────────────────────────────────
router.patch("/:id", ...adminOnly, async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {};
  const sets: string[] = [];
  const params: unknown[] = [];
  const add = (col: string, value: unknown) => {
    sets.push(`${col} = ?`);
    params.push(value);
  };
  if (b.tag !== undefined) add("tag", String(b.tag).trim().toUpperCase());
  if (b.account !== undefined) add("account", String(b.account).trim());
  if (b.username !== undefined) add("username", String(b.username).trim());
  if (b.isActive !== undefined) add("is_active", b.isActive ? 1 : 0);
  if (b.is_active !== undefined) add("is_active", b.is_active ? 1 : 0);
  // Password kosong/tidak dikirim = tidak berubah.
  if (b.password) {
    try {
      add("password_encrypted", encryptPassword(String(b.password)));
    } catch (err: any) {
      fail(res, 500, err?.message || "Failed to encrypt billing password.");
      return;
    }
  }
  if (!sets.length) {
    fail(res, 400, "No updatable fields provided.");
    return;
  }
  try {
    params.push(new Date().toISOString(), req.params.id);
    const rows = await db.query(
      `UPDATE billing_sources SET ${sets.join(", ")}, updated_at = ?
       WHERE id = ? RETURNING ${PUBLIC_COLS}`,
      params
    );
    if (!rows.length) {
      fail(res, 404, `Billing source ${req.params.id} not found.`);
      return;
    }
    ok(res, mapSource(rows[0]));
  } catch (err: any) {
    if (isUniqueViolation(err)) {
      fail(res, 409, `Tag "${b.tag}" sudah dipakai billing lain.`);
      return;
    }
    console.error("[API] PATCH /billing-sources/:id error:", err);
    fail(res, 500, "Failed to update billing source.");
  }
});

// ─── DELETE /api/v1/billing-sources/:id ───────────────────────────────────────
router.delete("/:id", ...adminOnly, async (req: AuthRequest, res: Response) => {
  try {
    const countRows = await db.query(
      `SELECT COUNT(*) AS total FROM customers WHERE billing_source_id = ?`,
      [req.params.id]
    );
    const total = Number(countRows[0]?.total ?? 0);
    if (total > 0) {
      fail(
        res, 409,
        `Billing ini punya ${total} pelanggan tersinkron dan tidak bisa dihapus. ` +
          `Nonaktifkan saja (isActive=false) agar riwayat tiket tetap utuh.`
      );
      return;
    }
    const rows = await db.query(
      `DELETE FROM billing_sources WHERE id = ? RETURNING id, tag`,
      [req.params.id]
    );
    if (!rows.length) {
      fail(res, 404, `Billing source ${req.params.id} not found.`);
      return;
    }
    await db.query(
      `INSERT INTO logs (timestamp, action, actor, details)
       VALUES (?, 'BILLING_SOURCE_DELETE', ?, ?)`,
      [new Date().toISOString(), req.user!.username,
       `Deleted billing source ${rows[0].tag}`]
    );
    ok(res, { deleted: true, id: rows[0].id });
  } catch (err) {
    console.error("[API] DELETE /billing-sources/:id error:", err);
    fail(res, 500, "Failed to delete billing source.");
  }
});

// ─── POST /api/v1/billing-sources/:id/test ────────────────────────────────────
router.post("/:id/test", ...adminOnly, async (req: AuthRequest, res: Response) => {
  try {
    const source = await findSource(req.params.id);
    if (!source) {
      fail(res, 404, `Billing source ${req.params.id} not found.`);
      return;
    }
    const { total } = await testBillingSource(source);
    ok(res, { tag: source.tag, total });
  } catch (err: any) {
    console.error("[API] POST /billing-sources/:id/test error:", err);
    fail(res, 502, err?.message || "Uji login eBilling gagal.");
  }
});

// ─── POST /api/v1/billing-sources/:id/sync ────────────────────────────────────
router.post("/:id/sync", ...adminOnly, async (req: AuthRequest, res: Response) => {
  try {
    const source = await findSource(req.params.id);
    if (!source) {
      fail(res, 404, `Billing source ${req.params.id} not found.`);
      return;
    }
    const result = await syncBillingSource(db, source, {
      force: !!(req.body?.force),
    });
    const fresh = await findSource(req.params.id);
    ok(res, { ...result, source: mapSource(fresh) });
  } catch (err: any) {
    console.error("[API] POST /billing-sources/:id/sync error:", err);
    fail(res, 502, err?.message || "Sinkronisasi billing gagal.");
  }
});

export default router;
