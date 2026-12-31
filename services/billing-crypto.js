/**
 * services/billing-crypto.js
 * ==========================
 * Enkripsi/dekripsi password billing (billing_sources.password_encrypted)
 * dengan AES-256-GCM.
 *
 * Kunci dari env BILLING_SECRET_KEY: 32 byte, format base64 atau hex.
 * Generate:  openssl rand -base64 32
 *
 * Format simpan: "<iv>:<authTag>:<ciphertext>" — masing-masing base64.
 *
 * Catatan: mengganti BILLING_SECRET_KEY membuat password tersimpan tidak
 * bisa didekripsi lagi; admin harus mengisi ulang password tiap billing.
 */

import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // rekomendasi GCM

function loadKey() {
  const raw = (process.env.BILLING_SECRET_KEY || "").trim();
  if (!raw) {
    throw new Error(
      "BILLING_SECRET_KEY belum diset di .env server. " +
        "Generate dengan: openssl rand -base64 32"
    );
  }
  let key = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    key = Buffer.from(raw, "hex");
  } else {
    try {
      key = Buffer.from(raw, "base64");
    } catch {
      key = null;
    }
  }
  if (!key || key.length !== 32) {
    throw new Error(
      "BILLING_SECRET_KEY harus 32 byte dalam format base64 atau hex (64 karakter). " +
        "Generate dengan: openssl rand -base64 32"
    );
  }
  return key;
}

/**
 * Enkripsi password plaintext → string siap simpan di database.
 * @param {string} plaintext
 * @returns {string} "iv:authTag:ciphertext" (base64)
 */
export function encryptPassword(plaintext) {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new Error("Password billing tidak boleh kosong.");
  }
  const key = loadKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf-8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return [
    iv.toString("base64"),
    authTag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

/**
 * Dekripsi string tersimpan → password plaintext.
 * @param {string} stored "iv:authTag:ciphertext" (base64)
 * @returns {string}
 */
export function decryptPassword(stored) {
  if (typeof stored !== "string" || !stored) {
    throw new Error("Password billing tersimpan kosong/tidak valid.");
  }
  const parts = stored.split(":");
  if (parts.length !== 3) {
    throw new Error("Format password billing tersimpan tidak dikenal.");
  }
  const key = loadKey();
  const [iv, authTag, ciphertext] = parts.map((p) => Buffer.from(p, "base64"));
  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf-8");
  } catch {
    throw new Error(
      "Gagal mendekripsi password billing. Periksa BILLING_SECRET_KEY " +
        "(mungkin berubah sejak password disimpan) atau isi ulang password billing di Pengaturan."
    );
  }
}

export default { encryptPassword, decryptPassword };
