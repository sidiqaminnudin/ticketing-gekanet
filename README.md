# WA Ticketing - Gekanet

Sistem ticketing ISP berbasis web menggunakan **Express.js**, **React**, **SQLite (`node:sqlite`)**, dan **whatsapp-web.js**.

## Fitur

- Manajemen tiket pemasangan, maintenance, dan dismantle dengan RBAC (Admin, Teknisi, Vendor, Supervisor, Superuser)
- Notifikasi WhatsApp otomatis ke grup saat tiket dibuat atau diselesaikan
- Monitoring status koneksi WhatsApp real-time & login via QR Code langsung dari UI
- Lampiran foto bukti tiket & laporan penyelesaian teknisi
- Audit log aktivitas sistem

## Stack Teknologi

- **Frontend**: React 19 + TypeScript + Tailwind CSS v4 (Vite)
- **Backend**: Express.js + TypeScript (Node.js 22+)
- **Database**: SQLite (built-in `node:sqlite`, WAL mode, tanpa server DB eksternal)
- **Auth**: JWT (`jsonwebtoken`)
- **WhatsApp**: `whatsapp-web.js` (LocalAuth)

## Cara Menjalankan

### 1. Install Dependencies

```bash
npm install
```

### 2. Konfigurasi Environment (Opsional)

Salin `.env.example` menjadi `.env` jika ingin mengubah port, `JWT_SECRET`, atau lokasi file SQLite (`DB_FILE`).

### 3. Jalankan Aplikasi (Development)

```bash
npm run dev
```

Aplikasi (backend API + frontend Vite) berjalan di `http://localhost:3000`.
Database SQLite akan otomatis dibuat di `./data/ticketing.db` lengkap dengan tabel, role, pengaturan default, dan akun awal.

### Akun Default (Seed Awal)

| Role | Username | Password |
|------|----------|----------|
| Superuser | `superuser` / `superadmin` | `password` |
| Admin | `admin` | `password` |
| Supervisor | `pengawas` | `password` |
| Technician | `tech1` / `tech2` | `password` |
| Vendor | `vendor1` | `password` |

### 4. Build Production

```bash
npm run build
```

## API Endpoints

### REST API v1 (JWT)

| Resource | Base Path |
|----------|-----------|
| Health | `GET /api/v1/health` |
| Auth | `/api/v1/auth` (`POST /login`, `GET /me`, `POST /refresh`) |
| Tickets | `/api/v1/tickets` (`GET`, `POST`, `GET /:id`, `PATCH /:id`, `PUT /:id`, `DELETE /:id`, `POST /:id/resolve-location`, `POST /:id/resend-notification`) |
| Users | `/api/v1/users` (`GET`, `GET /technicians`, `GET /:id`, `POST`, `PATCH /:id`, `DELETE /:id`) |
| Settings | `/api/v1/settings` (`GET`, `GET /:key`, `PATCH /:key`, `POST`, `DELETE /:key`) |
| Logs | `/api/v1/logs` (`GET`, `GET /export`) |

### WhatsApp & Utilities

| Method | Endpoint | Deskripsi |
|--------|----------|-----------|
| GET | `/api/whatsapp/status` | Status koneksi WA saat ini |
| GET | `/api/whatsapp/qr` | QR Code (jika status `QR_READY`) |
| GET | `/api/whatsapp/groups` | Daftar grup WhatsApp |
| POST | `/api/whatsapp/logout` | Logout dari WhatsApp |
| POST | `/api/whatsapp/restart` | Restart koneksi WA |
| POST | `/api/upload` | Upload lampiran (maks 10 MB) |
| GET | `/api/resolve-url` | Resolve URL Google Maps pendek |

## Struktur Proyek

```
ticketing-gekanet/
├── server.ts            # Backend Express + Vite middleware + WhatsApp service
├── database.js          # Layer koneksi & schema SQLite (node:sqlite)
├── schema.sql           # Referensi DDL skema SQLite
├── api/v1/              # REST API v1 (JWT + RBAC)
│   ├── index.ts
│   ├── middleware/auth.ts
│   └── routes/          # auth, tickets, users, settings, logs
├── services/
│   └── wa-notify.ts     # Helper pengiriman notifikasi WhatsApp
├── src/                 # Frontend React (Vite)
├── docs/                # Dokumentasi arsitektur, schema, PRD, rules
├── .env.example         # Template environment variable
└── package.json
```

## Catatan

- Membutuhkan **Node.js 22.5+** (untuk modul bawaan `node:sqlite`).
- Database SQLite disimpan di `data/ticketing.db` (di-ignore oleh git).
- Sesi WhatsApp disimpan di folder `.wwebjs_auth/` (LocalAuth).
