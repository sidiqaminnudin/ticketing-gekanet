/**
 * services/wa-notify.ts
 * ─────────────────────
 * Singleton holder for the whatsapp-web.js client.
 * Provides fire-and-forget notification helpers for ticket events.
 */

// @ts-ignore – database.js has no TS declarations
import db from "../database.js";

// ═════════════════════════════════════════════════════════════════════════════
// SINGLETON CLIENT
// ═════════════════════════════════════════════════════════════════════════════

let _client: any = null;

export function setWAClient(client: any): void {
  _client = client;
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
  report_attachment_url?: string | null;
}

export interface NotifyOptions {
  origin?: string;
  isReminder?: boolean;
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

async function resolveNames(userIds: (string | number)[]): Promise<string[]> {
  if (!userIds.length) return [];

  try {
    const placeholders = userIds.map(() => "?").join(", ");
    const rows = await db.query(
      `SELECT name FROM users WHERE id IN (${placeholders})`,
      userIds
    );
    return rows.map((r: any) => r.name as string);
  } catch {
    return [];
  }
}

async function send(groupId: string, message: string): Promise<void> {
  if (!_client) {
    console.log("[WA-notify] Client not connected — skipping send.");
    return;
  }

  const chatId = groupId.includes("@") ? groupId : `${groupId}@g.us`;
  await _client.sendMessage(chatId, message);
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
 * Render all supported WhatsApp template variables:
 * {id}, {type}, {customerName}, {address}, {phone}, {detail},
 * {location}, {report}, {notes}, {technician}, {media}, {link}
 */
export function renderTicketTemplate(
  template: string,
  ticket: NotificationTicket,
  technicianNames: string[],
  options: { origin?: string; mode: "new" | "closed" }
): string {
  const baseUrl = resolveBaseUrl(options.origin);
  const displayId = String(ticket.external_id ?? ticket.id);
  const typeLabel = formatTicketType(ticket.type);
  const detail =
    ticket.type === "installation"
      ? (ticket.package_name ?? "")
      : (ticket.issue ?? "");

  const locationStr = ticket.location_url
    ? `\nLokasi: ${ticket.location_url}`
    : "";

  const ticketLink = `${baseUrl}/?ticketId=${displayId}`;
  const linkStr = `\nLink Tiket: ${ticketLink}`;

  const notesValue =
    options.mode === "closed"
      ? (ticket.technician_notes || ticket.notes || "")
      : (ticket.notes || ticket.technician_notes || "");

  const mediaUrls = [ticket.attachment_url, ticket.report_attachment_url]
    .filter((u): u is string => Boolean(u && u.trim()))
    .map((u) => toAbsoluteUrl(u.trim(), baseUrl));
  const mediaStr = mediaUrls.length ? `\n${mediaUrls.join("\n")}` : "";

  return template
    .replace(/\{type\}/g, typeLabel)
    .replace(/\{id\}/g, displayId)
    .replace(/\{customerName\}/g, ticket.customer_name || "")
    .replace(/\{address\}/g, ticket.address || "")
    .replace(/\{phone\}/g, ticket.phone || "")
    .replace(/\{detail\}/g, detail)
    .replace(/\{location\}/g, locationStr)
    .replace(/\{report\}/g, ticket.report || "")
    .replace(/\{notes\}/g, notesValue)
    .replace(/\{technician\}/g, technicianNames.join(", "))
    .replace(/\{media\}/g, mediaStr)
    .replace(/\n?\{link\}/g, linkStr)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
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
    if (!groupId) return;

    let templateKey = "template_maintenance";
    if (ticket.type === "installation") {
      templateKey = "template_installation";
    } else if (ticket.type === "dismantle") {
      templateKey = "template_dismantle";
    }

    const template = await getSetting(templateKey);
    if (!template) return;

    const names = await resolveNames(technicianIds);
    let message = renderTicketTemplate(template, ticket, names, {
      origin: options.origin,
      mode: "new",
    });

    if (options.isReminder) {
      message = `[REMINDER] ${message}`;
    }

    await send(groupId, message);

    console.log(
      `[WA-notify] ${options.isReminder ? "Reminder" : "New-ticket"} notification sent for #${ticket.external_id ?? ticket.id}`
    );
  } catch (err) {
    console.error("[WA-notify] sendNewTicketNotification failed:", err);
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

    const names = await resolveNames(technicianIds);
    const message = renderTicketTemplate(template, ticket, names, {
      origin: options.origin,
      mode: "closed",
    });

    await send(groupId, message);

    console.log(
      `[WA-notify] Closed notification sent for #${ticket.external_id ?? ticket.id}`
    );
  } catch (err) {
    console.error("[WA-notify] sendTicketClosedNotification failed:", err);
  }
}
