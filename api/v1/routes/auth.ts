/**
 * api/v1/routes/auth.ts
 * =====================
 * POST /api/v1/auth/login   — Returns a JWT on successful authentication
 * POST /api/v1/auth/refresh — Re-issues a new JWT if the current token is valid
 * GET  /api/v1/auth/me      — Returns current user info from the JWT
 *
 * RBAC: login is public; /me and /refresh require a valid token.
 */

import { Router, Request, Response } from "express";
import { signToken, requireAuth, AuthRequest } from "../middleware/auth.js";

// @ts-ignore — no type declarations for database.js
import db from "../../../database.js";

const router = Router();

// ─── Response helpers ─────────────────────────────────────────────────────────
const ok = (res: Response, data: unknown, meta?: object) =>
  res.json({ status: "success", data, ...meta });

const fail = (res: Response, status: number, message: string) =>
  res.status(status).json({ status: "error", message });

// ─── POST /api/v1/auth/login ──────────────────────────────────────────────────
router.post("/login", async (req: Request, res: Response): Promise<void> => {
  const { username, password } = req.body ?? {};

  if (!username || !password) {
    fail(res, 400, "username and password are required.");
    return;
  }

  // Dev/preview superuser (only active when NODE_ENV !== "production")
  if (process.env.NODE_ENV !== "production") {
    const devUsername = process.env.DEV_SUPERUSER_USERNAME || "superuser";
    const devPassword = process.env.DEV_SUPERUSER_PASSWORD || "preview123";

    if (username === devUsername && password === devPassword) {
      const name = "Preview Superuser";
      const token = signToken({
        id: "dev",
        username: devUsername,
        role: "superuser",
        name,
      });

      ok(
        res,
        {
          userId: "dev",
          username: devUsername,
          role: "superuser",
          name,
          phone: null,
        },
        { token, expiresIn: process.env.JWT_EXPIRES || "8h" }
      );
      return;
    }
  }

  try {
    // Fetch user + role name from SQLite via database.js
    const rows = await db.query(
      `SELECT u.id, u.username, u.password_hash, u.name, u.phone,
              r.name AS role
       FROM   users u
       JOIN   roles r ON r.id = u.role_id
       WHERE  u.username = ?
       LIMIT  1`,
      [username]
    );

    const user = rows[0];

    if (!user) {
      fail(res, 401, "Invalid credentials.");
      return;
    }

    // Password check (plain text in dev; replace with bcrypt.compare in production)
    const match = password === user.password_hash;
    if (!match) {
      fail(res, 401, "Invalid credentials.");
      return;
    }

    // Issue JWT
    const token = signToken({
      id: user.id,
      username: user.username,
      role: user.role,
      name: user.name,
    });

    // Log login action
    await db.logs.add(
      "LOGIN",
      user.username,
      `User ${user.username} logged in via API v1`
    );

    ok(
      res,
      {
        userId: String(user.id),
        username: user.username,
        role: user.role,
        name: user.name,
        phone: user.phone ?? null,
      },
      { token, expiresIn: process.env.JWT_EXPIRES || "8h" }
    );
  } catch (err: unknown) {
    console.error("[API] /auth/login error:", err);
    fail(res, 500, "Internal server error during authentication.");
  }
});

// ─── GET /api/v1/auth/me ──────────────────────────────────────────────────────
router.get("/me", requireAuth, (req: AuthRequest, res: Response): void => {
  ok(res, req.user);
});

// ─── POST /api/v1/auth/refresh ────────────────────────────────────────────────
router.post("/refresh", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const u = req.user!;
    const newToken = signToken({
      id: u.userId,
      username: u.username,
      role: u.role,
      name: u.name,
    });
    ok(
      res,
      { userId: u.userId, username: u.username, role: u.role, name: u.name },
      { token: newToken, expiresIn: process.env.JWT_EXPIRES || "8h" }
    );
  } catch {
    fail(res, 500, "Failed to refresh token.");
  }
});

export default router;
