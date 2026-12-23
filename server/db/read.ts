/* ------------------------------------------------------------------ *
 * Reader — the inverse of the seeder.
 *
 * Reassembles the relational rows into the nested domain objects the app
 * already works with, so derive.ts and every page keep operating on plain
 * arrays. The whole portfolio is kilobytes; loading it in one pass costs
 * less than the round trips per-page queries would need.
 * ------------------------------------------------------------------ */

import { and, asc, desc, eq, inArray, isNotNull, ne } from 'drizzle-orm'
import { DEFAULT_REMINDERS, DEFAULT_TIMEZONE, EMPTY_BUSINESS } from '../../src/lib/defaults.js'
import { dayIn } from '../../src/lib/dates.js'
import { chargeSign, invoiceStatusOn, propertyStatusOn } from '../../src/lib/derive.js'
import { paidThroughOf } from '../../src/lib/create.js'
import { matrixFrom } from '../workspace.js'
import { together } from './together.js'
import type { Db } from './client.js'
import * as t from './schema.js'
import type {
  Booking, Client, Expense, Invoice, MaintenanceRequest, Portfolio, Property,
  PropertyDocument, ReminderSettings, TeamMember,
} from '../../src/lib/types.js'

/** Postgres `time` comes back as HH:MM:SS; the domain uses HH:MM. */
const hhmm = (v: string) => v.slice(0, 5)

/** Groups child rows by their parent id in one pass. */
function groupBy<T, K extends keyof T>(rows: T[], key: K) {
  const map = new Map<string, T[]>()
  for (const row of rows) {
    const id = row[key] as unknown as string
    const list = map.get(id)
    if (list) list.push(row)
    else map.set(id, [row])
  }
  return map
}

/**
 * Everything one workspace can see, as the person asking sees it.
 *
 * The organization is named on every top-level query, and the database
 * narrows each one again through its own policies — to the workspace, and
 * within it to the properties this membership reaches. So a manager with
 * three properties assigned gets three properties and the charges against
 * them, from the same code that gives an owner the whole portfolio. The
 * filter here is not the protection; it is what makes the query say out
 * loud what it is for.
 */
export async function readPortfolio(
  db: Db,
  organizationId: string,
  /** The workspace's calendar day, which decides what is overdue. */
  today: string = dayIn(DEFAULT_TIMEZONE),
  /** Whose read and unread notifications to include. */
  memberId: string | null = null,
): Promise<Portfolio> {
  /* One statement, not twenty-three: see together.ts. */
  const {
    teamRows, propertyRows, amenityRows, noteRows, propertyDocRows, spellRows,
    clientRows, clientPropertyRows, clientDocRows, commRows, bookingRows, invoiceRows,
    requestRows, eventRows, settingsRows, assignmentRows, paymentRows, expenseRows,
    propertyFileRows, clientFileRows, businessRows, readRows, permissionRows,
  } = await together(db, {
    /* Staff only. A tenant's portal login is a membership too, and it does
       not belong on the team list. */
    teamRows: db.select({
      id: t.organizationMembers.id,
      name: t.profiles.name,
      role: t.organizationMembers.role,
      title: t.organizationMembers.title,
      email: t.profiles.email,
      phone: t.profiles.phone,
      since: t.organizationMembers.since,
    })
      .from(t.organizationMembers)
      .innerJoin(t.profiles, eq(t.profiles.id, t.organizationMembers.profileId))
      .where(and(
        eq(t.organizationMembers.organizationId, organizationId),
        ne(t.organizationMembers.role, 'tenant'),
      ))
      .orderBy(asc(t.organizationMembers.id)),
    propertyRows: db.select().from(t.properties)
      .where(eq(t.properties.organizationId, organizationId))
      .orderBy(asc(t.properties.id)),
    amenityRows: db.select().from(t.propertyAmenities).where(eq(t.propertyAmenities.organizationId, organizationId)).orderBy(asc(t.propertyAmenities.amenity)),
    noteRows: db.select().from(t.propertyNotes).where(eq(t.propertyNotes.organizationId, organizationId)).orderBy(asc(t.propertyNotes.position)),
    propertyDocRows: db.select().from(t.propertyDocuments).where(eq(t.propertyDocuments.organizationId, organizationId)).orderBy(asc(t.propertyDocuments.id)),
    spellRows: db.select().from(t.occupancySpells).where(eq(t.occupancySpells.organizationId, organizationId)).orderBy(asc(t.occupancySpells.id)),
    clientRows: db.select().from(t.clients)
      .where(eq(t.clients.organizationId, organizationId))
      .orderBy(asc(t.clients.id)),
    clientPropertyRows: db.select().from(t.clientProperties).where(eq(t.clientProperties.organizationId, organizationId)),
    clientDocRows: db.select().from(t.clientDocuments).where(eq(t.clientDocuments.organizationId, organizationId)).orderBy(asc(t.clientDocuments.id)),
    commRows: db.select().from(t.communications).where(eq(t.communications.organizationId, organizationId)).orderBy(asc(t.communications.at)),
    bookingRows: db.select().from(t.bookings)
      .where(eq(t.bookings.organizationId, organizationId))
      .orderBy(asc(t.bookings.id)),
    invoiceRows: db.select().from(t.invoices).where(eq(t.invoices.organizationId, organizationId)),
    requestRows: db.select().from(t.maintenanceRequests)
      .where(eq(t.maintenanceRequests.organizationId, organizationId))
      .orderBy(asc(t.maintenanceRequests.id)),
    eventRows: db.select().from(t.maintenanceEvents).where(eq(t.maintenanceEvents.organizationId, organizationId)).orderBy(asc(t.maintenanceEvents.position)),
    settingsRows: db.select().from(t.reminderSettings)
      .where(eq(t.reminderSettings.organizationId, organizationId)).limit(1),
    assignmentRows: db.select().from(t.memberProperties).where(inArray(t.memberProperties.memberId,
      db.select({ id: t.organizationMembers.id }).from(t.organizationMembers)
        .where(eq(t.organizationMembers.organizationId, organizationId)))),
    paymentRows: db.select().from(t.payments).where(eq(t.payments.organizationId, organizationId))
      .orderBy(asc(t.payments.paidOn), asc(t.payments.createdAt), asc(t.payments.id)),
    expenseRows: db.select().from(t.expenses).where(eq(t.expenses.organizationId, organizationId))
      .orderBy(desc(t.expenses.spentOn), asc(t.expenses.id)),
    /* Which documents have a file, and never the files. */
    propertyFileRows: db.select({ id: t.documentFiles.propertyDocumentId }).from(t.documentFiles)
      .where(and(eq(t.documentFiles.organizationId, organizationId), isNotNull(t.documentFiles.propertyDocumentId))),
    clientFileRows: db.select({ id: t.documentFiles.clientDocumentId }).from(t.documentFiles)
      .where(and(eq(t.documentFiles.organizationId, organizationId), isNotNull(t.documentFiles.clientDocumentId))),
    businessRows: db.select().from(t.organizations).where(eq(t.organizations.id, organizationId)).limit(1),
    /* Nobody in particular has read nothing. */
    readRows: db.select({ id: t.notificationReads.notificationId, dismissed: t.notificationReads.dismissed })
        .from(t.notificationReads).where(eq(t.notificationReads.memberId, memberId ?? '')),
    /* What each role reaches here. Every screen that gates on it already
       has the portfolio in hand. */
    permissionRows: db.select().from(t.rolePermissions).where(eq(t.rolePermissions.organizationId, organizationId)),
  })
  const permissions = matrixFrom(permissionRows)

  const amenities = groupBy(amenityRows, 'propertyId')
  const notes = groupBy(noteRows, 'propertyId')
  const propertyDocs = groupBy(propertyDocRows, 'propertyId')
  const spells = groupBy(spellRows, 'propertyId')
  const clientProps = groupBy(clientPropertyRows, 'clientId')
  const clientDocs = groupBy(clientDocRows, 'clientId')
  const comms = groupBy(commRows, 'clientId')
  const events = groupBy(eventRows, 'requestId')
  const assignments = groupBy(assignmentRows, 'memberId')

  const invoicesOn = groupBy(invoiceRows, 'bookingId')
  const paymentsOn = groupBy(paymentRows, 'invoiceId')
  const filed = new Set([...propertyFileRows, ...clientFileRows].map((f) => f.id))

  const asDocument = (d: typeof propertyDocRows[number] | typeof clientDocRows[number]): PropertyDocument => ({
    id: d.id, name: d.name, category: d.category,
    sizeKb: d.sizeKb, uploadedAt: d.uploadedAt, uploadedBy: d.uploadedBy, hasFile: filed.has(d.id),
  })

  const agreementsOn = groupBy(bookingRows, 'propertyId')
  const standing = new Map(propertyRows.map((p) => [p.id, propertyStatusOn(
    p.status, p.availableFrom,
    (agreementsOn.get(p.id) ?? []).map((b) => ({
      status: b.status, arrivedOn: b.arrivedOn, departedOn: b.departedOn, end: b.endsOn, leavingOn: b.leavingOn,
    })),
    today,
  )]))

  const properties: Property[] = propertyRows.map((p) => ({
    id: p.id, code: p.code, name: p.name, type: p.type, mode: p.mode,
    status: standing.get(p.id)!.status,
    address: {
      line1: p.addressLine1, district: p.district, city: p.city,
      country: p.country, x: p.mapX, y: p.mapY,
      lat: p.latitude, lng: p.longitude,
    },
    bedrooms: p.bedrooms, bathrooms: p.bathrooms, sizeSqm: p.sizeSqm,
    amenities: (amenities.get(p.id) ?? []).map((a) => a.amenity),
    price: p.price, currency: 'UGX', managerId: p.managerId, rating: p.rating,
    availableFrom: standing.get(p.id)!.availableFrom, acquiredOn: p.acquiredOn,
    yieldPct: p.yieldPct, notes: p.notes, photoSeed: p.photoSeed,
    landlordId: p.landlordId, managementFeePct: p.managementFeePct,
    documents: (propertyDocs.get(p.id) ?? []).map(asDocument),
    occupancyHistory: (spells.get(p.id) ?? []).map((h) => ({
      id: h.id, clientName: h.clientName, from: h.startsOn, to: h.endsOn,
      mode: h.mode, revenue: h.revenue,
    })),
    maintenanceNotes: (notes.get(p.id) ?? []).map((n) => n.note),
  }))

  const collectedFrom = new Map<string, number>()
  for (const i of invoiceRows) {
    if (i.type === 'deposit') continue
    collectedFrom.set(i.clientId, (collectedFrom.get(i.clientId) ?? 0) + chargeSign(i.type) * i.paidAmount)
  }

  const clients: Client[] = clientRows.map((c) => ({
    id: c.id, name: c.name, kind: c.kind, email: c.email, phone: c.phone,
    nationality: c.nationality, since: c.since, status: c.status,
    propertyIds: (clientProps.get(c.id) ?? []).map((cp) => cp.propertyId),
    idDocuments: (clientDocs.get(c.id) ?? []).map(asDocument),
    notes: c.notes, emergencyContact: c.emergencyContact,
    // Newest first, matching how the client record renders the thread.
    communications: (comms.get(c.id) ?? [])
      .map((m) => ({
        id: m.id, channel: m.channel, direction: m.direction,
        subject: m.subject, preview: m.preview, at: m.at, author: m.author,
      }))
      /* Ties broken on id, which encodes the time it was written. The
         comparator never returned 0, so several notes from one day came
         back in whatever order the sort happened to leave them. */
      .sort((a, b) => (a.at !== b.at ? (a.at < b.at ? 1 : -1) : (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))),
    /* What this client has actually paid, net of anything returned and
       not counting deposits, which are theirs — read off the charges this
       viewer can see. The column it replaces was written once, from the
       request, and never again: forgeable on the way in, frozen after,
       and summed across units a scoped manager could not otherwise see. */
    lifetimeValue: collectedFrom.get(c.id) ?? 0,
    rating: c.rating,
  }))

  const bookings: Booking[] = bookingRows.map((b) => ({
    id: b.id, reference: b.reference, propertyId: b.propertyId, clientId: b.clientId,
    mode: b.mode, status: b.status, start: b.startsOn, end: b.endsOn,
    rate: b.rate, deposit: b.deposit, advanceMonths: b.advanceMonths,
    /* Derived from the charges: the end of the unbroken run of
       periods paid in full. */
    paidThrough: paidThroughOf((invoicesOn.get(b.id) ?? []) as unknown as Invoice[], b.id), noticeDays: b.noticeDays, guests: b.guests,
    source: b.source, checkIn: hhmm(b.checkIn), checkOut: hhmm(b.checkOut),
    arrivedOn: b.arrivedOn, departedOn: b.departedOn,
    noticeGivenOn: b.noticeGivenOn, leavingOn: b.leavingOn,
    notes: b.notes, createdAt: b.createdAt,
  }))

  const invoices: Invoice[] = invoiceRows
    .map((i) => ({
      id: i.id, number: i.number, propertyId: i.propertyId, clientId: i.clientId,
      bookingId: i.bookingId, type: i.type, issuedOn: i.issuedOn, dueOn: i.dueOn,
      amount: i.amount, earnsFrom: i.earnsFrom, earnsTo: i.earnsTo,
      paidAmount: i.paidAmount,
      /* Read off the calendar rather than the column — the column is
         whatever was true when the charge was last written, and nothing
         ever wrote 'overdue' as days went by. */
      status: invoiceStatusOn(i, today), method: i.method,
      paidOn: i.paidOn, memo: i.memo,
      payments: (paymentsOn.get(i.id) ?? []).map((p) => ({
        id: p.id, kind: p.kind, number: p.number, amount: p.amount, method: p.method,
        provider: p.provider, reference: p.reference, note: p.note, paidOn: p.paidOn,
        recordedBy: p.recordedBy,
        voided: p.voidedAt ? { by: p.voidedBy, reason: p.voidReason } : null,
      })),
    }))
    // Newest due first, and in one order every time.
    .sort((a, b) => (a.dueOn !== b.dueOn ? (a.dueOn < b.dueOn ? 1 : -1) : a.number < b.number ? 1 : -1))

  const maintenance: MaintenanceRequest[] = requestRows.map((m) => ({
    id: m.id, reference: m.reference, propertyId: m.propertyId, title: m.title,
    description: m.description, category: m.category, priority: m.priority,
    status: m.status, vendor: m.vendor, trade: m.trade, assigneeId: m.assigneeId,
    reportedBy: m.reportedBy, reportedOn: m.reportedOn, dueOn: m.dueOn,
    completedOn: m.completedOn, estimatedCost: m.estimatedCost, actualCost: m.actualCost, clientId: m.clientId,
    timeline: (events.get(m.id) ?? []).map((e) => ({ at: e.at, label: e.label, by: e.by })),
  }))

  const team: TeamMember[] = teamRows.map((m) => ({
    id: m.id, name: m.name, role: m.role, title: m.title,
    email: m.email, phone: m.phone, since: m.since,
    propertyIds: (assignments.get(m.id) ?? []).map((a) => a.propertyId),
  }))

  /* A tenant portal login cannot read the workspace's reminder settings —
     those are the landlord's alert timings, and no business of theirs.
     The defaults stand in, because every screen that reads this expects
     an object and refusing the whole portfolio over an absent settings
     row would lock a tenant out of their own records. */
  const org = businessRows[0]
  const shared = {
    properties, clients, bookings, invoices, maintenance, team, permissions,
    expenses: expenseRows.map((e): Expense => ({
      id: e.id, propertyId: e.propertyId, category: e.category as Expense['category'],
      description: e.description, vendor: e.vendor, reference: e.reference,
      amount: e.amount, spentOn: e.spentOn, recordedBy: e.recordedBy,
    })),
    business: org ? {
      name: org.name, phone: org.phone, email: org.email,
      address: org.address, tin: org.tin, paymentDetails: org.paymentDetails,
    } : EMPTY_BUSINESS,
    reads: readRows,
  }

  const s = settingsRows[0]
  if (!s) {
    return { ...shared, reminders: DEFAULT_REMINDERS }
  }

  const reminders: ReminderSettings = {
    rentDueLeadDays: s.rentDueLeadDays,
    leaseExpiryLeadDays: s.leaseExpiryLeadDays,
    checkInLeadHours: s.checkInLeadHours,
    vacancyAlertDays: s.vacancyAlertDays,
    maintenanceLeadDays: s.maintenanceLeadDays,
  }

  return { ...shared, reminders }
}
