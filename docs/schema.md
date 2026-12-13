# Database Schema Documentation
# ISP Management System — SQLite

**Version:** 2.0.0  
**Database:** SQLite 3.35+ (Node.js built-in `node:sqlite`)  
**Schema file:** `schema.sql` (auto-initialized by `database.js`)  

---

## 1. Overview

The database uses **7 tables** stored in a single SQLite file (`./data/ticketing.db` by default, WAL mode with `PRAGMA foreign_keys = ON`). All timestamps are stored as `TEXT` (UTC `CURRENT_TIMESTAMP` / ISO-8601).

**Tables:**
1. `roles` — RBAC role definitions (seeded with 5 fixed roles)
2. `users` — System users with role FK
3. `tickets` — Core service ticket records
4. `ticket_technicians` — Many-to-many: tickets ↔ assigned users
5. `ticket_attachments` — Additional ticket file attachments
6. `settings` — Key-value application configuration
7. `logs` — Append-only audit trail (trimmed to last 500 rows)

---

## 2. Data Dictionary

### 2.1 Table: `roles`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | `INTEGER` | PK, AUTOINCREMENT | Auto-increment integer |
| `name` | `TEXT` | UNIQUE, NOT NULL | Role slug (`admin`, `technician`, `vendor`, `supervisor`, `superuser`) |
| `description` | `TEXT` | NOT NULL, DEFAULT `''` | Human-readable description |
| `created_at` | `TEXT` | NOT NULL, DEFAULT `CURRENT_TIMESTAMP` | Row creation timestamp |

### 2.2 Table: `users`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | `INTEGER` | PK, AUTOINCREMENT | Auto-increment integer |
| `username` | `TEXT` | UNIQUE, NOT NULL | Login username |
| `password_hash` | `TEXT` | NOT NULL | Password (use bcrypt hash in production) |
| `role_id` | `INTEGER` | NOT NULL, FK → `roles.id` | User's RBAC role |
| `name` | `TEXT` | NOT NULL | Display name |
| `phone` | `TEXT` | NULL | WhatsApp-compatible phone number |
| `is_active` | `INTEGER` | NOT NULL, DEFAULT `1` | Active flag (`1` = active, `0` = inactive) |
| `created_at` | `TEXT` | NOT NULL, DEFAULT `CURRENT_TIMESTAMP` | Creation timestamp |
| `updated_at` | `TEXT` | NOT NULL, DEFAULT `CURRENT_TIMESTAMP` | Last update (auto-managed by trigger) |

### 2.3 Table: `tickets`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | `INTEGER` | PK, AUTOINCREMENT | Auto-increment integer |
| `external_id` | `INTEGER` | GENERATED ALWAYS AS (`id`) VIRTUAL | Human-readable sequential ticket number |
| `created_at` | `TEXT` | NOT NULL, DEFAULT `CURRENT_TIMESTAMP` | Ticket creation time |
| `updated_at` | `TEXT` | NOT NULL, DEFAULT `CURRENT_TIMESTAMP` | Last modification (auto-trigger) |
| `completed_at` | `TEXT` | NULL | Timestamp when ticket was closed |
| `type` | `TEXT` | NOT NULL, CHECK | `installation` \| `maintenance` \| `dismantle` |
| `status` | `TEXT` | NOT NULL, DEFAULT `'open'`, CHECK | `open` \| `in-progress` \| `completed` \| `cancelled` |
| `customer_name` | `TEXT` | NOT NULL, DEFAULT `''` | Customer's full name |
| `address` | `TEXT` | NOT NULL, DEFAULT `''` | Installation/service address |
| `location_url` | `TEXT` | NULL | Google Maps location URL |
| `phone` | `TEXT` | NOT NULL, DEFAULT `''` | Customer contact number |
| `issue` | `TEXT` | NULL | Problem description (`maintenance` / `dismantle`) |
| `package_name` | `TEXT` | NULL | Internet package name (`installation`) |
| `notes` | `TEXT` | NULL | Internal notes by admin |
| `attachment_url` | `TEXT` | NULL | Uploaded ticket evidence file URL |
| `attachment_name` | `TEXT` | NULL | Original filename of ticket attachment |
| `report` | `TEXT` | NULL | Technician's closing report |
| `technician_notes` | `TEXT` | NULL | Technician's internal notes |
| `report_attachment_url` | `TEXT` | NULL | Uploaded completion report photo URL |
| `report_attachment_name` | `TEXT` | NULL | Original filename of completion photo |
| `billing_entered` | `INTEGER` | NOT NULL, DEFAULT `0` | Billing entered flag (`0` / `1`) |
| `created_by` | `TEXT` | NOT NULL, DEFAULT `'system'` | Username of creator |

### 2.4 Table: `ticket_technicians`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `ticket_id` | `INTEGER` | PK (composite), FK → `tickets.id` ON DELETE CASCADE | Ticket reference |
| `user_id` | `INTEGER` | PK (composite), FK → `users.id` ON DELETE CASCADE | Assigned technician/vendor |
| `assigned_at` | `TEXT` | NOT NULL, DEFAULT `CURRENT_TIMESTAMP` | Assignment timestamp |

### 2.5 Table: `ticket_attachments`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | `INTEGER` | PK, AUTOINCREMENT | Auto-increment integer |
| `ticket_id` | `INTEGER` | NOT NULL, FK → `tickets.id` ON DELETE CASCADE | Ticket reference |
| `url` | `TEXT` | NOT NULL | File path or URL |
| `original_name` | `TEXT` | NOT NULL, DEFAULT `''` | Original file name |
| `mime_type` | `TEXT` | NOT NULL, DEFAULT `''` | MIME type |
| `created_at` | `TEXT` | NOT NULL, DEFAULT `CURRENT_TIMESTAMP` | Upload timestamp |

### 2.6 Table: `settings`

Key-value configuration store.

| Column | Type | Constraints | Description |
|---|---|---|---|
| `key` | `TEXT` | PK | Setting key (`whatsapp_group`, `template_*`, `media_retention_days`) |
| `value` | `TEXT` | NOT NULL, DEFAULT `''` | Setting value |
| `description` | `TEXT` | NULL | Human-readable description |
| `updated_at` | `TEXT` | NOT NULL, DEFAULT `CURRENT_TIMESTAMP` | Last update (auto-trigger) |

### 2.7 Table: `logs`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `id` | `INTEGER` | PK, AUTOINCREMENT | Auto-increment integer |
| `timestamp` | `TEXT` | NOT NULL, DEFAULT `CURRENT_TIMESTAMP` | Event timestamp |
| `action` | `TEXT` | NOT NULL | Event type (e.g. `TICKET_CREATE`, `LOGIN`) |
| `actor` | `TEXT` | NOT NULL, DEFAULT `'System'` | Username or `'System'` |
| `details` | `TEXT` | NOT NULL, DEFAULT `''` | Event description |

---

## 3. ER Diagram

```mermaid
erDiagram
    roles {
        integer id PK
        text name UK
        text description
        text created_at
    }

    users {
        integer id PK
        text username UK
        text password_hash
        integer role_id FK
        text name
        text phone
        integer is_active
        text created_at
        text updated_at
    }

    tickets {
        integer id PK
        integer external_id
        text created_at
        text updated_at
        text completed_at
        text type
        text status
        text customer_name
        text address
        text location_url
        text phone
        text issue
        text package_name
        text notes
        text attachment_url
        text attachment_name
        text report
        text technician_notes
        text report_attachment_url
        text report_attachment_name
        integer billing_entered
        text created_by
    }

    ticket_technicians {
        integer ticket_id FK
        integer user_id FK
        text assigned_at
    }

    ticket_attachments {
        integer id PK
        integer ticket_id FK
        text url
        text original_name
        text mime_type
        text created_at
    }

    settings {
        text key PK
        text value
        text description
        text updated_at
    }

    logs {
        integer id PK
        text timestamp
        text action
        text actor
        text details
    }

    roles ||--o{ users : "role_id"
    users ||--o{ ticket_technicians : "user_id"
    tickets ||--o{ ticket_technicians : "ticket_id"
    tickets ||--o{ ticket_attachments : "ticket_id"
```
