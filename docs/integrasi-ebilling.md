# Rancangan Integrasi Data Pelanggan eBilling → Ticketing Gekanet

Status: backend terimplementasi (port SQLite, 2026-12-31); UI autocomplete
dikerjakan terpisah.
Repo: ticketing-gekanet-server (React/Vite + Express + SQLite `node:sqlite`,
file database dari env `DB_FILE`).

> Catatan port: rancangan awal ditulis untuk PostgreSQL. Di repo ini skema
> dibuat otomatis oleh `initSchema` di `database.js` (tidak ada file migrasi
> yang perlu dijalankan manual; kolom `tickets.customer_id`/`billing_tag`
> ditambahkan ke database lama lewat guard `PRAGMA table_info`). Tipe
> PostgreSQL dipetakan ke SQLite: `BIGSERIAL` → `INTEGER PRIMARY KEY
> AUTOINCREMENT`, `BOOLEAN` → `INTEGER` 0/1 (`is_active`), `TIMESTAMPTZ`/
> `DATE` → `TEXT` ISO-8601 UTC, `ILIKE` → `LOWER(...) LIKE LOWER(?)`,
> placeholder `$n` → `?`, upsert `EXCLUDED.col` → `excluded.col`.

## 1. Latar belakang

- Saat ini input tiket sepenuhnya manual. Data pegawai ada di aplikasi ticketing,
  tetapi data pelanggan hanya berupa nama teks bebas (`tickets.customer_name`),
  ditambah `address` dan `phone` yang juga diketik manual.
- Data pelanggan yang sebenarnya ada di aplikasi billing terpisah:
  eBilling (https://e.ebilling.id/billing/). Akses yang dimiliki hanya admin
  aplikasi, bukan akses server/database, jadi pengambilan data harus lewat
  fitur export atau scraping sesi login.
- Tujuan:
  1. Pengisian tiket tetap manual, tetapi ada **saran (autocomplete)** dari
     data billing: nama, nomor telepon, alamat.
  2. Tiket terhubung ke identitas pelanggan yang stabil, sehingga bisa
     **tracking per pelanggan**: seberapa sering request perbaikan, tiket
     terakhir, masalah berulang.

## 2. Temuan pemeriksaan eBilling (2026-12-31)

- Halaman data pelanggan: Kelola Data → Data Pelanggan
  (`/billing/?page=data-warga`), total ±4.720 pelanggan.
- Ada tombol **Export Excel**. File hasil export adalah tabel HTML yang
  disimpan sebagai `.xls` (±12 MB, 54 kolom) — mudah diparsing, tidak perlu
  scraping tabel per halaman (472 halaman @ 10 baris).
- Kolom kunci terisi ~100%: ID Pelanggan, Nama Pelanggan, Alamat, Tlp,
  Nama Langganan, Status Langganan, Nama Router, Nama Lokasi.
  Titik Koordinat Lokasi terisi 69%. Status: 3.599 On, 1.121 Off.
- `ID Pelanggan` tidak unik sempurna: 4.720 baris, 4.706 ID unik
  (14 duplikat). Kolom `ID` internal eBilling dipakai sebagai kunci unik.
- File export juga memuat kolom sensitif: Password Login APK, Password
  Secret, Foto KTP, No ID Identitas, link invoice/pembayaran.
  **Kolom-kolom ini tidak boleh masuk ke ticketing** (lihat §7).

## 3. Arsitektur yang diusulkan

```
eBilling (admin)                Ticketing
┌──────────────┐   export    ┌─────────────────────────────────┐
│ Data         │ ──────────► │ sync-billing (script terjadwal)  │
│ Pelanggan    │   .xls      │   parse → upsert tabel customers │
└──────────────┘             │                                  │
                             │ API: GET /api/v1/customers/search   │
                             │ API: GET /api/v1/customers/:id/history│
                             │ UI: autocomplete di form tiket   │
                             │ UI: panel riwayat pelanggan     │
                             └─────────────────────────────────┘
```

Prinsip: ticketing menyimpan **salinan lokal (cache)** data pelanggan.
Form tiket tidak pernah memanggil eBilling secara langsung, jadi input tiket
tetap cepat dan tetap jalan walau eBilling sedang down.

## 4. Perubahan database

Billing bisa lebih dari satu (keputusan pemilik, 2026-12-31): setiap billing
didaftarkan di Pengaturan dengan account, username, password, dan **tag**
(mis. `GEKA`, `GECONNECT`). Tag ikut tampil di tiket sebagai field opsional.

### 4.0 Tabel baru `billing_sources`

```sql
-- Dibuat otomatis oleh initSchema (database.js), IF NOT EXISTS.
CREATE TABLE billing_sources (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    tag                 TEXT NOT NULL UNIQUE,  -- GEKA, GECONNECT, ...
    account             TEXT NOT NULL,
    username            TEXT NOT NULL,
    password_encrypted  TEXT NOT NULL,   -- AES-256-GCM, kunci dari env server
    is_active           INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    customer_count      INTEGER,         -- total pelanggan sinkron terakhir
    last_checked_at     TEXT,            -- ISO-8601 UTC, cek total terakhir
    last_synced_at      TEXT,            -- ISO-8601 UTC, export+sinkron terakhir
    last_sync_status    TEXT,            -- ok / skipped / error
    last_sync_message   TEXT,
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
-- Trigger trg_billing_sources_updated_at menjaga updated_at (pola existing).
```

- Password billing **tidak** disimpan plaintext dan tidak pernah dikembalikan
  API/UI setelah disimpan (field password di form pengaturan selalu kosong;
  isi hanya bila ingin mengganti).
- Kunci enkripsi dari env server ticketing (`BILLING_SECRET_KEY`), tidak di
  repo dan tidak di database.
- CRUD billing source hanya untuk role admin/superuser, mengikuti pola
  `api/v1/routes/settings.ts` yang sudah ada.

### 4.1 Tabel baru `customers`

```sql
-- Dibuat otomatis oleh initSchema (database.js), IF NOT EXISTS.
CREATE TABLE customers (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    billing_source_id   INTEGER NOT NULL
                        REFERENCES billing_sources(id) ON DELETE CASCADE,
    ebilling_id         INTEGER NOT NULL,  -- kolom "ID" internal eBilling
    UNIQUE (billing_source_id, ebilling_id),
    customer_code       TEXT,              -- "ID Pelanggan" (tidak unik)
    name                TEXT NOT NULL,
    phone               TEXT,
    phone2              TEXT,
    address             TEXT,
    package_name        TEXT,              -- Nama Langganan
    subscription_status TEXT,              -- On / Off
    router_name         TEXT,
    location_name       TEXT,
    coordinates         TEXT,              -- Titik Koordinat Lokasi
    registered_at       TEXT,              -- tanggal ISO (YYYY-MM-DD)
    last_payment_at     TEXT,              -- tanggal/timestamp ISO
    synced_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_customers_name   ON customers (LOWER(name));
CREATE INDEX idx_customers_phone  ON customers (phone);
CREATE INDEX idx_customers_code   ON customers (customer_code);
CREATE INDEX idx_customers_source ON customers (billing_source_id);
```

Kolom yang sengaja **tidak** diambil: semua password/secret, No ID
Identitas, Foto KTP, MAC/IP secret, link invoice/pembayaran, data sales/
insentif, harga/PPN/kode unik (tidak dibutuhkan ticketing; bisa ditambah
nanti bila perlu).

### 4.2 Kolom baru di `tickets`

```sql
-- Di CREATE TABLE tickets untuk database baru; untuk database lama
-- ditambahkan otomatis oleh ensureTicketColumns (guard PRAGMA table_info).
ALTER TABLE tickets
    ADD COLUMN customer_id INTEGER NULL DEFAULT NULL
               REFERENCES customers(id) ON DELETE SET NULL,
    ADD COLUMN billing_tag TEXT NULL DEFAULT NULL;  -- GEKA / GECONNECT / ...

CREATE INDEX idx_tickets_customer_id ON tickets (customer_id);
CREATE INDEX idx_tickets_billing_tag ON tickets (billing_tag);
```

- `customer_name`, `address`, `phone` yang lama **tetap dipertahankan**
  sebagai snapshot saat tiket dibuat (riwayat tidak berubah bila data
  pelanggan di billing berubah) dan agar tiket manual tanpa pelanggan
  billing tetap bisa dibuat.
- `billing_tag` opsional di tiket: terisi otomatis dari tag billing asal
  pelanggan yang dipilih di autocomplete, tetapi bisa dipilih/diubah manual
  (dropdown dari `billing_sources.tag` + boleh kosong) untuk tiket manual.
  Disimpan sebagai teks snapshot agar riwayat tetap terbaca walau billing
  source dihapus/diganti tag-nya.
- Tiket lama: `customer_id` dan `billing_tag` NULL. Pencocokan otomatis tiket lama ke
  pelanggan (berdasarkan nomor telepon ternormalisasi, lalu nama+alamat)
  adalah tahap opsional terpisah, dengan laporan hasil cocok/ragu.

## 5. Sinkronisasi

Script `scripts/sync-billing-customers.js` (`npm run sync:billing`,
dijalankan manual atau terjadwal; logika inti di `services/billing-sync.js`,
parser/klien HTTP di `services/ebilling-export.js`):

1. Baca file export `.xls` (path dari argumen/env `EBILLING_EXPORT_PATH`).
2. Parse tabel HTML (tanpa dependency baru; atau `xlsx` yang sudah ada di
   package.json untuk format lain).
3. Normalisasi: trim, nomor telepon → format `62…` (buang spasi/strip,
   `0…` → `62…`), status apa adanya.
4. Upsert berdasarkan `(billing_source_id, ebilling_id)` dalam satu
   transaksi (`ON CONFLICT ... DO UPDATE SET col = excluded.col`, batch
   50 baris agar aman dari batas variabel SQLite).
5. Pelanggan yang tidak ada lagi di export: tandai `subscription_status`
   tetap, jangan dihapus (tiket lama masih mereferensikannya); laporkan
   jumlahnya di log sinkronisasi.
6. Cetak ringkasan: total baris, insert, update, duplikat ID Pelanggan,
   baris gagal parse.

Pengambilan file export, dua tahap:

- **Tahap 1 (manual):** admin export dari eBilling, letakkan file di folder
  yang ditentukan, jalankan script. Cukup untuk membuktikan alur.
- **Tahap 2 (otomatis, opsional):** script login ke eBilling
  (`POST /billing/login.php` dengan account+username+password dari env
  server ticketing, bukan di repo), simpan cookie sesi, unduh endpoint
  export, lalu langkah 2–6 di atas. Dijadwalkan cron, misalnya tiap malam
  02:00. Perlu persetujuan eksplisit karena menyimpan kredensial billing
  di server ticketing; gunakan akun admin khusus sinkronisasi bila eBilling
  mendukung, dan rotasi password yang pernah dibagikan lewat chat.

  Spesifikasi request terverifikasi 2026-12-31:

  ```
  POST https://e.ebilling.id:2053/billing/login.php
  Content-Type: application/x-www-form-urlencoded
  Body: account=<EBILLING_ACCOUNT>&username=<EBILLING_USERNAME>
        &titik_lokasi=&password=<EBILLING_PASSWORD>&btnLogin=
  → simpan cookie sesi dari Set-Cookie

  GET https://e.ebilling.id/export/data_pelanggan_admin.php
        ?data_account=<id>&data_lokasi=<id>
  Cookie: <cookie sesi>
  → file .xls (tabel HTML) seluruh pelanggan
  ```

  Nilai `data_account`/`data_lokasi` terlihat di href tombol Export Excel
  pada halaman Data Pelanggan. Program sebaiknya mengambil href itu dari
  halaman setelah login (scrape ringan satu link), bukan meng-hardcode
  nilainya, agar tetap jalan bila ID lokasi/akun berubah. Perhatikan host
  export tanpa port :2053, berbeda dari host login.

Frekuensi (keputusan pemilik, 2026-12-31): **cek sekali sehari, export
hanya bila total data pelanggan berbeda** dari sinkron terakhir.

Contoh cron harian di server:

```
0 2 * * *  cd /path/ticketing-gekanet-server && npm run sync:billing
```

Butuh `BILLING_SECRET_KEY` di `.env` server (lihat `.env.example`).

Alur job harian per billing source aktif:

1. Login, buka halaman Data Pelanggan, baca total pelanggan dari teks
   pagination ("Showing 1 to 10 of N entries") — tanpa export.
2. Bandingkan N dengan `billing_sources.customer_count`.
   - Sama → catat `last_checked_at`, status `skipped`, selesai.
   - Berbeda (atau belum pernah sinkron) → export, parse, upsert,
     perbarui `customer_count` dan `last_synced_at`.
3. Kegagalan login/export dicatat di `last_sync_status/message` dan
   tampil di Pengaturan; job tidak mengulang membabi buta (maks 1x retry).

Catatan: total yang sama tidak menjamin isi sama (mis. pelanggan ganti
nomor telepon, atau satu keluar satu masuk). Sebagai pengaman, usulan:
export paksa seminggu sekali (mis. Senin) walau total sama, plus tombol
"Sinkron sekarang" manual di Pengaturan. Keputusan di §9.

Autocomplete menampilkan `synced_at` terakhir di UI admin agar ketahuan
bila data basi.

## 6. API dan UI

### 6.1 API baru (`api/v1/routes/customers.ts`)

- `GET /api/v1/customers/search?q=<teks>&limit=10`
  - Cari di nama (`LOWER(name) LIKE LOWER(?)`), nomor telepon (prefix/setelah normalisasi),
    dan ID Pelanggan. Minimal 2 karakter.
  - Respons: id, customer_code, name, phone, address, package_name,
    subscription_status, router_name, location_name.
  - Urutan: pelanggan On dulu, lalu kemiripan nama.
- `GET /api/v1/customers/:id/history`
  - Ringkasan: total tiket, tiket per type (maintenance/installation/
    dismantle), tiket terakhir (tanggal, issue, status), jumlah tiket
    30/90 hari terakhir, daftar tiket terbaru (maks 10).
- `POST /api/v1/tickets` menerima `customer_id`/`customerId` opsional
  (juga `PATCH`/`PUT`); bila ada, server
  mengisi snapshot name/address/phone dari `customers` kecuali admin
  mengubahnya manual di form.

- `GET/POST/PATCH/DELETE /api/v1/billing-sources` — kelola billing di
  Pengaturan (admin/superuser). Respons tidak pernah memuat password;
  `isActive` boolean di API (0/1 di database).
  `POST /api/v1/billing-sources/:id/test` untuk uji login, dan
  `POST /api/v1/billing-sources/:id/sync` untuk sinkron manual sekarang.
  `GET /api/v1/billing-sources/tags` untuk dropdown tag (semua user login).
- Pencarian pelanggan menerima filter opsional `?tag=GEKA`; hasil saran
  selalu menyertakan tag billing asalnya.

Semua endpoint memakai middleware auth yang sama dengan route lain.

### 6.2 UI (src/App.tsx)

- Komponen `CustomerAutocomplete` pada field Nama Pelanggan di form tiket
  baru (dan form edit):
  - Ketik ≥2 karakter → dropdown saran: **Nama** — ID Pelanggan • paket •
    status (badge On/Off) • alamat singkat • telepon.
  - Pilih saran → nama, telepon, alamat terisi otomatis, `customer_id`
    tersimpan; field tetap bisa diedit manual setelahnya (mengedit nama
    secara manual melepaskan kaitan `customer_id` agar tidak salah taut).
  - Tidak memilih saran → perilaku lama, tiket manual murni.
- Peringatan tiket aktif yang sekarang berbasis nama persis
  (App.tsx ±baris 859) diganti/ditambah berbasis `customer_id` bila ada —
  lebih akurat daripada pencocokan nama.
- Panel riwayat pelanggan di detail tiket (bila `customer_id` ada):
  "Request perbaikan: N kali • Terakhir: <tanggal> • Paket: X • Status: On"
  plus daftar tiket sebelumnya. Ini menjawab kebutuhan tracking.
- Badge kecil "eBilling" pada tiket yang terhubung ke pelanggan, dan
  filter daftar tiket berdasarkan pelanggan (klik nama → riwayat).
- Dropdown **Tag Billing** opsional di form tiket (kosong/GEKA/GECONNECT/
  sesuai billing terdaftar); terisi otomatis saat memilih saran pelanggan,
  badge tag tampil di daftar dan detail tiket, dan daftar tiket bisa
  difilter per tag.
- Halaman **Pengaturan → Billing**: daftar billing (tag, account, username,
  status sinkron terakhir, total pelanggan, tombol Uji Login / Sinkron
  Sekarang / Edit / Nonaktifkan) dan form tambah billing
  (tag, account, username, password).

## 7. Keamanan dan privasi

- Jangan pernah menyalin kolom password/secret/KTP/link pembayaran ke
  ticketing, log, atau repo. Parser memakai allowlist kolom (§4.1),
  bukan denylist.
- File export mentah berisi data sensitif: simpan hanya di server, di luar
  repo, hapus setelah sinkronisasi berhasil (tahap otomatis), batasi izin
  file.
- Kredensial eBilling hanya di env server (`.env`, tidak di-commit);
  ganti password yang pernah terkirim lewat chat.
- Endpoint pencarian pelanggan hanya untuk user login ticketing (auth
  middleware existing); jangan expose ke publik — isinya nama/telepon/
  alamat 4.720 pelanggan.
- Pertimbangkan membatasi role mana yang boleh melihat nomor telepon penuh
  di autocomplete (mis. teknisi melihat sebagian).

## 8. Tahapan pengerjaan

1. **Skema + parser + sinkron manual** — tabel `customers`, kolom
   `tickets.customer_id`, script sync dari file export, uji dengan file
   export 2026-12-31 (target: 4.720 baris masuk, duplikat tertangani).
2. **API pencarian + riwayat** — dua endpoint di atas + `customer_id` di
   pembuatan tiket.
3. **UI autocomplete + panel riwayat** — form tiket baru/edit, peringatan
   tiket aktif berbasis customer_id.
4. **(Opsional) Sinkron otomatis terjadwal** — login + export + sync via
   cron, setelah persetujuan soal kredensial.
5. **(Opsional) Pencocokan tiket lama** — backfill `customer_id` dari
   nomor telepon, dengan laporan untuk yang ragu.

Setiap tahap bisa dirilis terpisah; tahap 1–3 tidak mengubah perilaku
input manual yang sekarang.

## 9. Keputusan yang perlu diambil pemilik

1. ~~Sinkron manual atau otomatis?~~ Diputuskan 2026-12-31: otomatis via
   program (login + export), kredensial per billing disimpan terenkripsi
   lewat Pengaturan.
2. ~~Frekuensi sinkron?~~ Diputuskan 2026-12-31: cek harian, export hanya
   bila total pelanggan berbeda. Masih terbuka: export paksa mingguan
   sebagai pengaman perubahan isi dengan total sama?
3. Pelanggan Off tetap muncul di autocomplete (dengan badge) atau
   disembunyikan? Usulan: tetap muncul, karena tiket dismantle/cek
   justru untuk mereka.
4. Backfill tiket lama dikerjakan atau dibiarkan?
5. Siapa saja yang boleh melihat data pelanggan di autocomplete
   (semua pegawai, atau role tertentu)?
