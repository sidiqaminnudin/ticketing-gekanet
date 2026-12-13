/**
 * services/wa-notify.ts
 * ─────────────────────
 * Singleton holder for the whatsapp-web.js client.
 * Provides fire-and-forget notification helpers for ticket events:
 *  - Professional, clean template rendering (no blank gaps / duplicate labels)
 *  - Built-in URL shortening for long Google Maps & file URLs (/s/:code) + /t/:id
 *  - Sends supporting files (images, videos, PDF, Office docs, archives, etc.)
 *    directly to WhatsApp with the notification message as the caption.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";

// @ts-ignore – database.js has no TS declarations
import db from "../database.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const _require = createRequire(import.meta.url);
const UPLOADS_DIR = path.resolve(__dirname, "..", "uploads");
const MAX_WA_MEDIA_BYTES = 16 * 1024 * 1024; // 16 MB
const MAX_WA_CAPTION_LEN = 1000;
const SHORTEN_THRESHOLD = 50;

// ═════════════════════════════════════════════════════════════════════════════
// SINGLETON CLIENT
// ═════════════════════════════════════════════════════════════════════════════

let _client: any = null;

export function setWAClient(client: any): void {
  _client = client;
  if (client) {
    ensureMediaSendPatch(client).catch(() => {});
  }
}

/**
 * Workaround for whatsapp-web.js + WA Web 2.3000.x bug:
 * `processMediaData()` returns a WA Web MediaData Backbone model whose enumerable
 * `__x_id` / `id` properties overwrite `message.id` (`newMsgKey`) when spread into
 * `message` inside `WWebJS.sendMessage()`, crashing WA Web's memoized getter with:
 *   "Data passed to getter must include an id property ... but got undefined"
 *
 * Wrapping `window.WWebJS.processMediaData` to return a clean plain object (without
 * `id` or `__x_*` internal fields) fixes image, video, and document sending with caption.
 */
async function ensureMediaSendPatch(client: any): Promise<void> {
  const pupPage = client?.pupPage;
  if (!pupPage || typeof pupPage.evaluate !== "function") return;

  // Raw JS string so esbuild/tsx never injects helpers into the browser context
  const patchScript = `(() => {
    if (!window.WWebJS || window.WWebJS.__mediaIdPatched) return false;
    var orig = window.WWebJS.processMediaData;
    if (typeof orig !== 'function') return false;
    window.WWebJS.processMediaData = async function() {
      var mediaData = await orig.apply(this, arguments);
      if (!mediaData || typeof mediaData !== 'object') return mediaData;
      var plain = typeof mediaData.toJSON === 'function'
        ? mediaData.toJSON()
        : Object.assign({}, mediaData);
      delete plain.id;
      Object.keys(plain).forEach(function(k) {
        if (k.indexOf('__x_') === 0) delete plain[k];
      });
      if (plain.preview === undefined && mediaData.preview !== undefined) {
        plain.preview = mediaData.preview;
      }
      if (plain.mediaHandle === undefined && mediaData.mediaHandle !== undefined) {
        plain.mediaHandle = mediaData.mediaHandle;
      }
      return plain;
    };
    window.WWebJS.__mediaIdPatched = true;
    return true;
  })()`;

  try {
    const applied = await pupPage.evaluate(patchScript);
    if (applied) {
      console.log("[WA-notify] Applied WWebJS media-send __x_id patch.");
    }
  } catch (err) {
    console.warn("[WA-notify] Could not apply media-send patch:", err);
  }
}

export function getWAClient(): any {
  return _client;
}

// ═════════════════════════════════════════════════════════════════════════════
// TYPES
// ═════════════════════════════════════════════════════════════════════════════

export interface NotificationTicket {
  id: string | number;
  external_id?: string | number;
  type?: string;
  customer_name?: string;
  address?: string;
  phone?: string | null;
  package_name?: string | null;
  issue?: string | null;
  location_url?: string | null;
  notes?: string | null;
  technician_notes?: string | null;
  report?: string | null;
  attachment_url?: string | null;
  attachment_name?: string | null;
  report_attachment_url?: string | null;
  report_attachment_name?: string | null;
}

export interface NotifyOptions {
  origin?: string;
  isReminder?: boolean;
}

interface LocalAttachment {
  filePath: string;
  originalName: string;
}

// ═════════════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ═════════════════════════════════════════════════════════════════════════════

async function getSetting(key: string): Promise<string> {
  try {
    const rows = await db.query(
      `SELECT value FROM settings WHERE key = ?`,
      [key]
    );
    return rows[0]?.value ?? "";
  } catch {
    return "";
  }
}

interface ResolvedUser {
  id: string;
  name: string;
  phone: string | null;
}

async function resolveUsers(userIds: (string | number)[]): Promise<ResolvedUser[]> {
  if (!userIds.length) return [];

  try {
    const placeholders = userIds.map(() => "?").join(", ");
    const rows = await db.query(
      `SELECT id, name, phone FROM users WHERE id IN (${placeholders})`,
      userIds
    );
    return rows.map((r: any) => ({
      id: String(r.id),
      name: String(r.name || ""),
      phone: r.phone ? String(r.phone) : null,
    }));
  } catch {
    return [];
  }
}

/**
 * Normalize Indonesian/international phone number to WhatsApp chatId (`628...@c.us`).
 * Returns null if the phone number is empty or too short.
 */
export function normalizePhoneToChatId(rawPhone?: string | null): string | null {
  if (!rawPhone) return null;
  const trimmed = rawPhone.trim();
  if (!trimmed) return null;
  if (trimmed.includes("@")) return trimmed;

  let digits = trimmed.replace(/\D/g, "");
  if (!digits || digits.length < 8) return null;

  if (digits.startsWith("0")) {
    digits = `62${digits.slice(1)}`;
  } else if (digits.startsWith("8")) {
    digits = `62${digits}`;
  }

  return `${digits}@c.us`;
}

function isLocalhostUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url);
}

/**
 * Determine public base URL:
 * 1. Non-localhost APP_URL from environment (.env)
 * 2. Non-localhost request origin (from browser / Nginx Host header)
 * 3. Configured APP_URL / origin / localhost fallback
 */
export function resolveBaseUrl(origin?: string): string {
  const envUrl = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
  const cleanOrigin = (origin || "").trim().replace(/\/+$/, "");

  const hasValidEnv = Boolean(envUrl && envUrl !== "MY_APP_URL");
  if (hasValidEnv && !isLocalhostUrl(envUrl)) return envUrl;
  if (cleanOrigin && !isLocalhostUrl(cleanOrigin)) return cleanOrigin;
  if (hasValidEnv) return envUrl;
  if (cleanOrigin) return cleanOrigin;
  return `http://localhost:${process.env.PORT || 3000}`;
}

function formatTicketType(type?: string): string {
  if (type === "maintenance") return "Maintenance";
  if (type === "dismantle") return "Dismantle / Pelepasan";
  return "Pemasangan Baru";
}

function toAbsoluteUrl(url: string, baseUrl: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  return `${baseUrl}${url.startsWith("/") ? "" : "/"}${url}`;
}

/**
 * Shorten long URLs using the built-in SQLite shortener (/s/:code).
 * Falls back gracefully to the original URL on error.
 */
export async function shortenUrl(url: string, baseUrl: string): Promise<string> {
  const clean = (url || "").trim();
  if (!clean) return "";
  if (clean.length <= SHORTEN_THRESHOLD) return clean;
  if (clean.startsWith(`${baseUrl}/s/`) || clean.startsWith(`${baseUrl}/t/`)) {
    return clean;
  }

  try {
    const code = await db.shortLinks.getOrCreate(clean);
    if (code) {
      return `${baseUrl}/s/${code}`;
    }
  } catch (err) {
    console.error("[WA-notify] shortenUrl failed:", err);
  }
  return clean;
}

/**
 * Resolve a local `/uploads/...` URL to a verified file path inside UPLOADS_DIR.
 */
function resolveLocalAttachment(
  attachmentUrl?: string | null,
  originalName?: string | null
): LocalAttachment | null {
  if (!attachmentUrl) return null;
  const clean = attachmentUrl.trim();
  if (!clean.startsWith("/uploads/")) {
    console.warn(`[WA-notify] Skipping non-local attachment URL: ${clean}`);
    return null;
  }

  let filename = path.basename(clean);
  try {
    filename = decodeURIComponent(filename);
  } catch {
    // keep raw filename if malformed percent encoding
  }
  if (!filename) return null;

  const filePath = path.join(UPLOADS_DIR, filename);
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      console.warn(`[WA-notify] Attachment is empty or not a file: ${filePath}`);
      return null;
    }
    if (stat.size > MAX_WA_MEDIA_BYTES) {
      console.warn(
        `[WA-notify] Attachment exceeds 16MB WA limit (${(stat.size / 1024 / 1024).toFixed(1)}MB): ${filePath}`
      );
      return null;
    }
    return {
      filePath,
      originalName: (originalName || filename).trim(),
    };
  } catch (err) {
    console.warn(`[WA-notify] Attachment file not found on disk: ${filePath}`, err);
    return null;
  }
}

/**
 * Replace a placeholder cleanly whether the template already includes a label
 * on the same line (e.g. `Teknisi: {technician}`) or places the token standalone
 * (e.g. `{technician}` on its own or appended inline).
 */
function replaceSmartField(
  text: string,
  token: string,
  value: string,
  standaloneLabel: string,
  bareWhenStandalone = false
): string {
  const escaped = token.replace(/[{}]/g, "\\$&");
  const lines = text.split("\n");
  const out: string[] = [];

  // Handle standalone label with trailing bold marker: "• *Titik Lokasi*" -> "• *Titik Lokasi:*"
  const formatLabel = (label: string) =>
    label.endsWith("*") ? `${label.slice(0, -1)}:*` : `${label}:`;

  for (const line of lines) {
    const tokenRegex = new RegExp(escaped, "g");
    if (!tokenRegex.test(line)) {
      out.push(line);
      continue;
    }

    // Case 1: Line contains ONLY this token (e.g. "{notes}" or "{link}")
    if (line.trim() === token) {
      if (value) {
        out.push(bareWhenStandalone ? value : `${formatLabel(standaloneLabel)} ${value}`);
      }
      // If empty, drop the entire blank line cleanly
      continue;
    }

    // Case 2: Token appears after an explicit label on the same line (e.g. "• *Teknisi:* {technician}")
    const beforeToken = line.slice(0, line.indexOf(token));
    const hasInlineLabel = /:\*?\s*$/.test(beforeToken);
    if (hasInlineLabel) {
      out.push(line.replace(new RegExp(escaped, "g"), value || "-"));
      continue;
    }

    // Case 3: Token appended inline after another field
    const replacement = value ? `\n${formatLabel(standaloneLabel)} ${value}` : "";
    out.push(line.replace(new RegExp(escaped, "g"), replacement));
  }

  return out.join("\n");
}

/**
 * Render all supported WhatsApp template variables cleanly:
 * {id}, {type}, {customerName}, {address}, {phone}, {detail},
 * {location}, {report}, {notes}, {technician}, {media}, {link}
 */
export function renderTicketTemplate(
  template: string,
  ticket: NotificationTicket,
  technicianNames: string[],
  options: {
    origin?: string;
    mode: "new" | "closed";
    shortLocationUrl?: string;
    mediaUrls?: string[];
    omitMediaText?: boolean;
  }
): string {
  const baseUrl = resolveBaseUrl(options.origin);
  const displayId = String(ticket.external_id ?? ticket.id);
  const typeLabel = formatTicketType(ticket.type);
  const detail =
    ticket.type === "installation"
      ? (ticket.package_name ?? "")
      : (ticket.issue ?? "").toUpperCase();

  const locationUrl = (options.shortLocationUrl ?? ticket.location_url ?? "").trim();
  const ticketLink = `${baseUrl}/t/${displayId}`;

  const notesValue = (
    options.mode === "closed"
      ? (ticket.technician_notes || ticket.notes || "")
      : (ticket.notes || ticket.technician_notes || "")
  ).trim();

  const mediaList = options.omitMediaText
    ? []
    : (options.mediaUrls ??
        [ticket.attachment_url, ticket.report_attachment_url]
          .filter((u): u is string => Boolean(u && u.trim()))
          .map((u) => toAbsoluteUrl(u.trim(), baseUrl)));

  let rendered = template
    .replace(/\{type\}/g, typeLabel)
    .replace(/\{id\}/g, displayId)
    .replace(/\{customerName\}/g, (ticket.customer_name || "-").toUpperCase())
    .replace(/\{address\}/g, (ticket.address || "-").toUpperCase())
    .replace(/\{phone\}/g, ticket.phone || "-")
    .replace(/\{detail\}/g, detail || "-")
    .replace(/\{report\}/g, ticket.report || "-");

  rendered = replaceSmartField(
    rendered,
    "{technician}",
    technicianNames.join(", "),
    "• *Teknisi*"
  );
  rendered = replaceSmartField(rendered, "{location}", locationUrl, "• *Titik Lokasi*");
  rendered = replaceSmartField(rendered, "{notes}", notesValue, "• *Catatan*");
  rendered = replaceSmartField(
    rendered,
    "{media}",
    mediaList.join("\n"),
    "• *Lampiran*"
  );
  rendered = replaceSmartField(
    rendered,
    "{link}",
    ticketLink,
    "• *Tautan Tiket*",
    true
  );

  return rendered
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Send a WhatsApp notification; if a local supporting file is attached,
 * send the file directly with the notification text as its caption:
 *  - Images & Videos: sent inline with caption (video falls back to document if codec fails)
 *  - Other files (PDF, DOCX, XLSX, ZIP, TXT, audio, etc.): sent as document with caption
 */
async function sendNotification(
  target: string,
  message: string,
  attachment: LocalAttachment | null,
  fallbackUrl?: string,
  defaultSuffix: "g.us" | "c.us" = "g.us"
): Promise<void> {
  if (!_client) {
    console.log("[WA-notify] Client not connected — skipping send.");
    return;
  }

  const chatId = target.includes("@") ? target : `${target}@${defaultSuffix}`;

  if (attachment) {
    try {
      await ensureMediaSendPatch(_client);
      const { MessageMedia } = _require("whatsapp-web.js");
      const media = MessageMedia.fromFilePath(attachment.filePath);
      if (!media.mimetype) {
        media.mimetype = "application/octet-stream";
      }
      if (attachment.originalName) {
        media.filename = attachment.originalName;
      }

      const isImage = /^image\/(jpeg|jpg|png|webp|gif)$/i.test(media.mimetype);
      const isVideo = /^video\/(mp4|webm|3gpp|quicktime)$/i.test(media.mimetype);
      const sendInline = isImage || isVideo;

      const sendWithMode = async (asDocument: boolean) => {
        const sendOpts: Record<string, unknown> = {
          sendMediaAsDocument: asDocument,
          sendSeen: false,
        };

        if (message.length <= MAX_WA_CAPTION_LEN) {
          sendOpts.caption = message;
          await _client.sendMessage(chatId, media, sendOpts);
        } else {
          sendOpts.caption = `📎 ${attachment.originalName}`;
          await _client.sendMessage(chatId, media, sendOpts);
          await _client.sendMessage(chatId, message, { sendSeen: false });
        }
      };

      console.log(
        `[WA-notify] Sending ${sendInline ? (isVideo ? "video" : "image") : "document"} "${attachment.originalName}" (${media.mimetype}) with caption to ${chatId}`
      );

      try {
        await sendWithMode(!sendInline);
      } catch (inlineErr) {
        // If inline video/image fails (e.g. unsupported video codec in headless Chromium),
        // retry as document with caption before falling back to plain text.
        if (sendInline) {
          console.warn(
            `[WA-notify] Inline media send failed for "${attachment.originalName}", retrying as document:`,
            inlineErr
          );
          await sendWithMode(true);
        } else {
          throw inlineErr;
        }
      }
      return;
    } catch (mediaErr) {
      console.error(
        `[WA-notify] Failed to send attachment (${attachment.originalName}), falling back to text:`,
        mediaErr
      );
      const fallbackMsg = fallbackUrl
        ? `${message}\n*Lampiran*  : ${fallbackUrl}`
        : message;
      await _client.sendMessage(chatId, fallbackMsg, { sendSeen: false });
      return;
    }
  }

  await _client.sendMessage(chatId, message, { sendSeen: false });
}

/**
 * Send personal WhatsApp notifications to each technician who has a valid phone number.
 * Deduplicates chatIds and isolates failures so one bad number never blocks others.
 */
async function sendToTechniciansPersonal(
  techUsers: ResolvedUser[],
  message: string,
  attachment: LocalAttachment | null,
  fallbackUrl: string | undefined,
  ticketLabel: string
): Promise<number> {
  const sentChatIds = new Set<string>();
  let sentCount = 0;

  for (const tech of techUsers) {
    const chatId = normalizePhoneToChatId(tech.phone);
    if (!chatId) {
      console.log(
        `[WA-notify] Skip personal WA for ${tech.name} (#${ticketLabel}) — no valid phone number.`
      );
      continue;
    }
    if (sentChatIds.has(chatId)) continue;
    sentChatIds.add(chatId);

    try {
      await sendNotification(chatId, message, attachment, fallbackUrl, "c.us");
      sentCount++;
      console.log(
        `[WA-notify] Personal notification sent to ${tech.name} (${chatId}) for #${ticketLabel}`
      );
    } catch (err) {
      console.error(
        `[WA-notify] Failed personal notification to ${tech.name} (${chatId}) for #${ticketLabel}:`,
        err
      );
    }
  }

  return sentCount;
}

// ═════════════════════════════════════════════════════════════════════════════
// PUBLIC NOTIFICATION HELPERS
// ═════════════════════════════════════════════════════════════════════════════

export async function sendNewTicketNotification(
  ticket: NotificationTicket,
  technicianIds: (string | number)[],
  options: NotifyOptions = {}
): Promise<void> {
  if (!_client) return;

  try {
    const groupId = await getSetting("whatsapp_group");
    const techUsers = await resolveUsers(technicianIds);
    const hasPersonalTargets = techUsers.some((u) => Boolean(normalizePhoneToChatId(u.phone)));
    if (!groupId && !hasPersonalTargets) return;

    let templateKey = "template_maintenance";
    if (ticket.type === "installation") {
      templateKey = "template_installation";
    } else if (ticket.type === "dismantle") {
      templateKey = "template_dismantle";
    }

    const template = await getSetting(templateKey);
    if (!template) return;

    const baseUrl = resolveBaseUrl(options.origin);
    const names = techUsers.map((u) => u.name).filter(Boolean);

    const shortLocationUrl = ticket.location_url
      ? await shortenUrl(ticket.location_url, baseUrl)
      : "";

    const localAttachment = resolveLocalAttachment(
      ticket.attachment_url,
      ticket.attachment_name
    );

    const fallbackAttachmentUrl = ticket.attachment_url
      ? await shortenUrl(toAbsoluteUrl(ticket.attachment_url, baseUrl), baseUrl)
      : "";

    let message = renderTicketTemplate(template, ticket, names, {
      origin: options.origin,
      mode: "new",
      shortLocationUrl,
      mediaUrls: fallbackAttachmentUrl ? [fallbackAttachmentUrl] : [],
      omitMediaText: Boolean(localAttachment),
    });

    if (options.isReminder) {
      message = `*[REMINDER]*\n${message}`;
    }

    const ticketLabel = String(ticket.external_id ?? ticket.id);

    // 1. Send to WhatsApp group (if configured)
    if (groupId) {
      try {
        await sendNotification(
          groupId,
          message,
          localAttachment,
          fallbackAttachmentUrl || undefined,
          "g.us"
        );
        console.log(
          `[WA-notify] ${options.isReminder ? "Reminder" : "New-ticket"} group notification sent for #${ticketLabel}${localAttachment ? ` (with file: ${localAttachment.originalName})` : ""}`
        );
      } catch (groupErr) {
        console.error(`[WA-notify] Group notification failed for #${ticketLabel}:`, groupErr);
      }
    }

    // 2. Send personal WhatsApp notification to each tagged/assigned technician
    if (techUsers.length) {
      await sendToTechniciansPersonal(
        techUsers,
        message,
        localAttachment,
        fallbackAttachmentUrl || undefined,
        ticketLabel
      );
    }
  } catch (err) {
    console.error("[WA-notify] sendNewTicketNotification failed:", err);
  }
}

/**
 * Send personal WhatsApp notification to technicians newly tagged/assigned
 * on an existing ticket (via PATCH / PUT).
 */
export async function sendTechnicianAssignedNotification(
  ticket: NotificationTicket,
  newlyAssignedIds: (string | number)[],
  allAssignedIds: (string | number)[],
  options: NotifyOptions = {}
): Promise<void> {
  if (!_client || !newlyAssignedIds.length) return;

  try {
    let templateKey = "template_maintenance";
    if (ticket.type === "installation") {
      templateKey = "template_installation";
    } else if (ticket.type === "dismantle") {
      templateKey = "template_dismantle";
    }

    const template = await getSetting(templateKey);
    if (!template) return;

    const [targetTechs, allTechs] = await Promise.all([
      resolveUsers(newlyAssignedIds),
      resolveUsers(allAssignedIds),
    ]);
    if (!targetTechs.length) return;

    const baseUrl = resolveBaseUrl(options.origin);
    const allNames = allTechs.map((u) => u.name).filter(Boolean);

    const shortLocationUrl = ticket.location_url
      ? await shortenUrl(ticket.location_url, baseUrl)
      : "";

    const localAttachment = resolveLocalAttachment(
      ticket.attachment_url,
      ticket.attachment_name
    );

    const fallbackAttachmentUrl = ticket.attachment_url
      ? await shortenUrl(toAbsoluteUrl(ticket.attachment_url, baseUrl), baseUrl)
      : "";

    const message = renderTicketTemplate(template, ticket, allNames, {
      origin: options.origin,
      mode: "new",
      shortLocationUrl,
      mediaUrls: fallbackAttachmentUrl ? [fallbackAttachmentUrl] : [],
      omitMediaText: Boolean(localAttachment),
    });

    await sendToTechniciansPersonal(
      targetTechs,
      message,
      localAttachment,
      fallbackAttachmentUrl || undefined,
      String(ticket.external_id ?? ticket.id)
    );
  } catch (err) {
    console.error("[WA-notify] sendTechnicianAssignedNotification failed:", err);
  }
}

export async function sendTicketClosedNotification(
  ticket: NotificationTicket,
  technicianIds: (string | number)[],
  options: NotifyOptions = {}
): Promise<void> {
  if (!_client) return;

  try {
    const groupId = await getSetting("whatsapp_group");
    if (!groupId) return;

    const template = await getSetting("template_closed");
    if (!template) return;

    const baseUrl = resolveBaseUrl(options.origin);
    const techUsers = await resolveUsers(technicianIds);
    const names = techUsers.map((u) => u.name).filter(Boolean);

    const shortLocationUrl = ticket.location_url
      ? await shortenUrl(ticket.location_url, baseUrl)
      : "";

    const localAttachment = resolveLocalAttachment(
      ticket.report_attachment_url,
      ticket.report_attachment_name
    );

    const fallbackMediaUrls: string[] = [];
    if (ticket.report_attachment_url) {
      fallbackMediaUrls.push(
        await shortenUrl(toAbsoluteUrl(ticket.report_attachment_url, baseUrl), baseUrl)
      );
    }

    const message = renderTicketTemplate(template, ticket, names, {
      origin: options.origin,
      mode: "closed",
      shortLocationUrl,
      mediaUrls: fallbackMediaUrls,
      omitMediaText: Boolean(localAttachment),
    });

    await sendNotification(
      groupId,
      message,
      localAttachment,
      fallbackMediaUrls[0],
      "g.us"
    );

    console.log(
      `[WA-notify] Closed notification sent for #${ticket.external_id ?? ticket.id}${localAttachment ? ` (with file: ${localAttachment.originalName})` : ""}`
    );
  } catch (err) {
    console.error("[WA-notify] sendTicketClosedNotification failed:", err);
  }
}
