import { TODAY, addDays, daysBetween, iso } from './dates.js'
import { presentation } from './money.js'
import type {
  Booking, ChargeType, Client, Expense, Invoice, InvoiceStatus, MaintenanceRequest, PaymentEntry, Property, PropertyStatus,
} from './types.js'

/**
 * Cash collected is not all the same thing, and treating it as one number
 * makes a month look transformed when a single tenant simply paid six
 * months up front.
 *
 *  - `recurring` money earned for the period: rent, short-stay bookings,
 *               utilities, service and late fees
 *  - `advance`   rent collected now for months still to come — cash today,
 *               revenue later
 *  - `deposit`   refundable and held on the tenant's behalf; a liability,
 *               never revenue
 */
export type ChargeClass = 'recurring' | 'advance' | 'deposit'

export const chargeClass = (type: ChargeType): ChargeClass =>
  type === 'advance' ? 'advance' : type === 'deposit' ? 'deposit' : 'recurring'

/**
 * Which way a charge moves the ledger.
 *
 * A credit note is money owed back to the client — an early departure
 * refunding days that were paid for and never used. It is stored as a
 * positive amount, because the column refuses negatives and a bill with a
 * minus sign on it is a bill nobody can read, so the direction lives here
 * instead. Every total that adds money up goes through this, which is the
 * only way they can all agree about it.
 */
export const chargeSign = (type: ChargeType) => (type === 'credit_note' ? -1 : 1)

/**
 * A credit note is money we owe, not money we are owed. It nets out of
 * revenue and out of cash, but it has no business in a list of what
 * clients still have to pay — "2 overdue, minus 600,000" is not a debt
 * anybody is chasing.
 */
export const receivable = (i: Pick<Invoice, 'type'>) => i.type !== 'credit_note'

/* Where a charge stands on a given day: invoiceStatusOn, below.
 *
 * Overdue is a fact about the calendar, not about the charge, so it is
 * worked out rather than stored. It used to be stored: a charge was
 * written 'overdue' only if it was already late the moment it was raised,
 * which an ordinary charge never is, and nothing moved it afterwards — so
 * rent unpaid for six months still read 'pending', and every overdue
 * figure, alert and filter in the product sat at zero.
 *
 * A credit note is never late. It is money owed the other way, and the
 * notifications chase it as a refund, not as arrears.
 */
/**
 * Where a unit stands on a given day, read off its agreements.
 *
 * Stored, the status was whatever the last agreement write happened to
 * set: an upcoming renewal flipped an occupied unit to reserved while its
 * tenant lived there, a check-out set it available with the renewal still
 * to come, a historical stay recorded after the fact set it occupied for
 * good, and setting it available by hand while somebody was in residence
 * was simply believed. Now somebody living there makes it occupied, an
 * agreement still to start makes it reserved, and otherwise it is free.
 *
 * Maintenance and inactive are left as set: those are the operator's
 * decisions about the unit, not facts about who is in it.
 */
export function propertyStatusOn(
  stored: PropertyStatus,
  storedAvailableFrom: string | null,
  agreements: Array<Pick<Booking, 'status' | 'arrivedOn' | 'departedOn' | 'end'> & { leavingOn?: string | null }>,
  today: string,
): { status: PropertyStatus; availableFrom: string | null } {
  if (stored === 'maintenance' || stored === 'inactive') {
    return { status: stored, availableFrom: storedAvailableFrom }
  }
  const live = agreements.filter((b) => b.status !== 'cancelled' && !b.departedOn)
  const resident = live.find((b) => b.arrivedOn)
  if (resident) {
    /* When it frees up: the day they gave notice for, or the end of the
       term — unless somebody else is already booked in behind them. */
    const leaves = resident.leavingOn ?? resident.end
    const next = live.some((b) => b !== resident && !b.arrivedOn && (!b.end || b.end > today))
    return { status: 'occupied', availableFrom: leaves && leaves >= today && !next ? leaves : null }
  }
  if (live.some((b) => !b.end || b.end > today)) return { status: 'reserved', availableFrom: null }
  /* Free: since whoever last left, or since the date on record if that is
     already past. A date in the future here belonged to an agreement that
     has since been cancelled, and made the vacancy clock read ahead. */
  const lastLeft = agreements.map((b) => b.departedOn).filter((d): d is string => !!d && d <= today).sort().pop()
  const from = storedAvailableFrom && storedAvailableFrom <= today ? storedAvailableFrom : lastLeft ?? today
  return { status: 'available', availableFrom: from }
}

export function invoiceStatusOn(
  i: Pick<Invoice, 'type' | 'amount' | 'paidAmount' | 'issuedOn' | 'dueOn'>,
  today: string,
): InvoiceStatus {
  if (i.paidAmount >= i.amount) return 'paid'
  if (i.type === 'credit_note') return i.paidAmount > 0 ? 'partial' : 'pending'
  if (i.dueOn < today) return 'overdue'
  if (i.paidAmount > 0) return 'partial'
  if (i.issuedOn > today) return 'upcoming'
  return 'pending'
}

/* ------------------------- money that moved ------------------------ */

/**
 * The payments standing on a charge, voided ones left out.
 *
 * A charge that says it was paid but lists no payment is read as one
 * payment of that amount, so a figure can never vanish because the detail
 * behind it is missing.
 */
export function entriesOf(inv: Invoice): PaymentEntry[] {
  if (inv.payments?.length) return inv.payments.filter((p) => !p.voided)
  if (inv.paidAmount > 0 && inv.paidOn) {
    return [{
      id: `${inv.id}-paid`, kind: 'payment', number: '', amount: inv.paidAmount,
      method: inv.method ?? 'bank_transfer', provider: '', reference: '', note: '',
      paidOn: inv.paidOn, recordedBy: '', voided: null,
    }]
  }
  return []
}

/**
 * Income received between two days: `from` included, `to` not.
 *
 * Deposits are left out because they are the tenant's money. Refunds on a
 * credit note count against it. A charge settled out of a deposit counts
 * from the day it was taken, which is when it stopped being the tenant's.
 * Each payment lands on its own date, so a charge paid in two halves is
 * two amounts in two months.
 */
export function cashBetween(invoices: Invoice[], from: string, to: string) {
  let total = 0
  for (const inv of invoices) {
    if (chargeClass(inv.type) === 'deposit') continue
    for (const p of entriesOf(inv)) {
      if (p.paidOn >= from && p.paidOn < to) total += chargeSign(inv.type) * p.amount
    }
  }
  return total
}

/** What is owed on a charge: positive by the client, negative to them. */
export const balanceOf = (i: Pick<Invoice, 'type' | 'amount' | 'paidAmount'>) =>
  chargeSign(i.type) * (i.amount - i.paidAmount)

/** Income actually received on a set of charges, net of anything returned. */
export const receivedOn = (invoices: Invoice[]) =>
  invoices.filter((i) => i.type !== 'deposit')
    .reduce((a, i) => a + chargeSign(i.type) * i.paidAmount, 0)

/** What a set of charges still owes, deposits included, credits taken off. */
export const outstandingOn = (invoices: Invoice[]) =>
  invoices.reduce((a, i) => a + balanceOf(i), 0)

export interface DepositPosition {
  /** Paid in as a deposit. */
  taken: number
  /** Handed back. */
  refunded: number
  /** Kept, and put against a charge. */
  deducted: number
  /** Still held, and still the tenant's. */
  held: number
}

/**
 * Where the deposits on a set of charges stand.
 *
 * A deposit is a debt to the tenant from the day it is paid until it is
 * handed back or spent on something they owe, so what is held is worked
 * out from the movements rather than from what the agreement asked for.
 */
export function depositPosition(invoices: Invoice[]): DepositPosition {
  let taken = 0; let refunded = 0; let deducted = 0
  for (const inv of invoices) {
    for (const p of entriesOf(inv)) {
      if (inv.type === 'deposit') {
        if (p.kind === 'refund') refunded += p.amount
        else taken += p.amount
      } else if (p.method === 'deposit') deducted += p.amount
    }
  }
  return { taken, refunded, deducted, held: taken - refunded - deducted }
}

/**
 * What a credit note can actually send back: no more than was collected
 * on the agreement and has not been returned already.
 */
export function refundableOn(note: Invoice, invoices: Invoice[]) {
  const same = invoices.filter((i) => (note.bookingId ? i.bookingId === note.bookingId : i.clientId === note.clientId))
  let held = 0
  for (const i of same) {
    if (i.type === 'deposit') continue
    for (const p of entriesOf(i)) if (p.method !== 'credit') held += chargeSign(i.type) * p.amount
  }
  return Math.max(0, Math.min(note.amount - note.paidAmount, held))
}

const shiftMonthKey = (key: string, months: number) => {
  const [y, m] = key.split('-').map(Number)
  const d = new Date(y, m - 1 + months, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const DAY = 86_400_000
const asDate = (d: string) => new Date(d + 'T00:00:00').getTime()

/**
 * Days two half-open date ranges have in common.
 *
 * Rounded: a calendar day is not always 86,400,000 milliseconds long, and
 * in a timezone that puts its clocks forward a three-month period divides
 * out as 89.958 days. The ratios below mostly hide it, but anything that
 * reads a day count straight — a settlement, say — comes out short.
 */
function overlapDays(aFrom: string, aTo: string, bFrom: string, bTo: string) {
  const from = Math.max(asDate(aFrom), asDate(bFrom))
  const to = Math.min(asDate(aTo), asDate(bTo))
  return Math.max(0, Math.round((to - from) / DAY))
}

const spanDays = (inv: Invoice) =>
  Math.max(0, Math.round((asDate(inv.earnsTo) - asDate(inv.earnsFrom)) / DAY))

const firstOfMonth = (key: string) => `${key}-01`

/**
 * Revenue earned in a given month, on an accrual basis: every charge is
 * spread day by day across the period it pays for. A quarterly advance is
 * earned over its three months rather than banked when the money arrived,
 * and a stay running from the 29th to the 3rd is earned partly in each
 * month rather than wholly in the one it was invoiced. Deposits are never
 * recognised — they are the tenant's money.
 *
 * This is the number that answers "did the book actually grow", because it
 * is indifferent to when the tenant chose to pay.
 */
export function earnedInMonth(invoices: Invoice[], key: string) {
  const monthFrom = firstOfMonth(key)
  const monthTo = firstOfMonth(shiftMonthKey(key, 1))
  let total = 0
  for (const inv of invoices) {
    if (chargeClass(inv.type) === 'deposit') continue
    const span = spanDays(inv)
    if (span <= 0) continue
    const share = overlapDays(inv.earnsFrom, inv.earnsTo, monthFrom, monthTo)
    if (share > 0) total += chargeSign(inv.type) * inv.amount * (share / span)
  }
  return total
}

/**
 * The part of what was paid that buys time beyond the month the money
 * arrived in — a quarterly advance's later months, or the nights of a
 * stay that run into next month. Name a month to count only the payments
 * that arrived in it.
 */
export function deferredPortion(inv: Invoice, month?: string) {
  /* A deposit is never revenue, so it can never be deferred revenue. */
  if (inv.paidAmount <= 0 || chargeClass(inv.type) === 'deposit') return 0
  const span = spanDays(inv)
  if (span <= 0) return 0
  let total = 0
  for (const p of entriesOf(inv)) {
    if (month && p.paidOn.slice(0, 7) !== month) continue
    const nextMonth = firstOfMonth(shiftMonthKey(p.paidOn.slice(0, 7), 1))
    total += p.amount * (overlapDays(inv.earnsFrom, inv.earnsTo, nextMonth, '2999-12-31') / span)
  }
  return chargeSign(inv.type) * total
}

/** An open-ended rental has no end date; for range maths treat it as running
 *  indefinitely, and render it as "open-ended" rather than as a date. */
export const OPEN_ENDED_SENTINEL = '2999-12-31'
export const endOf = (b: Booking) => b.end ?? OPEN_ENDED_SENTINEL
export const isOpenEnded = (b: Booking) => b.end === null

export interface Kpis {
  totalProperties: number
  occupiedUnits: number
  vacantUnits: number
  reservedUnits: number
  maintenanceUnits: number
  inactiveUnits: number
  /**
   * Null when there is nothing to take a percentage of. A portfolio with no
   * lettable units is not 0% occupied and a ledger with nothing billed is
   * not 100% collected — both are simply unanswerable, and printing a
   * confident number for them is how an empty deployment looks healthy.
   */
  occupancyRate: number | null
  vacancyRate: number | null
  /** Cash in this month for rent, bookings and fees. Deposits excluded. */
  monthlyRevenue: number
  monthlyRevenueDelta: number | null
  /** Earned this month on an accrual basis — advances spread over their term. */
  recurringRevenue: number
  recurringDelta: number | null
  /** Of this month's cash, the part buying months still to come. */
  advanceCollected: number
  advanceDelta: number | null
  /** Deposits held right now. The tenants' money, not income. */
  depositsHeld: number
  upcomingAmount: number
  upcomingCount: number
  overdueAmount: number
  overdueCount: number
  activeClients: number
  collectionRate: number | null
  openMaintenance: number
  urgentMaintenance: number
  maintenanceSpend: number
  avgNightlyRate: number
}

export function computeKpis(
  properties: Property[],
  invoices: Invoice[],
  clients: Client[],
  maintenance: MaintenanceRequest[],
): Kpis {
  const count = new Map<PropertyStatus, number>()
  for (const p of properties) count.set(p.status, (count.get(p.status) ?? 0) + 1)
  const byStatus = (s: PropertyStatus) => count.get(s) ?? 0
  const occupied = byStatus('occupied')
  const vacant = byStatus('available')
  const reserved = byStatus('reserved')
  const maint = byStatus('maintenance')
  const inactive = byStatus('inactive')
  const lettable = properties.length - inactive

  /* Null rather than zero when last month was nothing: "+0.0% vs last
     month" on a portfolio's first month is a number that reads as a real
     comparison and is not one. */
  const delta = (now: number, before: number) => (before ? ((now - before) / Math.abs(before)) * 100 : null)

  /* Earned is a whole-month figure on both sides, so it compares directly.
     Cash is compared like-for-like against the same days of last month. */
  const thisKey = iso(TODAY).slice(0, 7)
  const lastKey = iso(new Date(TODAY.getFullYear(), TODAY.getMonth() - 1, 1)).slice(0, 7)
  const recurringRevenue = earnedInMonth(invoices, thisKey)
  const lastRecurring = earnedInMonth(invoices, lastKey)

  const monthlyRevenue = cashBetween(invoices, firstOfMonth(thisKey), firstOfMonth(shiftMonthKey(thisKey, 1)))
  const lastStart = firstOfMonth(lastKey)
  const sameDayLastMonth = iso(addDays(lastStart, TODAY.getDate()))
  const lastMonthEnd = firstOfMonth(thisKey)
  const lastRevenue = cashBetween(invoices, lastStart, sameDayLastMonth < lastMonthEnd ? sameDayLastMonth : lastMonthEnd)
  const advanceCollected = invoices.reduce((a, i) => a + deferredPortion(i, thisKey), 0)
  const lastAdvance = invoices.reduce((a, i) => a + deferredPortion(i, lastKey), 0)

  const today = iso(TODAY)
  const horizon = iso(addDays(TODAY, 30))
  const upcoming = invoices.filter(
    (i) => receivable(i) && i.status !== 'paid' && i.dueOn >= today && i.dueOn <= horizon,
  )
  const overdue = invoices.filter((i) => receivable(i) && i.status === 'overdue')

  /* Collection is a ratio of money, not of documents, so a credit note
     belongs on both sides of it: it reduces what was billed, and once
     refunded it reduces what was collected. Deposits are on neither. */
  const settled = invoices.filter((i) => i.dueOn <= today && i.type !== 'deposit')
  const billed = settled.reduce((a, i) => a + chargeSign(i.type) * i.amount, 0)
  const collected = settled.reduce((a, i) => a + chargeSign(i.type) * i.paidAmount, 0)

  const openMx = maintenance.filter((m) => m.status !== 'completed')
  const shortStay = properties.filter((p) => p.mode === 'short_stay' && p.status !== 'inactive')

  return {
    totalProperties: properties.length,
    occupiedUnits: occupied,
    vacantUnits: vacant,
    reservedUnits: reserved,
    maintenanceUnits: maint,
    inactiveUnits: inactive,
    occupancyRate: lettable ? ((occupied + reserved) / lettable) * 100 : null,
    vacancyRate: lettable ? (vacant / lettable) * 100 : null,
    monthlyRevenue,
    monthlyRevenueDelta: delta(monthlyRevenue, lastRevenue),
    recurringRevenue,
    recurringDelta: delta(recurringRevenue, lastRecurring),
    advanceCollected,
    advanceDelta: delta(advanceCollected, lastAdvance),
    depositsHeld: depositPosition(invoices).held,
    upcomingAmount: upcoming.reduce((a, i) => a + (i.amount - i.paidAmount), 0),
    upcomingCount: upcoming.length,
    overdueAmount: overdue.reduce((a, i) => a + (i.amount - i.paidAmount), 0),
    overdueCount: overdue.length,
    activeClients: clients.filter((c) => c.status === 'active').length,
    collectionRate: billed ? (collected / billed) * 100 : null,
    openMaintenance: openMx.length,
    urgentMaintenance: openMx.filter((m) => m.priority === 'urgent' || m.priority === 'high').length,
    maintenanceSpend: maintenance.reduce((a, m) => a + (m.actualCost ?? 0), 0),
    avgNightlyRate: shortStay.length ? shortStay.reduce((a, p) => a + p.price, 0) / shortStay.length : 0,
  }
}

/** Twelve months of collected vs billed, for the dashboard revenue chart. */
export function revenueSeries(invoices: Invoice[], months = 12) {
  const out: Array<{
    key: string; label: string
    collected: number; billed: number
    recurring: number; advance: number
  }> = []
  for (let m = months - 1; m >= 0; m--) {
    const ref = new Date(TODAY.getFullYear(), TODAY.getMonth() - m, 1)
    const key = iso(ref).slice(0, 7)
    const recurring = earnedInMonth(invoices, key)
    const advance = invoices.reduce((a, i) => a + deferredPortion(i, key), 0)
    const billed = invoices
      .filter((i) => i.dueOn.slice(0, 7) === key && chargeClass(i.type) !== 'deposit')
      .reduce((a, i) => a + chargeSign(i.type) * i.amount, 0)
    out.push({
      key,
      label: ref.toLocaleDateString(presentation.locale, { month: 'short' }),
      collected: cashBetween(invoices, firstOfMonth(key), firstOfMonth(shiftMonthKey(key, 1))),
      billed,
      recurring,
      advance,
    })
  }
  return out
}

/** Overdue balance bucketed by how late it is — the classic AR ageing view. */
export function ageingBuckets(invoices: Invoice[]) {
  const today = iso(TODAY)
  const buckets = [
    { label: '1–15 days', lo: 1, hi: 15, amount: 0, count: 0 },
    { label: '16–30 days', lo: 16, hi: 30, amount: 0, count: 0 },
    { label: '31–60 days', lo: 31, hi: 60, amount: 0, count: 0 },
    { label: '60+ days', lo: 61, hi: 100000, amount: 0, count: 0 },
  ]
  invoices
    .filter((i) => receivable(i) && i.status === 'overdue')
    .forEach((i) => {
      const late = Math.abs(daysBetween(today, i.dueOn))
      const b = buckets.find((x) => late >= x.lo && late <= x.hi)
      if (b) {
        b.amount += i.amount - i.paidAmount
        b.count += 1
      }
    })
  return buckets
}

export function occupancyMix(properties: Property[]) {
  const order: PropertyStatus[] = ['occupied', 'reserved', 'available', 'maintenance', 'inactive']
  return order.map((status) => ({
    status,
    count: properties.filter((p) => p.status === status).length,
  }))
}

/** A stretch of days: `from` included, `to` not. */
export interface Range { from: string; to: string }

const groupedBy = <T extends { propertyId: string }>(rows: T[]) => {
  const map = new Map<string, T[]>()
  for (const row of rows) {
    const list = map.get(row.propertyId)
    if (list) list.push(row)
    else map.set(row.propertyId, [row])
  }
  return map
}

/**
 * What each unit brought in and cost over a period.
 *
 * Costs are what was spent: jobs finished in the period at what they
 * actually cost, and expenses dated in it. A finished job nobody has
 * entered a cost for is counted as uncosted, not guessed at.
 */
export function propertyPerformance(
  properties: Property[],
  invoices: Invoice[],
  maintenance: MaintenanceRequest[],
  bookings: Booking[],
  expenses: Expense[],
  range: Range,
) {
  const byInvoice = groupedBy(invoices)
  const byJob = groupedBy(maintenance)
  const byBooking = groupedBy(bookings)
  const byExpense = groupedBy(expenses)
  const inside = (d: string | null) => !!d && d >= range.from && d < range.to
  const today = iso(TODAY)
  /* Days that have not happened yet cannot have been let. */
  const until = range.to < iso(addDays(TODAY, 1)) ? range.to : iso(addDays(TODAY, 1))

  return properties.map((p) => {
    const inv = byInvoice.get(p.id) ?? []
    const revenue = cashBetween(inv, range.from, range.to)
    const due = inv.filter((i) => i.type !== 'deposit' && inside(i.dueOn) && i.dueOn <= today)
    const billed = due.reduce((a, i) => a + chargeSign(i.type) * i.amount, 0)
    const settled = due.reduce((a, i) => a + chargeSign(i.type) * i.paidAmount, 0)
    const outstanding = inv.filter((i) => receivable(i) && i.dueOn <= today).reduce((a, i) => a + (i.amount - i.paidAmount), 0)
    const jobs = (byJob.get(p.id) ?? []).filter((m) => inside(m.completedOn))
    const repairs = jobs.reduce((a, m) => a + (m.actualCost ?? 0), 0)
    const uncosted = jobs.filter((m) => m.actualCost === null).length
    const spent = (byExpense.get(p.id) ?? []).filter((e) => inside(e.spentOn)).reduce((a, e) => a + e.amount, 0)
    const costs = repairs + spent

    const from = p.acquiredOn > range.from ? p.acquiredOn : range.from
    const available = Math.max(0, daysBetween(from, until))
    const nights = (byBooking.get(p.id) ?? [])
      .filter((b) => b.status !== 'cancelled')
      .reduce((a, b) => {
        const out = b.departedOn ?? (b.arrivedOn ? until : b.end ?? until)
        return a + overlapDays(b.start, out, range.from, until)
      }, 0)

    return {
      property: p,
      revenue,
      billed,
      outstanding,
      repairs,
      expenses: spent,
      costs,
      uncosted,
      net: revenue - costs,
      nights,
      collection: billed > 0 ? (settled / billed) * 100 : null,
      utilisation: available > 0 ? Math.min(100, (nights / available) * 100) : null,
    }
  })
}

/**
 * What a landlord is owed for the units run on their behalf.
 *
 * Rent and other income collected, less the manager's fee on it, less
 * what was spent on the unit. Deposits stay out: they are held for the
 * tenant and are not the landlord's to receive.
 */
export function landlordStatement(
  properties: Property[], invoices: Invoice[], maintenance: MaintenanceRequest[],
  expenses: Expense[], range: Range,
) {
  const lines = propertyPerformance(properties, invoices, maintenance, [], expenses, range).map((r) => {
    const fee = Math.round(Math.max(0, r.revenue) * (r.property.managementFeePct / 100))
    return {
      property: r.property, collected: r.revenue, fee,
      repairs: r.repairs, expenses: r.expenses, uncosted: r.uncosted, net: r.revenue - fee - r.costs,
    }
  })
  const sum = (k: 'collected' | 'fee' | 'repairs' | 'expenses' | 'net') => lines.reduce((a, l) => a + l[k], 0)
  return {
    lines,
    collected: sum('collected'), fee: sum('fee'), repairs: sum('repairs'),
    expenses: sum('expenses'), net: sum('net'),
    uncosted: lines.reduce((a, l) => a + l.uncosted, 0),
  }
}

/** Which properties free up inside the window — powers "becoming available". */
export function upcomingAvailability(properties: Property[], windowDays = 45) {
  const today = iso(TODAY)
  return properties
    .filter((p) => p.availableFrom && p.status !== 'inactive')
    .map((p) => ({ property: p, inDays: daysBetween(today, p.availableFrom!) }))
    .filter((x) => x.inDays >= 0 && x.inDays <= windowDays)
    .sort((a, b) => a.inDays - b.inDays)
}

/** A booking occupies a property on a given ISO day. */
export const bookingCovers = (b: Booking, day: string) => day >= b.start && day < endOf(b)

export function bookingsForRange(bookings: Booking[], from: string, to: string) {
  return bookings.filter((b) => b.status !== 'cancelled' && b.start < to && endOf(b) > from)
}

export function buildMonthGrid(anchor: Date) {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  const startOffset = (first.getDay() + 6) % 7 // Monday-first
  const gridStart = addDays(first, -startOffset)
  return Array.from({ length: 42 }, (_, i) => {
    const d = addDays(gridStart, i)
    return {
      date: iso(d),
      day: d.getDate(),
      inMonth: d.getMonth() === anchor.getMonth(),
      isToday: iso(d) === iso(TODAY),
      isWeekend: [0, 6].includes(d.getDay()),
    }
  })
}
