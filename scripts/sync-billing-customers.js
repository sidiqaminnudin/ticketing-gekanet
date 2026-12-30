#!/usr/bin/env node
/**
 * scripts/sync-billing-customers.js
 * =================================
 * Sinkronisasi pelanggan eBilling → tabel customers (CLI/cron).
 * Logika inti ada di services/billing-sync.js (dipakai juga API Pengaturan).
 * Lihat docs/integrasi-ebilling.md (§5).
 *
 * Pemakaian:
 *   node scripts/sync-billing-customers.js
 *       Cek harian semua billing aktif: login, baca total pelanggan;
 *       export+sinkron HANYA bila total berbeda dari sinkron terakhir.
 *   node scripts/sync-billing-customers.js --force
 *       Export+sinkron walau total sama.
 *   node scripts/sync-billing-customers.js --tag GEKA
 *       Hanya billing dengan tag tersebut.
 *   node scripts/sync-billing-customers.js --file export.xls --tag GEKA
 *       Sinkron manual dari file export lokal (pengujian / tahap awal).
 *       File TIDAK dihapus (milik admin); file hasil unduhan program
 *       tidak pernah disimpan ke disk.
 *
 * Jadwalkan sekali sehari, mis. cron: 0 2 * * *  cd /path/ticketing && npm run sync:billing
 *
 * Butuh BILLING_SECRET_KEY di .env. Database SQLite (DB_FILE); tabel
 * billing_sources/customers dibuat otomatis oleh database.js (initSchema).
 * Log hanya berisi angka/status — tidak pernah data pelanggan.
 */

import fs from "fs";
import db from "../database.js";
import { syncBillingSource } from "../services/billing-sync.js";

const args = process.argv.slice(2);
const FORCE = args.includes("--force");
const argValue = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
};
const ONLY_TAG = argValue("--tag");
const FILE_PATH = argValue("--file");

function log(tag, message) {
  console.log(`[sync-billing] [${tag}] ${message}`);
}

async function main() {
  if (FILE_PATH && !ONLY_TAG) {
    console.error("[sync-billing] Mode --file membutuhkan --tag <TAG> billing tujuan.");
    process.exitCode = 1;
    return;
  }

  const sources = ONLY_TAG
    ? await db.query(
        "SELECT * FROM billing_sources WHERE is_active = 1 AND tag = ?",
        [ONLY_TAG]
      )
    : await db.query("SELECT * FROM billing_sources WHERE is_active = 1 ORDER BY tag");

  if (sources.length === 0) {
    console.error(
      ONLY_TAG
        ? `[sync-billing] Billing aktif dengan tag "${ONLY_TAG}" tidak ditemukan. ` +
            "Tambahkan dulu di Pengaturan (atau INSERT manual ke billing_sources)."
        : "[sync-billing] Belum ada billing aktif di billing_sources. " +
            "Tambahkan dulu di Pengaturan (atau INSERT manual ke billing_sources)."
    );
    process.exitCode = 1;
    return;
  }

  const fileHtml = FILE_PATH ? fs.readFileSync(FILE_PATH, "utf-8") : null;
  let failures = 0;
  for (const source of sources) {
    try {
      await syncBillingSource(db, source, { force: FORCE, fileHtml, log });
    } catch (err) {
      failures += 1;
      const message = err && err.message ? err.message : String(err);
      console.error(`[sync-billing] [${source.tag}] error — ${message}`);
    }
  }

  if (typeof db.close === "function") await db.close().catch(() => {});
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`[sync-billing] fatal — ${err && err.message ? err.message : err}`);
  process.exitCode = 1;
});
