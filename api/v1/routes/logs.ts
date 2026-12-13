/**
 * api/v1/routes/logs.ts
 * =====================
 * GET  /api/v1/logs        — Paginated audit log (admin/superuser/supervisor)
 * GET  /api/v1/logs/export — Download logs as CSV (admin/superuser only)
 */

import { Router, Response } from "express";
import { requireAuth, requireRole, requireMinRole, AuthRequest } from "../middleware/auth.js";
// @ts-ignore
import db from "../../../database.js";

const router = Router();

const ok = (res: Response, data: unknown, meta?: object) =>
  res.json({ status: "success", data, ...meta });
const fail = (res: Response, status: number, message: string) =>
  res.status(status).json({ status: "error", message });

function toIsoUtc(val: unknown): string {
  if (!val) return "";
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    return `${s.replace(" ", "T")}Z`;
  }
  return s;
}

// ─── GET /api/v1/logs ─────────────────────────────────────────────────────────
router.get(
  "/",
  requireAuth,
  requireMinRole("supervisor"),
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const page   = Math.max(1, parseInt(String(req.query.page  ?? "1"),  10));
      const limit  = Math.min(500, Math.max(1, parseInt(String(req.query.limit ?? "100"), 10)));
      const offset = (page - 1) * limit;

      const params: unknown[] = [];
      const filters: string[] = [];

      if (req.query.actor) {
        const pattern = `%${req.query.actor}%`;
        filters.push(`(l.actor LIKE ? OR u.name LIKE ?)`);
        params.push(pattern, pattern);
      }
      if (req.query.action) {
        filters.push(`l.action = ?`);
        params.push(req.query.action);
      }
      if (req.query.from) {
        filters.push(`l.timestamp >= ?`);
        params.push(req.query.from);
      }
      if (req.query.to) {
        filters.push(`l.timestamp <= ?`);
        params.push(req.query.to);
      }

      const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
      const from  = `FROM logs l LEFT JOIN users u ON u.username = l.actor`;

      const [rows, countRows] = await Promise.all([
        db.query(
          `SELECT l.id, l.timestamp, l.action, l.actor AS username,
                  COALESCE(u.name, l.actor) AS actor, l.details
           ${from} ${where}
           ORDER BY l.timestamp DESC, l.id DESC
           LIMIT ? OFFSET ?`,
          [...params, limit, offset]
        ),
        db.query(
          `SELECT COUNT(*) AS total ${from} ${where}`,
          params
        ),
      ]);

      const total = Number(countRows[0]?.total ?? 0);
      const normalized = rows.map((r: any) => ({
        ...r,
        timestamp: toIsoUtc(r.timestamp),
      }));
      ok(res, normalized, { pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
    } catch (err) {
      console.error("[API] GET /logs error:", err);
      fail(res, 500, "Failed to fetch logs.");
    }
  }
);

// ─── GET /api/v1/logs/export ──────────────────────────────────────────────────
router.get(
  "/export",
  requireAuth,
  requireRole(["admin", "superuser"]),
  async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const rows = await db.query(
        `SELECT l.id, l.timestamp, l.action,
                COALESCE(u.name, l.actor) AS actor, l.details
         FROM logs l LEFT JOIN users u ON u.username = l.actor
         ORDER BY l.timestamp DESC, l.id DESC LIMIT 10000`
      );

      const header = "id,timestamp,action,actor,details\n";
      const csvBody = rows
        .map((r: any) =>
          [
            r.id,
            r.timestamp,
            r.action,
            `"${String(r.actor ?? "").replace(/"/g, '""')}"`,
            `"${String(r.details ?? "").replace(/"/g, '""')}"`,
          ].join(",")
        )
        .join("\n");

      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", `attachment; filename="logs-${Date.now()}.csv"`);
      res.send(header + csvBody);
    } catch (err) {
      console.error("[API] GET /logs/export error:", err);
      fail(res, 500, "Failed to export logs.");
    }
  }
);

export default router;
