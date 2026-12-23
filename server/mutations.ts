/* ------------------------------------------------------------------ *
 * Mutations
 *
 * These mirror the reducer in src/lib/store.tsx exactly. The client still
 * applies each change optimistically so the interface stays instant; the
 * server is the authority, and every handler returns the refreshed
 * portfolio so the two can never drift.
 * ------------------------------------------------------------------ */

import { randomUUID } from 'node:crypto'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import type { Db } from './db/client.js'
import * as t from './db/schema.js'
import { BadInput, Conflict, NotFound, requireOne, type Workspace } from './errors.js'
import { applyCredits, lockBooking, log, nextNumber } from './ledger.js'
import { day, email as emailOf, money, oneOf, text } from './validate.js'
import { rentFallingDue, settlementCharges } from '../src/lib/create.js'
import { dayIn } from '../src/lib/dates.js'
import { stayWindow } from '../src/lib/stay.js'
import { assertSeatAvailable } from './workspace.js'
import type {
  Booking, Invoice, MaintenanceStatus, ReminderSettings, Role, TeamMember,
} from '../src/lib/types.js'
import { MAINTENANCE_CATEGORIES } from '../src/lib/types.js'
import { TRADE_FOR } from '../src/lib/labels.js'

export { BadInput, Conflict, NotFound, type Workspace } from './errors.js'
export * from './ledger.js'
export * from './papers.js'
export * from './records.js'

/**
 * The calendar day where the workspace is. Not UTC: a payment taken at
 * one in the morning in Kampala is a payment taken that day.
 */
const today = (w: Workspace) => dayIn(w.timezone)

/**
 * A payment reminder, logged once it has been sent.
 *
 * Altier has no mail server and does not pretend to. The reminder leaves
 * from the sender's own WhatsApp, messages or email; this records which,
 * so the next person looking knows it was chased and when.
 */
export async function sendReminder(db: Db, w: Workspace, invoiceId: string, channel: unknown) {
  const via = oneOf(channel ?? 'note', 'how it was sent', ['whatsapp', 'sms', 'email', 'call', 'note'] as const)
  const invoice = requireOne(
    await db.select().from(t.invoices)
      .where(and(eq(t.invoices.id, invoiceId), eq(t.invoices.organizationId, w.organizationId))),
    `invoice ${invoiceId}`,
  )
  if (invoice.type === 'credit_note') throw new Conflict('That is money you owe them, so there is nothing to chase.')
  const owed = invoice.amount - invoice.paidAmount
  if (owed <= 0) throw new Conflict(`${invoice.number} is already settled in full.`)
  const word = { whatsapp: 'WhatsApp', sms: 'text message', email: 'email', call: 'phone', note: 'hand' }[via]
  await log(db, w, invoice.clientId, `Payment reminder · ${invoice.number}`,
    `Reminded by ${word}: UGX ${owed.toLocaleString('en-UG')} due ${invoice.dueOn}, ${invoice.memo}.`,
    via === 'whatsapp' ? 'sms' : via)
}

export async function setMaintenanceStatus(
  db: Db, w: Workspace, id: string, next_: unknown, actualCost?: number | null,
) {
  const status = oneOf(next_, 'a status', [
    'reported', 'scheduled', 'in_progress', 'awaiting_parts', 'completed',
  ] as const) as MaintenanceStatus
  const request = requireOne(
    await db.select().from(t.maintenanceRequests).where(and(
      eq(t.maintenanceRequests.id, id),
      eq(t.maintenanceRequests.organizationId, w.organizationId),
    )),
    `maintenance request ${id}`,
  )
  const completing = status === 'completed'
  /* What it cost is what somebody says it cost. The old code copied the
     estimate across on completion, which put a guess in the column the
     spend figure sums and left no way to tell the two apart. Absent, it
     stays absent — "not yet invoiced" is true, and a number nobody
     checked is not. */
  const settled = actualCost === undefined
    ? request.actualCost
    : (actualCost === null ? null : money(Math.round(actualCost), 'the cost'))
  const already = request.status === status

  await db.update(t.maintenanceRequests).set({
    status,
    /* Adding the bill to a finished job does not finish it again today. */
    completedOn: completing ? request.completedOn ?? today(w) : null,
    actualCost: settled,
  }).where(eq(t.maintenanceRequests.id, id))

  const [{ next }] = await db
    .select({ next: sql<number>`coalesce(max(${t.maintenanceEvents.position}), -1) + 1` })
    .from(t.maintenanceEvents)
    .where(eq(t.maintenanceEvents.requestId, id))

  await db.insert(t.maintenanceEvents).values({
    id: `${id}-event-${next}`,
    organizationId: w.organizationId,
    requestId: id,
    position: Number(next),
    at: today(w),
    label: completing && settled !== null
      ? `${already ? 'Cost recorded' : 'Completed'} · ${settled.toLocaleString('en-UG')} invoiced`
      : `Status changed to ${status.replace(/_/g, ' ')}`,
    by: w.name,
  })
}

export async function addMaintenance(db: Db, w: Workspace, input: Record<string, unknown>) {
  const title = text(input?.title, 'a title saying what needs doing', 200, true)
  const description = text(input.description, 'the description', 2000)
  const vendor = text(input.vendor, 'the vendor', 120)
  const priority = oneOf(input.priority, 'a priority', ['urgent', 'high', 'medium', 'low'] as const)
  const category = oneOf(input.category ?? 'structural', 'a category', MAINTENANCE_CATEGORIES)
  const dueOn = day(input.dueOn, 'the target date')
  const estimate = money(input.estimatedCost, 'the estimate', 0, 0)
  /* The property has to be one this workspace holds. A job against
     nothing used to be accepted by the form and refused by a foreign key,
     after the board had already announced it. */
  requireOne(
    await db.select({ id: t.properties.id }).from(t.properties).where(and(
      eq(t.properties.id, String(input.propertyId ?? '')),
      eq(t.properties.organizationId, w.organizationId),
    )),
    `property ${input.propertyId}`,
  )

  const id = `m-${randomUUID().slice(0, 12)}`
  const reference = `MNT-${await nextNumber(db, 'maintenance')}`

  await db.insert(t.maintenanceRequests).values({
    id,
    organizationId: w.organizationId,
    reference,
    propertyId: String(input.propertyId),
    title,
    description: description || 'Logged from the maintenance board.',
    category,
    priority,
    status: 'reported',
    vendor,
    trade: TRADE_FOR[category],
    assigneeId: await assignableTo(db, w, text(input.assigneeId, 'who it is assigned to', 64)),
    reportedBy: w.name,
    reportedOn: today(w),
    dueOn,
    completedOn: null,
    estimatedCost: estimate,
    actualCost: null,
  })
  await db.insert(t.maintenanceEvents).values({
    id: `${id}-event-0`, organizationId: w.organizationId, requestId: id, position: 0,
    at: today(w), label: 'Request logged', by: w.name,
  })
  return id
}

/**
 * Who a job may be handed to.
 *
 * A colleague in this workspace, or nobody named — in which case it sits
 * with whoever logged it, which is at least somebody real. The check is
 * here rather than in the form because the form is not what stops a
 * request naming a member of another landlord's staff.
 */
async function assignableTo(db: Db, w: Workspace, assigneeId?: string) {
  if (!assigneeId) return w.memberId
  const rows = await db.select({ id: t.organizationMembers.id })
    .from(t.organizationMembers).where(and(
      eq(t.organizationMembers.id, assigneeId),
      eq(t.organizationMembers.organizationId, w.organizationId),
      ne(t.organizationMembers.role, 'tenant'),
    ))
  if (!rows.length) throw new NotFound(`team member ${assigneeId} not found`)
  return assigneeId
}

/**
 * Handing a job to somebody else, and saying so on its timeline.
 *
 * A reassignment is a thing that happened to the job, so it belongs in
 * the history rather than only in the current value of a column.
 */
export async function reassignMaintenance(
  db: Db, w: Workspace, id: string, assigneeId: string,
) {
  const request = requireOne(
    await db.select().from(t.maintenanceRequests).where(and(
      eq(t.maintenanceRequests.id, id),
      eq(t.maintenanceRequests.organizationId, w.organizationId),
    )),
    `maintenance request ${id}`,
  )
  const next = await assignableTo(db, w, assigneeId)
  if (next === request.assigneeId) return

  const [who] = await db.select({ name: t.profiles.name })
    .from(t.organizationMembers)
    .innerJoin(t.profiles, eq(t.profiles.id, t.organizationMembers.profileId))
    .where(eq(t.organizationMembers.id, next))

  await db.update(t.maintenanceRequests)
    .set({ assigneeId: next })
    .where(eq(t.maintenanceRequests.id, id))

  const [{ position }] = await db
    .select({ position: sql<number>`coalesce(max(${t.maintenanceEvents.position}), -1) + 1` })
    .from(t.maintenanceEvents)
    .where(eq(t.maintenanceEvents.requestId, id))

  await db.insert(t.maintenanceEvents).values({
    id: `${id}-event-${position}`,
    organizationId: w.organizationId,
    requestId: id,
    position: Number(position),
    at: today(w),
    label: `Assigned to ${who?.name ?? 'a colleague'}`,
    by: w.name,
  })
}

export async function addNote(db: Db, w: Workspace, clientId: string, body: unknown) {
  requireOne(
    await db.select({ id: t.clients.id }).from(t.clients)
      .where(and(eq(t.clients.id, clientId), eq(t.clients.organizationId, w.organizationId))),
    `client ${clientId}`,
  )
  await log(db, w, clientId, 'Internal note', text(body, 'a note', 4000, true))
}

/* Each lead time with the range that makes sense for it. A negative
   lead time, or one of ten thousand days, was stored as given and then
   drove the notifications — and now drives how far ahead rent is raised. */
const LEADS: Array<[keyof ReminderSettings, string, number]> = [
  ['rentDueLeadDays', 'Rent reminders', 60],
  ['leaseExpiryLeadDays', 'Lease expiry reminders', 365],
  ['checkInLeadHours', 'Arrival reminders', 168],
  ['vacancyAlertDays', 'Vacancy alerts', 365],
  ['maintenanceLeadDays', 'Maintenance reminders', 90],
]

export async function updateReminders(db: Db, w: Workspace, patch: Partial<ReminderSettings>) {
  const set: Record<string, unknown> = { updatedAt: new Date() }
  for (const [key, label, max] of LEADS) {
    const value = patch[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
      throw new BadInput(`${label} have to be a whole number from 0 to ${max}.`)
    }
    set[key] = value
  }
  await db.update(t.reminderSettings).set(set)
    .where(eq(t.reminderSettings.organizationId, w.organizationId))
}

/**
 * Raises the rent that has come due across one workspace.
 *
 * Called as the portfolio is read, because the API is serverless and no
 * process lives between requests to run a schedule. Runs as the service
 * rather than as the viewer — keeping the books current is not something
 * a viewer does, and a tenant's own load should not be refused for it —
 * so every query names the workspace explicitly.
 *
 * Its own short transaction, holding a lock on the workspace for its
 * length, so two loads in the same minute raise October once between
 * them; the unique index on (agreement, period) is the backstop. Kept out
 * of the request's transaction on purpose: a check-out in flight holds
 * its agreement for update, and an insert referencing that agreement from
 * inside the same request would wait on itself.
 */
export async function raiseDueRent(db: Db, organizationId: string, today: string) {
  /* Which agreements have run past the last day anything was charged for.
     Asked first and without the lock, because on almost every load the
     answer is none — this used to read every live agreement, all their
     charges and every invoice number in the workspace to find that out. */
  const due = async (on: Db) => {
    const lead = sql`coalesce((select least(greatest(rent_due_lead_days, 0), 60)
      from reminder_settings where organization_id = ${organizationId}), 0)`
    return on.select({
      booking: t.bookings,
      lead: sql<number>`${lead}::int`,
    }).from(t.bookings).where(and(
      eq(t.bookings.organizationId, organizationId),
      inArray(t.bookings.mode, ['long_term', 'rental']),
      ne(t.bookings.status, 'cancelled'),
      ne(t.bookings.status, 'pending'),
      sql`${t.bookings.departedOn} is null and ${t.bookings.rate} > 0`,
      sql`(select max(i.earns_to) from invoices i
            where i.booking_id = ${t.bookings.id} and i.type in ('rent', 'advance', 'booking'))
          between ${t.bookings.startsOn} and least(
            ${today}::date + ${lead},
            coalesce(${t.bookings.endsOn} - 1, 'infinity'::date),
            coalesce(${t.bookings.leavingOn} - 1, 'infinity'::date))`,
    ))
  }
  if (!(await due(db)).length) return 0

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'rent:' + organizationId}))`)
    const live = await due(tx as unknown as Db)
    if (!live.length) return 0

    const charges = await tx.select().from(t.invoices).where(and(
      eq(t.invoices.organizationId, organizationId),
      inArray(t.invoices.bookingId, live.map((r) => r.booking.id)),
    ))
    const [{ top }] = await tx.select({
      top: sql<number>`greatest(coalesce(max(substring(${t.invoices.number} from '^ALT-INV-(\\d{1,8})$')::bigint), 0), 5000)`,
    }).from(t.invoices).where(eq(t.invoices.organizationId, organizationId))

    const raised: Invoice[] = []
    for (const { booking: b, lead } of live) {
      raised.push(...rentFallingDue(
        {
          id: b.id, reference: b.reference, propertyId: b.propertyId, clientId: b.clientId,
          mode: b.mode, status: b.status, rate: b.rate, start: b.startsOn, end: b.endsOn,
          departedOn: b.departedOn, leavingOn: b.leavingOn,
        },
        charges.filter((c) => c.bookingId === b.id) as unknown as Invoice[],
        today,
        Number(top) + 1 + raised.length,
        Number(lead),
      ))
    }
    if (!raised.length) return 0

    await tx.insert(t.invoices).values(raised.map((i) => ({
      id: `i-${randomUUID().slice(0, 12)}`, organizationId, number: i.number, propertyId: i.propertyId,
      clientId: i.clientId, bookingId: i.bookingId, type: i.type,
      issuedOn: i.issuedOn, dueOn: i.dueOn, amount: i.amount,
      earnsFrom: i.earnsFrom, earnsTo: i.earnsTo, paidAmount: 0, status: 'pending' as const,
      method: null, paidOn: null, memo: i.memo,
    }))).onConflictDoNothing()
    return raised.length
  })
}

/* ------------------------ editing and removal ---------------------- *
 * Removal is where the schema's relationships stop being theoretical.
 * A client with a tenancy behind them cannot simply vanish — their
 * charges reference them — so the refusal happens here, with a reason
 * worth reading, rather than as a foreign-key error from the driver.
 * ------------------------------------------------------------------- */

/* --------------------- arriving and leaving ------------------------ *
 * The two moments a letting business actually turns on, and until now
 * there was no way to record either. An agreement moved from "upcoming"
 * to "in progress" by the calendar alone, and the only way to end one was
 * to end it — which is not the same as somebody having left.
 * ------------------------------------------------------------------- */

/**
 * They arrived.
 *
 * Stamps the day, starts the agreement running and holds the unit. The
 * date is taken rather than assumed, because a guest who turns up two
 * days late did not arrive on the day the agreement says.
 */
export async function checkIn(db: Db, w: Workspace, id: string, on?: string) {
  const booking = await lockBooking(db, w, id)
  if (booking.status === 'cancelled') {
    throw new Conflict('That agreement was cancelled, so nobody is arriving on it.')
  }
  if (booking.arrivedOn) {
    throw new Conflict(`They were already checked in on ${booking.arrivedOn}.`)
  }
  if (booking.departedOn) throw new Conflict('That agreement is already over.')
  const arrivedOn = on ?? today(w)
  if (arrivedOn > today(w)) throw new BadInput('An arrival cannot be recorded for a day that has not happened yet.')
  if (booking.endsOn && arrivedOn > booking.endsOn) {
    throw new Conflict('That agreement had already ended by then.')
  }

  await db.update(t.bookings)
    .set({ arrivedOn, status: 'in_progress' })
    .where(eq(t.bookings.id, id))

  await db.update(t.properties)
    .set({ status: 'occupied', availableFrom: null })
    .where(eq(t.properties.id, booking.propertyId))

  await db.update(t.clients).set({ status: 'active' }).where(eq(t.clients.id, booking.clientId))

  await log(db, w, booking.clientId, `Checked in · ${booking.reference}`, `Arrived ${arrivedOn}.`)
}

/**
 * They left.
 *
 * Ends the agreement, frees the unit from that date, and says plainly
 * what is still owed rather than quietly closing over it — a departure is
 * exactly when somebody wants to know whether the account is clear and
 * whether the deposit comes back.
 */
export async function checkOut(
  db: Db, w: Workspace, id: string, on?: string, settle = true,
) {
  const booking = await lockBooking(db, w, id)
  if (!booking.arrivedOn) {
    throw new Conflict('Nobody has checked in on that agreement yet.')
  }
  if (booking.departedOn) {
    throw new Conflict(`They already checked out on ${booking.departedOn}.`)
  }
  const departedOn = on ?? today(w)
  if (departedOn > today(w)) {
    throw new BadInput('A departure cannot be recorded before it happens. If they have given notice, record the leaving date instead.')
  }
  if (departedOn < booking.arrivedOn) {
    throw new Conflict('They cannot have left before they arrived.')
  }

  /* endsOn is left exactly as it was, including null on an open-ended
     rental. It is the term that was agreed; departedOn is what happened.
     Writing the departure into it would rewrite the agreement around the
     guest — and on a tenancy that ended the day it began, would write an
     end date the schema rightly refuses. */
  await db.update(t.bookings)
    .set({ departedOn, status: 'completed' })
    .where(eq(t.bookings.id, id))

  /* Free from the day they went, not from today — a departure recorded
     late should not make the unit look occupied in the meantime. */
  await db.update(t.properties)
    .set({ status: 'available', availableFrom: departedOn })
    .where(eq(t.properties.id, booking.propertyId))

  /* The bill follows the days, not the plan.
     A stay is priced before anybody has stayed in it, so a departure is
     the first moment the real number is knowable. Whatever was charged
     for days nobody used comes back as a credit note, and whatever was
     lived through and never billed is charged at the rate that was
     already running. Both are new documents: the charges already sent
     stand exactly as they were sent.
     Computed here rather than taken from the request — this is money, and
     the client may propose a departure date but never an amount. */
  const daysStayed = stayWindow(
    { start: booking.startsOn, arrivedOn: booking.arrivedOn, departedOn },
    departedOn,
  ).days
  const settlement = settle
    ? await settleOnDeparture(db, w, booking, departedOn)
    : { credit: 0, due: 0, raised: [] as Invoice[] }

  /* Their stay becomes part of the property's occupancy history, which is
     what the property record shows and what the reports read. */
  /* What the stay brought in: refunds taken off, the deposit left out. */
  const [{ paid }] = await db.select({
    paid: sql<number>`coalesce(sum(case ${t.invoices.type}
      when 'credit_note' then -${t.invoices.paidAmount} when 'deposit' then 0
      else ${t.invoices.paidAmount} end), 0)::bigint`,
  }).from(t.invoices).where(eq(t.invoices.bookingId, id))

  const [client] = await db.select({ name: t.clients.name }).from(t.clients)
    .where(eq(t.clients.id, booking.clientId))

  await db.insert(t.occupancySpells).values({
    id: `${booking.id}-spell`,
    organizationId: w.organizationId,
    propertyId: booking.propertyId,
    clientName: client?.name ?? 'Former tenant',
    startsOn: booking.arrivedOn,
    endsOn: departedOn,
    mode: booking.mode,
    revenue: Number(paid) || 0,
  }).onConflictDoNothing()

  /* What the account comes to now the adjustment is on it. A credit note
     counts the other way, so a guest who overpaid for days they did not
     use lands on a negative balance — money owed back rather than owed. */
  const [{ owed }] = await db.select({
    owed: sql<number>`coalesce(sum(
      (case when ${t.invoices.type} = 'credit_note' then -1 else 1 end)
      * (${t.invoices.amount} - ${t.invoices.paidAmount})
    ), 0)::bigint`,
  }).from(t.invoices).where(and(
    eq(t.invoices.bookingId, id),
    sql`${t.invoices.amount} > ${t.invoices.paidAmount}`,
  ))

  const balance = Number(owed) || 0
  const adjustment = settlement.credit > 0
    ? ` ${settlement.credit.toLocaleString('en-UG')} credited for days not used.`
    : settlement.due > 0
      ? ` ${settlement.due.toLocaleString('en-UG')} charged for days beyond the agreement.`
      : ''

  await log(db, w, booking.clientId, `Checked out · ${booking.reference}`, `Left ${departedOn}.${adjustment} ${
      balance > 0
        ? `${balance.toLocaleString('en-UG')} still outstanding on this agreement.`
        : balance < 0
          ? `${Math.abs(balance).toLocaleString('en-UG')} is owed back to them.`
          : 'Nothing outstanding on this agreement.'
    }`.trim())

  return {
    outstanding: balance,
    deposit: booking.deposit,
    credit: settlement.credit,
    due: settlement.due,
    daysStayed,
    adjusted: settlement.raised.length,
  }
}

/**
 * Work out what the days actually spent come to, and raise the difference.
 *
 * Reads the agreement's own charges back out of the ledger and hands them
 * to the same settlement function the check-out screen used to show the
 * figure, so what somebody was shown before they pressed the button is
 * what lands on the account after they did.
 */
async function settleOnDeparture(
  db: Db, w: Workspace, booking: typeof t.bookings.$inferSelect, departedOn: string,
) {
  const mine = await db.select().from(t.invoices)
    .where(and(eq(t.invoices.organizationId, w.organizationId), eq(t.invoices.bookingId, booking.id)))

  const raised = settlementCharges(
    {
      id: booking.id,
      reference: booking.reference,
      propertyId: booking.propertyId,
      clientId: booking.clientId,
      mode: booking.mode,
      rate: booking.rate,
      start: booking.startsOn,
      end: booking.endsOn,
      arrivedOn: booking.arrivedOn,
      /* The departure being recorded now, not the one on the row — the
         update above has landed, but this is clearer than relying on it. */
      departedOn,
    } as Booking,
    mine as unknown as Invoice[],
    departedOn,
    await nextNumber(db, 'invoice'),
    today(w),
  )

  if (raised.length) {
    await db.insert(t.invoices).values(raised.map((i) => ({
      id: `i-${randomUUID().slice(0, 12)}`, organizationId: w.organizationId,
      number: i.number, propertyId: i.propertyId, clientId: i.clientId,
      bookingId: i.bookingId, type: i.type, issuedOn: i.issuedOn, dueOn: i.dueOn,
      amount: i.amount, earnsFrom: i.earnsFrom, earnsTo: i.earnsTo,
      paidAmount: i.paidAmount, status: i.status, method: i.method,
      paidOn: i.paidOn, memo: i.memo,
    })))
  }
  /* A bill nobody paid and a credit for the same stay cancel out, rather
     than leaving a debt and a refund open side by side. */
  await applyCredits(db, w, booking.id)

  return {
    credit: raised.filter((i) => i.type === 'credit_note').reduce((a, i) => a + i.amount, 0),
    due: raised.filter((i) => i.type !== 'credit_note').reduce((a, i) => a + i.amount, 0),
    raised,
  }
}

/** Removing a property takes its agreements, charges and jobs with it. */
export async function deleteProperty(db: Db, w: Workspace, id: string) {
  requireOne(
    await db.select({ id: t.properties.id }).from(t.properties)
      .where(and(eq(t.properties.id, id), eq(t.properties.organizationId, w.organizationId))),
    `property ${id}`,
  )
  const [{ n: agreements }] = await db.select({ n: sql<number>`count(*)::int` })
    .from(t.bookings).where(eq(t.bookings.propertyId, id))
  const [{ n: charges }] = await db.select({ n: sql<number>`count(*)::int` })
    .from(t.invoices).where(eq(t.invoices.propertyId, id))

  /* The same rule a client has, for the same reason. This used to delete
     every charge on the unit first — paid ones included — so removing a
     property erased the record of money that had actually moved, and
     a manager scoped to one unit could take seventeen invoices with it.
     A property with history is retired, not removed. */
  const [{ n: costs }] = await db.select({ n: sql<number>`count(*)::int` })
    .from(t.expenses).where(eq(t.expenses.propertyId, id))
  if (agreements > 0 || charges > 0 || costs > 0) {
    throw new Conflict(
      `${describe(agreements, 'agreement')}, ${describe(charges, 'charge')} and ${describe(costs, 'expense')} reference this property, `
      + 'so removing it would destroy that history. Mark it inactive instead.',
    )
  }

  /* Nothing financial left, so what remains is the property's own detail
     and the access granted to it. The access rows carry no foreign key,
     and left behind they handed a re-created property with the same id
     straight back to whoever was assigned the old one. */
  await db.delete(t.memberProperties).where(eq(t.memberProperties.propertyId, id))
  await db.delete(t.invitationProperties).where(eq(t.invitationProperties.propertyId, id))
  await db.delete(t.properties).where(eq(t.properties.id, id))
}

/** Removing a client nobody has ever let to. */
export async function deleteClient(db: Db, w: Workspace, id: string) {
  requireOne(
    await db.select({ id: t.clients.id }).from(t.clients)
      .where(and(eq(t.clients.id, id), eq(t.clients.organizationId, w.organizationId))),
    `client ${id}`,
  )
  const [{ n: agreements }] = await db.select({ n: sql<number>`count(*)::int` })
    .from(t.bookings).where(eq(t.bookings.clientId, id))
  const [{ n: charges }] = await db.select({ n: sql<number>`count(*)::int` })
    .from(t.invoices).where(eq(t.invoices.clientId, id))

  /* Their charges are the record of what was owed and paid. Deleting the
     client would either destroy that or orphan it, so refuse and point
     at the honest alternative. */
  if (agreements > 0 || charges > 0) {
    throw new Conflict(
      `${describe(agreements, 'agreement')} and ${describe(charges, 'charge')} reference this client, `
      + 'so removing them would destroy that history. Mark them as past instead.',
    )
  }

  /* A portal login is granted from this record and has to leave with it.
     Left behind, it kept working: it reached whatever record next took
     this id, because the policy matches on the id and ids are supplied by
     the caller. And with the record gone there was no longer a screen to
     close it from. The foreign key added in 0013 is the backstop; this is
     the part that also ends the sessions and retires the account. */
  const [portal] = await db.select({
    id: t.organizationMembers.id,
    profileId: t.organizationMembers.profileId,
  })
    .from(t.organizationMembers).where(and(
      eq(t.organizationMembers.organizationId, w.organizationId),
      eq(t.organizationMembers.clientId, id),
    ))
  if (portal) await retirePortalLogin(db, w, portal)

  await db.delete(t.clients).where(eq(t.clients.id, id))
}

export async function deleteBooking(db: Db, w: Workspace, id: string) {
  const booking = await lockBooking(db, w, id)

  /* Deleting is for an agreement that should never have been recorded:
     nobody moved in and no money moved. Anything else is history, and
     history is ended, not erased — the same rule a client and a property
     already keep.

     The old rule tried to have it both ways. Unpaid charges went with the
     agreement and paid ones stayed behind unlinked, which left orphans in
     the ledger belonging to no agreement; a pending credit note — a refund
     the business owes — counted as unpaid and was silently destroyed; and
     once a credit note had been refunded the unlinking broke the
     constraint that a credit note names its agreement, so the delete
     failed with a raw database message and could never succeed. */
  const charges = await db.select({
    type: t.invoices.type, paidAmount: t.invoices.paidAmount,
  }).from(t.invoices).where(eq(t.invoices.bookingId, id))
  const paid = charges.filter((c) => c.paidAmount > 0).length
  const credits = charges.filter((c) => c.type === 'credit_note').length
  if (booking.arrivedOn || paid > 0 || credits > 0) {
    const why = [
      booking.arrivedOn && `they checked in on ${booking.arrivedOn}`,
      paid > 0 && `${describe(paid, 'charge')} with money against ${paid === 1 ? 'it' : 'them'}`,
      credits > 0 && `${describe(credits, 'credit note')}`,
    ].filter(Boolean).join(', ')
    throw new Conflict(
      `${booking.reference} has history — ${why} — so it is kept. End it instead.`,
    )
  }

  /* A mistake, then. Every charge on it is unpaid, and was only ever an
     expectation this agreement created, so it goes with it rather than
     leaving arrears behind that nobody owes. */
  await db.delete(t.invoices).where(eq(t.invoices.bookingId, id))
  await db.delete(t.bookings).where(eq(t.bookings.id, id))
  await db.update(t.properties)
    .set({ status: 'available', availableFrom: null })
    .where(eq(t.properties.id, booking.propertyId))
}

/* -------------------------------- team ----------------------------- *
 * A person and their place in a workspace are two rows now, and the
 * distinction matters. The profile is the login — one email, one
 * password, one set of linked Google and Apple accounts — and it belongs
 * to the person, not to any customer. The membership is the seat they
 * hold here, and it is what removing somebody removes.
 *
 * So an agency bookkeeper who works for two landlords signs in once and
 * switches between them, and a landlord who lets them go takes away the
 * membership without touching an account they do not own.
 * ------------------------------------------------------------------- */

/**
 * Creates a login, through the one door the database leaves open for it.
 *
 * A request scoped to a workspace may read its colleagues' profiles and
 * write none of them — so a brand-new colleague needs a function that
 * runs with the table owner's rights. That function refuses an address
 * that already exists, which is what keeps this from being a way to
 * capture somebody else's account.
 */
async function createProfile(db: Db, input: {
  id: string
  email: string
  name: string
  phone: string
  passwordHash: string | null
}) {
  await db.execute(sql`select altier_create_profile(
    ${input.id}, ${input.email}, ${input.name}, ${input.phone}, ${input.passwordHash})`)
  return input.id
}

/**
 * Adds somebody to this workspace, and refuses when the plan has no seat
 * for them or the address already belongs to somebody.
 *
 * The seat check runs inside the caller's transaction, immediately before
 * the row is written, which is what stops two owners from spending the
 * same last seat at the same moment.
 */
export async function addMember(
  db: Db, w: Workspace, member: TeamMember, passwordHash?: string,
) {
  const email = member.email.trim().toLowerCase()
  await assertSeatAvailable(db, w.organizationId, member.role)

  /* An address that already has an account belongs to a person, and this
     workspace does not get to decide they work here. Adding them directly
     would hand whoever runs this workspace a password reset for an
     account that may open somebody else's books — so that route is an
     invitation, which they accept or ignore. */
  const [existing] = await db.select({ id: t.profiles.id }).from(t.profiles)
    .where(sql`lower(${t.profiles.email}) = ${email}`)
  if (existing) {
    throw new Conflict(
      `${email} already has an Altier account. Send them an invitation instead — `
      + 'they join by accepting it.',
    )
  }

  const profileId = await createProfile(db, {
    id: `pr-${randomUUID().slice(0, 12)}`,
    email,
    name: member.name,
    phone: member.phone ?? '',
    passwordHash: passwordHash ?? null,
  })

  await db.insert(t.organizationMembers).values({
    id: member.id,
    organizationId: w.organizationId,
    profileId,
    role: member.role,
    title: member.title,
    status: 'active',
    since: member.since,
  })
  await assignProperties(db, member.id, member.role, member.propertyIds ?? [])
  return { id: member.id, profileId }
}

/**
 * Which properties a manager or staff member may touch.
 *
 * An owner and an accountant have no rows here at all, because they see
 * the whole workspace and a list would only be a second thing to keep in
 * step. For the other two the list is the access: the policies read it to
 * decide what their queries return, which is why it is rewritten whole
 * rather than added to.
 */
async function assignProperties(db: Db, memberId: string, role: Role, propertyIds: string[]) {
  await db.delete(t.memberProperties).where(eq(t.memberProperties.memberId, memberId))
  if (role !== 'manager' && role !== 'staff') return
  const rows = [...new Set(propertyIds)].filter(Boolean).map((propertyId) => ({ memberId, propertyId }))
  if (rows.length) await db.insert(t.memberProperties).values(rows)
}

export async function updateMember(db: Db, w: Workspace, id: string, member: TeamMember) {
  const existing = requireOne(
    await db.select().from(t.organizationMembers).where(and(
      eq(t.organizationMembers.id, id),
      eq(t.organizationMembers.organizationId, w.organizationId),
    )),
    `team member ${id}`,
  )

  /* Demoting the last owner would leave the workspace with nobody who can
     manage billing, invite anybody or promote a replacement — a locked
     door with the key inside. */
  if (existing.role === 'owner' && member.role !== 'owner') {
    await assertAnotherOwner(db, w.organizationId, id,
      'This is the last owner. Make somebody else an owner first.')
  }
  /* A staff membership cannot become a tenant one: a tenant membership
     names the client whose records it may read, and there is nothing here
     to name. The check constraint on the table would refuse it anyway. */
  if (member.role === 'tenant' && existing.role !== 'tenant') {
    throw new Conflict('Tenant portal access is granted from the tenant\'s own record.')
  }
  if (member.role !== existing.role && existing.role === 'tenant') {
    throw new Conflict('A tenant login cannot be turned into a staff account. Invite them instead.')
  }

  await db.update(t.organizationMembers)
    .set({ role: member.role, title: member.title })
    .where(eq(t.organizationMembers.id, id))

  await db.update(t.profiles)
    .set({ name: member.name, phone: member.phone })
    .where(eq(t.profiles.id, existing.profileId))

  /* Omitting the list leaves the assignments alone; sending an empty one
     clears them. The difference matters — an edit that only changes a job
     title must not quietly revoke somebody's properties. */
  if (member.propertyIds) await assignProperties(db, id, member.role, member.propertyIds)
  else if (member.role !== existing.role) await assignProperties(db, id, member.role, [])
}

/**
 * Removing somebody from this workspace.
 *
 * The membership goes; the profile stays, because it may be their seat in
 * somebody else's workspace and is in any case their login, not this
 * customer's property. Their sessions here die with the membership — the
 * next request finds no active row and sees nothing.
 */
export async function deleteMember(db: Db, w: Workspace, id: string) {
  const existing = requireOne(
    await db.select().from(t.organizationMembers).where(and(
      eq(t.organizationMembers.id, id),
      eq(t.organizationMembers.organizationId, w.organizationId),
    )),
    `team member ${id}`,
  )

  const [{ n: managed }] = await db.select({ n: sql<number>`count(*)::int` })
    .from(t.properties).where(eq(t.properties.managerId, id))
  if (managed > 0) {
    throw new Conflict(
      `They manage ${describe(managed, 'property', 'properties')}. `
      + 'Reassign those to someone else before removing them.',
    )
  }
  const [{ n: jobs }] = await db.select({ n: sql<number>`count(*)::int` })
    .from(t.maintenanceRequests).where(eq(t.maintenanceRequests.assigneeId, id))
  if (jobs > 0) {
    throw new Conflict(
      `They are assigned ${describe(jobs, 'maintenance job')}. Reassign those first.`,
    )
  }
  if (existing.role === 'owner') {
    await assertAnotherOwner(db, w.organizationId, id,
      'This is the last owner. A workspace cannot be left without one.')
  }

  await db.delete(t.organizationMembers).where(eq(t.organizationMembers.id, id))
  /* Whatever they were in the middle of, they are not in it any more.
     The membership row is gone, so a session pointing at this workspace
     already resolves to nothing; this closes it rather than leaving a
     cookie that looks valid until it expires. */
  await db.delete(t.sessions).where(and(
    eq(t.sessions.profileId, existing.profileId),
    eq(t.sessions.organizationId, w.organizationId),
  ))
}

/** Refuses unless somebody other than `id` is still an active owner. */
async function assertAnotherOwner(db: Db, organizationId: string, id: string, message: string) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` })
    .from(t.organizationMembers).where(and(
      eq(t.organizationMembers.organizationId, organizationId),
      eq(t.organizationMembers.role, 'owner'),
      eq(t.organizationMembers.status, 'active'),
      ne(t.organizationMembers.id, id),
    ))
  if (n === 0) throw new Conflict(message)
}

/**
 * Portal access for a tenant or guest, granted from their own record.
 *
 * Deliberately not part of the staff list: this membership names the
 * client it speaks for, and every policy in the database reads that name
 * to decide what the login may see — their agreement, their charges,
 * their documents, and nothing else in the workspace.
 */
export async function grantPortalAccess(
  db: Db, w: Workspace, clientId: string, passwordHash?: string,
) {
  const client = requireOne(
    await db.select().from(t.clients)
      .where(and(eq(t.clients.id, clientId), eq(t.clients.organizationId, w.organizationId))),
    `client ${clientId}`,
  )
  const email = client.email.trim().toLowerCase()
  if (!email) throw new Conflict('Add an email address to this record before opening portal access.')

  await assertSeatAvailable(db, w.organizationId, 'tenant')

  const existingPortal = await db.select({ id: t.organizationMembers.id })
    .from(t.organizationMembers).where(and(
      eq(t.organizationMembers.organizationId, w.organizationId),
      eq(t.organizationMembers.clientId, clientId),
    ))
  if (existingPortal.length) throw new Conflict('That record already has portal access.')

  /* Asked through a function that reads unscoped, because a plain select
     here only ever saw this workspace's own profiles. For anybody else's
     address it found nothing, carried on, and the insert raised — a 500
     with the statement and the password hash in it, where this refusal
     was what the code meant to do. */
  const [{ taken }] = await db.select({
    taken: sql<boolean>`altier_profile_exists(${email})`,
  }).from(sql`(select 1) as one`)
  if (taken) {
    throw new Conflict(
      `${email} already has an Altier account. Portal access creates a new `
      + 'login, so it cannot use that address — give this record an address '
      + 'of its own, or ask them to sign in with the account they have.',
    )
  }
  const profileId = await createProfile(db, {
    id: `pr-${randomUUID().slice(0, 12)}`,
    email,
    name: client.name,
    phone: client.phone ?? '',
    passwordHash: passwordHash ?? null,
  })

  const id = `om-${randomUUID().slice(0, 12)}`
  await db.insert(t.organizationMembers).values({
    id,
    organizationId: w.organizationId,
    profileId,
    role: 'tenant' as Role,
    title: 'Tenant portal',
    status: 'active',
    since: today(w),
    clientId,
  })
  return { id, profileId }
}

/** Closing a portal login. The client record itself is untouched. */
export async function revokePortalAccess(db: Db, w: Workspace, clientId: string) {
  const rows = await db.select().from(t.organizationMembers).where(and(
    eq(t.organizationMembers.organizationId, w.organizationId),
    eq(t.organizationMembers.clientId, clientId),
  ))
  const membership = rows[0]
  if (!membership) throw new NotFound('That record has no portal access.')
  await retirePortalLogin(db, w, membership)
}

/**
 * Taking a portal login out of service.
 *
 * Removing the membership alone used to leave the profile and its
 * password behind, which had two costs: the credentials still
 * authenticated — reaching nothing, but answering — and granting access
 * again collided with the leftover profile and failed. So the account
 * goes too, once we are sure it exists for nothing else.
 *
 * "Nothing else" is read unscoped on purpose. A tenant who is also a
 * landlord in another workspace, or who signs in with Google, owns that
 * account beyond this record, and this workspace does not get to delete
 * it — the membership is withdrawn and the account is left alone.
 */
async function retirePortalLogin(
  db: Db, w: Workspace, membership: { id: string; profileId: string },
) {
  const [elsewhere] = await db.select({ n: sql<number>`count(*)::int` })
    .from(t.organizationMembers)
    .where(and(
      eq(t.organizationMembers.profileId, membership.profileId),
      ne(t.organizationMembers.id, membership.id),
    ))
  const [linked] = await db.select({ n: sql<number>`count(*)::int` })
    .from(t.identities)
    .where(eq(t.identities.profileId, membership.profileId))

  if ((elsewhere?.n ?? 0) === 0 && (linked?.n ?? 0) === 0) {
    /* The account exists for this record and nothing else, so it goes.
       Order matters and is easy to get wrong: a profile is visible to
       this caller *because* of the membership, so deleting the membership
       first puts the profile out of reach and the delete below matches
       nothing — quietly, which is how the login survived its own
       revocation. Deleting the profile while the membership still stands
       takes the membership, the sessions and every way back in with it,
       by cascade. */
    await db.delete(t.profiles).where(eq(t.profiles.id, membership.profileId))
    return
  }

  /* The account lives on for its other work — another workspace, or a
     Google sign-in — so this workspace withdraws the membership and ends
     its own sessions, and leaves the account alone. */
  await db.delete(t.organizationMembers).where(eq(t.organizationMembers.id, membership.id))
  await db.delete(t.sessions).where(and(
    eq(t.sessions.profileId, membership.profileId),
    eq(t.sessions.organizationId, w.organizationId),
  ))
}

const describe = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`
