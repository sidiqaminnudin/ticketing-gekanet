# System Architecture
# ISP Management System — Omnichannel Dashboard

**Version:** 1.0.0  
**Date:** July 2026  

---

## 1. High-Level Overview

The system is a monorepo containing both the React SPA frontend and the Node.js API backend, served from a single Express process in development. In production, the frontend is compiled to static assets and served by the same Express server (or a reverse proxy).

```
┌─────────────────────────────────────────────────────────────┐
│                      Client Browser                         │
│                   React SPA (Vite build)                    │
└────────────────────────┬────────────────────────────────────┘
                         │ HTTP/JSON (Axios)
                         │ Authorization: Bearer <JWT>
                         ▼
┌─────────────────────────────────────────────────────────────┐
│                 Node.js / Express Server                    │
│                      (server.ts)                            │
│                                                             │
│   ┌─────────────┐   ┌──────────────────────────────────┐   │
│   │  Static SPA │   │         REST API v1               │   │
│   │  /dist/*    │   │     /api/v1/*                     │   │
│   └─────────────┘   │                                   │   │
│                      │  /auth     /tickets              │   │
│                      │  /users    /logs                  │   │
│                      │  /settings                        │   │
│                      └──────────────┬───────────────────┘   │
│                                     │                        │
│   ┌─────────────────────────────────▼───────────────────┐   │
│   │             database.js (node:sqlite)               │   │
│   │          SQLite Embedded Connection (WAL)           │   │
│   └─────────────────────────────────┬───────────────────┘   │
└─────────────────────────────────────┼─────────────────────-─┘
                                      │ Local File I/O
                                      ▼
┌─────────────────────────────────────────────────────────────┐
│                   SQLite Database File                      │
│                   (./data/ticketing.db)                     │
│    roles │ users │ tickets │ ticket_technicians             │
│    ticket_attachments │ settings │ logs                     │
└─────────────────────────────────────────────────────────────┘
```

---

## 2. Component Breakdown

### 2.1 Frontend (React SPA)

| Component | Technology | Notes |
|---|---|---|
| Framework | React 19 | Concurrent mode, hooks-based |
| Build tool | Vite 6 | Hot module replacement in dev |
| Styling | Tailwind CSS v4 | Utility-first, Inter font |
| HTTP client | Axios | With request/response interceptors |
| Icons | lucide-react | Tree-shaken SVG icons |
| Animations | motion (Framer Motion v12) | Status transition animations |
| Maps | react-leaflet + Leaflet | Customer location display |
| Date formatting | date-fns | Locale-aware timestamps |
| Type safety | TypeScript 5.8 strict | Full strict mode enabled |

**Dev server proxy:** In development, Vite proxies `/api/*` and `/uploads/*` to `localhost:3001` (the Express server), eliminating CORS issues without any browser config.

### 2.2 Backend (Node.js API)

| Component | Technology | Notes |
|---|---|---|
| Runtime | Node.js (ESM) | `"type": "module"` in package.json |
| Framework | Express 4 | Lightweight, well-supported |
| Dev runner | tsx | TypeScript execution without compile step |
| Auth | jsonwebtoken (JWT HS256) | Stateless, no session store |
| Passwords | bcrypt | (Production — migration used plain text) |
| File uploads | multer v2 | Disk storage, 10 MB limit |
| DB driver | `node:sqlite` (Node.js 22+ built-in) | Embedded SQLite, WAL mode |
| WhatsApp | whatsapp-web.js | Browser-based WA Web automation |
| AI | @google/genai | Google Gemini integration (planned) |

**Entry point:** `server.ts` — registers Express middleware, mounts `api/v1/index.ts`, serves static files, and initializes the WhatsApp client.

### 2.3 Database

SQLite (via Node.js built-in `node:sqlite`) with the following design principles:
- `INTEGER PRIMARY KEY AUTOINCREMENT` on `roles`, `users`, `tickets`, `ticket_attachments`, and `logs`
- `external_id` virtual generated column mirroring `tickets.id` for clean sequential ticket numbers
- `TEXT` ISO/UTC timestamps using `CURRENT_TIMESTAMP`
- `CHECK` constraints for `tickets.type` and `tickets.status`
- `AFTER UPDATE` triggers keep `updated_at` accurate automatically
- `PRAGMA foreign_keys = ON` and `PRAGMA journal_mode = WAL` enabled on startup
- Foreign key constraints with `ON DELETE CASCADE` on `ticket_technicians` and `ticket_attachments`
- Indexes on frequently-filtered columns (`status`, `type`, `created_at`, `role_id`)

---

## 3. API Structure

**Base URL:** `/api/v1`

| Router | Mount Path | Auth Required |
|---|---|---|
| Health | `GET /api/v1/health` | No |
| Auth | `/api/v1/auth` | No (login), Yes (me) |
| Tickets | `/api/v1/tickets` | Yes (all routes) |
| Users | `/api/v1/users` | Yes (admin/superuser) |
| Logs | `/api/v1/logs` | Yes (supervisor+) |
| Settings | `/api/v1/settings` | Yes (admin+) |

**Standard response envelope:**
```json
{
  "status": "ok" | "error",
  "data": { ... } | [ ... ],
  "message": "Human-readable string (on error)"
}
```

---

## 4. Authentication & Authorization Flow

### 4.1 Login Flow

```
Client                        Express /api/v1/auth/login
  │                                      │
  │── POST { username, password } ──────►│
  │                                      │── SELECT user + role FROM db
  │                                      │── bcrypt.compare(password, hash)
  │                                      │── jwt.sign({ userId, username, role, name })
  │◄─ 200 { token, user } ─────────────-│
  │                                      │
  │ (stores token in localStorage)       │
```

### 4.2 Authenticated Request Flow

```
Client                    requireAuth           requireRole/Min        Route Handler
  │                           │                      │                     │
  │── GET /api/v1/tickets ───►│                      │                     │
  │  Authorization: Bearer T  │                      │                     │
  │                           │── jwt.verify(T) ──►  │                     │
  │                           │   decode payload      │                     │
  │                           │   attach req.user     │                     │
  │                           │──────────────────────►│                     │
  │                           │                       │ check role in       │
  │                           │                       │ allowedRoles[]      │
  │                           │                       │ or ROLE_LEVELS map  │
  │                           │                       │────────────────────►│
  │                           │                       │                     │ query db
  │◄──────────────────────────────────────────────────────────────── 200 ───│
```

### 4.3 JWT Payload Structure

```typescript
interface JwtPayload {
  userId:   string;   // user.id as string
  username: string;   // user.username
  role:     string;   // one of: vendor | technician | supervisor | admin | superuser
  name:     string;   // user.name (display name)
  iat?:     number;   // issued at (set by jsonwebtoken)
  exp?:     number;   // expiry (set by jsonwebtoken)
}
```

**Token placement:** `Authorization: Bearer <token>` header (not cookies).  
**Expiry:** Configurable via `JWT_EXPIRES` env var, default `8h`.  
**Secret:** `JWT_SECRET` env var, minimum 32 chars, 64 recommended.

### 4.4 RBAC Middleware

Two middleware functions are available:

**`requireRole(allowedRoles: string[])`** — Explicit whitelist:
```typescript
// Only admin and superuser can delete users
router.delete("/:id", requireAuth, requireRole(["admin", "superuser"]), handler);
```

**`requireMinRole(minRole: string)`** — Hierarchy-based:
```typescript
// Technician level and above (technician, supervisor, admin, superuser)
router.get("/", requireAuth, requireMinRole("technician"), handler);
```

**Role hierarchy (ascending privilege):**
```
vendor(1) < technician(2) < supervisor(3) < admin(4) < superuser(5)
```

---

## 5. File Upload Architecture

```
POST /api/v1/tickets (multipart/form-data)
         │
         ▼
   multer middleware
   (disk storage)
         │
         ▼
  /uploads/tickets/
  ├── <timestamp>-<originalname>   (ticket attachment)
  └── reports/
      └── <timestamp>-<originalname>  (completion report)
         │
         ▼
  URL stored in tickets.attachment_url
  Served statically at /uploads/* by Express
```

Media retention: configurable `media_retention_days` in `settings` table (default 60 days). A scheduled cleanup job deletes files older than the threshold.

---

## 6. WhatsApp Integration Architecture

```
Express server.ts
       │
       │ initializes on startup
       ▼
whatsapp-web.js Client
       │
       ├── "qr" event ──► broadcasts QR via SSE/API
       ├── "ready" event ──► marks WA as connected
       └── "disconnected" ──► auto-reinit after 10s
       │
       ▼
  waClient.sendMessage(chatId, text)
       │
       ├── ticket create ──► send to technician phones + group
       └── ticket close  ──► send to technician phones + group
```

---

## 7. Mermaid.js System Flow Diagram

```mermaid
sequenceDiagram
    participant B as Browser (React SPA)
    participant E as Express Server
    participant M as requireAuth Middleware
    participant R as RBAC Middleware
    participant D as SQLite

    B->>E: POST /api/v1/auth/login {username, password}
    E->>D: SELECT users JOIN roles WHERE username=?
    D-->>E: user row
    E->>E: bcrypt.compare(password, hash)
    E->>E: jwt.sign({userId, role, name})
    E-->>B: 200 {token, user}

    Note over B: Stores token in localStorage

    B->>E: GET /api/v1/tickets\nAuthorization: Bearer <token>
    E->>M: requireAuth
    M->>M: jwt.verify(token)
    M->>R: attach req.user, call next()
    R->>R: check role in allowedRoles
    R->>D: SELECT tickets (filtered by role)
    D-->>R: rows
    R-->>B: 200 {status:"ok", data:[...]}
```

```mermaid
graph TD
    subgraph "Frontend (Vite / React)"
        A[App.tsx] --> B[Auth Context]
        A --> C[Protected Route]
        C --> D[Dashboard / Tickets]
        C --> E[Users]
        C --> F[Settings]
        C --> G[Logs]
    end

    subgraph "Backend (Express)"
        H[server.ts] --> I[/api/v1/auth]
        H --> J[/api/v1/tickets]
        H --> K[/api/v1/users]
        H --> L[/api/v1/logs]
        H --> M2[/api/v1/settings]
        H --> N[Static /uploads]
    end

    subgraph "Data Layer"
        O[(SQLite)]
        P[/uploads/ files]
    end

    D -- "Axios + JWT" --> J
    E -- "Axios + JWT" --> K
    F -- "Axios + JWT" --> M2
    G -- "Axios + JWT" --> L
    J --> O
    K --> O
    L --> O
    M2 --> O
    J --> P
```

---

## 8. Environment Variables Reference

| Variable | Required | Default | Description |
|---|---|---|---|
| `DB_FILE` | No | `./data/ticketing.db` | Path to SQLite database file |
| `JWT_SECRET` | Yes | (insecure default) | JWT signing secret (min 32 chars) |
| `JWT_EXPIRES` | No | `8h` | JWT token lifetime |
| `PORT` | No | `3000` | Express listen port |
| `APP_URL` | No | `http://localhost:3000` | Public app URL for ticket links |
| `NODE_ENV` | No | `development` | `development` or `production` |

---

## 9. Deployment Architecture (Target)

```
Internet
    │
    ▼
[Nginx / Reverse Proxy]
    │
    ├── /* ──────────► /dist (static React SPA)
    └── /api/*  ─────► Node.js :3000 (Express)
    └── /uploads/* ──► /var/app/uploads (file storage)
         │
         ▼
    SQLite (./data/ticketing.db)
```

- **Single VPS / Server:** Node.js + embedded SQLite file (WAL mode) behind Nginx with SSL via Let's Encrypt, plus periodic file backups of `data/ticketing.db`.