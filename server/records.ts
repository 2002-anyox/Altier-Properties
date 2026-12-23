/* ------------------------------------------------------------------ *
 * Properties, clients and agreements
 *
 * A request says what somebody typed. These writers decide what is
 * stored: every field is read by name and checked, references to other
 * records are looked up in this workspace, and anything the caller has no
 * say in — numbers, dates of record, who wrote it, what was paid — is
 * filled in here.
 * ------------------------------------------------------------------ */

import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import type { Db } from './db/client.js'
import * as t from './db/schema.js'
import { BadInput, Conflict, NotFound, requireOne, type Workspace } from './errors.js'
import { closeCancelled, hasMoney, lockBooking, log, newId, nextNumber } from './ledger.js'
import {
  asBody, clock, day, dayOrNull, email, list, money, oneOf, suppliedId, text, whole,
} from './validate.js'
import { depositFor, timesFor } from '../src/lib/agreement.js'
import { openingCharges } from '../src/lib/create.js'
import { dayIn } from '../src/lib/dates.js'
import { holdBlocking, whyBlocked } from '../src/lib/occupancy.js'
import type { TenancyMode } from '../src/lib/types.js'

const today = (w: Workspace) => dayIn(w.timezone)

/**
 * The id the browser gave a new record, or one of ours.
 *
 * Ids are unique across every workspace, so refusing one that is taken
 * would tell a stranger it exists. Taken here, it is a repeat of the same
 * save and is refused as one; taken anywhere else, it is quietly replaced.
 */
async function idFor(
  db: Db, table: typeof t.properties | typeof t.clients | typeof t.bookings,
  value: unknown, prefix: string, what: string,
) {
  const id = suppliedId(value)
  if (!id) return newId(prefix)
  const [mine] = await db.select({ id: table.id }).from(table).where(eq(table.id, id))
  if (mine) throw new Conflict(`That ${what} is already saved.`)
  const [row] = await db.select({ taken: sql<boolean>`altier_id_taken(${prefix}, ${id})` })
    .from(sql`(select 1) as one`)
  return row?.taken ? newId(prefix) : id
}

/* ---------------------------- properties --------------------------- */

const TYPES = ['apartment', 'house', 'villa', 'serviced', 'short_stay', 'commercial'] as const
const MODES = ['long_term', 'rental', 'short_stay'] as const

/**
 * A status somebody can set.
 *
 * Occupied and reserved are facts about who is living there and follow
 * from the agreements; what is left to decide is whether the unit is open
 * to let, under repair or retired.
 */
export function settableStatus(value: unknown): 'available' | 'maintenance' | 'inactive' {
  const status = oneOf(value, 'a status', ['available', 'occupied', 'reserved', 'maintenance', 'inactive'] as const)
  return status === 'maintenance' || status === 'inactive' ? status : 'available'
}

function pin(address: Record<string, unknown>) {
  const { lat, lng } = address
  if (lat === undefined || lat === null || lng === undefined || lng === null) return { latitude: null, longitude: null }
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new BadInput('That is not a location.')
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) throw new BadInput('That location is not on the map.')
  return { latitude: lat, longitude: lng }
}

/** A place on the district sketch: any number from 0 to 1. */
const spot = (v: unknown) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : 0.5)

async function propertyFields(db: Db, w: Workspace, body: Record<string, unknown>) {
  const address = asBody(body.address, 'an address')
  const managerId = text(body.managerId, 'a manager', 64, true)
  /* A colleague here, and one who works on the portfolio. Any id used to
     be accepted, a stranger's workspace included. */
  const [manager] = await db.select({ id: t.organizationMembers.id }).from(t.organizationMembers).where(and(
    eq(t.organizationMembers.id, managerId),
    eq(t.organizationMembers.organizationId, w.organizationId),
    ne(t.organizationMembers.role, 'tenant'),
  ))
  if (!manager) throw new BadInput('Choose somebody on your team to manage this property.')

  const landlordId = text(body.landlordId, 'the landlord', 64) || null
  if (landlordId) {
    const [landlord] = await db.select({ id: t.clients.id }).from(t.clients)
      .where(and(eq(t.clients.id, landlordId), eq(t.clients.organizationId, w.organizationId)))
    if (!landlord) throw new BadInput('Choose the landlord from your clients.')
  }
  const fee = body.managementFeePct ?? 0
  if (typeof fee !== 'number' || !Number.isFinite(fee) || fee < 0 || fee > 100) {
    throw new BadInput('A management fee has to be a percentage from 0 to 100.')
  }

  return {
    name: text(body.name, 'a name', 120, true),
    type: oneOf(body.type, 'a property type', TYPES),
    mode: oneOf(body.mode, 'how it is let', MODES),
    status: settableStatus(body.status),
    addressLine1: text(address.line1, 'an address', 200, true),
    district: text(address.district, 'the district', 80),
    city: text(address.city, 'the city', 80),
    country: text(address.country, 'the country', 80) || 'Uganda',
    mapX: spot(address.x), mapY: spot(address.y),
    ...pin(address),
    bedrooms: whole(body.bedrooms, 'the number of bedrooms', 0, 500, 0),
    bathrooms: whole(body.bathrooms, 'the number of bathrooms', 0, 500, 0),
    sizeSqm: whole(body.sizeSqm, 'the size', 0, 1_000_000, 0),
    price: money(body.price, 'the rent', 0, 0),
    managerId,
    availableFrom: dayOrNull(body.availableFrom, 'the date it is available'),
    notes: text(body.notes, 'the notes', 4000),
    landlordId,
    managementFeePct: landlordId ? Math.round(fee * 100) / 100 : 0,
  }
}

const amenitiesIn = (value: unknown) => {
  if (!Array.isArray(value) || value.some((a) => typeof a !== 'string')) {
    throw new BadInput('Amenities have to be a list of names.')
  }
  return list(value, 'the amenities', 60)
}

/** Replaces a property's amenity set; they are rows, not an array column. */
async function writeAmenities(db: Db, w: Workspace, propertyId: string, amenities: string[]) {
  await db.delete(t.propertyAmenities).where(eq(t.propertyAmenities.propertyId, propertyId))
  if (amenities.length) {
    await db.insert(t.propertyAmenities)
      .values(amenities.map((amenity) => ({ organizationId: w.organizationId, propertyId, amenity })))
  }
}

export async function addProperty(db: Db, w: Workspace, input: unknown) {
  const body = asBody(input, 'a property')
  const fields = await propertyFields(db, w, body)
  const amenities = body.amenities === undefined ? [] : amenitiesIn(body.amenities)
  const id = await idFor(db, t.properties, body.id, 'p', 'property')
  const code = `ALT-${String(await nextNumber(db, 'property')).padStart(3, '0')}`
  await db.insert(t.properties).values({
    ...fields, id, organizationId: w.organizationId, code,
    acquiredOn: dayOrNull(body.acquiredOn, 'the date it was taken on') ?? today(w),
    rating: 0, yieldPct: 0,
    photoSeed: whole(body.photoSeed, 'the picture', 0, 1_000_000, 0),
  })
  /* A manager sees the properties assigned to them, and a property nobody
     has been assigned to yet is invisible to the manager who just created
     it — so before anything else is written against it, it is theirs.
     The function decides; for an owner or accountant it does nothing. */
  await db.execute(sql`select altier_claim_property(${id})`)
  await writeAmenities(db, w, id, amenities)
  return id
}

export async function updateProperty(db: Db, w: Workspace, id: string, input: unknown) {
  const body = asBody(input, 'a property')
  const existing = requireOne(
    await db.select().from(t.properties)
      .where(and(eq(t.properties.id, id), eq(t.properties.organizationId, w.organizationId))),
    `property ${id}`,
  )
  const fields = await propertyFields(db, w, {
    landlordId: existing.landlordId, managementFeePct: existing.managementFeePct, ...body,
  })
  if (fields.mode !== existing.mode) {
    /* The price means a night in one and a month in the other, so a change
       of kind with somebody still there would rewrite what they pay. */
    const [live] = await db.select({ reference: t.bookings.reference }).from(t.bookings).where(and(
      eq(t.bookings.propertyId, id), inArray(t.bookings.status, ['upcoming', 'in_progress', 'pending']),
    )).limit(1)
    if (live) throw new Conflict(`${live.reference} is still running here, so how the unit is let cannot change yet.`)
  }
  await db.update(t.properties).set(fields).where(eq(t.properties.id, id))
  /* Left alone when the edit does not mention them. */
  if (body.amenities !== undefined) await writeAmenities(db, w, id, amenitiesIn(body.amenities))
}

export async function setPropertyStatus(db: Db, w: Workspace, id: string, value: unknown) {
  const property = requireOne(
    await db.select().from(t.properties)
      .where(and(eq(t.properties.id, id), eq(t.properties.organizationId, w.organizationId))),
    `property ${id}`,
  )
  const status = settableStatus(value)
  await db.update(t.properties).set({
    status,
    // Going vacant starts the clock the vacancy alerts read from.
    availableFrom: status === 'available' ? today(w) : property.availableFrom,
  }).where(eq(t.properties.id, id))
}

/* ------------------------------ clients ---------------------------- */

const clientFields = (body: Record<string, unknown>) => ({
  name: text(body.name, 'a name', 120, true),
  kind: oneOf(body.kind, 'a kind of client', ['tenant', 'guest', 'corporate', 'owner'] as const),
  status: oneOf(body.status, 'a status', ['active', 'past', 'prospect'] as const),
  email: email(body.email),
  phone: text(body.phone, 'the phone number', 40),
  nationality: text(body.nationality, 'the nationality', 60),
  notes: text(body.notes, 'the notes', 4000),
  emergencyContact: text(body.emergencyContact, 'the emergency contact', 200),
})

/** Links a client to units, each of which has to be one this person looks after. */
async function linkProperties(db: Db, w: Workspace, clientId: string, value: unknown) {
  const wanted = list(value, 'the properties', 500, 64)
  if (!wanted.length) return
  const visible = await db.select({ id: t.properties.id }).from(t.properties)
    .where(and(eq(t.properties.organizationId, w.organizationId), inArray(t.properties.id, wanted)))
  const missing = wanted.find((id) => !visible.some((v) => v.id === id))
  if (missing) throw new NotFound(`property ${missing} not found`)
  await db.insert(t.clientProperties)
    .values(wanted.map((propertyId) => ({ organizationId: w.organizationId, clientId, propertyId })))
    .onConflictDoNothing()
}

export async function addClient(db: Db, w: Workspace, input: unknown) {
  const body = asBody(input, 'a client')
  const fields = clientFields(body)
  const id = await idFor(db, t.clients, body.id, 'c', 'client')
  await db.insert(t.clients).values({
    ...fields, id, organizationId: w.organizationId, since: today(w), lifetimeValue: 0, rating: 0,
  })
  await linkProperties(db, w, id, body.propertyIds)

  /* A manager sees the clients linked to their properties. One created
     with no link would be saved and then vanish from the list of the
     person who made it. Refused instead, which rolls the insert back. */
  const [seen] = await db.select({ id: t.clients.id }).from(t.clients).where(eq(t.clients.id, id))
  if (!seen) {
    throw new BadInput(
      'Link this client to one of the properties you look after, or you will not be able to see them once they are saved.',
    )
  }
  await log(db, w, id, 'Client added', `${fields.name} added to the portfolio.`)
  return id
}

export async function updateClient(db: Db, w: Workspace, id: string, input: unknown) {
  const body = asBody(input, 'a client')
  requireOne(
    await db.select({ id: t.clients.id }).from(t.clients)
      .where(and(eq(t.clients.id, id), eq(t.clients.organizationId, w.organizationId))),
    `client ${id}`,
  )
  await db.update(t.clients).set(clientFields(body)).where(eq(t.clients.id, id))
  /* Left alone when the edit does not mention them. New links first: a
     manager reaches this client through them, and removing the last one
     before adding the next would put the client out of their reach. */
  if (body.propertyIds !== undefined) {
    const keep = list(body.propertyIds, 'the properties', 500, 64)
    await linkProperties(db, w, id, keep)
    await db.delete(t.clientProperties).where(and(
      eq(t.clientProperties.clientId, id),
      keep.length ? sql`${t.clientProperties.propertyId} not in ${keep}` : undefined,
    ))
  }
}

/* ---------------------------- agreements --------------------------- */

const SOURCES = ['direct', 'airbnb', 'booking_com', 'agency', 'corporate'] as const

function termsFrom(body: Record<string, unknown>, mode: TenancyMode, price: number) {
  const start = day(body.start, 'the start date')
  const end = mode === 'rental' ? null : dayOrNull(body.end, 'the end date')
  if (mode !== 'rental' && !end) {
    throw new BadInput('Only a rental may be open-ended; give the agreement an end date.')
  }
  if (end && end <= start) throw new BadInput('An agreement has to end after the day it starts.')
  const usual = timesFor(mode)
  return {
    startsOn: start, endsOn: end,
    /* No rate, or none worth the name, takes what the unit is let at. */
    rate: money(body.rate, 'the rent', 0, 0) || price,
    /* Zero is an answer; left out takes the usual one. */
    deposit: body.deposit === undefined || body.deposit === null
      ? depositFor({ mode, price }) : money(body.deposit, 'the deposit'),
    advanceMonths: mode === 'rental' ? whole(body.advanceMonths, 'the months in advance', 0, 60, 3) || 1 : 0,
    noticeDays: whole(body.noticeDays, 'the notice period', 0, 730, 0),
    guests: Math.max(1, whole(body.guests, 'the number of people', 0, 1000, 1)),
    source: body.source === undefined ? 'direct' as const : oneOf(body.source, 'where it came from', SOURCES),
    checkIn: clock(body.checkIn, 'the arrival time', usual.checkIn),
    checkOut: clock(body.checkOut, 'the departure time', usual.checkOut),
    notes: text(body.notes, 'the notes', 4000),
  }
}

/** Raises what an agreement asks for on day one. The figures are worked
 *  out here from the terms, never taken from a request. */
async function raiseOpening(
  db: Db, w: Workspace, b: { id: string; reference: string; propertyId: string; clientId: string; mode: TenancyMode },
  terms: ReturnType<typeof termsFrom>,
) {
  const charges = openingCharges({
    ...b, start: terms.startsOn, end: terms.endsOn, rate: terms.rate,
    deposit: terms.deposit, advanceMonths: terms.advanceMonths,
  }, await nextNumber(db, 'invoice'), today(w))
  if (!charges.length) return
  await db.insert(t.invoices).values(charges.map((i) => ({
    id: newId('i'), organizationId: w.organizationId, number: i.number,
    propertyId: b.propertyId, clientId: b.clientId, bookingId: b.id, type: i.type,
    issuedOn: i.issuedOn, dueOn: i.dueOn, amount: i.amount,
    earnsFrom: i.earnsFrom, earnsTo: i.earnsTo, paidAmount: 0,
    status: 'pending' as const, method: null, paidOn: null, memo: i.memo,
  })))
}

/**
 * An agreement commits the unit, opens the client's charges and links the
 * two. All of it happens in the request's transaction, so a rejected
 * charge cannot leave a tenancy half made.
 */
export async function addBooking(db: Db, w: Workspace, input: unknown) {
  const body = asBody(input, 'an agreement')
  const property = requireOne(
    await db.select().from(t.properties).where(and(
      eq(t.properties.id, text(body.propertyId, 'a property', 64, true)),
      eq(t.properties.organizationId, w.organizationId),
    )),
    `property ${String(body.propertyId)}`,
  )
  if (property.status === 'inactive') throw new Conflict(`${property.name} is retired. Make it available before letting it.`)
  /* Held for the transaction, because the one-home rule below is a read of
     this client's agreements followed by an insert, and two requests
     arriving together would both read "not housed". */
  const client = requireOne(
    await db.select({ id: t.clients.id, name: t.clients.name }).from(t.clients).where(and(
      eq(t.clients.id, text(body.clientId, 'a client', 64, true)),
      eq(t.clients.organizationId, w.organizationId),
    )).for('no key update'),
    `client ${String(body.clientId)}`,
  )

  const mode = oneOf(body.mode, 'a kind of agreement', MODES)
  const terms = termsFrom(body, mode, property.price)
  /* Whether it has begun is a matter of dates. A stay already over can be
     entered as history, which is the one thing a request may say. */
  const over = body.status === 'completed' && !!terms.endsOn && terms.endsOn <= today(w)
  const status = over ? 'completed' as const
    : body.status === 'pending' ? 'pending' as const
      : terms.startsOn > today(w) ? 'upcoming' as const : 'in_progress' as const

  if (!over) await assertNotAlreadyHoused(db, w, client, property)
  await assertUnitFree(db, w, { propertyId: property.id, start: terms.startsOn, end: terms.endsOn })

  const id = await idFor(db, t.bookings, body.id, 'b', 'agreement')
  const reference = `ALT-${await nextNumber(db, 'booking')}`
  await db.insert(t.bookings).values({
    ...terms, id, reference, organizationId: w.organizationId, propertyId: property.id, clientId: client.id,
    mode, status, paidThrough: null, createdAt: today(w),
    arrivedOn: over ? terms.startsOn : null, departedOn: over ? terms.endsOn : null,
  })
  await raiseOpening(db, w, { id, reference, propertyId: property.id, clientId: client.id, mode }, terms)
  if (!over) await db.update(t.clients).set({ status: 'active' }).where(eq(t.clients.id, client.id))
  // The link may already exist from an earlier tenancy in the same unit.
  await db.insert(t.clientProperties)
    .values({ organizationId: w.organizationId, clientId: client.id, propertyId: property.id })
    .onConflictDoNothing()
  return id
}

export async function updateBooking(db: Db, w: Workspace, id: string, input: unknown) {
  const body = asBody(input, 'an agreement')
  const existing = await lockBooking(db, w, id)
  /* Which unit and which client an agreement is for decides what was
     already charged against it, so an edit may not move either. */
  if ((body.propertyId !== undefined && body.propertyId !== existing.propertyId)
    || (body.clientId !== undefined && body.clientId !== existing.clientId)) {
    throw new Conflict('An agreement cannot be moved to another property or client. End it and open a new one.')
  }
  if (body.mode !== undefined && body.mode !== existing.mode) {
    throw new Conflict('What kind of agreement this is cannot change. End it and open a new one.')
  }
  if (existing.status === 'cancelled') {
    throw new Conflict('That agreement was cancelled. Make a new one instead.')
  }
  if (body.status === 'cancelled') return cancelBooking(db, w, id, { refund: true })
  if (body.status === 'completed' && existing.status !== 'completed') {
    throw new Conflict(existing.arrivedOn
      ? 'Check them out to end it, so the days, the bill and the deposit are settled.'
      : 'Nobody has moved in on this agreement. Cancel it instead.')
  }

  const terms = termsFrom(body, existing.mode, existing.rate)
  if (existing.departedOn) {
    /* The tenancy is over and settled. Its notes can still be added to. */
    await db.update(t.bookings).set({ notes: terms.notes }).where(eq(t.bookings.id, id))
    return undefined
  }
  await assertUnitFree(db, w, { propertyId: existing.propertyId, start: terms.startsOn, end: terms.endsOn }, id)

  const settled = existing.arrivedOn !== null || await hasMoney(db, id)
  if (settled && terms.startsOn !== existing.startsOn) {
    throw new Conflict('Money has moved or somebody has moved in, so the start date is fixed. Record what happened at check-in instead.')
  }
  const status = terms.startsOn > today(w) && !existing.arrivedOn
    ? (existing.status === 'pending' && body.status === 'pending' ? 'pending' as const : 'upcoming' as const)
    : existing.status === 'pending' && body.status === 'pending' ? 'pending' as const : 'in_progress' as const
  await db.update(t.bookings).set({ ...terms, status }).where(eq(t.bookings.id, id))

  /* Until money moves, the opening charges are only what the agreement
     asks for — so when its terms change, they do too. */
  const changed = terms.startsOn !== existing.startsOn || terms.endsOn !== existing.endsOn
    || terms.rate !== existing.rate || terms.deposit !== existing.deposit
    || terms.advanceMonths !== existing.advanceMonths
  if (!settled && changed) {
    await db.delete(t.invoices).where(eq(t.invoices.bookingId, id))
    await raiseOpening(db, w, existing, terms)
  } else if (terms.rate !== existing.rate) {
    await log(db, w, existing.clientId, `Rent changed · ${existing.reference}`,
      `From UGX ${existing.rate.toLocaleString('en-UG')} to UGX ${terms.rate.toLocaleString('en-UG')}, for charges raised from now on.`)
  }
  return undefined
}

/** Calling off an agreement nobody has moved in on. */
export async function cancelBooking(db: Db, w: Workspace, id: string, input: unknown) {
  const body = asBody(input ?? {}, 'a cancellation')
  const booking = await lockBooking(db, w, id)
  if (booking.status === 'cancelled') throw new Conflict('That agreement is already cancelled.')
  if (booking.arrivedOn) throw new Conflict('Somebody has moved in, so this is ended by checking them out.')
  const reason = text(body.reason, 'the reason', 300)
  await db.update(t.bookings).set({ status: 'cancelled' }).where(eq(t.bookings.id, id))
  await closeCancelled(db, w, booking, body.refund !== false)
  await log(db, w, booking.clientId, `Cancelled · ${booking.reference}`, reason || 'Cancelled before anybody moved in.')
  return undefined
}

/**
 * Notice: the day it was given, and the day they will go.
 *
 * It does not end the agreement. It tells the calendar when the unit
 * frees up, stops rent being raised past that day, and leaves the
 * leaving itself to check-out.
 */
export async function giveNotice(db: Db, w: Workspace, id: string, input: unknown) {
  const body = asBody(input, 'the notice')
  const booking = await lockBooking(db, w, id)
  if (booking.mode === 'short_stay') throw new Conflict('A short stay ends on its departure date, so it takes no notice.')
  if (booking.status === 'cancelled' || booking.departedOn) throw new Conflict('That agreement is already over.')
  const givenOn = body.givenOn ? day(body.givenOn, 'the day notice was given') : today(w)
  const leavingOn = day(body.leavingOn, 'the leaving date')
  if (givenOn > today(w)) throw new BadInput('Notice cannot be given on a day that has not happened yet.')
  if (leavingOn < givenOn) throw new BadInput('They cannot leave before notice was given.')
  if (leavingOn <= booking.startsOn) throw new BadInput('They cannot leave on or before the day the agreement starts.')
  if (booking.endsOn && leavingOn > booking.endsOn) {
    throw new BadInput(`The term already ends on ${booking.endsOn}, before that.`)
  }
  await db.update(t.bookings).set({ noticeGivenOn: givenOn, leavingOn }).where(eq(t.bookings.id, id))
  await log(db, w, booking.clientId, `Notice given · ${booking.reference}`, `Given ${givenOn}, leaving ${leavingOn}.`)
}

export async function withdrawNotice(db: Db, w: Workspace, id: string) {
  const booking = await lockBooking(db, w, id)
  if (!booking.noticeGivenOn) throw new Conflict('No notice has been given on that agreement.')
  if (booking.departedOn) throw new Conflict('They have already left.')
  await db.update(t.bookings).set({ noticeGivenOn: null, leavingOn: null }).where(eq(t.bookings.id, id))
  await log(db, w, booking.clientId, `Notice withdrawn · ${booking.reference}`, 'They are staying on.')
}

/**
 * Refuses an agreement that would overlap another on the same unit.
 * 0018's exclusion constraint is the rule; this is the same test asked
 * first, so the refusal can name the agreement in the way.
 */
async function assertUnitFree(
  db: Db, w: Workspace, b: { propertyId: string; start: string; end: string | null }, excludeId?: string,
) {
  const [clash] = await db.select({
    reference: t.bookings.reference, startsOn: t.bookings.startsOn,
    endsOn: t.bookings.endsOn, departedOn: t.bookings.departedOn,
  }).from(t.bookings).where(and(
    eq(t.bookings.organizationId, w.organizationId),
    eq(t.bookings.propertyId, b.propertyId),
    ne(t.bookings.status, 'cancelled'),
    excludeId ? ne(t.bookings.id, excludeId) : undefined,
    sql`daterange(${t.bookings.startsOn}, coalesce(${t.bookings.departedOn}, ${t.bookings.endsOn}), '[)')
        && daterange(${b.start}::date, ${b.end}::date, '[)')`,
  )).limit(1)
  if (!clash) return
  const to = clash.departedOn ?? clash.endsOn
  throw new Conflict(
    `This unit is already let under ${clash.reference} from ${clash.startsOn}`
    + `${to ? ` to ${to}` : ', open-ended'}. An agreement cannot overlap another on the same unit.`,
  )
}

/**
 * Refuses to place a client who is still in somewhere else.
 *
 * Reads the agreements rather than the client's property links: a link is
 * a connection — enquired, viewed, used to live there — and several are
 * ordinary. An agreement not closed or checked out of is a home.
 */
async function assertNotAlreadyHoused(
  db: Db, w: Workspace, client: { id: string; name: string }, into: { id: string; name: string },
) {
  const held = await db.select({
    id: t.bookings.id, propertyId: t.bookings.propertyId, clientId: t.bookings.clientId,
    status: t.bookings.status, departedOn: t.bookings.departedOn,
  }).from(t.bookings).where(and(
    eq(t.bookings.clientId, client.id), eq(t.bookings.organizationId, w.organizationId),
  ))
  const blocking = holdBlocking(held, client.id, into.id)
  if (!blocking) return
  const [already] = await db.select({ name: t.properties.name }).from(t.properties)
    .where(eq(t.properties.id, blocking.propertyId))
  throw new Conflict(whyBlocked(client.name, already?.name ?? 'their current home', into.name))
}
