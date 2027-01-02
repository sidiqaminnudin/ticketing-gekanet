export type UserRole = 'admin' | 'technician' | 'vendor' | 'supervisor' | 'superuser';

export interface User {
  id: string;
  username: string;
  role: UserRole;
  name: string;
  phone?: string;
}

export type TicketType = 'installation' | 'maintenance' | 'dismantle';
export type TicketStatus = 'open' | 'in-progress' | 'completed' | 'cancelled';

export interface Ticket {
  id: string;
  displayId?: number; // Human-readable sequential ID (1, 2, 3, ...)
  type: TicketType;
  status: TicketStatus;
  customerName: string;
  customerId?: number | string | null; // FK ke customers (hasil sinkron eBilling)
  billingTag?: string | null;          // Tag billing opsional, mis. GEKA / GECONNECT
  address: string;
  phone: string;
  issue?: string; // for maintenance
  package?: string; // for installation
  technicianId?: string;
  assignedTechnicianIds?: string[];
  locationUrl?: string;
  attachmentUrl?: string;
  attachmentName?: string;
  createdAt: string;
  completedAt?: string;
  report?: string;
  reportAttachmentUrl?: string;
  reportAttachmentName?: string;
  notes?: string;
  technicianNotes?: string;
  billingEntered?: boolean;
}

export interface AppSettings {
  whatsappGroup?: string;
  templateInstallation?: string;
  templateMaintenance?: string;
  templateDismantle?: string;
  templateClosed?: string;
  mediaRetentionDays?: number;
}

/** Pelanggan hasil sinkron eBilling (autocomplete form tiket) */
export interface Customer {
  id: number;
  customerCode?: string | null;
  name: string;
  phone?: string | null;
  phone2?: string | null;
  address?: string | null;
  packageName?: string | null;
  subscriptionStatus?: string | null; // On / Off
  routerName?: string | null;
  locationName?: string | null;
  coordinates?: string | null;
  billingTag?: string | null;
  syncedAt?: string | null;
}

export interface CustomerHistory {
  customer: Customer;
  totalTickets: number;
  byType: { maintenance: number; installation: number; dismantle: number };
  last30Days: number;
  last90Days: number;
  activeTickets: number;
  lastTicketAt?: string | null;
  recentTickets: Array<{
    id: string;
    externalId?: number;
    type: TicketType;
    status: TicketStatus;
    issue?: string | null;
    package?: string | null;
    billingTag?: string | null;
    createdAt: string;
    completedAt?: string | null;
  }>;
}

/** Baris laporan pelanggan sering bermasalah (GET /customers/problematic) */
export interface ProblematicCustomer {
  id: number;
  customerCode?: string | null;
  name: string;
  phone?: string | null;
  address?: string | null;
  packageName?: string | null;
  subscriptionStatus?: string | null; // On / Off
  billingTag?: string | null;
  ticketCount: number;
  activeCount: number;
  byType: { maintenance: number; installation: number; dismantle: number };
  lastTicketAt?: string | null;
  lastIssue?: string | null;
}

/** Kandidat sync balik titik lokasi tiket → eBilling (GET /customers/location-candidates) */
export interface LocationCandidate {
  id: number;
  name: string;
  customerCode?: string | null;
  phone?: string | null;
  address?: string | null;
  packageName?: string | null;
  subscriptionStatus?: string | null;
  billingTag?: string | null;
  location: string; // "lat,lng" dari tiket terbaru
  reason: 'empty' | 'far'; // kosong/default, atau jarak > 1 km
  currentPoint?: string | null; // titik billing saat ini
  distanceMeters?: number | null;
  pointCount: number;
  ticketCount: number;
  lastTicketAt?: string | null;
}

/** Sumber billing eBilling (Pengaturan → Billing); password tidak pernah dikirim API */
export interface BillingSource {
  id: number;
  tag: string;
  account: string;
  username: string;
  isActive: boolean;
  customerCount?: number | null;
  lastCheckedAt?: string | null;
  lastSyncedAt?: string | null;
  lastSyncStatus?: string | null; // ok / skipped / error
  lastSyncMessage?: string | null;
  createdAt?: string;
  updatedAt?: string;
}
