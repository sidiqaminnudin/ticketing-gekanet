/**
 * services/ebilling-export.js
 * ===========================
 * Parser file export pelanggan eBilling + klien HTTP login/export.
 * Lihat docs/integrasi-ebilling.md (§2, §5, §7).
 *
 * File export eBilling adalah tabel HTML yang disimpan sebagai .xls
 * (±54 kolom). Parser ini memakai ALLOWLIST kolom operasional saja.
 * Kolom sensitif (password/secret/KTP/link pembayaran/dll) tidak pernah
 * dibaca ke objek hasil, tidak dilog, dan tidak disimpan.
 *
 * Tanpa dependency baru: fetch bawaan Node 18+.
 */

// Kolom export → field objek ternormalisasi. HANYA kolom ini yang diambil.
const COLUMN_ALLOWLIST = {
  "ID": "ebillingId",
  "ID Pelanggan": "customerCode",
  "Nama Pelanggan": "name",
  "Alamat": "address",
  "Tlp": "phone",
  "Tlp2": "phone2",
  "Nama Langganan": "packageName",
  "Status Langganan": "subscriptionStatus",
  "Nama Router": "routerName",
  "Nama Lokasi": "locationName",
  "Titik Koordinat Lokasi": "coordinates",
  "Tanggal Registrasi": "registeredAt",
  "Pembayaran Terakhir": "lastPaymentAt",
};

// eBilling pernah jalan di port 2053, lalu pindah ke 443 (2026-12-31 port
// 2053 connection refused). Coba 443 dulu, fallback 2053 bila fetch gagal.
const EBILLING_BASES = ["https://e.ebilling.id:2053", "https://e.ebilling.id"];
let LOGIN_URL = `${EBILLING_BASES[0]}/billing/login.php`;
let CUSTOMERS_PAGE_URL = `${EBILLING_BASES[0]}/billing/?page=data-warga`;

// ─── Util teks ───────────────────────────────────────────────────────────────

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = parseInt(n, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

function cellText(html) {
  return decodeEntities(String(html).replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function nullIfEmpty(value) {
  if (!value || value === "-" || value.toLowerCase() === "null") return null;
  return value;
}

/** Normalisasi nomor telepon Indonesia ke format 62… (digit saja). */
export function normalizePhone(raw) {
  if (!raw) return null;
  let digits = String(raw).replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (!digits) return null;
  if (digits.startsWith("0")) digits = "62" + digits.slice(1);
  else if (digits.startsWith("8")) digits = "62" + digits;
  // Nomor terlalu pendek (bukan nomor telepon) → anggap kosong.
  if (digits.length < 9) return null;
  return digits;
}

/**
 * Parse tanggal aman. Mendukung "YYYY-MM-DD[ HH:mm:ss]" dan "DD/MM/YYYY"
 * / "DD-MM-YYYY". Mengembalikan string ISO (YYYY-MM-DD atau timestamp)
 * atau null bila tidak dikenali/kosong.
 */
export function parseDateSafe(raw) {
  const value = nullIfEmpty(raw ? String(raw).trim() : null);
  if (!value) return null;

  let m = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    if (!isValidDate(+y, +mo, +d)) return null;
    if (h === undefined) return `${y}-${mo}-${d}`;
    return `${y}-${mo}-${d}T${h}:${mi}:${s || "00"}`;
  }
  // Format eBilling: "DD-Bulan-YYYY" dengan nama bulan Indonesia/Inggris,
  // dan "Bulan YYYY" (mis. Pembayaran Terakhir) → tanggal 1 bulan tersebut.
  const MONTHS = {
    januari: 1, january: 1, februari: 2, february: 2, maret: 3, march: 3,
    april: 4, mei: 5, may: 5, juni: 6, june: 6, juli: 7, july: 7,
    agustus: 8, august: 8, september: 9, oktober: 10, october: 10,
    november: 11, desember: 12, december: 12,
  };
  m = value.match(/^(\d{1,2})[-\s]([A-Za-z]+)[-\s](\d{4})$/);
  if (m && MONTHS[m[2].toLowerCase()]) {
    const mo = MONTHS[m[2].toLowerCase()];
    if (!isValidDate(+m[3], mo, +m[1])) return null;
    return `${m[3]}-${String(mo).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}`;
  }
  m = value.match(/^([A-Za-z]+)\s+(\d{4})$/);
  if (m && MONTHS[m[1].toLowerCase()]) {
    return `${m[2]}-${String(MONTHS[m[1].toLowerCase()]).padStart(2, "0")}-01`;
  }
  m = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const [, d, mo, y, h, mi, s] = m;
    if (!isValidDate(+y, +mo, +d)) return null;
    const base = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (h === undefined) return base;
    return `${base}T${String(h).padStart(2, "0")}:${mi}:${s || "00"}`;
  }
  return null;
}

function isValidDate(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

// ─── Parser export ───────────────────────────────────────────────────────────

/**
 * Parse isi file export eBilling (tabel HTML).
 *
 * @param {string} html
 * @returns {{
 *   customers: Array<object>,
 *   stats: { totalRows: number, parsed: number, failedRows: number,
 *            duplicateCustomerCodes: number, columnsFound: string[] }
 * }}
 * Objek pelanggan: { ebillingId, customerCode, name, phone, phone2, address,
 *   packageName, subscriptionStatus, routerName, locationName, coordinates,
 *   registeredAt, lastPaymentAt }
 */
export function parseEbillingExport(html) {
  if (typeof html !== "string" || !html) {
    throw new Error("Isi file export eBilling kosong.");
  }

  const headerCells = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) =>
    cellText(m[1])
  );
  if (headerCells.length === 0) {
    throw new Error(
      "Header tabel tidak ditemukan di file export. " +
        "Pastikan file berasal dari tombol Export Excel halaman Data Pelanggan eBilling."
    );
  }

  // Indeks kolom yang diizinkan saja; kolom lain tidak pernah dibaca.
  const columnIndex = {};
  headerCells.forEach((header, i) => {
    const field = COLUMN_ALLOWLIST[header];
    if (field && columnIndex[field] === undefined) columnIndex[field] = i;
  });
  for (const required of ["ebillingId", "name"]) {
    if (columnIndex[required] === undefined) {
      throw new Error(
        `Kolom wajib tidak ditemukan di file export: ${required}. ` +
          `Header terbaca: ${headerCells.slice(0, 8).join(", ")}…`
      );
    }
  }

  const rowHtmlList = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);

  const customers = [];
  const seenCustomerCodes = new Set();
  let duplicateCustomerCodes = 0;
  let failedRows = 0;
  let totalRows = 0;

  for (const rowHtml of rowHtmlList) {
    if (/<th[\s>]/i.test(rowHtml)) continue; // baris header
    const cells = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      cellText(m[1])
    );
    if (cells.length === 0) continue;
    totalRows += 1;

    const get = (field) => {
      const i = columnIndex[field];
      return i === undefined ? null : nullIfEmpty(cells[i]);
    };

    const ebillingId = parseInt(get("ebillingId"), 10);
    const name = get("name");
    if (!Number.isFinite(ebillingId) || !name) {
      failedRows += 1;
      continue;
    }

    const customerCode = get("customerCode");
    if (customerCode) {
      if (seenCustomerCodes.has(customerCode)) duplicateCustomerCodes += 1;
      else seenCustomerCodes.add(customerCode);
    }

    customers.push({
      ebillingId,
      customerCode,
      name,
      phone: normalizePhone(get("phone")),
      phone2: normalizePhone(get("phone2")),
      address: get("address"),
      packageName: get("packageName"),
      subscriptionStatus: get("subscriptionStatus"),
      routerName: get("routerName"),
      locationName: get("locationName"),
      coordinates: get("coordinates"),
      registeredAt: parseDateSafe(get("registeredAt")),
      lastPaymentAt: parseDateSafe(get("lastPaymentAt")),
    });
  }

  return {
    customers,
    stats: {
      totalRows,
      parsed: customers.length,
      failedRows,
      duplicateCustomerCodes,
      columnsFound: Object.keys(columnIndex),
    },
  };
}

// ─── Klien HTTP eBilling ─────────────────────────────────────────────────────

function collectCookies(headers, jar) {
  const setCookies =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : [headers.get("set-cookie")].filter(Boolean);
  for (const raw of setCookies) {
    const pair = String(raw).split(";")[0];
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

function cookieHeaderFromJar(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

/**
 * Login ke eBilling lalu buka halaman Data Pelanggan untuk membaca total
 * pelanggan dan href Export Excel — TANPA mengunduh export.
 * Dipakai cek harian: export hanya bila total berubah.
 *
 * @param {{account: string, username: string, password: string}} creds
 * @returns {Promise<{total: number, exportUrl: string, cookieHeader: string}>}
 */
export async function checkCustomerCount({ account, username, password }) {
  if (!account || !username || !password) {
    throw new Error("Kredensial billing (account/username/password) tidak lengkap.");
  }
  const jar = new Map();

  const loginBody = new URLSearchParams({
    account: String(account),
    username: String(username),
    titik_lokasi: "",
    password: String(password),
    btnLogin: "",
  });

  let res = null;
  let lastFetchError = null;
  for (const base of EBILLING_BASES) {
    LOGIN_URL = `${base}/billing/login.php`;
    CUSTOMERS_PAGE_URL = `${base}/billing/?page=data-warga`;
    try {
      res = await fetch(LOGIN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: loginBody.toString(),
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      // Port yang salah bisa balas 200 tanpa cookie sesi (halaman placeholder);
      // anggap gagal dan coba base berikutnya.
      const probe = new Map();
      collectCookies(res.headers, probe);
      if (probe.size === 0) {
        await res.text().catch(() => "");
        lastFetchError = new Error(`tidak ada cookie sesi dari ${base}`);
        res = null;
        continue;
      }
      break;
    } catch (err) {
      lastFetchError = err;
      res = null;
    }
  }
  if (!res) {
    throw new Error(
      `Tidak bisa menghubungi eBilling (443 dan 2053 gagal): ${lastFetchError?.cause?.message || lastFetchError?.message || "fetch failed"}`
    );
  }
  collectCookies(res.headers, jar);
  await res.text().catch(() => "");

  // Ikuti redirect manual agar cookie sesi tidak hilang.
  let hops = 0;
  while ([301, 302, 303, 307, 308].includes(res.status) && hops < 5) {
    const location = res.headers.get("location");
    if (!location) break;
    res = await fetch(new URL(location, LOGIN_URL), {
      headers: { Cookie: cookieHeaderFromJar(jar) },
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    collectCookies(res.headers, jar);
    await res.text().catch(() => "");
    hops += 1;
  }

  if (jar.size === 0) {
    throw new Error("Login eBilling gagal: tidak ada cookie sesi. Periksa account/username/password.");
  }

  const pageRes = await fetch(CUSTOMERS_PAGE_URL, {
    headers: { Cookie: cookieHeaderFromJar(jar) },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  collectCookies(pageRes.headers, jar);
  const pageHtml = await pageRes.text();

  if (/login\.php/i.test(pageRes.headers.get("location") || "") || /name=["']btnLogin["']/i.test(pageHtml)) {
    throw new Error("Login eBilling gagal: diarahkan kembali ke halaman login. Periksa account/username/password.");
  }
  if (!pageRes.ok) {
    throw new Error(`Halaman Data Pelanggan eBilling membalas HTTP ${pageRes.status}.`);
  }

  // Total pelanggan: halaman memakai DataTables server-side, jadi total ada di
  // respons AJAX getData.php (recordsTotal), bukan di HTML. Fallback: teks
  // "of N entries" bila suatu saat tabel dirender di server.
  let total = null;
  const ajaxMatch = pageHtml.match(/"ajax"\s*:\s*"([^"]*getData[^"]*)"/i);
  if (ajaxMatch) {
    const ajaxUrl = new URL(decodeEntities(ajaxMatch[1]), CUSTOMERS_PAGE_URL);
    ajaxUrl.searchParams.set("draw", "1");
    ajaxUrl.searchParams.set("start", "0");
    ajaxUrl.searchParams.set("length", "1");
    const ajaxRes = await fetch(ajaxUrl, {
      headers: { Cookie: cookieHeaderFromJar(jar), "X-Requested-With": "XMLHttpRequest" },
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    collectCookies(ajaxRes.headers, jar);
    if (ajaxRes.ok) {
      const data = await ajaxRes.json().catch(() => null);
      if (data && Number.isFinite(Number(data.recordsTotal))) {
        total = Number(data.recordsTotal);
      }
    } else {
      await ajaxRes.text().catch(() => "");
    }
  }
  if (total === null) {
    const totalMatch = pageHtml.match(/of\s+([\d.,]+)\s+entries/i);
    if (totalMatch) total = parseInt(totalMatch[1].replace(/[.,]/g, ""), 10);
  }
  if (total === null) {
    throw new Error("Total pelanggan tidak ditemukan di halaman Data Pelanggan eBilling (format halaman mungkin berubah).");
  }

  const exportMatch = pageHtml.match(/href=["']([^"']*data_pelanggan_admin\.php[^"']*)["']/i);
  if (!exportMatch) {
    throw new Error("Link Export Excel tidak ditemukan di halaman Data Pelanggan eBilling.");
  }
  const exportUrl = new URL(decodeEntities(exportMatch[1]), CUSTOMERS_PAGE_URL).toString();

  return { total, exportUrl, cookieHeader: cookieHeaderFromJar(jar) };
}

/**
 * Unduh file export memakai cookie sesi dari checkCustomerCount().
 * @returns {Promise<string>} isi file (.xls tabel HTML) sebagai teks
 */
export async function downloadExport(cookieHeader, exportUrl) {
  const res = await fetch(exportUrl, {
    headers: { Cookie: cookieHeader },
    redirect: "manual",
    signal: AbortSignal.timeout(120_000),
  });
  if ([301, 302, 303, 307, 308].includes(res.status)) {
    throw new Error("Export eBilling diarahkan ke halaman lain (sesi mungkin kedaluwarsa). Coba sinkron ulang.");
  }
  if (!res.ok) {
    throw new Error(`Export eBilling gagal: HTTP ${res.status}.`);
  }
  const html = await res.text();
  if (!/<table[\s>]/i.test(html)) {
    throw new Error("Hasil export eBilling bukan tabel (sesi mungkin kedaluwarsa atau format berubah).");
  }
  return html;
}

/**
 * Jalan pintas: login + cek total + (opsional) unduh & parse export.
 * @param {{account: string, username: string, password: string}} creds
 * @param {{countOnly?: boolean}} [options]
 */
export async function fetchEbillingCustomers(creds, { countOnly = false } = {}) {
  const { total, exportUrl, cookieHeader } = await checkCustomerCount(creds);
  if (countOnly) return { total, customers: null, stats: null };
  const html = await downloadExport(cookieHeader, exportUrl);
  const { customers, stats } = parseEbillingExport(html);
  return { total, customers, stats };
}

export default {
  parseEbillingExport,
  normalizePhone,
  parseDateSafe,
  checkCustomerCount,
  downloadExport,
  fetchEbillingCustomers,
};
