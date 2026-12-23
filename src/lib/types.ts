/* Type-only, so it is erased at compile time — rbac.ts imports Role
   back from here, and a cycle of types is not a cycle at runtime. */
import type { Permission } from './rbac.js'

/* ============================================================
   Altier Properties — domain model
   ============================================================ */

/**
 * Five roles, one list. The first four are staff — people who work on the
 * portfolio and occupy a paid seat. 'tenant' is a portal login for a
 * renter or guest: it reads that one person's own agreement, charges and
 * documents, and it is not a seat. Keeping it in the same list means
 * there is one membership table, and therefore one place where access is
 * decided rather than two that can disagree.
 */
export type Role = 'owner' | 'manager' | 'staff' | 'accountant' | 'tenant'

/** The four that count against a subscription's seats. */
export const STAFF_ROLES = ['owner', 'manager', 'accountant', 'staff'] as const
export type StaffRole = typeof STAFF_ROLES[number]

export type PropertyStatus =
  | 'available'
  | 'occupied'
  | 'reserved'
  | 'maintenance'
  | 'inactive'

export type PropertyType =
  | 'apartment'
  | 'house'
  | 'villa'
  | 'serviced'
  | 'short_stay'
  | 'commercial'

/**
 * How a property earns.
 *  - `long_term`  fixed-term lease: a start, an end, a renewal decision
 *  - `rental`     open-ended rental: rolling monthly until the tenant gives
 *                 notice, with several months paid up front so a tenant
 *                 cannot leave after one or two and strand the owner
 *  - `short_stay` nightly, Airbnb-style
 */
export type TenancyMode = 'long_term' | 'rental' | 'short_stay'

export interface Address {
  line1: string
  district: string
  city: string
  country: string
  /** Normalised 0–1 coords used by the schematic portfolio map. */
  x: number
  y: number
  /**
   * Where the home actually is, in WGS 84 — a real pin on a real map.
   *
   * Null until somebody drops one. Both or neither: half a coordinate
   * is a point in the ocean off Ghana, and the schema refuses it.
   */
  lat: number | null
  lng: number | null
}

export interface OccupancySpell {
  id: string
  clientName: string
  from: string
  to: string | null
  mode: TenancyMode
  revenue: number
}

export const DOCUMENT_CATEGORIES = [
  'lease', 'title', 'insurance', 'inspection', 'compliance', 'invoice', 'id', 'other',
] as const
export type DocumentCategory = typeof DOCUMENT_CATEGORIES[number]

/** The most one file may weigh. The host refuses anything much larger. */
export const MAX_FILE_BYTES = 4 * 1024 * 1024
export const FILE_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
}

export interface PropertyDocument {
  id: string
  name: string
  category: DocumentCategory
  sizeKb: number
  uploadedAt: string
  uploadedBy: string
  /** False for a record that names a paper nobody has attached. */
  hasFile: boolean
}

export interface Property {
  id: string
  code: string
  name: string
  type: PropertyType
  mode: TenancyMode
  status: PropertyStatus
  address: Address
  bedrooms: number
  bathrooms: number
  sizeSqm: number
  amenities: string[]
  /** Monthly rent for long lets; nightly rate for short stays. */
  price: number
  currency: string
  managerId: string
  rating: number
  /** ISO date the unit frees up — drives "becoming available" views. */
  availableFrom: string | null
  acquiredOn: string
  yieldPct: number
  notes: string
  photoSeed: number
  /** The client record of whoever owns it, when it is managed for them. */
  landlordId: string | null
  /** What the manager keeps of rent collected, as a percentage. */
  managementFeePct: number
  documents: PropertyDocument[]
  occupancyHistory: OccupancySpell[]
  maintenanceNotes: string[]
}

export type ClientKind = 'tenant' | 'guest' | 'corporate' | 'owner'

export interface CommunicationEntry {
  id: string
  channel: 'email' | 'call' | 'sms' | 'note' | 'portal'
  direction: 'inbound' | 'outbound'
  subject: string
  preview: string
  at: string
  author: string
}

export interface Client {
  id: string
  name: string
  kind: ClientKind
  email: string
  phone: string
  nationality: string
  since: string
  status: 'active' | 'past' | 'prospect'
  propertyIds: string[]
  idDocuments: PropertyDocument[]
  notes: string
  emergencyContact: string
  communications: CommunicationEntry[]
  lifetimeValue: number
  rating: number
}

export type BookingStatus =
  | 'upcoming'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'pending'

export type BookingSource = 'direct' | 'airbnb' | 'booking_com' | 'agency' | 'corporate'

export interface Booking {
  id: string
  reference: string
  propertyId: string
  clientId: string
  mode: TenancyMode
  status: BookingStatus
  start: string
  /** `null` on an open-ended rental — it runs until notice is given. */
  end: string | null
  /** Nightly for short stays, monthly for leases and rentals. */
  rate: number
  deposit: number
  /** Months of rent taken up front. Open-ended rentals require several. */
  advanceMonths: number
  /** Rent is paid through to this date; the advance tops it up. */
  paidThrough: string | null
  /** Notice the tenant must give before leaving. */
  noticeDays: number
  guests: number
  source: BookingSource
  /** The times of day arrival and departure are expected. */
  checkIn: string
  checkOut: string
  /**
   * When they actually arrived and actually left, or null.
   *
   * Separate from `start` and `end`, which are what was agreed. A guest
   * who arrives a day late or leaves a week early should not have the
   * agreement rewritten around them — the dates stand, and these say what
   * happened against them.
   */
  arrivedOn: string | null
  departedOn: string | null
  /** Notice, once given, and the day they said they will go. */
  noticeGivenOn: string | null
  leavingOn: string | null
  notes: string
  createdAt: string
}

export type InvoiceStatus = 'paid' | 'pending' | 'overdue' | 'upcoming' | 'partial'

export type ChargeType =
  | 'rent'
  | 'advance'
  | 'booking'
  | 'deposit'
  | 'utilities'
  | 'service_fee'
  | 'late_fee'
  | 'maintenance_recharge'
  /**
   * Money owed back to the client, as a positive amount that counts the
   * other way. Raised when a settlement finds that a charge bought days
   * nobody stayed — the original charge is never rewritten, because a
   * bill that quietly changes after it was sent is not a bill.
   */
  | 'credit_note'

export interface Invoice {
  id: string
  number: string
  propertyId: string
  clientId: string
  bookingId: string | null
  type: ChargeType
  issuedOn: string
  dueOn: string
  amount: number
  /**
   * The period this charge pays for — inclusive start, exclusive end.
   * Revenue is recognised across it day by day, so a quarterly advance is
   * earned over its three months and a stay that runs across a month
   * boundary lands partly in each. Deposits carry a period but are never
   * recognised; they are the tenant's money.
   */
  earnsFrom: string
  earnsTo: string
  paidAmount: number
  status: InvoiceStatus
  /** How and when the latest payment on it was made. */
  method: PaymentMethod | null
  paidOn: string | null
  memo: string
  /** Every movement of money on it, oldest first, voided ones included. */
  payments: PaymentEntry[]
}

/** How money moved. Named, so a route can check one against the list. */
export const PAYMENT_METHODS = ['mobile_money', 'bank_transfer', 'cash', 'card', 'cheque'] as const
/**
 * The first five are how money arrives. The other two move none: a charge
 * settled out of the deposit already held, and one offset by a credit note.
 */
export type PaymentMethod = typeof PAYMENT_METHODS[number] | 'deposit' | 'credit'

export interface PaymentEntry {
  id: string
  /** 'refund' is part of a deposit handed back. */
  kind: 'payment' | 'refund'
  /** RCT for money in, RFD for money out, ADJ where none moved. */
  number: string
  amount: number
  method: PaymentMethod
  /** The network or bank, where one is worth naming. */
  provider: string
  /** The transaction id printed on the other side's message or slip. */
  reference: string
  note: string
  paidOn: string
  recordedBy: string
  voided: { by: string; reason: string } | null
}

/** Charges somebody raises by hand; the rest follow from an agreement. */
export const MANUAL_CHARGES = ['utilities', 'service_fee', 'late_fee', 'maintenance_recharge'] as const
export type ManualCharge = typeof MANUAL_CHARGES[number]

export const EXPENSE_CATEGORIES = [
  'utilities', 'security', 'cleaning', 'repairs', 'insurance', 'rates_taxes',
  'commission', 'legal', 'supplies', 'other',
] as const
export type ExpenseCategory = typeof EXPENSE_CATEGORIES[number]

/** Money spent on a unit, besides repairs logged as jobs. */
export interface Expense {
  id: string
  propertyId: string
  category: ExpenseCategory
  description: string
  vendor: string
  reference: string
  amount: number
  spentOn: string
  recordedBy: string
}

/** The letterhead: what a receipt, a statement or an agreement prints. */
export interface Business {
  name: string
  phone: string
  email: string
  address: string
  tin: string
  /** How tenants pay, in the landlord's own words. */
  paymentDetails: string
}

export const MAINTENANCE_CATEGORIES = [
  'plumbing', 'electrical', 'hvac', 'appliance', 'structural', 'cleaning', 'safety', 'grounds',
] as const
export type MaintenanceCategory = typeof MAINTENANCE_CATEGORIES[number]

export type MaintenancePriority = 'urgent' | 'high' | 'medium' | 'low'
export type MaintenanceStatus =
  | 'reported'
  | 'scheduled'
  | 'in_progress'
  | 'awaiting_parts'
  | 'completed'

export interface MaintenanceEvent {
  at: string
  label: string
  by: string
}

export interface MaintenanceRequest {
  id: string
  reference: string
  propertyId: string
  title: string
  description: string
  category: MaintenanceCategory
  priority: MaintenancePriority
  status: MaintenanceStatus
  vendor: string
  trade: string
  assigneeId: string
  reportedBy: string
  reportedOn: string
  dueOn: string
  completedOn: string | null
  estimatedCost: number
  actualCost: number | null
  /** The tenant who reported it through the portal, when one did. */
  clientId: string | null
  timeline: MaintenanceEvent[]
}

export type NotificationKind =
  | 'payment_due'
  | 'payment_overdue'
  | 'lease_expiry'
  | 'check_in'
  | 'check_out'
  | 'vacancy'
  | 'maintenance'
  | 'document'
  | 'system'

export type NotificationPriority = 'critical' | 'high' | 'normal' | 'low'

export interface AppNotification {
  id: string
  kind: NotificationKind
  priority: NotificationPriority
  title: string
  body: string
  createdAt: string
  read: boolean
  entity: { type: 'property' | 'client' | 'invoice' | 'booking' | 'maintenance'; id: string } | null
  actionLabel: string | null
}

export interface TeamMember {
  id: string
  name: string
  role: Role
  title: string
  email: string
  phone: string
  since: string
  /**
   * Which properties this person works on.
   *
   * Only meaningful for a manager or staff member: an owner and an
   * accountant see the whole workspace, so an empty list means "all" for
   * them and "nothing yet" for the other two. The database reads the same
   * assignments to decide what their queries return, so this is the list,
   * not a copy of it.
   */
  propertyIds?: string[]
}

export interface ReminderSettings {
  rentDueLeadDays: number
  leaseExpiryLeadDays: number
  checkInLeadHours: number
  vacancyAlertDays: number
  maintenanceLeadDays: number
}

/**
 * The bootstrap payload: everything the app needs in one response.
 *
 * At this portfolio's size the whole dataset is kilobytes, so the client
 * holds it and every selector in derive.ts keeps working over plain arrays.
 * Notifications are absent because they are derived, not stored.
 */
export interface Portfolio {
  properties: Property[]
  clients: Client[]
  bookings: Booking[]
  invoices: Invoice[]
  maintenance: MaintenanceRequest[]
  team: TeamMember[]
  reminders: ReminderSettings
  expenses: Expense[]
  business: Business
  /** Which alerts this person has read or cleared. The alerts themselves
   *  are derived; only whether somebody looked at one is stored. */
  reads: Array<{ id: string; dismissed: boolean }>
  /**
   * What each role reaches in this workspace — the product's defaults
   * with whatever the workspace has changed laid over them. Carried here
   * because every screen that gates on a permission already holds the
   * portfolio, and a second fetch would be a second thing to go stale.
   */
  permissions?: Partial<Record<Role, Permission[]>>
}
