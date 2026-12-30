/**
 * api/v1/routes/tickets.ts
 * ========================
 * RESTful Ticketing module — v1 API (SQLite-backed).
 *
 * Endpoints:
 *   GET    /api/v1/tickets                     — List tickets (filtered by role)
 *   POST   /api/v1/tickets                     — Create a new ticket
 *   GET    /api/v1/tickets/:id                 — Get a single ticket
 *   PUT    /api/v1/tickets/:id                 — Full update of a ticket
 *   PATCH  /api/v1/tickets/:id                 — Partial update / status change
 *   POST   /api/v1/tickets/:id/resolve-location — Resolve shortened Google Maps URL
 *   POST   /api/v1/tickets/:id/resend-notification — Resend WhatsApp notification
 *   DELETE /api/v1/tickets/:id                 — Delete a ticket (admin/superuser only)
 */

import { Router, Response } from "express";
import axios from "axios";
import {
  requireAuth,
  requireRole,
  AuthRequest,
} from "../middleware/auth.js";

// @ts-ignore
import db from "../../../database.js";
// @ts-ignore
import {
  sendNewTicketNotification,
  sendTechnicianAssignedNotification,
  sendTicketClosedNotification,
} from "../../../services/wa-notify.js";

const router = Router();

// ─── Helpers ──────────────────────────────────────────────────────────────────
const ok = (res: Response, data: unknown, meta?: object) =>
  res.json({ status: "success", data, ...meta });

const fail = (res: Response, status: number, message: string) =>
  res.status(status).json({ status: "error", message });

function splitIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function getRequestOrigin(req: AuthRequest): string | undefined {
  const headerOrigin = req.headers.origin;
  if (typeof headerOrigin === "string" && headerOrigin) {
    return headerOrigin;
  }
  const host = req.get("host");
  if (host) {
    return `${req.protocol}://${host}`;
  }
  return undefined;
}

async function resolveShortUrl(url: string): Promise<string> {
  if (!url) return url;
  const isShortened =
    url.includes("goo.gl") ||
    url.includes("maps.app.goo.gl") ||
    url.includes("bit.ly") ||
    url.includes("t.co") ||
    url.includes("tinyurl.com");

  if (!isShortened) return url;

  try {
    const response = await axios.get(url, {
      maxRedirects: 5,
      validateStatus: (status) => status >= 200 && status < 400,
    });
    return response.request?.res?.responseUrl || url;
  } catch (err: unknown) {
    console.error("[API] URL resolve error:", err);
    return url;
  }
}

function toIsoUtc(val: unknown): string | undefined {
  if (!val) return undefined;
  if (val instanceof Date) return val.toISOString();
  const s = String(val).trim();
  if (!s) return undefined;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    return `${s.replace(" ", "T")}Z`;
  }
  return s;
}

function toUpperText(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed ? trimmed.toUpperCase() : null;
}

function mapTicket(row: any): any {
  if (!row) return row;
  const rawCustomerName = row.customer_name ?? row.customerName ?? "";
  const rawAddress = row.address ?? "";
  const rawIssue = row.issue ?? undefined;
  return {
    id: String(row.id),
    externalId: row.external_id ?? row.id,
    displayId: row.external_id ?? row.id,
    type: row.type,
    status: row.status,
    customerName: typeof rawCustomerName === "string" ? rawCustomerName.toUpperCase() : "",
    customerId: row.customer_id ?? row.customerId ?? null,
    billingTag: row.billing_tag ?? row.billingTag ?? null,
    address: typeof rawAddress === "string" ? rawAddress.toUpperCase() : "",
    phone: row.phone ?? "",
    issue: typeof rawIssue === "string" ? rawIssue.toUpperCase() : undefined,
    package: row.package_name ?? row.package ?? undefined,
    locationUrl: row.location_url ?? row.locationUrl ?? undefined,
    notes: row.notes ?? undefined,
    technicianNotes: row.technician_notes ?? row.technicianNotes ?? undefined,
    report: row.report ?? undefined,
    billingEntered: Boolean(row.billing_entered ?? row.billingEntered ?? false),
    attachmentUrl: row.attachment_url ?? row.attachmentUrl ?? undefined,
    attachmentName: row.attachment_name ?? row.attachmentName ?? undefined,
    reportAttachmentUrl: row.report_attachment_url ?? row.reportAttachmentUrl ?? undefined,
    reportAttachmentName: row.report_attachment_name ?? row.reportAttachmentName ?? undefined,
    createdBy: row.created_by ?? row.createdBy ?? undefined,
    createdAt: toIsoUtc(row.created_at ?? row.createdAt),
    updatedAt: toIsoUtc(row.updated_at ?? row.updatedAt),
    completedAt: toIsoUtc(row.completed_at ?? row.completedAt),
    assignedTechnicianIds: Array.isArray(row.assigned_technician_ids)
      ? row.assigned_technician_ids.map(String)
      : splitIds(row.assigned_technician_ids),
    attachments: row.attachments ?? undefined,
  };
}

// ─── Full column list ─────────────────────────────────────────────────────────
const TICKET_COLS = `
  t.id, t.external_id, t.type, t.status,
  t.customer_name, t.customer_id, t.billing_tag, t.address, t.phone,
  t.package_name, t.issue, t.report,
  t.location_url, t.notes, t.technician_notes,
  t.attachment_url, t.attachment_name,
  t.report_attachment_url, t.report_attachment_name,
  t.billing_entered, t.completed_at,
  t.created_by, t.created_at, t.updated_at
`.trim();

/** Normalisasi tag billing: trim + uppercase, kosong → null. */
function normalizeBillingTag(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  const tag = String(val).trim().toUpperCase();
  return tag || null;
}

/**
 * Bila customer_id diberikan, verifikasi pelanggan ada dan lengkapi field
 * snapshot yang kosong (nama/alamat/telepon/tag) dari data customers.
 * Mengembalikan { customer } atau { error } (→ 400 di pemanggil).
 */
async function resolveCustomerSnapshot(
  customerId: unknown,
  fields: { customer_name?: unknown; address?: unknown; phone?: unknown; billing_tag?: unknown }
): Promise<{ customer: any | null; error?: string }> {
  if (customerId === undefined || customerId === null || customerId === "") {
    return { customer: null };
  }
  const rows = await db.query(
    `SELECT c.id, c.name, c.address, c.phone, bs.tag AS billing_tag
     FROM customers c
     JOIN billing_sources bs ON bs.id = c.billing_source_id
     WHERE c.id = ?`,
    [customerId]
  );
  if (!rows.length) return { customer: null, error: `Customer ${customerId} not found.` };
  const c = rows[0];
  if (!fields.customer_name) fields.customer_name = c.name;
  if (!fields.address) fields.address = c.address;
  if (!fields.phone) fields.phone = c.phone;
  if (!fields.billing_tag) fields.billing_tag = c.billing_tag;
  return { customer: c };
}

// ─── GET /api/v1/tickets ──────────────────────────────────────────────────────
router.get(
  "/",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const hasPagination = req.query.limit !== undefined || req.query.page !== undefined;
      const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10));
      const limit = hasPagination
        ? Math.min(10000, Math.max(1, parseInt(String(req.query.limit ?? "200"), 10)))
        : 0;
      const offset = hasPagination ? (page - 1) * limit : 0;

      const filters: string[] = [];
      const params: unknown[] = [];

      const role = req.user!.role;
      const userId = req.user!.userId;

      if (role === "technician" || role === "vendor") {
        filters.push(`(
          (t.status = 'open' AND NOT EXISTS (
            SELECT 1 FROM ticket_technicians tt2 WHERE tt2.ticket_id = t.id
          ))
          OR EXISTS (
            SELECT 1 FROM ticket_technicians tt WHERE tt.ticket_id = t.id AND tt.user_id = ?
          )
        )`);
        params.push(userId);
      }

      if (req.query.status) {
        filters.push(`t.status = ?`);
        params.push(req.query.status);
      }
      if (req.query.type) {
        filters.push(`t.type = ?`);
        params.push(req.query.type);
      }

      const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";

      const limitClause = hasPagination ? `LIMIT ? OFFSET ?` : "";
      const sql = `
        SELECT
          ${TICKET_COLS},
          group_concat(tt.user_id, ',') AS assigned_technician_ids
        FROM tickets t
        LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
        ${where}
        GROUP BY t.id
        ORDER BY t.created_at DESC, t.id DESC
        ${limitClause}
      `;

      const countSql = `
        SELECT COUNT(DISTINCT t.id) AS total
        FROM tickets t
        LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
        ${where}
      `;

      const queryParams = hasPagination ? [...params, limit, offset] : params;
      const [rows, countRows] = await Promise.all([
        db.query(sql, queryParams),
        db.query(countSql, params),
      ]);

      const total = Number(countRows[0]?.total ?? 0);
      const tickets = rows.map((r: any) => mapTicket(r));
      const effectiveLimit = hasPagination ? limit : Math.max(total, 1);

      ok(res, tickets, {
        pagination: {
          page,
          limit: effectiveLimit,
          total,
          pages: Math.ceil(total / effectiveLimit),
        },
      });
    } catch (err) {
      console.error("[API] GET /tickets error:", err);
      fail(res, 500, "Failed to fetch tickets.");
    }
  }
);

// ─── GET /api/v1/tickets/:id ──────────────────────────────────────────────────
router.get(
  "/:id",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const rows = await db.query(
        `SELECT
           ${TICKET_COLS},
           group_concat(tt.user_id, ',') AS assigned_technician_ids
         FROM tickets t
         LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
         WHERE t.id = ?
         GROUP BY t.id`,
        [req.params.id]
      );

      if (!rows.length) {
        fail(res, 404, `Ticket ${req.params.id} not found.`);
        return;
      }

      const rawTicket = {
        ...rows[0],
        assigned_technician_ids: splitIds(rows[0].assigned_technician_ids),
      };

      const attachments = await db.query(
        `SELECT id, url, original_name, mime_type, created_at
         FROM ticket_attachments WHERE ticket_id = ? ORDER BY created_at`,
        [req.params.id]
      );
      rawTicket.attachments = attachments;

      ok(res, mapTicket(rawTicket));
    } catch (err) {
      console.error("[API] GET /tickets/:id error:", err);
      fail(res, 500, "Failed to fetch ticket.");
    }
  }
);

// ─── POST /api/v1/tickets ─────────────────────────────────────────────────────
router.post(
  "/",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const b = req.body ?? {};

    const type = b.type;
    let customer_name = toUpperText(b.customer_name ?? b.customerName);
    let address = toUpperText(b.address);
    let phone = b.phone;
    const customer_id = b.customer_id ?? b.customerId ?? null;
    let billing_tag = normalizeBillingTag(b.billing_tag ?? b.billingTag);
    const package_name = b.package_name ?? b.package;
    const issue = toUpperText(b.issue);
    let location_url = b.location_url ?? b.locationUrl;
    const notes = b.notes ?? null;
    const technician_notes = b.technician_notes ?? b.technicianNotes;
    const attachment_url = b.attachment_url ?? b.attachmentUrl ?? null;
    const attachment_name = b.attachment_name ?? b.attachmentName ?? null;
    const assigned_technician_ids =
      b.assigned_technician_ids ?? b.assignedTechnicianIds ?? [];
    const created_by = b.created_by ?? b.createdBy;

    if (!type) {
      fail(res, 400, "type is required.");
      return;
    }

    const validTypes = ["installation", "maintenance", "dismantle"];
    if (!validTypes.includes(type)) {
      fail(res, 400, `type must be one of: ${validTypes.join(", ")}`);
      return;
    }

    try {
      // Lengkapi snapshot dari pelanggan billing bila customer_id diberikan
      const snapshot = { customer_name, address, phone, billing_tag };
      const { error: custError } = await resolveCustomerSnapshot(customer_id, snapshot);
      if (custError) {
        fail(res, 400, custError);
        return;
      }
      customer_name = toUpperText(snapshot.customer_name);
      address = toUpperText(snapshot.address);
      phone = snapshot.phone;
      billing_tag = normalizeBillingTag(snapshot.billing_tag);

      if (!customer_name || !address) {
        fail(res, 400, "customer_name and address are required (or provide customer_id).");
        return;
      }

      if (location_url) {
        location_url = await resolveShortUrl(location_url);
      }

      const now = new Date().toISOString();
      const insertRows = await db.query(
        `INSERT INTO tickets
           (created_at, updated_at, type, status, customer_name, customer_id,
            billing_tag, address, phone,
            package_name, issue, location_url, notes, technician_notes,
            attachment_url, attachment_name, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING
           id, external_id, type, status, customer_name, customer_id, billing_tag,
           address, phone,
           package_name, issue, location_url, notes, technician_notes,
           attachment_url, attachment_name,
           report_attachment_url, report_attachment_name,
           billing_entered, completed_at,
           created_by, created_at, updated_at`,
        [
          now,
          now,
          type,
          "open",
          customer_name,
          customer_id === "" ? null : customer_id,
          billing_tag,
          address,
          phone ?? "",
          package_name || null,
          issue || null,
          location_url || null,
          notes || null,
          technician_notes || null,
          attachment_url || null,
          attachment_name || null,
          req.user?.username ?? created_by ?? "api",
        ]
      );

      const ticket = insertRows[0];

      const ids: string[] = Array.isArray(assigned_technician_ids)
        ? assigned_technician_ids.map(String)
        : splitIds(assigned_technician_ids);

      for (const uid of ids) {
        await db.query(
          `INSERT OR IGNORE INTO ticket_technicians (ticket_id, user_id) VALUES (?, ?)`,
          [ticket.id, uid]
        );
      }
      ticket.assigned_technician_ids = ids;

      await db.logs.add(
        "TICKET_CREATE",
        req.user?.username ?? created_by ?? "api",
        `Created ticket #${ticket.external_id} for ${customer_name}`
      );

      // WhatsApp notification (fire-and-forget)
      sendNewTicketNotification(ticket, ids, {
        origin: getRequestOrigin(req),
      }).catch(console.error);

      res.status(201).json({ status: "success", data: mapTicket(ticket) });
    } catch (err) {
      console.error("[API] POST /tickets error:", err);
      fail(res, 500, "Failed to create ticket.");
    }
  }
);

// ─── PATCH /api/v1/tickets/:id ────────────────────────────────────────────────
router.patch(
  "/:id",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { id } = req.params;
    const b = req.body ?? {};

    let locationUrl = b.location_url ?? b.locationUrl;
    if (locationUrl) {
      locationUrl = await resolveShortUrl(locationUrl);
    }

    const rawCustomerName = b.customer_name ?? b.customerName;
    const rawAddress = b.address;
    const rawIssue = b.issue;

    const bodyNorm: Record<string, unknown> = {
      ...b,
      customer_name:
        typeof rawCustomerName === "string" ? rawCustomerName.trim().toUpperCase() : rawCustomerName,
      address:
        typeof rawAddress === "string" ? rawAddress.trim().toUpperCase() : rawAddress,
      issue:
        typeof rawIssue === "string" ? rawIssue.trim().toUpperCase() : rawIssue,
      package_name: b.package_name ?? b.package,
      location_url: locationUrl,
      notes: b.notes,
      technician_notes: b.technician_notes ?? b.technicianNotes,
      attachment_url: b.attachment_url ?? b.attachmentUrl,
      attachment_name: b.attachment_name ?? b.attachmentName,
      report_attachment_url: b.report_attachment_url ?? b.reportAttachmentUrl,
      report_attachment_name: b.report_attachment_name ?? b.reportAttachmentName,
      billing_entered: b.billing_entered ?? b.billingEntered,
      completed_at: b.completed_at ?? b.completedAt,
      customer_id: b.customer_id ?? b.customerId,
      billing_tag: b.billing_tag ?? b.billingTag,
      assigned_technician_ids:
        b.assigned_technician_ids ?? b.assignedTechnicianIds,
    };

    const allowed = [
      "status",
      "type",
      "customer_name",
      "address",
      "phone",
      "package_name",
      "issue",
      "report",
      "location_url",
      "notes",
      "technician_notes",
      "attachment_url",
      "attachment_name",
      "report_attachment_url",
      "report_attachment_name",
      "billing_entered",
      "completed_at",
      "customer_id",
      "billing_tag",
    ];

    // customer_id baru: verifikasi + lengkapi snapshot kosong dari pelanggan
    if (bodyNorm.customer_id) {
      const snapshot = {
        customer_name: bodyNorm.customer_name,
        address: bodyNorm.address,
        phone: bodyNorm.phone,
        billing_tag: bodyNorm.billing_tag,
      };
      try {
        const { error: custError } = await resolveCustomerSnapshot(bodyNorm.customer_id, snapshot);
        if (custError) {
          fail(res, 400, custError);
          return;
        }
      } catch (err) {
        console.error("[API] PATCH /tickets/:id customer lookup error:", err);
        fail(res, 500, "Failed to update ticket.");
        return;
      }
      if (bodyNorm.customer_name === undefined && snapshot.customer_name)
        bodyNorm.customer_name = toUpperText(snapshot.customer_name);
      if (bodyNorm.address === undefined && snapshot.address)
        bodyNorm.address = toUpperText(snapshot.address);
      if (bodyNorm.phone === undefined && snapshot.phone)
        bodyNorm.phone = snapshot.phone;
      if (!bodyNorm.billing_tag && snapshot.billing_tag)
        bodyNorm.billing_tag = snapshot.billing_tag;
    }
    if (bodyNorm.customer_id === "") bodyNorm.customer_id = null;
    if (bodyNorm.billing_tag !== undefined)
      bodyNorm.billing_tag = normalizeBillingTag(bodyNorm.billing_tag);

    const setClauses: string[] = [];
    const params: unknown[] = [];

    for (const field of allowed) {
      if (bodyNorm[field] !== undefined) {
        setClauses.push(`${field} = ?`);
        params.push(bodyNorm[field]);
      }
    }

    const assignedIds = bodyNorm.assigned_technician_ids;
    if (!setClauses.length && assignedIds === undefined) {
      fail(res, 400, "No updatable fields provided.");
      return;
    }

    try {
      // Enforce: closing a ticket requires an assigned executor
      if ((bodyNorm.status as string | undefined) === "completed") {
        let executorCount = 0;
        if (assignedIds !== undefined) {
          executorCount = Array.isArray(assignedIds)
            ? (assignedIds as string[]).length
            : splitIds(assignedIds as string).length;
        } else {
          const cnt = await db.query(
            `SELECT COUNT(*) AS total FROM ticket_technicians WHERE ticket_id = ?`,
            [id]
          );
          executorCount = Number(cnt[0]?.total ?? 0);
        }
        if (executorCount === 0) {
          fail(res, 400, "Tidak dapat menutup tiket: pilih minimal satu teknisi sebagai eksekutor.");
          return;
        }
      }

      if (setClauses.length) {
        setClauses.push(`updated_at = ?`);
        params.push(new Date().toISOString(), id);
        await db.query(
          `UPDATE tickets SET ${setClauses.join(", ")} WHERE id = ?`,
          params
        );
      }

      let newlyAssignedIds: string[] = [];
      if (assignedIds !== undefined) {
        const prevRows = await db.query(
          `SELECT user_id FROM ticket_technicians WHERE ticket_id = ?`,
          [id]
        );
        const prevSet = new Set(prevRows.map((r: any) => String(r.user_id)));

        await db.query(
          `DELETE FROM ticket_technicians WHERE ticket_id = ?`,
          [id]
        );
        const ids: string[] = Array.isArray(assignedIds)
          ? (assignedIds as string[]).map(String)
          : splitIds(assignedIds as string);
        for (const uid of ids) {
          await db.query(
            `INSERT OR IGNORE INTO ticket_technicians (ticket_id, user_id) VALUES (?, ?)`,
            [id, uid]
          );
          if (!prevSet.has(uid)) newlyAssignedIds.push(uid);
        }
      }

      const updatedBy = req.user?.username ?? req.body.updated_by ?? "api";
      await db.logs.add(
        "TICKET_UPDATE",
        updatedBy,
        `Updated ticket ${id}${req.body.status ? ` → status: ${req.body.status}` : ""}`
      );

      const rows = await db.query(
        `SELECT ${TICKET_COLS},
                group_concat(tt.user_id, ',') AS assigned_technician_ids
         FROM tickets t
         LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
         WHERE t.id = ? GROUP BY t.id`,
        [id]
      );

      if (!rows.length) {
        fail(res, 404, `Ticket ${id} not found.`);
        return;
      }

      const updatedTicket = {
        ...rows[0],
        assigned_technician_ids: splitIds(rows[0].assigned_technician_ids),
      };

      if (req.body.status === "completed" || b.status === "completed") {
        sendTicketClosedNotification(
          updatedTicket,
          updatedTicket.assigned_technician_ids,
          { origin: getRequestOrigin(req) }
        ).catch(console.error);
      } else if (
        newlyAssignedIds.length > 0 &&
        updatedTicket.status !== "completed" &&
        updatedTicket.status !== "cancelled"
      ) {
        sendTechnicianAssignedNotification(
          updatedTicket,
          newlyAssignedIds,
          updatedTicket.assigned_technician_ids,
          { origin: getRequestOrigin(req) }
        ).catch(console.error);
      }

      ok(res, mapTicket(updatedTicket));
    } catch (err) {
      console.error("[API] PATCH /tickets/:id error:", err);
      fail(res, 500, "Failed to update ticket.");
    }
  }
);

// ─── PUT /api/v1/tickets/:id ──────────────────────────────────────────────────
router.put(
  "/:id",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { id } = req.params;
    const allowed = [
      "status",
      "type",
      "customer_name",
      "address",
      "phone",
      "package_name",
      "issue",
      "report",
      "location_url",
      "notes",
      "technician_notes",
      "attachment_url",
      "attachment_name",
      "report_attachment_url",
      "report_attachment_name",
      "billing_entered",
      "completed_at",
      "customer_id",
      "billing_tag",
    ];

    if (req.body.customer_id === undefined && req.body.customerId !== undefined) {
      req.body.customer_id = req.body.customerId;
    }
    if (req.body.billing_tag === undefined && req.body.billingTag !== undefined) {
      req.body.billing_tag = req.body.billingTag;
    }
    if (req.body.customer_id === "") req.body.customer_id = null;
    if (req.body.billing_tag !== undefined) {
      req.body.billing_tag = normalizeBillingTag(req.body.billing_tag);
    }

    // customer_id baru: verifikasi + lengkapi snapshot kosong dari pelanggan
    if (req.body.customer_id) {
      const snapshot = {
        customer_name: req.body.customer_name,
        address: req.body.address,
        phone: req.body.phone,
        billing_tag: req.body.billing_tag,
      };
      try {
        const { error: custError } = await resolveCustomerSnapshot(req.body.customer_id, snapshot);
        if (custError) {
          fail(res, 400, custError);
          return;
        }
      } catch (err) {
        console.error("[API] PUT /tickets/:id customer lookup error:", err);
        fail(res, 500, "Failed to update ticket.");
        return;
      }
      if (req.body.customer_name === undefined && snapshot.customer_name)
        req.body.customer_name = snapshot.customer_name;
      if (req.body.address === undefined && snapshot.address)
        req.body.address = snapshot.address;
      if (req.body.phone === undefined && snapshot.phone)
        req.body.phone = snapshot.phone;
      if (!req.body.billing_tag && snapshot.billing_tag)
        req.body.billing_tag = normalizeBillingTag(snapshot.billing_tag);
    }

    const setClauses: string[] = [];
    const params: unknown[] = [];

    for (const field of allowed) {
      if (req.body[field] !== undefined) {
        let value = req.body[field];
        if (field === "location_url" && typeof value === "string" && value) {
          value = await resolveShortUrl(value);
        } else if (
          (field === "customer_name" || field === "address" || field === "issue") &&
          typeof value === "string"
        ) {
          value = value.trim().toUpperCase();
        }
        setClauses.push(`${field} = ?`);
        params.push(value);
      }
    }

    if (!setClauses.length && req.body.assigned_technician_ids === undefined) {
      fail(res, 400, "No updatable fields provided.");
      return;
    }

    try {
      if (req.body.status === "completed") {
        let executorCount = 0;
        if (req.body.assigned_technician_ids !== undefined) {
          executorCount = Array.isArray(req.body.assigned_technician_ids)
            ? req.body.assigned_technician_ids.length
            : splitIds(req.body.assigned_technician_ids).length;
        } else {
          const cnt = await db.query(
            `SELECT COUNT(*) AS total FROM ticket_technicians WHERE ticket_id = ?`,
            [id]
          );
          executorCount = Number(cnt[0]?.total ?? 0);
        }
        if (executorCount === 0) {
          fail(res, 400, "Tidak dapat menutup tiket: pilih minimal satu teknisi sebagai eksekutor.");
          return;
        }
      }

      if (setClauses.length) {
        setClauses.push(`updated_at = ?`);
        params.push(new Date().toISOString(), id);
        await db.query(
          `UPDATE tickets SET ${setClauses.join(", ")} WHERE id = ?`,
          params
        );
      }

      let newlyAssignedIds: string[] = [];
      if (req.body.assigned_technician_ids !== undefined) {
        const prevRows = await db.query(
          `SELECT user_id FROM ticket_technicians WHERE ticket_id = ?`,
          [id]
        );
        const prevSet = new Set(prevRows.map((r: any) => String(r.user_id)));

        await db.query(
          `DELETE FROM ticket_technicians WHERE ticket_id = ?`,
          [id]
        );
        const ids: string[] = Array.isArray(req.body.assigned_technician_ids)
          ? req.body.assigned_technician_ids.map(String)
          : splitIds(req.body.assigned_technician_ids);
        for (const uid of ids) {
          await db.query(
            `INSERT OR IGNORE INTO ticket_technicians (ticket_id, user_id) VALUES (?, ?)`,
            [id, uid]
          );
          if (!prevSet.has(uid)) newlyAssignedIds.push(uid);
        }
      }

      const updatedBy = req.user?.username ?? req.body.updated_by ?? "api";
      await db.logs.add("TICKET_UPDATE", updatedBy, `Full-updated ticket ${id}`);

      const rows = await db.query(
        `SELECT ${TICKET_COLS},
                group_concat(tt.user_id, ',') AS assigned_technician_ids
         FROM tickets t
         LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
         WHERE t.id = ? GROUP BY t.id`,
        [id]
      );

      if (!rows.length) {
        fail(res, 404, `Ticket ${id} not found.`);
        return;
      }

      const updatedTicket = {
        ...rows[0],
        assigned_technician_ids: splitIds(rows[0].assigned_technician_ids),
      };

      if (req.body.status === "completed") {
        sendTicketClosedNotification(
          updatedTicket,
          updatedTicket.assigned_technician_ids,
          { origin: getRequestOrigin(req) }
        ).catch(console.error);
      } else if (
        newlyAssignedIds.length > 0 &&
        updatedTicket.status !== "completed" &&
        updatedTicket.status !== "cancelled"
      ) {
        sendTechnicianAssignedNotification(
          updatedTicket,
          newlyAssignedIds,
          updatedTicket.assigned_technician_ids,
          { origin: getRequestOrigin(req) }
        ).catch(console.error);
      }

      ok(res, mapTicket(updatedTicket));
    } catch (err) {
      console.error("[API] PUT /tickets/:id error:", err);
      fail(res, 500, "Failed to update ticket.");
    }
  }
);

// ─── POST /api/v1/tickets/:id/resolve-location ───────────────────────────────
router.post(
  "/:id/resolve-location",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { id } = req.params;
    try {
      const rows = await db.query(
        `SELECT ${TICKET_COLS},
                group_concat(tt.user_id, ',') AS assigned_technician_ids
         FROM tickets t
         LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
         WHERE t.id = ?
         GROUP BY t.id`,
        [id]
      );

      if (!rows.length) {
        fail(res, 404, `Ticket ${id} not found.`);
        return;
      }

      const ticket = rows[0];
      if (!ticket.location_url) {
        fail(res, 400, "No location URL to resolve.");
        return;
      }

      const resolvedUrl = await resolveShortUrl(ticket.location_url);
      await db.query(
        `UPDATE tickets SET location_url = ?, updated_at = ? WHERE id = ?`,
        [resolvedUrl, new Date().toISOString(), id]
      );

      ticket.location_url = resolvedUrl;
      ok(res, mapTicket(ticket));
    } catch (err) {
      console.error("[API] POST /tickets/:id/resolve-location error:", err);
      fail(res, 500, "Failed to resolve ticket location.");
    }
  }
);

// ─── POST /api/v1/tickets/:id/resend-notification ────────────────────────────
router.post(
  "/:id/resend-notification",
  requireAuth,
  requireRole(["admin", "superuser", "supervisor"]),
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { id } = req.params;
    try {
      const rows = await db.query(
        `SELECT ${TICKET_COLS},
                group_concat(tt.user_id, ',') AS assigned_technician_ids
         FROM tickets t
         LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id
         WHERE t.id = ?
         GROUP BY t.id`,
        [id]
      );

      if (!rows.length) {
        fail(res, 404, `Ticket ${id} not found.`);
        return;
      }

      const ticket = rows[0];
      if (ticket.status !== "open") {
        fail(res, 400, "Notification can only be resent for open tickets.");
        return;
      }

      const techIds = splitIds(ticket.assigned_technician_ids);
      sendNewTicketNotification(ticket, techIds, {
        origin: getRequestOrigin(req),
        isReminder: true,
      }).catch(console.error);

      await db.logs.add(
        "TICKET_RESEND_NOTIF",
        req.user!.username,
        `Resent WhatsApp notification for ticket ${id}`
      );

      ok(res, { resent: true, ticketId: id });
    } catch (err) {
      console.error("[API] POST /tickets/:id/resend-notification error:", err);
      fail(res, 500, "Failed to resend notification.");
    }
  }
);

// ─── DELETE /api/v1/tickets/:id ───────────────────────────────────────────────
router.delete(
  "/:id",
  requireAuth,
  requireRole(["admin", "superuser"]),
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { id } = req.params;
    try {
      const result = await db.query(
        `DELETE FROM tickets WHERE id = ? RETURNING id`,
        [id]
      );

      if (!result.length) {
        fail(res, 404, `Ticket ${id} not found.`);
        return;
      }

      await db.logs.add("TICKET_DELETE", req.user!.username, `Deleted ticket ${id}`);

      ok(res, { deleted: true, id });
    } catch (err) {
      console.error("[API] DELETE /tickets/:id error:", err);
      fail(res, 500, "Failed to delete ticket.");
    }
  }
);

export default router;
