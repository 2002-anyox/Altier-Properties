/* ------------------------------------------------------------------ *
 * Record factories
 *
 * One place that turns what a form collects into a complete domain
 * record. The client calls these to apply a change instantly; the API
 * calls the same functions so what the database stores and what the
 * screen showed cannot drift apart.
 *
 * Everything a form does not ask for is derived here — identifiers,
 * reference numbers, map coordinates, opening balances — so a new
 * record is indistinguishable in shape from a seeded one.
 * ------------------------------------------------------------------ */

import { TODAY, addDays, addMonths, iso } from './dates.js'
import { AMENITY_POOL, COMMERCIAL_AMENITIES } from './defaults.js'
import { LAW } from './rules.js'
import { depositFor, timesFor } from './agreement.js'
import { creditNote, creditable, dailyRate, extraNote, settleStay, timeCharges } from './stay.js'
import type {
  Booking, BookingSource, Client, ClientKind, Invoice, Property,
  PropertyStatus, PropertyType, Role, TeamMember, TenancyMode,
} from './types.js'


/** Short, sortable and collision-free without a round trip to the server. */
const uid = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36).padStart(2, '0')}`

/** Highest numeric suffix in a set of references, so numbering continues. */
const nextNumber = (existing: string[], pattern: RegExp, floor: number) =>
  existing.reduce((max, value) => {
    const hit = pattern.exec(value)
    return hit ? Math.max(max, Number(hit[1])) : max
  }, floor) + 1

/* ---------------------------- properties --------------------------- */

export interface PropertyDraft {
  name: string
  type: PropertyType
  mode: TenancyMode
  status: PropertyStatus
  line1: string
  district: string
  city: string
  country: string
  bedrooms: number
  bathrooms: number
  sizeSqm: number
  price: number
  managerId: string
  amenities: string[]
  availableFrom: string | null
  /** Where the pin was dropped, or null while there isn't one. */
  lat: number | null
  lng: number | null
  notes: string
  /** The owner's client record, or empty for a unit of your own. */
  landlordId: string
  managementFeePct: number
}

export const AMENITY_CHOICES = (type: PropertyType) =>
  type === 'commercial' ? COMMERCIAL_AMENITIES : AMENITY_POOL

export const emptyPropertyDraft = (managerId: string): PropertyDraft => ({
  name: '',
  type: 'apartment',
  mode: 'long_term',
  status: 'available',
  line1: '',
  district: '',
  city: 'Kampala',
  country: 'Uganda',
  bedrooms: 2,
  bathrooms: 2,
  sizeSqm: 110,
  price: 0,
  managerId,
  amenities: [],
  availableFrom: iso(TODAY),
  lat: null,
  lng: null,
  notes: '',
  landlordId: '',
  managementFeePct: 10,
})

export const propertyDraftFrom = (p: Property): PropertyDraft => ({
  name: p.name,
  type: p.type,
  mode: p.mode,
  status: p.status,
  line1: p.address.line1,
  district: p.address.district,
  city: p.address.city,
  country: p.address.country,
  bedrooms: p.bedrooms,
  bathrooms: p.bathrooms,
  sizeSqm: p.sizeSqm,
  price: p.price,
  managerId: p.managerId,
  amenities: p.amenities,
  availableFrom: p.availableFrom,
  lat: p.address.lat,
  lng: p.address.lng,
  notes: p.notes,
  landlordId: p.landlordId ?? '',
  managementFeePct: p.landlordId ? p.managementFeePct : 10,
})

/* The schematic map plots normalised coordinates rather than real ones.
   Deriving them from the district name keeps every unit in a district
   clustered together, which is what the map is actually communicating. */
const coordsFor = (district: string) => {
  let h = 0
  for (const ch of district.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return { x: 0.12 + ((h % 1000) / 1000) * 0.76, y: 0.12 + (((h >> 10) % 1000) / 1000) * 0.76 }
}

const addressOf = (draft: PropertyDraft) => ({
  line1: draft.line1.trim() || 'Address to be confirmed',
  district: draft.district.trim() || draft.city.trim(),
  city: draft.city.trim() || 'Kampala',
  country: draft.country.trim() || 'Uganda',
  ...coordsFor(draft.district.trim() || draft.city.trim()),
  /* Both or neither. Half a pin puts the home in the Atlantic, and the
     schema refuses one anyway — better to drop it here than to be told. */
  ...(draft.lat !== null && draft.lng !== null
    ? { lat: draft.lat, lng: draft.lng }
    : { lat: null, lng: null }),
})

export function newProperty(draft: PropertyDraft, existing: Property[]): Property {
  const n = nextNumber(existing.map((p) => p.code), /^ALT-(\d+)$/, 0)
  return {
    id: uid('p'),
    code: `ALT-${String(n).padStart(3, '0')}`,
    name: draft.name.trim(),
    type: draft.type,
    mode: draft.mode,
    status: draft.status,
    address: addressOf(draft),
    bedrooms: Math.max(0, Math.round(draft.bedrooms)),
    bathrooms: Math.max(0, Math.round(draft.bathrooms)),
    sizeSqm: Math.max(0, Math.round(draft.sizeSqm)),
    amenities: [...new Set(draft.amenities)],
    price: Math.max(0, Math.round(draft.price)),
    currency: 'UGX',
    managerId: draft.managerId,
    rating: 0,
    availableFrom: draft.status === 'available' ? draft.availableFrom : null,
    acquiredOn: iso(TODAY),
    yieldPct: 0,
    notes: draft.notes.trim(),
    photoSeed: Math.floor(Math.random() * 10_000),
    landlordId: draft.landlordId || null,
    managementFeePct: draft.landlordId ? draft.managementFeePct : 0,
    documents: [],
    occupancyHistory: [],
    maintenanceNotes: [],
  }
}

/** Applies an edit without disturbing anything the form does not own. */
export function editProperty(existing: Property, draft: PropertyDraft): Property {
  return {
    ...existing,
    name: draft.name.trim(),
    type: draft.type,
    mode: draft.mode,
    status: draft.status,
    address: { ...addressOf(draft) },
    bedrooms: Math.max(0, Math.round(draft.bedrooms)),
    bathrooms: Math.max(0, Math.round(draft.bathrooms)),
    sizeSqm: Math.max(0, Math.round(draft.sizeSqm)),
    amenities: [...new Set(draft.amenities)],
    price: Math.max(0, Math.round(draft.price)),
    managerId: draft.managerId,
    availableFrom: draft.status === 'available' ? draft.availableFrom : null,
    notes: draft.notes.trim(),
    landlordId: draft.landlordId || null,
    managementFeePct: draft.landlordId ? draft.managementFeePct : 0,
  }
}

/* ----------------------------- clients ----------------------------- */

export interface ClientDraft {
  name: string
  kind: ClientKind
  email: string
  phone: string
  nationality: string
  status: Client['status']
  emergencyContact: string
  notes: string
  propertyIds: string[]
}

export const emptyClientDraft = (): ClientDraft => ({
  name: '',
  kind: 'tenant',
  email: '',
  phone: '',
  nationality: 'Ugandan',
  status: 'prospect',
  emergencyContact: '',
  notes: '',
  propertyIds: [],
})

export function newClient(draft: ClientDraft): Client {
  return {
    id: uid('c'),
    name: draft.name.trim(),
    kind: draft.kind,
    email: draft.email.trim(),
    phone: draft.phone.trim(),
    nationality: draft.nationality.trim() || 'Ugandan',
    since: iso(TODAY),
    status: draft.status,
    propertyIds: [...new Set(draft.propertyIds)],
    idDocuments: [],
    notes: draft.notes.trim(),
    emergencyContact: draft.emergencyContact.trim(),
    communications: [],
    lifetimeValue: 0,
    rating: 0,
  }
}

/* ---------------------------- agreements --------------------------- */

export interface BookingDraft {
  propertyId: string
  clientId: string
  mode: TenancyMode
  start: string
  /** Ignored on a rental, which is open-ended by definition. */
  end: string
  rate: number
  deposit: number
  advanceMonths: number
  noticeDays: number
  guests: number
  source: BookingSource
  /* The times of day arrival and departure are expected. A stay lives or
     dies by them; a lease agrees them once and forgets them. */
  checkIn: string
  checkOut: string
  notes: string
}

export const emptyBookingDraft = (propertyId: string, clientId: string): BookingDraft => ({
  propertyId,
  clientId,
  mode: 'long_term',
  start: iso(TODAY),
  end: addMonths(iso(TODAY), 12),
  rate: 0,
  deposit: 0,
  /* Three is the most that may be required, and what is usually asked. */
  advanceMonths: LAW.advanceMonths,
  noticeDays: 60,
  guests: 2,
  source: 'direct',
  ...timesFor('long_term'),
  notes: '',
})

/**
 * The terms a unit implies, folded onto a draft.
 *
 * How it is let, its asking price as the rent, and the deposit that
 * follows from both. Applied when the form opens and again whenever the
 * unit underneath the agreement changes — otherwise the rent stays at
 * the last unit's figure, and a shilling amount from a different home
 * ends up on somebody's bill with nothing on screen to say so.
 *
 * Anything typed by hand afterwards stands; this only moves the numbers
 * when the unit moves.
 */
export function applyPropertyTerms(property: Property, draft: BookingDraft): BookingDraft {
  return {
    ...draft,
    mode: property.mode,
    rate: property.price,
    deposit: depositFor(property),
    ...timesFor(property.mode),
  }
}

/** The fewest months a rental opens with. The first is always charged. */
export const advanceFloor = (mode: TenancyMode) => (mode === 'rental' ? 1 : 0)

export function newBooking(draft: BookingDraft, existing: Booking[]): Booking {
  const n = nextNumber(existing.map((b) => b.reference), /^ALT-(\d+)$/, 4000)
  const rental = draft.mode === 'rental'
  const advanceMonths = rental
    ? Math.max(advanceFloor('rental'), Math.round(draft.advanceMonths))
    : Math.max(0, Math.round(draft.advanceMonths))

  return {
    id: uid('b'),
    reference: `ALT-${n}`,
    propertyId: draft.propertyId,
    clientId: draft.clientId,
    mode: draft.mode,
    // Anything starting later than today is committed but not yet running.
    status: draft.start > iso(TODAY) ? 'upcoming' : 'in_progress',
    start: draft.start,
    end: rental ? null : draft.end,
    rate: Math.max(0, Math.round(draft.rate)),
    deposit: Math.max(0, Math.round(draft.deposit)),
    advanceMonths,
    // Nothing is settled until the opening charges are actually paid.
    paidThrough: null,
    noticeDays: Math.max(0, Math.round(draft.noticeDays)),
    guests: Math.max(1, Math.round(draft.guests)),
    source: draft.source,
    checkIn: draft.checkIn || timesFor(draft.mode).checkIn,
    checkOut: draft.checkOut || timesFor(draft.mode).checkOut,
    /* Nobody has arrived yet, whatever the calendar says. Checking in is
       a thing somebody does, not a date passing. */
    arrivedOn: null,
    departedOn: null,
    noticeGivenOn: null,
    leavingOn: null,
    notes: draft.notes.trim(),
    createdAt: iso(TODAY),
  }
}

/**
 * The charges an agreement raises on day one: the refundable deposit, and
 * either the advance that opens a rental or the first period's rent. Both
 * are issued unpaid — recording the payment is a separate, deliberate act.
 */
export function openingCharges(
  booking: Pick<Booking, 'id' | 'reference' | 'propertyId' | 'clientId' | 'mode' | 'start' | 'end'
    | 'rate' | 'deposit' | 'advanceMonths'>,
  /** The first invoice number free to use. */
  n: number,
  issuedOn: string = iso(TODAY),
): Invoice[] {
  const out: Invoice[] = []
  const dueOn = booking.start > issuedOn ? booking.start : issuedOn

  if (booking.deposit > 0) {
    out.push({
      id: uid('i'),
      number: `ALT-INV-${n}`,
      propertyId: booking.propertyId,
      clientId: booking.clientId,
      bookingId: booking.id,
      type: 'deposit',
      issuedOn,
      dueOn,
      amount: booking.deposit,
      /* A deposit is never revenue, so its window is nominal — it exists only
         because every charge carries one. chargeClass keeps it out of income. */
      earnsFrom: dueOn,
      earnsTo: addMonths(dueOn, 1),
      paidAmount: 0,
      status: 'pending',
      method: null,
      paidOn: null,
      memo: `Refundable security deposit — ${booking.reference}`,
      payments: [],
    })
  }

  const months = booking.mode === 'rental' ? Math.max(1, booking.advanceMonths) : 1
  const nights = booking.mode === 'short_stay' && booking.end
    ? Math.max(1, Math.round((Date.parse(booking.end) - Date.parse(booking.start)) / 86_400_000))
    : 0

  if (booking.rate > 0) {
    const earnsFrom = booking.start
    const earnsTo = booking.mode === 'short_stay'
      ? iso(addDays(booking.start, Math.max(1, nights)))
      : addMonths(booking.start, months)

    out.push({
      id: uid('i'),
      number: `ALT-INV-${n + out.length}`,
      propertyId: booking.propertyId,
      clientId: booking.clientId,
      bookingId: booking.id,
      type: booking.mode === 'rental' ? 'advance' : booking.mode === 'short_stay' ? 'booking' : 'rent',
      issuedOn,
      dueOn,
      amount: booking.mode === 'short_stay' ? booking.rate * Math.max(1, nights) : booking.rate * months,
      earnsFrom,
      earnsTo,
      paidAmount: 0,
      status: 'pending',
      method: null,
      paidOn: null,
      memo: booking.mode === 'rental'
        ? `${months}-month advance — ${booking.reference}`
        : booking.mode === 'short_stay'
          ? `${Math.max(1, nights)}-night stay — ${booking.reference}`
          : `First month's rent — ${booking.reference}`,
      payments: [],
    })
  }

  return out
}

/**
 * The rent that has come due on an agreement since its charges were last
 * raised.
 *
 * An agreement used to raise its opening charge and nothing else, ever:
 * a twelve-month lease billed one month, and a rental its advance. No job
 * ran, no route raised a charge, and the sample data hid it by arriving
 * with a year of invoices already written.
 *
 * Periods step from the start by whole months — the anchor, never the
 * previous period, so a lease begun on the 31st stays on the last day of
 * each month — and each is raised `leadDays` before it begins, so the
 * reminder about it has something to point at. A fixed term stops at its
 * end, prorating a last part-month by days; an open-ended rental runs
 * until somebody leaves. A short stay is billed in full when it is booked
 * and never here. Nothing is raised once a departure is recorded: from
 * then the settlement decides what the days were worth.
 *
 * Pure, so the arithmetic can be checked without a database; the server
 * writes what it returns.
 */
export function rentFallingDue(
  booking: Pick<Booking, 'id' | 'reference' | 'propertyId' | 'clientId' | 'mode' | 'status'
    | 'rate' | 'start' | 'end' | 'departedOn'> & { leavingOn?: string | null },
  invoices: Invoice[],
  today: string,
  /** The first invoice number free to use. */
  first: number,
  leadDays = 0,
): Invoice[] {
  if (booking.mode === 'short_stay' || booking.status === 'cancelled' || booking.departedOn) return []
  if (!(booking.rate > 0)) return []

  const charges = timeCharges(invoices, booking.id)
  if (!charges.length) return []
  const covered = charges.reduce((latest, c) => (c.earnsTo > latest ? c.earnsTo : latest), charges[0].earnsTo)
  const horizon = iso(addDays(today, leadDays))
  const covers = (day: string) => charges.some((c) => c.earnsFrom <= day && day < c.earnsTo)

  /* Somebody who has given notice is billed to the day they said they
     will go, not for a month they will not be there. */
  const until = [booking.end, booking.leavingOn].filter((d): d is string => !!d).sort()[0] ?? null
  let n = first
  const out: Invoice[] = []

  /* The first period that starts at or after what is already covered. */
  let k = 0
  while (addMonths(booking.start, k) < covered && k < 1200) k += 1

  for (let guard = 0; guard < 240; guard += 1, k += 1) {
    const from = addMonths(booking.start, k)
    if (from > horizon) break
    if (until && from >= until) break
    const full = addMonths(booking.start, k + 1)
    const to = until && until < full ? until : full
    if (covers(from)) continue

    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
    const whole = Math.round((Date.parse(full) - Date.parse(from)) / 86_400_000)
    const amount = to === full ? booking.rate : Math.round(booking.rate * (days / whole))
    if (amount <= 0) continue

    const month = new Date(`${from}T00:00:00Z`)
      .toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    out.push({
      id: uid('i'),
      number: `ALT-INV-${n++}`,
      propertyId: booking.propertyId,
      clientId: booking.clientId,
      bookingId: booking.id,
      type: 'rent',
      issuedOn: from,
      dueOn: from,
      amount,
      earnsFrom: from,
      earnsTo: to,
      paidAmount: 0,
      status: 'pending',
      method: null,
      paidOn: null,
      memo: to === full
        ? `Rent for ${month} — ${booking.reference}`
        : `Rent for ${month}, ${days} of ${whole} days — ${booking.reference}`,
      payments: [],
    })
  }
  return out
}

/**
 * How far an agreement's rent is paid: the end of the unbroken run of
 * periods paid in full from the start. A month paid out of order does not
 * stretch it, because the one before it is still owed.
 */
export function paidThroughOf(invoices: Invoice[], bookingId: string): string | null {
  let through: string | null = null
  for (const c of timeCharges(invoices, bookingId)) {
    if (c.paidAmount < c.amount) break
    if (through !== null && c.earnsFrom > through) break
    if (through === null || c.earnsTo > through) through = c.earnsTo
  }
  return through
}

/**
 * The charges that bring an agreement into line with the days actually spent.
 *
 * Raised at check-out, and never by editing what was already billed — an
 * invoice that quietly changes after it was sent is not an invoice. Two
 * things can be wrong and they are not opposites, so this can return one
 * of each:
 *
 *  - credit notes, for days that were paid for and never used: the guest
 *    who booked a week and left on Thursday, the tenant who paid a
 *    quarter up front and gave notice in the second month;
 *  - a further charge, for days lived through that nothing covered — the
 *    overstay, priced at the rate already running rather than at some new
 *    number invented for the occasion.
 *
 * Each one carries the window it belongs to, so the revenue recognised
 * for those days is reversed on exactly the days it was recognised on. A
 * month that has already closed does not move.
 */
export function settlementCharges(
  booking: Booking,
  invoices: Invoice[],
  on: string,
  /** The first invoice number free to use. */
  first: number,
  issuedOn: string = iso(TODAY),
): Invoice[] {
  const settlement = settleStay(booking, invoices, on)
  if (!settlement.adjusts) return []

  const charges = timeCharges(invoices, booking.id)
  let n = first
  const out: Invoice[] = []

  const raise = (
    type: Invoice['type'],
    amount: number,
    from: string,
    to: string,
    memo: string,
  ) => {
    if (amount <= 0) return
    out.push({
      id: uid('i'),
      number: `ALT-INV-${n++}`,
      propertyId: booking.propertyId,
      clientId: booking.clientId,
      bookingId: booking.id,
      type,
      issuedOn,
      dueOn: issuedOn,
      amount,
      earnsFrom: from,
      earnsTo: to,
      paidAmount: 0,
      /* Due the day it is raised, so neither side is left waiting on a
         date that has no meaning once somebody has already moved out. */
      status: 'pending',
      method: null,
      paidOn: null,
      memo,
      payments: [],
    })
  }

  for (const w of settlement.unused) {
    raise(
      'credit_note',
      Math.round(creditable(invoices, booking.id, w)),
      w.from, w.to,
      creditNote(w.days, booking.reference),
    )
  }

  const rate = dailyRate(charges, booking)
  for (const w of settlement.extra) {
    raise(
      booking.mode === 'short_stay' ? 'booking' : 'rent',
      Math.round(w.days * rate),
      w.from, w.to,
      extraNote(w.days, booking.reference),
    )
  }

  return out
}

/** The status a property takes once an agreement is committed against it. */
export const statusForBooking = (booking: Booking): PropertyStatus =>
  booking.status === 'upcoming' ? 'reserved' : 'occupied'

/* ------------------------------ editing ---------------------------- *
 * Editing mirrors creation: a draft the form owns, and a function that
 * folds it back onto the record without touching anything the form does
 * not show. History, documents and identifiers survive an edit.
 * ------------------------------------------------------------------- */

export const clientDraftFrom = (c: Client): ClientDraft => ({
  name: c.name,
  kind: c.kind,
  email: c.email,
  phone: c.phone,
  nationality: c.nationality,
  status: c.status,
  emergencyContact: c.emergencyContact,
  notes: c.notes,
  propertyIds: c.propertyIds,
})

export function editClient(existing: Client, draft: ClientDraft): Client {
  return {
    ...existing,
    name: draft.name.trim(),
    kind: draft.kind,
    email: draft.email.trim(),
    phone: draft.phone.trim(),
    nationality: draft.nationality.trim() || 'Ugandan',
    status: draft.status,
    propertyIds: [...new Set(draft.propertyIds)],
    notes: draft.notes.trim(),
    emergencyContact: draft.emergencyContact.trim(),
  }
}

export const bookingDraftFrom = (b: Booking): BookingDraft => ({
  propertyId: b.propertyId,
  clientId: b.clientId,
  mode: b.mode,
  start: b.start,
  end: b.end ?? '',
  rate: b.rate,
  deposit: b.deposit,
  advanceMonths: b.advanceMonths,
  noticeDays: b.noticeDays,
  guests: b.guests,
  source: b.source,
  checkIn: b.checkIn,
  checkOut: b.checkOut,
  notes: b.notes,
})

/**
 * An edit cannot change which unit or which client an agreement is for,
 * nor its kind — those decide what charges were already raised against
 * it. Ending it early is a separate act, not an edit.
 */
export function editBooking(existing: Booking, draft: BookingDraft): Booking {
  return {
    ...existing,
    start: draft.start,
    end: existing.mode === 'rental' ? null : draft.end,
    rate: Math.max(0, Math.round(draft.rate)),
    deposit: Math.max(0, Math.round(draft.deposit)),
    advanceMonths: Math.max(advanceFloor(existing.mode), Math.round(draft.advanceMonths)),
    noticeDays: Math.max(0, Math.round(draft.noticeDays)),
    guests: Math.max(1, Math.round(draft.guests)),
    source: draft.source,
    checkIn: draft.checkIn || existing.checkIn,
    checkOut: draft.checkOut || existing.checkOut,
    notes: draft.notes.trim(),
  }
}

/**
 * Closing an agreement: the tenancy ends, so the unit comes free.
 *
 * An agreement closed on or before the day it began never ran, so it is
 * cancelled rather than completed and keeps its dates — an end date on or
 * before the start is not a period, and the schema rightly refuses one.
 */
export function endBooking(existing: Booking, on: string): Booking {
  const ranAtAll = on > existing.start
  return {
    ...existing,
    status: ranAtAll ? 'completed' : 'cancelled',
    end: ranAtAll ? on : existing.end,
  }
}

/* ------------------------------- team ------------------------------ */

export interface MemberDraft {
  name: string
  role: Role
  title: string
  email: string
  phone: string
  /** Only read for a manager or staff member; the other roles see all. */
  propertyIds: string[]
}

export const emptyMemberDraft = (): MemberDraft => ({
  name: '',
  role: 'staff',
  title: '',
  email: '',
  phone: '',
  propertyIds: [],
})

export const memberDraftFrom = (m: TeamMember): MemberDraft => ({
  name: m.name,
  role: m.role,
  title: m.title,
  email: m.email,
  phone: m.phone,
  propertyIds: [...(m.propertyIds ?? [])],
})

export function newMember(draft: MemberDraft): TeamMember {
  return {
    id: uid('om'),
    name: draft.name.trim(),
    role: draft.role,
    title: draft.title.trim() || roleTitle(draft.role),
    email: draft.email.trim(),
    phone: draft.phone.trim(),
    since: iso(TODAY),
    propertyIds: assignable(draft),
  }
}

export function editMember(existing: TeamMember, draft: MemberDraft): TeamMember {
  return {
    ...existing,
    name: draft.name.trim(),
    role: draft.role,
    title: draft.title.trim() || roleTitle(draft.role),
    email: draft.email.trim(),
    phone: draft.phone.trim(),
    propertyIds: assignable(draft),
  }
}

/* An owner and an accountant reach the whole workspace, so a list for
   them would be a second thing to keep in step with the first. Empty is
   how "no restriction" is written. */
const assignable = (draft: MemberDraft) =>
  (draft.role === 'manager' || draft.role === 'staff') ? draft.propertyIds : []

/** A sensible job title when someone does not supply one. */
const roleTitle = (role: Role): string => ({
  owner: 'Principal',
  manager: 'Property Manager',
  staff: 'Portfolio Assistant',
  accountant: 'Accountant',
  tenant: 'Tenant portal',
}[role])
