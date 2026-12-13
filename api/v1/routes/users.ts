/**
 * api/v1/routes/users.ts
 * ======================
 * Endpoints:
 *   GET    /api/v1/users             — List all users (admin/supervisor/superuser)
 *   GET    /api/v1/users/technicians — List technicians + vendors (all authenticated)
 *   GET    /api/v1/users/:id         — Get single user
 *   POST   /api/v1/users             — Create user (admin/superuser)
 *   PATCH  /api/v1/users/:id         — Update user (admin/superuser, or self for own profile)
 *   DELETE /api/v1/users/:id         — Delete user (admin/superuser)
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

// ─── GET /api/v1/users ────────────────────────────────────────────────────────
router.get(
  "/",
  requireAuth,
  requireMinRole("supervisor"),
  async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const rows = await db.query(
        `SELECT u.id, u.username, u.name, u.phone, u.is_active,
                r.name AS role, u.created_at
         FROM users u
         JOIN roles r ON r.id = u.role_id
         ORDER BY u.name`
      );
      ok(res, rows);
    } catch (err) {
      console.error("[API] GET /users error:", err);
      fail(res, 500, "Failed to fetch users.");
    }
  }
);

// ─── GET /api/v1/users/technicians ───────────────────────────────────────────
// Must be defined BEFORE /:id to avoid "technicians" being matched as an id
router.get(
  "/technicians",
  requireAuth,
  async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const rows = await db.query(
        `SELECT u.id, u.username, u.name, u.phone, u.is_active, r.name AS role
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE r.name IN ('technician', 'vendor')
         ORDER BY u.name`
      );
      ok(res, rows);
    } catch (err) {
      console.error("[API] GET /users/technicians error:", err);
      fail(res, 500, "Failed to fetch technicians.");
    }
  }
);

// ─── GET /api/v1/users/:id ────────────────────────────────────────────────────
router.get("/:id", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  const isOwnProfile = String(req.user!.userId) === String(id);
  const canViewAll   = ["admin", "superuser", "supervisor"].includes(req.user!.role);

  if (!isOwnProfile && !canViewAll) {
    fail(res, 403, "You can only view your own profile.");
    return;
  }

  try {
    const rows = await db.query(
      `SELECT u.id, u.username, u.name, u.phone, u.is_active,
              r.name AS role, u.created_at
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
      [id]
    );
    if (!rows.length) { fail(res, 404, `User ${id} not found.`); return; }
    ok(res, rows[0]);
  } catch (err) {
    console.error("[API] GET /users/:id error:", err);
    fail(res, 500, "Failed to fetch user.");
  }
});

// ─── POST /api/v1/users ───────────────────────────────────────────────────────
router.post(
  "/",
  requireAuth,
  requireRole(["admin", "superuser"]),
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { username, password, name, role, phone } = req.body ?? {};

    if (!username || !password || !name || !role) {
      fail(res, 400, "username, password, name, and role are required.");
      return;
    }

    try {
      const roleRows = await db.query(
        `SELECT id FROM roles WHERE name = ?`,
        [role]
      );
      if (!roleRows.length) {
        fail(res, 400, `Unknown role: ${role}`);
        return;
      }
      const roleId = roleRows[0].id;

      const now = new Date().toISOString();
      const insertRows = await db.query(
        `INSERT INTO users (username, password_hash, name, phone, role_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         RETURNING id, username, name, phone, is_active, created_at`,
        [username, password, name, phone || null, roleId, now, now]
      );

      await db.logs.add(
        "USER_CREATE",
        req.user!.username,
        `Created user ${username} with role ${role}`
      );

      res.status(201).json({ status: "success", data: { ...insertRows[0], role } });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (errMsg.toLowerCase().includes("unique")) {
        fail(res, 409, `Username "${username}" already exists.`);
      } else {
        console.error("[API] POST /users error:", err);
        fail(res, 500, "Failed to create user.");
      }
    }
  }
);

// ─── PATCH /api/v1/users/:id ──────────────────────────────────────────────────
router.patch("/:id", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  const isOwnProfile = String(req.user!.userId) === String(id);
  const isAdmin      = ["admin", "superuser"].includes(req.user!.role);

  if (!isOwnProfile && !isAdmin) {
    fail(res, 403, "You can only update your own profile.");
    return;
  }

  const setClauses: string[] = [];
  const params: unknown[]    = [];

  const selfAllowed  = ["name", "phone"];
  const adminAllowed = ["username", "is_active"];
  const allowed      = isAdmin ? [...selfAllowed, ...adminAllowed] : selfAllowed;

  for (const field of allowed) {
    if (req.body[field] !== undefined) {
      setClauses.push(`${field} = ?`);
      params.push(field === "phone" ? (req.body[field] || null) : req.body[field]);
    }
  }

  if (req.body.password && (isOwnProfile || isAdmin)) {
    setClauses.push(`password_hash = ?`);
    params.push(req.body.password);
  }

  // Role change — admin or superuser
  if (req.body.role && isAdmin) {
    const roleRows = await db.query(`SELECT id FROM roles WHERE name = ?`, [req.body.role]);
    if (!roleRows.length) { fail(res, 400, `Unknown role: ${req.body.role}`); return; }
    setClauses.push(`role_id = ?`);
    params.push(roleRows[0].id);
  }

  if (!setClauses.length) {
    fail(res, 400, "No updatable fields provided.");
    return;
  }

  try {
    setClauses.push(`updated_at = ?`);
    params.push(new Date().toISOString(), id);
    await db.query(
      `UPDATE users SET ${setClauses.join(", ")} WHERE id = ?`,
      params
    );

    const rows = await db.query(
      `SELECT u.id, u.username, u.name, u.phone, u.is_active, r.name AS role, u.created_at
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
      [id]
    );

    if (!rows.length) { fail(res, 404, `User ${id} not found.`); return; }

    await db.logs.add("USER_UPDATE", req.user!.username, `Updated user ${id}`);

    ok(res, rows[0]);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (errMsg.toLowerCase().includes("unique")) {
      fail(res, 409, `Username "${req.body.username}" already exists.`);
    } else {
      console.error("[API] PATCH /users/:id error:", err);
      fail(res, 500, "Failed to update user.");
    }
  }
});

// ─── DELETE /api/v1/users/:id ─────────────────────────────────────────────────
router.delete(
  "/:id",
  requireAuth,
  requireRole(["admin", "superuser"]),
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { id } = req.params;

    if (String(req.user!.userId) === String(id)) {
      fail(res, 400, "You cannot delete your own account.");
      return;
    }

    try {
      const result = await db.query(
        `DELETE FROM users WHERE id = ? RETURNING id, username`,
        [id]
      );
      if (!result.length) { fail(res, 404, `User ${id} not found.`); return; }

      await db.logs.add(
        "USER_DELETE",
        req.user!.username,
        `Deleted user ${id} (${result[0].username})`
      );

      ok(res, { deleted: true, id });
    } catch (err) {
      console.error("[API] DELETE /users/:id error:", err);
      fail(res, 500, "Failed to delete user.");
    }
  }
);

export default router;
