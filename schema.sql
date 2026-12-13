-- =============================================================================
-- ISP Ticketing System - SQLite Database Schema
-- Compatible with: SQLite 3.35+ (Node.js built-in node:sqlite)
-- =============================================================================

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- =============================================================================
-- 1. ROLES TABLE (RBAC)
-- =============================================================================
CREATE TABLE IF NOT EXISTS roles (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL UNIQUE,
    description TEXT    NOT NULL DEFAULT '',
    created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO roles (id, name, description) VALUES
    (1, 'admin',      'Admin / CS – manages tickets and users'),
    (2, 'technician', 'Field technician – handles assigned tickets'),
    (3, 'vendor',     'Vendor / external contractor – handles assigned tickets'),
    (4, 'supervisor', 'Supervisor / NOC – monitors all activity'),
    (5, 'superuser',  'Super-user – full system access');

-- =============================================================================
-- 2. USERS TABLE
-- =============================================================================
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

-- =============================================================================
-- 3. TICKETS TABLE
-- =============================================================================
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
    created_by             TEXT    NOT NULL DEFAULT 'system'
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

-- =============================================================================
-- 4. TICKET_TECHNICIANS (Junction table: tickets <-> users)
-- =============================================================================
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

-- =============================================================================
-- 5. TICKET_ATTACHMENTS
-- =============================================================================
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

-- =============================================================================
-- 6. SETTINGS TABLE (Key-value store)
-- =============================================================================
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

INSERT OR IGNORE INTO settings (key, value, description) VALUES
    ('whatsapp_group',        '',
     'WhatsApp group ID or number for notifications'),
    ('template_installation', '*TIKET PEMASANGAN #{id}*' || char(10) || '────────────────────' || char(10) || char(10) || '*Detail Pelanggan:*' || char(10) || '• *Nama:* {customerName}' || char(10) || '• *Kontak:* {phone}' || char(10) || '• *Alamat:* {address}' || char(10) || '{location}' || char(10) || char(10) || '*Paket Layanan:*' || char(10) || '{detail}' || char(10) || '{technician}' || char(10) || '{notes}' || char(10) || char(10) || '*Tautan Tiket:*' || char(10) || '{link}',
     'WA message template for installation tickets'),
    ('template_maintenance',  '*TIKET MAINTENANCE #{id}*' || char(10) || '────────────────────' || char(10) || char(10) || '*Detail Pelanggan:*' || char(10) || '• *Nama:* {customerName}' || char(10) || '• *Kontak:* {phone}' || char(10) || '• *Alamat:* {address}' || char(10) || '{location}' || char(10) || char(10) || '*Deskripsi Kendala:*' || char(10) || '{detail}' || char(10) || '{technician}' || char(10) || '{notes}' || char(10) || char(10) || '*Tautan Tiket:*' || char(10) || '{link}',
     'WA message template for maintenance tickets'),
    ('template_dismantle',    '*TIKET DISMANTLE #{id}*' || char(10) || '────────────────────' || char(10) || char(10) || '*Detail Pelanggan:*' || char(10) || '• *Nama:* {customerName}' || char(10) || '• *Kontak:* {phone}' || char(10) || '• *Alamat:* {address}' || char(10) || '{location}' || char(10) || char(10) || '*Alasan Dismantle:*' || char(10) || '{detail}' || char(10) || '{technician}' || char(10) || '{notes}' || char(10) || char(10) || '*Tautan Tiket:*' || char(10) || '{link}',
     'WA message template for dismantle tickets'),
    ('template_closed',       '*TIKET SELESAI #{id}*' || char(10) || '────────────────────' || char(10) || char(10) || '*Detail Pelanggan:*' || char(10) || '• *Nama:* {customerName}' || char(10) || '• *Alamat:* {address}' || char(10) || char(10) || '*Laporan Penyelesaian:*' || char(10) || '• *Jenis:* {type}' || char(10) || '• *Teknisi:* {technician}' || char(10) || '• *Tindakan:* {report}' || char(10) || '{notes}' || char(10) || char(10) || '*Tautan Tiket:*' || char(10) || '{link}',
     'WA message template for closed tickets'),
    ('media_retention_days',  '60',
     'Number of days to retain uploaded media files');

-- =============================================================================
-- 7. LOGS TABLE (Audit trail)
-- =============================================================================
CREATE TABLE IF NOT EXISTS logs (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    action    TEXT    NOT NULL,
    actor     TEXT    NOT NULL DEFAULT 'System',
    details   TEXT    NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_logs_action    ON logs (action);

-- =============================================================================
-- 8. SHORT_LINKS TABLE (Built-in URL shortener for long Maps/attachment URLs)
-- =============================================================================
CREATE TABLE IF NOT EXISTS short_links (
    code       TEXT PRIMARY KEY,
    target_url TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_short_links_target ON short_links (target_url);
