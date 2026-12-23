/* ------------------------------------------------------------------ *
 * Notifications
 *
 * Derived, never stored. Every alert here is read off a record that
 * exists — a charge past its due date, a lease running out, an arrival
 * tomorrow — against the lead times in the workspace's reminder
 * settings. So an empty portfolio produces an empty list, and nothing
 * has to be cleaned up when a record changes.
 * ------------------------------------------------------------------ */

import { TODAY, dayOffset, daysBetween, iso } from './dates.js'
import { refundableOn } from './derive.js'
import { mediumDate, money } from './format.js'
import type {
  AppNotification, Booking, Client, Invoice, MaintenanceRequest, Property, ReminderSettings,
} from './types.js'

export function buildNotifications(
  properties: Property[],
  invoices: Invoice[],
  bookings: Booking[],
  maintenance: MaintenanceRequest[],
  clients: Client[],
  reminders: ReminderSettings,
): AppNotification[] {
  const today = iso(TODAY)
  const out: AppNotification[] = []
  const names = new Map([...properties, ...clients].map((x) => [x.id, x.name]))
  const nameOf = (id: string) => names.get(id) ?? 'Property'
  const clientOf = (id: string) => names.get(id) ?? 'Client'
  const inDaysText = (n: number) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`)
  const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`

  const byBooking = new Map<string, Invoice[]>()
  for (const inv of invoices) {
    if (!inv.bookingId) continue
    const list = byBooking.get(inv.bookingId)
    if (list) list.push(inv)
    else byBooking.set(inv.bookingId, [inv])
  }

  invoices.forEach((inv) => {
    const gap = daysBetween(today, inv.dueOn)
    /* A credit note is money going the other way. Running it through the
       rules below would have announced "payment due — 600,000 from Grace"
       for a refund she is owed, and then chased her for it. */
    if (inv.type === 'credit_note') {
      const owed = refundableOn(inv, byBooking.get(inv.bookingId ?? '') ?? [inv])
      if (owed > 0) {
        out.push({
          id: `n-refund-${inv.id}`, kind: 'payment_due', priority: 'normal',
          title: `Refund owed · ${money(owed)}`,
          body: `${clientOf(inv.clientId)} — ${nameOf(inv.propertyId)}. ${inv.memo}`,
          createdAt: inv.issuedOn, read: false,
          entity: { type: 'invoice', id: inv.id }, actionLabel: 'Record the refund',
        })
      }
      return
    }
    if (inv.status === 'overdue') {
      out.push({
        id: `n-late-${inv.id}`, kind: 'payment_overdue', priority: Math.abs(gap) > 14 ? 'critical' : 'high',
        title: `Payment overdue · ${money(inv.amount - inv.paidAmount)}`,
        body: `${clientOf(inv.clientId)} — ${nameOf(inv.propertyId)}. ${days(Math.abs(gap))} past due on ${inv.number}.`,
        createdAt: inv.dueOn, read: false, entity: { type: 'invoice', id: inv.id }, actionLabel: 'Chase payment',
      })
    } else if ((inv.status === 'pending' || inv.status === 'upcoming') && gap >= 0 && gap <= reminders.rentDueLeadDays) {
      out.push({
        id: `n-due-${inv.id}`, kind: 'payment_due', priority: gap <= 1 ? 'high' : 'normal',
        title: `${inv.type === 'rent' ? 'Rent' : 'Payment'} due ${inDaysText(gap)}`,
        body: `${money(inv.amount)} from ${clientOf(inv.clientId)} for ${nameOf(inv.propertyId)}.`,
        createdAt: dayOffset(-Math.max(0, reminders.rentDueLeadDays - gap)), read: false,
        entity: { type: 'invoice', id: inv.id }, actionLabel: 'Send reminder',
      })
    } else if (inv.status === 'partial') {
      out.push({
        id: `n-part-${inv.id}-${inv.paidAmount}`, kind: 'payment_due', priority: 'normal',
        title: `Part payment received · ${money(inv.paidAmount)} of ${money(inv.amount)}`,
        body: `${clientOf(inv.clientId)} — balance of ${money(inv.amount - inv.paidAmount)} outstanding on ${inv.number}.`,
        createdAt: inv.paidOn ?? inv.issuedOn, read: false, entity: { type: 'invoice', id: inv.id }, actionLabel: 'Review balance',
      })
    }
  })

  bookings.forEach((b) => {
    const inDays = daysBetween(today, b.start)
    const outDays = b.end ? daysBetween(today, b.end) : Number.POSITIVE_INFINITY
    const out_ = b.leavingOn ?? b.end
    if (b.status !== 'cancelled' && b.status !== 'pending' && !b.arrivedOn && !b.departedOn && inDays < 0) {
      out.push({
        id: `n-noshow-${b.id}`, kind: 'check_in', priority: 'high',
        title: `Not checked in · ${days(-inDays)} late`,
        body: `${clientOf(b.clientId)} was due at ${nameOf(b.propertyId)} on ${mediumDate(b.start)}. Check them in, or cancel ${b.reference}.`,
        createdAt: b.start, read: false, entity: { type: 'booking', id: b.id }, actionLabel: 'Open agreement',
      })
    }
    if (b.arrivedOn && !b.departedOn && out_ && b.mode !== 'long_term' && out_ < today) {
      out.push({
        id: `n-over-${b.id}`, kind: 'check_out', priority: 'high',
        title: `Not checked out · ${days(daysBetween(out_, today))} past departure`,
        body: `${clientOf(b.clientId)} was due to leave ${nameOf(b.propertyId)} on ${mediumDate(out_)}.`,
        createdAt: out_, read: false, entity: { type: 'booking', id: b.id }, actionLabel: 'Check out',
      })
    }
    if (b.leavingOn && !b.departedOn && b.leavingOn >= today) {
      out.push({
        id: `n-notice-${b.id}-${b.leavingOn}`, kind: 'vacancy', priority: 'normal',
        title: `Leaving ${inDaysText(daysBetween(today, b.leavingOn))} · notice given`,
        body: `${clientOf(b.clientId)} leaves ${nameOf(b.propertyId)} on ${mediumDate(b.leavingOn)}. Inspect it and start finding the next tenant.`,
        createdAt: b.noticeGivenOn ?? today, read: false, entity: { type: 'booking', id: b.id }, actionLabel: 'Open agreement',
      })
    }
    if (b.status !== 'cancelled' && b.status !== 'pending' && !b.arrivedOn && inDays >= 0 && inDays * 24 <= reminders.checkInLeadHours) {
      out.push({
        id: `n-in-${b.id}`, kind: 'check_in', priority: inDays === 0 ? 'high' : 'normal',
        title: `Check-in ${inDaysText(inDays)} · ${b.checkIn}`,
        body: `${clientOf(b.clientId)} arriving at ${nameOf(b.propertyId)} · ${b.guests} guest${b.guests > 1 ? 's' : ''} · ${b.reference}.`,
        createdAt: dayOffset(-1), read: false, entity: { type: 'booking', id: b.id }, actionLabel: 'Prepare arrival',
      })
    }
    if (b.arrivedOn && !b.departedOn && b.mode === 'short_stay' && outDays >= 0 && outDays * 24 <= reminders.checkInLeadHours) {
      out.push({
        id: `n-out-${b.id}`, kind: 'check_out', priority: 'normal',
        title: `Check-out ${inDaysText(outDays)} · ${b.checkOut}`,
        body: `${nameOf(b.propertyId)} — book the turnover clean for after ${clientOf(b.clientId)} departs.`,
        createdAt: dayOffset(0), read: false, entity: { type: 'booking', id: b.id }, actionLabel: 'Check out',
      })
    }
    if (b.mode === 'long_term' && b.arrivedOn && !b.departedOn && b.end && !b.leavingOn) {
      const expiry = daysBetween(today, b.end)
      if (expiry < 0) {
        out.push({
          id: `n-ended-${b.id}`, kind: 'lease_expiry', priority: 'high',
          title: `Lease ended ${days(-expiry)} ago`,
          body: `${clientOf(b.clientId)} is still at ${nameOf(b.propertyId)}. Agree a new term, or check them out.`,
          createdAt: b.end, read: false, entity: { type: 'booking', id: b.id }, actionLabel: 'Open agreement',
        })
      } else if (expiry >= 0 && expiry <= reminders.leaseExpiryLeadDays) {
        out.push({
          id: `n-lease-${b.id}`, kind: 'lease_expiry', priority: expiry <= 21 ? 'high' : 'normal',
          title: `Lease ends ${inDaysText(expiry)}`,
          body: `${clientOf(b.clientId)} at ${nameOf(b.propertyId)} — agree a renewal, or find the next tenant.`,
          createdAt: dayOffset(-2), read: false, entity: { type: 'booking', id: b.id }, actionLabel: 'Open agreement',
        })
      }
    }
  })

  properties.forEach((p) => {
    if (p.status === 'available' && p.availableFrom) {
      const vacantFor = daysBetween(p.availableFrom, today)
      if (vacantFor >= reminders.vacancyAlertDays) {
        out.push({
          id: `n-vac-${p.id}`, kind: 'vacancy', priority: vacantFor > 30 ? 'high' : 'normal',
          title: `Vacant ${vacantFor} days · ${money(p.price)} a ${p.mode === 'short_stay' ? 'night' : 'month'}`,
          body: `${p.name}${p.address.district ? ` in ${p.address.district}` : ''} has been empty since ${mediumDate(p.availableFrom)}.`,
          createdAt: dayOffset(-1), read: false, entity: { type: 'property', id: p.id }, actionLabel: 'Open property',
        })
      }
    }
  })

  maintenance.forEach((m) => {
    if (m.status === 'completed') return
    const gap = daysBetween(today, m.dueOn)
    if (gap <= reminders.maintenanceLeadDays) {
      out.push({
        id: `n-mnt-${m.id}`, kind: 'maintenance',
        priority: m.priority === 'urgent' ? 'critical' : gap < 0 ? 'high' : 'normal',
        title: gap < 0 ? `Repair ${days(-gap)} overdue` : `Repair due ${inDaysText(gap)}`,
        body: `${m.title} — ${nameOf(m.propertyId)} ${m.vendor ? ` · ${m.vendor}` : ''}.`,
        createdAt: dayOffset(Math.min(0, gap)), read: false, entity: { type: 'maintenance', id: m.id }, actionLabel: 'Open job',
      })
    }
  })

  /* Nothing is appended here. Every notification above is derived from a
     record that exists, so an empty portfolio produces an empty list —
     which is the honest answer, and the one a new deployment needs. */
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
}

/** The record a notification is about, opened rather than searched for. */
export function linkFor(entity: AppNotification['entity']): string {
  if (!entity) return '/notifications'
  switch (entity.type) {
    case 'invoice': return `/payments?invoice=${entity.id}`
    case 'booking': return `/bookings?booking=${entity.id}`
    case 'maintenance': return `/maintenance?job=${entity.id}`
    case 'client': return `/clients/${entity.id}`
    default: return `/properties/${entity.id}`
  }
}
