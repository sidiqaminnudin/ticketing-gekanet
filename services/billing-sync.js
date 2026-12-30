/**
 * services/billing-sync.js
 * ========================
 * Logika inti sinkronisasi pelanggan eBilling → tabel customers.
 * Dipakai bersama oleh scripts/sync-billing-customers.js (CLI/cron) dan
 * api/v1/routes/billing-sources.ts (tombol Sinkron Sekarang di Pengaturan).
 * Lihat docs/integrasi-ebilling.md (§5).
 *
 * Semua fungsi menerima `db` (database.js) sebagai parameter agar mudah
 * diuji dengan database lain. Log hanya berisi angka/status — tidak pernah
 * data pelanggan.
 *
 * Versi SQLite (node:sqlite): placeholder ?, upsert ON CONFLICT ... DO
 * UPDATE SET col = excluded.col, timestamp ISO-8601 UTC dari JS.
 */

import { decryptPassword } from "./billing-crypto.js";
import {
  parseEbillingExport,
  checkCustomerCount,
  downloadExport,
} from "./ebilling-export.js";

export async function upsertCustomers(db, billingSourceId, customers) {
  const COLUMNS = [
    "billing_source_id", "ebilling_id", "customer_code", "name", "phone",
    "phone2", "address", "package_name", "subscription_status", "router_name",
    "location_name", "coordinates", "registered_at", "last_payment_at",
  ];
  // 15 variabel per baris (14 kolom + synced_at); batch 50 = 750 variabel,
  // aman di bawah batas variabel SQLite lama (999).
  const BATCH = 50;
  const syncedAt = new Date().toISOString();
  let upserted = 0;
  await db.transaction(async (q) => {
    for (let i = 0; i < customers.length; i += BATCH) {
      const batch = customers.slice(i, i + BATCH);
      const params = [];
      const rowsSql = batch.map((c) => {
        const row = [
          billingSourceId, c.ebillingId, c.customerCode, c.name, c.phone,
          c.phone2, c.address, c.packageName, c.subscriptionStatus,
          c.routerName, c.locationName, c.coordinates, c.registeredAt,
          c.lastPaymentAt,
        ];
        params.push(...row, syncedAt);
        return `(${row.map(() => "?").join(", ")}, ?)`;
      });
      await q(
        `INSERT INTO customers (${COLUMNS.join(", ")}, synced_at)
         VALUES ${rowsSql.join(", ")}
         ON CONFLICT (billing_source_id, ebilling_id) DO UPDATE SET
           customer_code       = excluded.customer_code,
           name                = excluded.name,
           phone               = excluded.phone,
           phone2              = excluded.phone2,
           address             = excluded.address,
           package_name        = excluded.package_name,
           subscription_status = excluded.subscription_status,
           router_name         = excluded.router_name,
           location_name       = excluded.location_name,
           coordinates         = excluded.coordinates,
           registered_at       = excluded.registered_at,
           last_payment_at     = excluded.last_payment_at,
           synced_at           = excluded.synced_at`,
        params
      );
      upserted += batch.length;
    }
  });
  return upserted;
}

export async function markBillingSource(db, id, fields) {
  const sets = [];
  const params = [];
  for (const [column, value] of Object.entries(fields)) {
    sets.push(`${column} = ?`);
    params.push(value instanceof Date ? value.toISOString() : value);
  }
  params.push(id);
  await db.query(`UPDATE billing_sources SET ${sets.join(", ")} WHERE id = ?`, params);
}

/** Parse HTML export lalu upsert + catat status. Mengembalikan ringkasan. */
export async function syncFromHtml(db, source, html, totalHint) {
  const { customers, stats } = parseEbillingExport(html);
  const upserted = await upsertCustomers(db, source.id, customers);
  const message =
    `Sinkron ${stats.parsed} pelanggan ` +
    `(total baris ${stats.totalRows}, gagal ${stats.failedRows}, ` +
    `duplikat ID Pelanggan ${stats.duplicateCustomerCodes}).`;
  await markBillingSource(db, source.id, {
    customer_count: totalHint ?? stats.parsed,
    last_checked_at: new Date().toISOString(),
    last_synced_at: new Date().toISOString(),
    last_sync_status: "ok",
    last_sync_message: message,
  });
  return { status: "ok", total: totalHint ?? stats.parsed, upserted, stats, message };
}

function credentialsOf(source) {
  return {
    account: source.account,
    username: source.username,
    password: decryptPassword(source.password_encrypted),
  };
}

/** Uji login eBilling; mengembalikan total pelanggan tanpa export. */
export async function testBillingSource(source) {
  const { total } = await checkCustomerCount(credentialsOf(source));
  return { total };
}

/**
 * Sinkron satu billing.
 * options: { force?: boolean, fileHtml?: string, log?: (tag,msg)=>void }
 * Tanpa force: export hanya bila total pelanggan berbeda dari sinkron
 * terakhir. Mengembalikan { status: 'ok'|'skipped', total, ... }.
 * Error dicatat ke billing_sources lalu dilempar ulang.
 */
export async function syncBillingSource(db, source, options = {}) {
  const { force = false, fileHtml = null, log = () => {} } = options;
  try {
    if (fileHtml !== null) {
      const result = await syncFromHtml(db, source, fileHtml, null);
      log(source.tag, `ok — ${result.upserted} pelanggan tersinkron dari file.`);
      return result;
    }

    const { total, exportUrl, cookieHeader } = await checkCustomerCount(
      credentialsOf(source)
    );

    if (!force && source.customer_count !== null && Number(source.customer_count) === total) {
      const message = `Total pelanggan tidak berubah (${total}); export dilewati.`;
      await markBillingSource(db, source.id, {
        last_checked_at: new Date().toISOString(),
        last_sync_status: "skipped",
        last_sync_message: message,
      });
      log(source.tag, `skipped — total pelanggan tidak berubah (${total}).`);
      return { status: "skipped", total, message };
    }

    log(source.tag, `total ${total} (sebelumnya ${source.customer_count ?? "-"}); export…`);
    const html = await downloadExport(cookieHeader, exportUrl);
    // File mentah hanya di memori; tidak ditulis ke disk.
    const result = await syncFromHtml(db, source, html, total);
    log(source.tag, `ok — ${result.upserted} pelanggan tersinkron.`);
    return result;
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    try {
      await markBillingSource(db, source.id, {
        last_checked_at: new Date().toISOString(),
        last_sync_status: "error",
        last_sync_message: message.slice(0, 500),
      });
    } catch {
      // Pencatatan status gagal (mis. DB down); error utama tetap dilempar.
    }
    throw err;
  }
}
