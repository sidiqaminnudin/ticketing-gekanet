/**
 * database.js
 * ============
 * SQL connection layer that replaces the JSON flat-file database (db.json).
 *
 * Supports three drivers, selected via the DB_DRIVER environment variable:
 *   - sqlite  → built-in local file DB (default for development, no server)
 *   - pg      → PostgreSQL  (recommended for deploy/production)
 *   - mysql2  → MySQL/MariaDB (alternative deploy target)
 *
 * When NODE_ENV is NOT "production" the default driver is "sqlite" so the app
 * runs locally with zero external setup. Set DB_DRIVER explicitly to override.
 *
 * Environment variables (.env):
 *   DB_DRIVER     = sqlite | pg | mysql2   (default: sqlite in dev, pg in prod)
 *   DB_FILE       = ./local.db             (sqlite only)
 *   DB_HOST       = 127.0.0.1
 *   DB_PORT       = 3306 | 5432
 *   DB_USER       = root | postgres
 *   DB_PASSWORD   = yourpassword
 *   DB_NAME       = ticketing_gekanet
 *   DB_POOL_MIN   = 2
 *   DB_POOL_MAX   = 10
 *
 * Usage:
 *   import db from "./database.js";
 *
 *   const rows    = await db.query("SELECT * FROM tickets WHERE status = ?", ["open"]);
 *   const user    = await db.users.findByUsername("admin");
 *   const tickets = await db.tickets.findAll({ role: "technician", userId: "123" });
 *   const settings = await db.settings.get();
 */

import fs from "fs";
import path from "path";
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
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}
loadEnv();

// ─── Config ───────────────────────────────────────────────────────────────────
// Driver selection:
//   - "sqlite" → built-in local database file (no server needed) — used for
//                local development / `npm run dev` by default.
//   - "pg"     → PostgreSQL  (recommended for deploy/production)
//   - "mysql2" → MySQL / MariaDB (alternative deploy target)
//
// In development (NODE_ENV !== "production") the default is "sqlite" so the app
// works out-of-the-box. In production the default is "pg" and MUST be configured
// through environment variables (.env / deployment secrets).
const NODE_ENV  = process.env.NODE_ENV || "development";
const DRIVER    = (process.env.DB_DRIVER ||
                   (NODE_ENV === "production" ? "pg" : "sqlite")).toLowerCase();
const DB_HOST   =  process.env.DB_HOST     || "127.0.0.1";
const DB_PORT   =  parseInt(process.env.DB_PORT || (DRIVER === "pg" ? "5432" : "3306"), 10);
const DB_USER   =  process.env.DB_USER     || (DRIVER === "pg" ? "postgres" : "root");
const DB_PASS   =  process.env.DB_PASSWORD || "";
const DB_NAME   =  process.env.DB_NAME     || "ticketing_gekanet";
const POOL_MIN  =  parseInt(process.env.DB_POOL_MIN || "2",  10);
const POOL_MAX  =  parseInt(process.env.DB_POOL_MAX || "10", 10);

// Local SQLite file (only used when DRIVER === "sqlite"). Never commit this file.
const SQLITE_FILE = process.env.DB_FILE ||
                    process.env.DB_SQLITE_FILE ||
                    path.join(__dirname, "local.db");

// ─── Driver-specific SQL fragments ───────────────────────────────────────────
// GROUP_CONCAT (MySQL/SQLite) vs STRING_AGG (PostgreSQL)
const SQL_GROUP_CONCAT = DRIVER === "pg"
  ? "STRING_AGG(tt.user_id::TEXT, ',')"
  : DRIVER === "sqlite"
    ? "group_concat(tt.user_id, ',')"
    : "GROUP_CONCAT(tt.user_id)";

// INSERT OR IGNORE duplicate rows
const SQL_INSERT_OR_IGNORE = (table, cols, placeholders) =>
  DRIVER === "pg"
    ? `INSERT INTO ${table} (${cols}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`
    : DRIVER === "sqlite"
      ? `INSERT INTO ${table} (${cols}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`
      : `INSERT IGNORE INTO ${table} (${cols}) VALUES (${placeholders})`;

// ─── SQLite driver (local development) ───────────────────────────────────────
// Uses Node's built-in `node:sqlite` module (no extra npm dependency and no
// external database server). The DB file is created on first use and keeps all
// data local to this machine. It is excluded via .gitignore.
let _sqlite = null;

function getSqlite() {
  if (_sqlite) return _sqlite;

  const { DatabaseSync } = _require("node:sqlite");
  _sqlite = new DatabaseSync(SQLITE_FILE);
  initSqliteSchema(_sqlite);
  return _sqlite;
}

function initSqliteSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role_id       INTEGER NOT NULL,
      name          TEXT NOT NULL,
      phone         TEXT NULL DEFAULT NULL,
      is_active     INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      external_id      INTEGER GENERATED ALWAYS AS (id) VIRTUAL,
      created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at     TEXT NULL DEFAULT NULL,
      type             TEXT NOT NULL DEFAULT 'maintenance',
      status           TEXT NOT NULL DEFAULT 'open',
      customer_name    TEXT NOT NULL DEFAULT '',
      address          TEXT NOT NULL DEFAULT '',
      location_url     TEXT NULL DEFAULT NULL,
      phone            TEXT NOT NULL DEFAULT '',
      issue            TEXT NULL DEFAULT NULL,
      package_name     TEXT NULL DEFAULT NULL,
      notes            TEXT NULL DEFAULT NULL,
      report           TEXT NULL DEFAULT NULL,
      technician_notes TEXT NULL DEFAULT NULL,
      billing_entered  INTEGER NOT NULL DEFAULT 0,
      created_by       TEXT NOT NULL DEFAULT 'system'
    );

    CREATE TABLE IF NOT EXISTS ticket_technicians (
      ticket_id   INTEGER NOT NULL,
      user_id     INTEGER NOT NULL,
      assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (ticket_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS ticket_attachments (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id     INTEGER NOT NULL,
      url           TEXT NOT NULL,
      original_name TEXT NOT NULL DEFAULT '',
      mime_type     TEXT NOT NULL DEFAULT '',
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS settings (
      key         TEXT PRIMARY KEY,
      value       TEXT NOT NULL DEFAULT '',
      description TEXT NULL DEFAULT NULL,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS logs (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      action    TEXT NOT NULL,
      actor     TEXT NOT NULL DEFAULT 'System',
      details   TEXT NOT NULL DEFAULT ''
    );
  `);

  seedSqlite(db);
}

function seedSqlite(db) {
  // Seed roles (IDs match the migration mapping in migrate-data.js)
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

  // Seed default users (plain-text passwords — dev only)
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

  // Seed default settings (key-value)
  const settingCount = db.prepare("SELECT COUNT(*) AS c FROM settings").get().c;
  if (!settingCount) {
    const defaults = getDefaultSettings();
    const insertSetting = db.prepare(
      `INSERT INTO settings (key, value, description) VALUES (?, ?, ?)`
    );
    const rows = [
      ["whatsapp_group",        defaults.whatsappGroup,        "WhatsApp group link or number for notifications"],
      ["template_installation", defaults.templateInstallation, "WA message template for installation tickets"],
      ["template_maintenance",  defaults.templateMaintenance,  "WA message template for maintenance tickets"],
      ["template_dismantle",    defaults.templateDismantle,    "WA message template for dismantle tickets"],
      ["template_closed",       defaults.templateClosed,       "WA message template for closed tickets"],
      ["media_retention_days",  "60",                          "Number of days to retain uploaded media files"],
    ];
    for (const row of rows) insertSetting.run(...row);
  }
}

/** Rewrite common PostgreSQL constructs into SQLite-compatible SQL. */
function translateSqlForSqlite(sql) {
  return sql
    .replace(/::\s*[A-Za-z_]+/g, "")                 // strip casts: ::TEXT, ::INTEGER
    .replace(/\bSTRING_AGG\s*\(/gi, "group_concat(") // STRING_AGG → group_concat
    .replace(/\bNOW\s*\(\s*\)/gi, "CURRENT_TIMESTAMP")
    .replace(/\bILIKE\b/gi, "LIKE");                 // LIKE is case-insensitive (ASCII) in SQLite
}

/** Convert $1, $2, … placeholders to positional "?" for node:sqlite. */
function bindSqliteParams(sql, params) {
  const order = [];
  const text = sql.replace(/\$(\d+)/g, (_m, n) => {
    order.push(Number(n));
    return "?";
  });
  if (!order.length) return { text, params };
  return { text, params: order.map((n) => params[n - 1]) };
}

/** node:sqlite only accepts string/number/bigint/null/buffer bind values. */
function sanitizeSqliteParams(params) {
  return params.map((v) => {
    if (typeof v === "boolean") return v ? 1 : 0;
    if (v instanceof Date) return v.toISOString();
    if (v === undefined) return null;
    return v;
  });
}

async function sqliteQuery(sql, params = []) {
  const db = getSqlite();
  const translated = translateSqlForSqlite(sql);
  const bound = bindSqliteParams(translated, params);
  const text = bound.text;
  const values = sanitizeSqliteParams(bound.params);

  const prepared = db.prepare(text);
  const returnsRows = /^\s*(SELECT|WITH|PRAGMA)\b/i.test(text) || /\bRETURNING\b/i.test(text);

  if (returnsRows) {
    return prepared.all(...values);
  }

  const info = prepared.run(...values);
  return {
    affectedRows: info.changes,
    rowCount: info.changes,
    lastInsertRowid: info.lastInsertRowid,
  };
}

// ─── Pool singleton ───────────────────────────────────────────────────────────
let _pool = null;

function getPool() {
  if (_pool) return _pool;

  if (DRIVER === "pg") {
    const pg = _require("pg");
    _pool = new pg.Pool({
      host:                    DB_HOST,
      port:                    DB_PORT,
      user:                    DB_USER,
      password:                DB_PASS,
      database:                DB_NAME,
      min:                     POOL_MIN,
      max:                     POOL_MAX,
      idleTimeoutMillis:       30_000,
      connectionTimeoutMillis: 5_000,
    });
    _pool.on("error", (err) => {
      console.error("[DB] Unexpected pool error:", err.message);
    });
  } else {
    const mysql = _require("mysql2/promise");
    _pool = mysql.createPool({
      host:               DB_HOST,
      port:               DB_PORT,
      user:               DB_USER,
      password:           DB_PASS,
      database:           DB_NAME,
      waitForConnections: true,
      connectionLimit:    POOL_MAX,
      queueLimit:         0,
      timezone:           "Z",
    });
  }

  return _pool;
}

// ─── Core query helper ────────────────────────────────────────────────────────
/**
 * Execute a parameterised SQL query.
 * For MySQL:      uses ? placeholders
 * For PostgreSQL: automatically converts ? → $1, $2, …
 *
 * @param {string}  sql     – SQL string with ? placeholders
 * @param {any[]}   params  – Bound parameter values
 * @returns {Promise<any[]>} – Array of result rows
 */
async function query(sql, params = []) {
  if (DRIVER === "sqlite") {
    return sqliteQuery(sql, params);
  }

  const pool = getPool();

  if (DRIVER === "pg") {
    let idx = 0;
    const pgSql = sql.replace(/\?/g, () => `$${++idx}`);
    const result = await pool.query(pgSql, params);
    return result.rows;
  } else {
    const [rows] = await pool.execute(sql, params);
    return rows;
  }
}

/**
 * Execute a query inside a transaction.
 * @param {(q: typeof query) => Promise<T>} fn  – Callback receiving a bound query fn
 * @returns {Promise<T>}
 */
async function transaction(fn) {
  if (DRIVER === "sqlite") {
    const db = getSqlite();
    db.exec("BEGIN");
    try {
      const result = await fn(sqliteQuery);
      db.exec("COMMIT");
      return result;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  const pool = getPool();

  if (DRIVER === "pg") {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const txQuery = async (sql, params = []) => {
        let idx = 0;
        const pgSql = sql.replace(/\?/g, () => `$${++idx}`);
        const result = await client.query(pgSql, params);
        return result.rows;
      };
      const result = await fn(txQuery);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } else {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const txQuery = async (sql, params = []) => {
        const [rows] = await conn.execute(sql, params);
        return rows;
      };
      const result = await fn(txQuery);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }
}

// ─── RBAC helpers ─────────────────────────────────────────────────────────────
const ROLES = {
  admin:      "admin",
  technician: "technician",
  vendor:     "vendor",
  supervisor: "supervisor",
  superuser:  "superuser",
};

// ─── Users API ────────────────────────────────────────────────────────────────
const users = {
  /** Find a user by username + password (plain-text; replace with bcrypt in production) */
  async findByCredentials(username, password) {
    const rows = await query(
      `SELECT u.id, u.username, u.name, u.phone, r.name AS role
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.username = ? AND u.password_hash = ?
       LIMIT 1`,
      [username, password]
    );
    return rows[0] || null;
  },

  /** Get all users (no password) */
  async findAll() {
    return query(
      `SELECT u.id, u.username, u.name, u.phone, r.name AS role
       FROM users u
       JOIN roles r ON r.id = u.role_id
       ORDER BY u.name`
    );
  },

  /** Get only technicians and vendors (for ticket assignment) */
  async findTechnicians() {
    return query(
      `SELECT u.id, u.username, u.name, u.phone, r.name AS role
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE r.name IN ('technician', 'vendor')
       ORDER BY u.name`
    );
  },

  /** Get user by ID */
  async findById(id) {
    const rows = await query(
      `SELECT u.id, u.username, u.name, u.phone, r.name AS role
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?
       LIMIT 1`,
      [id]
    );
    return rows[0] || null;
  },

  /**
   * Create a new user.
   * @param {{ username, password, role, name, phone? }} data
   */
  async create({ username, password, role, name, phone = null }) {
    const roleRows = await query("SELECT id FROM roles WHERE name = ? LIMIT 1", [role]);
    if (!roleRows.length) throw new Error(`Unknown role: ${role}`);
    const roleId = roleRows[0].id;

    const id = Date.now().toString();
    await query(
      `INSERT INTO users (id, username, password_hash, role_id, name, phone)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, username, password, roleId, name, phone || null]
    );
    return { id, username, name, role, phone };
  },

  /**
   * Update a user.
   * @param {string} id
   * @param {{ username?, password?, role?, name?, phone? }} data
   */
  async update(id, data) {
    const sets   = [];
    const params = [];

    if (data.username !== undefined) { sets.push("username = ?");      params.push(data.username); }
    if (data.password !== undefined && data.password) {
      sets.push("password_hash = ?"); params.push(data.password);
    }
    if (data.name  !== undefined) { sets.push("name = ?");  params.push(data.name); }
    if (data.phone !== undefined) { sets.push("phone = ?"); params.push(data.phone || null); }

    if (data.role !== undefined) {
      const roleRows = await query("SELECT id FROM roles WHERE name = ? LIMIT 1", [data.role]);
      if (!roleRows.length) throw new Error(`Unknown role: ${data.role}`);
      sets.push("role_id = ?");
      params.push(roleRows[0].id);
    }

    if (!sets.length) return users.findById(id);

    params.push(id);
    await query(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`, params);
    return users.findById(id);
  },

  /** Delete user by ID */
  async delete(id) {
    const result = await query("DELETE FROM users WHERE id = ?", [id]);
    return (result?.affectedRows ?? result?.rowCount ?? 0) > 0;
  },
};

// ─── Tickets API ──────────────────────────────────────────────────────────────
const tickets = {
  /**
   * Get tickets with optional role-based filtering.
   * Technicians / vendors only see open (unassigned) or their own tickets.
   */
  async findAll({ userId, role } = {}) {
    const isRestricted = role === "technician" || role === "vendor";

    const base = `
      SELECT
        t.*,
        ${SQL_GROUP_CONCAT} AS assigned_technician_ids
      FROM tickets t
      LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
    `;

    if (isRestricted && userId) {
      // Use EXISTS subqueries — works identically in MySQL and PostgreSQL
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
        [String(userId)]
      );
      return rows.map(normaliseTicket);
    }

    const rows = await query(`${base} GROUP BY t.id ORDER BY t.created_at DESC`);
    return rows.map(normaliseTicket);
  },

  /** Get single ticket by ID */
  async findById(id) {
    const rows = await query(
      `SELECT t.*, ${SQL_GROUP_CONCAT} AS assigned_technician_ids
       FROM tickets t
       LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
       WHERE t.id = ?
       GROUP BY t.id
       LIMIT 1`,
      [id]
    );
    return rows.length ? normaliseTicket(rows[0]) : null;
  },

  /**
   * Create a ticket and its technician assignments in a single transaction.
   * @param {object} data – ticket fields (camelCase from request body)
   */
  async create(data) {
    const id = Date.now().toString();
    return transaction(async (q) => {
      await q(
        `INSERT INTO tickets (
           id, created_at, type, status,
           customer_name, address, location_url, phone,
           issue, package, notes,
           attachment_url, attachment_name,
           billing_entered
         ) VALUES (?, NOW(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          data.type   || "maintenance",
          data.status || "open",
          data.customerName || "",
          data.address      || "",
          data.locationUrl  || null,
          data.phone        || "",
          data.issue        || null,
          data.package      || null,
          data.notes        || null,
          data.attachmentUrl  || null,
          data.attachmentName || null,
          data.billingEntered ? 1 : 0,
        ]
      );

      // Populate junction table (skip duplicates)
      const assignedIds = buildAssignedIds(data);
      for (const uid of assignedIds) {
        await q(
          SQL_INSERT_OR_IGNORE(
            "ticket_technicians",
            "ticket_id, user_id",
            "?, ?"
          ),
          [id, uid]
        );
      }

      return tickets.findById(id);
    });
  },

  /**
   * Update ticket fields and re-sync technician assignments.
   * @param {string} id
   * @param {object} data – partial update (camelCase)
   */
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
        package:              "package",
        notes:                "notes",
        attachmentUrl:        "attachment_url",
        attachmentName:       "attachment_name",
        report:               "report",
        technicianNotes:      "technician_notes",
        reportAttachmentUrl:  "report_attachment_url",
        reportAttachmentName: "report_attachment_name",
        billingEntered:       "billing_entered",
        completedAt:          "completed_at",
      };

      for (const [jsKey, sqlCol] of Object.entries(fieldMap)) {
        if (data[jsKey] !== undefined) {
          sets.push(`${sqlCol} = ?`);
          if (jsKey === "billingEntered") {
            params.push(data[jsKey] ? 1 : 0);
          } else if (jsKey === "completedAt") {
            params.push(data[jsKey] ? new Date(data[jsKey]) : null);
          } else {
            params.push(data[jsKey] ?? null);
          }
        }
      }

      // Auto-set completedAt when status → completed
      if (data.status === "completed" && data.completedAt === undefined) {
        sets.push("completed_at = NOW()");
      }

      if (sets.length) {
        params.push(id);
        await q(`UPDATE tickets SET ${sets.join(", ")} WHERE id = ?`, params);
      }

      // Re-sync junction table if assignedTechnicianIds was provided
      if (data.assignedTechnicianIds !== undefined || data.technicianId !== undefined) {
        await q("DELETE FROM ticket_technicians WHERE ticket_id = ?", [id]);
        const assignedIds = buildAssignedIds(data);
        for (const uid of assignedIds) {
          await q(
            SQL_INSERT_OR_IGNORE(
              "ticket_technicians",
              "ticket_id, user_id",
              "?, ?"
            ),
            [id, uid]
          );
        }
      }

      return tickets.findById(id);
    });
  },

  /** Delete a ticket (cascade removes ticket_technicians) */
  async delete(id) {
    const result = await query("DELETE FROM tickets WHERE id = ?", [id]);
    return (result?.affectedRows ?? result?.rowCount ?? 0) > 0;
  },
};

// ─── Settings API ─────────────────────────────────────────────────────────────
const settings = {
  async get() {
    const rows = await query("SELECT * FROM settings WHERE id = 1 LIMIT 1");
    if (!rows.length) return getDefaultSettings();
    return fromSqlSettings(rows[0]);
  },

  async save(data) {
    const current = await settings.get();
    const merged  = { ...current, ...data };

    const values = [
      merged.whatsappGroup        || null,
      merged.templateInstallation || "",
      merged.templateMaintenance  || "",
      merged.templateDismantle    || "",
      merged.templateClosed       || "",
      merged.mediaRetentionDays   || 60,
    ];

    if (DRIVER === "pg") {
      await query(
        `INSERT INTO settings (
           id, whatsapp_group,
           template_installation, template_maintenance, template_dismantle, template_closed,
           media_retention_days
         ) VALUES (1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           whatsapp_group        = EXCLUDED.whatsapp_group,
           template_installation = EXCLUDED.template_installation,
           template_maintenance  = EXCLUDED.template_maintenance,
           template_dismantle    = EXCLUDED.template_dismantle,
           template_closed       = EXCLUDED.template_closed,
           media_retention_days  = EXCLUDED.media_retention_days`,
        values
      );
    } else {
      await query(
        `INSERT INTO settings (
           id, whatsapp_group,
           template_installation, template_maintenance, template_dismantle, template_closed,
           media_retention_days
         ) VALUES (1, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           whatsapp_group        = VALUES(whatsapp_group),
           template_installation = VALUES(template_installation),
           template_maintenance  = VALUES(template_maintenance),
           template_dismantle    = VALUES(template_dismantle),
           template_closed       = VALUES(template_closed),
           media_retention_days  = VALUES(media_retention_days)`,
        values
      );
    }

    return settings.get();
  },
};

// ─── Logs API ─────────────────────────────────────────────────────────────────
const logs = {
  /** Return the last N log entries (default 500) */
  async findAll(limit = 500) {
    // PostgreSQL: "user" is a reserved keyword — must be double-quoted as an alias
    // MySQL: backticks not needed for simple identifiers, plain alias works fine
    const actorAlias = DRIVER === "pg" ? 'actor AS "user"' : "actor AS user";
    return query(
      `SELECT id, timestamp, action, ${actorAlias}, details FROM logs ORDER BY timestamp DESC LIMIT ?`,
      [limit]
    );
  },

  /**
   * Append a log entry and trim the table to 500 rows.
   * @param {string} action
   * @param {string} actor   – user name or "System"
   * @param {string} details
   */
  async add(action, actor, details) {
    const id = Date.now().toString();
    await query(
      "INSERT INTO logs (id, action, actor, details) VALUES (?, ?, ?, ?)",
      [id, action, actor || "System", details || ""]
    );

    // Trim: keep only the 500 newest rows
    // Works in both MySQL and PostgreSQL
    await query(
      `DELETE FROM logs WHERE id NOT IN (
         SELECT id FROM (
           SELECT id FROM logs ORDER BY timestamp DESC LIMIT 500
         ) AS sub
       )`
    );
  },
};

// ─── Internal helpers ─────────────────────────────────────────────────────────

/** Convert a SQL ticket row back to the camelCase shape expected by the frontend */
function normaliseTicket(row) {
  const ids = row.assigned_technician_ids
    ? String(row.assigned_technician_ids).split(",").filter(Boolean)
    : [];

  return {
    id:                    String(row.id),
    createdAt:             row.created_at instanceof Date
                             ? row.created_at.toISOString()
                             : String(row.created_at || ""),
    completedAt:           row.completed_at instanceof Date
                             ? row.completed_at.toISOString()
                             : (row.completed_at ? String(row.completed_at) : undefined),
    type:                  row.type,
    status:                row.status,
    customerName:          row.customer_name,
    address:               row.address,
    locationUrl:           row.location_url    || undefined,
    phone:                 row.phone           || "",
    issue:                 row.issue           || undefined,
    package:               row.package         || undefined,
    notes:                 row.notes           || undefined,
    attachmentUrl:         row.attachment_url  || undefined,
    attachmentName:        row.attachment_name || undefined,
    report:                row.report          || undefined,
    technicianNotes:       row.technician_notes       || undefined,
    reportAttachmentUrl:   row.report_attachment_url  || undefined,
    reportAttachmentName:  row.report_attachment_name || undefined,
    billingEntered:        Boolean(row.billing_entered),
    assignedTechnicianIds: ids,
  };
}

/** Build a de-duplicated Set of user IDs from both technicianId and assignedTechnicianIds */
function buildAssignedIds(data) {
  const set = new Set();
  if (data.technicianId) set.add(String(data.technicianId));
  if (Array.isArray(data.assignedTechnicianIds)) {
    for (const id of data.assignedTechnicianIds) set.add(String(id));
  }
  return set;
}

/** Convert SQL settings row → camelCase object */
function fromSqlSettings(row) {
  return {
    whatsappGroup:        row.whatsapp_group        || "",
    templateInstallation: row.template_installation || "",
    templateMaintenance:  row.template_maintenance  || "",
    templateDismantle:    row.template_dismantle     || "",
    templateClosed:       row.template_closed        || "",
    mediaRetentionDays:   row.media_retention_days  || 60,
  };
}

function getDefaultSettings() {
  return {
    whatsappGroup:        "",
    templateInstallation: "Tiket Pemasangan Baru!\nID: {id}\nPelanggan: {customerName}\nAlamat: {address}\nPaket: {detail}\nTeknisi: {technician}{location}{link}",
    templateMaintenance:  "Tiket Maintenance Baru!\nID: {id}\nPelanggan: {customerName}\nAlamat: {address}\nKendala: {detail}\nTeknisi: {technician}{location}{link}",
    templateDismantle:    "Tiket Dismantle Baru!\nID: {id}\nPelanggan: {customerName}\nAlamat: {address}\nAlasan: {detail}\nTeknisi: {technician}{location}{link}",
    templateClosed:       "Tiket {id} Selesai!\nPelanggan: {customerName}\nStatus: Selesai\nTeknisi: {technician}\nLaporan: {report}{location}{link}",
    mediaRetentionDays:   60,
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
  if (DRIVER === "sqlite") {
    if (_sqlite) {
      try { _sqlite.close(); } catch { /* already closed */ }
      _sqlite = null;
    }
    return;
  }
  if (!_pool) return;
  await _pool.end();
  _pool = null;
}

// ─── Public API ───────────────────────────────────────────────────────────────
const db = {
  // Core
  query,
  transaction,
  ping,
  close,

  // Domain helpers
  users,
  tickets,
  settings,
  logs,

  // Metadata
  driver: DRIVER,
  ROLES,
};

export default db;