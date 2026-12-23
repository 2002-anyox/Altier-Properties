/* ------------------------------------------------------------------ *
 * The ledger
 *
 * Every movement of money goes through this file: what arrived, what was
 * handed back, what was charged by hand, and what a deposit was spent on.
 * The rows in `payments` are the record; the paid figure on an invoice is
 * recomputed from them and never written on its own.
 *
 * Locks are taken agreement first, then invoice, so two people acting on
 * one tenancy at once wait for each other instead of both reading the
 * same balance.
 * ------------------------------------------------------------------ */

import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import type { Db } from './db/client.js'
import * as t from './db/schema.js'
import { BadInput, Conflict, NotFound, requireOne, type Workspace } from './errors.js'
import { asBody, day, money, oneOf, text } from './validate.js'
import { iso, addDays, dayIn } from '../src/lib/dates.js'
import { MANUAL_CHARGES, PAYMENT_METHODS, type PaymentMethod } from '../src/lib/types.js'

type InvoiceRow = typeof t.invoices.$inferSelect

export const newId = (prefix: string) => `${prefix}-${randomUUID().slice(0, 12)}`
const today = (w: Workspace) => dayIn(w.timezone)
const ugx = (n: number) => `UGX ${n.toLocaleString('en-UG')}`

export type Series = 'invoice' | 'booking' | 'property' | 'maintenance' | 'RCT' | 'RFD' | 'ADJ'

/** The next free number in a series, held until this request commits. */
export async function nextNumber(db: Db, series: Series): Promise<number> {
  const [row] = await db.select({ n: sql<number>`altier_next_number(${series})` })
    .from(sql`(select 1) as one`)
  return Number(row!.n)
}

/** A line in a client's history, signed by whoever is asking. */
export async function log(
  db: Db, w: Workspace, clientId: string, subject: string, preview: string,
  channel: 'note' | 'email' | 'sms' | 'call' | 'portal' = 'note',
) {
  await db.insert(t.communications).values({
    id: `${clientId}-cm-${Date.now()}-${randomUUID().slice(0, 4)}`,
    organizationId: w.organizationId, clientId, channel, direction: 'outbound',
    subject, preview, at: today(w), author: w.name,
  })
}

/**
 * An agreement, held for the rest of the transaction.
 *
 * NO KEY UPDATE rather than UPDATE: it still makes a second caller wait,
 * but does not block an invoice being written against the agreement,
 * which is what raising rent does in a transaction of its own.
 */
export async function lockBooking(db: Db, w: Workspace, id: string) {
  return requireOne(
    await db.select().from(t.bookings)
      .where(and(eq(t.bookings.id, id), eq(t.bookings.organizationId, w.organizationId)))
      .for('no key update'),
    'That agreement was',
  )
}

/** A charge and its agreement, both held. */
async function lockInvoice(db: Db, w: Workspace, id: string): Promise<InvoiceRow> {
  const where = and(eq(t.invoices.id, id), eq(t.invoices.organizationId, w.organizationId))
  const [seen] = await db.select({ bookingId: t.invoices.bookingId }).from(t.invoices).where(where)
  if (!seen) throw new NotFound(`invoice ${id} not found`)
  if (seen.bookingId) await lockBooking(db, w, seen.bookingId)
  return requireOne(await db.select().from(t.invoices).where(where).for('update'), 'That charge was')
}

/** Brings a charge's paid figure into line with the payments standing on it. */
async function settleFigure(db: Db, invoice: Pick<InvoiceRow, 'id' | 'amount'>) {
  const rows = await db.select({
    amount: t.payments.amount, method: t.payments.method, paidOn: t.payments.paidOn,
  }).from(t.payments)
    .where(and(eq(t.payments.invoiceId, invoice.id), eq(t.payments.kind, 'payment'), isNull(t.payments.voidedAt)))
    .orderBy(asc(t.payments.paidOn), asc(t.payments.createdAt))
  const paidAmount = rows.reduce((a, r) => a + r.amount, 0)
  const last = rows[rows.length - 1]
  await db.update(t.invoices).set({
    paidAmount,
    paidOn: last?.paidOn ?? null,
    method: last?.method ?? null,
    status: paidAmount >= invoice.amount ? 'paid' : paidAmount > 0 ? 'partial' : 'pending',
  }).where(eq(t.invoices.id, invoice.id))
  return paidAmount
}

interface Movement {
  amount: number
  method: PaymentMethod
  paidOn: string
  provider?: string
  reference?: string
  note?: string
}

const pad = (series: string, n: number) => `${series}-${String(n).padStart(5, '0')}`

async function write(
  db: Db, w: Workspace, invoiceId: string, kind: 'payment' | 'refund',
  series: 'RCT' | 'RFD' | 'ADJ', m: Movement,
) {
  const number = pad(series, await nextNumber(db, series))
  const id = newId('pay')
  await db.insert(t.payments).values({
    id, organizationId: w.organizationId, invoiceId, kind, number,
    amount: m.amount, method: m.method, provider: m.provider ?? '',
    reference: m.reference ?? '', note: m.note ?? '', paidOn: m.paidOn, recordedBy: w.name,
  })
  return { id, number }
}

/** The parts of a payment that come from the request, checked. */
function movementFrom(w: Workspace, body: Record<string, unknown>): Omit<Movement, 'amount'> {
  const method = body.method === undefined || body.method === null
    ? 'bank_transfer' as const
    : oneOf(body.method, 'a payment method', PAYMENT_METHODS)
  const paidOn = body.paidOn === undefined || body.paidOn === null || body.paidOn === ''
    ? today(w) : day(body.paidOn, 'the payment date')
  if (paidOn > today(w)) {
    throw new BadInput('A payment cannot be recorded for a day that has not happened yet.')
  }
  return {
    method, paidOn,
    provider: text(body.provider, 'the provider', 60),
    reference: text(body.reference, 'the reference', 80),
    note: text(body.note, 'the note', 300),
  }
}

/** Rows a balance is worked out from: every charge on an agreement and its payments. */
async function movementsOn(db: Db, w: Workspace, bookingId: string) {
  return db.select({
    type: t.invoices.type, kind: t.payments.kind, method: t.payments.method, amount: t.payments.amount,
  }).from(t.payments)
    .innerJoin(t.invoices, eq(t.invoices.id, t.payments.invoiceId))
    .where(and(
      eq(t.invoices.organizationId, w.organizationId),
      eq(t.invoices.bookingId, bookingId),
      isNull(t.payments.voidedAt),
    ))
}

type Moves = Awaited<ReturnType<typeof movementsOn>>

/** The deposit still held on an agreement. */
const heldIn = (rows: Moves) => rows.reduce((a, r) => {
  if (r.type === 'deposit') return a + (r.kind === 'refund' ? -r.amount : r.amount)
  return r.method === 'deposit' ? a - r.amount : a
}, 0)

/** Income collected on an agreement and not yet sent back. Deposits are
 *  not income, so rent can never be refunded out of one. */
const returnableIn = (rows: Moves) => rows.reduce((a, r) => {
  if (r.type === 'deposit' || r.method === 'credit') return a
  return a + (r.type === 'credit_note' ? -r.amount : r.amount)
}, 0)

/**
 * Money against a charge.
 *
 * Takes any amount up to what is owed, so a tenant paying in two halves
 * gets two receipts. Left out, it settles the rest. Paying a credit note
 * is money leaving, and can only return what actually came in.
 */
export async function recordPayment(db: Db, w: Workspace, invoiceId: string, input: unknown = {}) {
  const body = asBody(input ?? {}, 'a payment')
  const invoice = await lockInvoice(db, w, invoiceId)
  const outstanding = invoice.amount - invoice.paidAmount
  if (outstanding <= 0) throw new Conflict(`${invoice.number} is already settled in full.`)

  const outgoing = invoice.type === 'credit_note'
  let ceiling = outstanding
  if (outgoing) {
    const returnable = returnableIn(await movementsOn(db, w, invoice.bookingId!))
    if (returnable <= 0) {
      throw new Conflict(
        `Nothing collected on this agreement is left to return. ${invoice.number} already cancels what was charged.`,
      )
    }
    ceiling = Math.min(outstanding, returnable)
  }
  const amount = body.amount === undefined || body.amount === null
    ? ceiling : money(body.amount, 'the payment', 1)
  if (amount > outstanding) {
    throw new BadInput(`${invoice.number} has ${ugx(outstanding)} outstanding, so ${ugx(amount)} is more than it owes.`)
  }
  if (amount > ceiling) {
    throw new BadInput(`Only ${ugx(ceiling)} has been collected on this agreement, so ${ugx(amount)} is more than there is to return.`)
  }

  const movement = movementFrom(w, body)
  if (movement.reference && !outgoing) await refuseReusedReference(db, w, invoice, movement.reference)
  const receipt = await write(db, w, invoice.id, 'payment', outgoing ? 'RFD' : 'RCT', { ...movement, amount })
  await settleFigure(db, invoice)
  return receipt
}

/**
 * One transaction id cannot be two tenants' payments.
 *
 * The same one may settle several charges for one tenant, who sent it all
 * at once. Turning up against somebody else, it is a typing slip or a
 * forwarded screenshot, and either is worth stopping for.
 */
async function refuseReusedReference(db: Db, w: Workspace, invoice: InvoiceRow, reference: string) {
  const [used] = await db.select({ number: t.payments.number })
    .from(t.payments).innerJoin(t.invoices, eq(t.invoices.id, t.payments.invoiceId))
    .where(and(
      eq(t.payments.organizationId, w.organizationId),
      sql`lower(${t.payments.reference}) = ${reference.toLowerCase()}`,
      sql`${t.invoices.clientId} <> ${invoice.clientId}`,
      isNull(t.payments.voidedAt),
    )).limit(1)
  if (used) throw new Conflict(`Reference ${reference} is already on ${used.number} for another client.`)
}

/** Undoing a payment recorded by mistake. It stays, marked and explained. */
export async function voidPayment(db: Db, w: Workspace, paymentId: string, input: unknown) {
  const reason = text(asBody(input, 'a reason').reason, 'a reason', 300, true)
  const where = and(eq(t.payments.id, paymentId), eq(t.payments.organizationId, w.organizationId))
  const [seen] = await db.select().from(t.payments).where(where)
  if (!seen) throw new NotFound(`payment ${paymentId} not found`)
  const invoice = await lockInvoice(db, w, seen.invoiceId)
  const payment = requireOne(await db.select().from(t.payments).where(where).for('update'), 'That payment was')
  if (payment.voidedAt) throw new Conflict(`${payment.number} is already cancelled.`)
  if (payment.method === 'credit') {
    throw new Conflict(`${payment.number} came from a credit note, so it cannot be cancelled on its own.`)
  }
  await db.update(t.payments)
    .set({ voidedAt: new Date(), voidedBy: w.name, voidReason: reason })
    .where(eq(t.payments.id, paymentId))
  await settleFigure(db, invoice)

  if (invoice.bookingId) {
    const rows = await movementsOn(db, w, invoice.bookingId)
    if (heldIn(rows) < 0) {
      throw new Conflict('Part of this deposit has already been returned or used. Cancel that first.')
    }
    if (returnableIn(rows) < 0) {
      throw new Conflict('This money has already been refunded. Cancel the refund first.')
    }
  }
  await log(db, w, invoice.clientId, `Payment cancelled · ${payment.number}`,
    `${ugx(payment.amount)} on ${invoice.number} was cancelled: ${reason}`)
}

/** A charge raised by hand: a water bill, a late fee, a broken window. */
export async function addCharge(db: Db, w: Workspace, input: unknown) {
  const body = asBody(input, 'a charge')
  const booking = await lockBooking(db, w, text(body.bookingId, 'an agreement', 64, true))
  if (booking.status === 'cancelled') throw new Conflict('That agreement was cancelled, so nothing can be charged to it.')
  const type = oneOf(body.type, 'a kind of charge', MANUAL_CHARGES)
  const amount = money(body.amount, 'the amount', 1)
  const dueOn = body.dueOn ? day(body.dueOn, 'the due date') : today(w)
  if (dueOn < today(w)) throw new BadInput('A charge cannot fall due before the day it is raised.')
  const memo = text(body.memo, 'what the charge is for', 200, true)
  return raise(db, w, booking, { type, amount, dueOn, memo })
}

async function raise(
  db: Db, w: Workspace, booking: typeof t.bookings.$inferSelect,
  c: { type: InvoiceRow['type']; amount: number; dueOn: string; memo: string; earnsFrom?: string; earnsTo?: string },
) {
  const row = {
    id: newId('i'), organizationId: w.organizationId,
    number: `ALT-INV-${await nextNumber(db, 'invoice')}`,
    propertyId: booking.propertyId, clientId: booking.clientId, bookingId: booking.id,
    type: c.type, issuedOn: today(w), dueOn: c.dueOn, amount: c.amount,
    earnsFrom: c.earnsFrom ?? c.dueOn, earnsTo: c.earnsTo ?? iso(addDays(c.earnsFrom ?? c.dueOn, 1)),
    paidAmount: 0, status: 'pending' as const, method: null, paidOn: null, memo: c.memo,
  }
  await db.insert(t.invoices).values(row)
  return row
}

/**
 * Letting go of what a charge still owes.
 *
 * The charge stands as it was sent and a credit note answers for the
 * difference, so the account shows both. An unpaid deposit is not income
 * and has nothing to credit, so it is simply no longer asked for.
 */
export async function waiveCharge(db: Db, w: Workspace, invoiceId: string, input: unknown) {
  const reason = text(asBody(input, 'a reason').reason, 'a reason', 200, true)
  const invoice = await lockInvoice(db, w, invoiceId)
  const outstanding = invoice.amount - invoice.paidAmount
  if (invoice.type === 'credit_note') throw new Conflict('A credit note is money you owe them, so it cannot be written off here.')
  if (outstanding <= 0) throw new Conflict(`${invoice.number} is already settled in full.`)
  if (invoice.type === 'deposit') await dropUnpaidDeposit(db, invoice)
  else if (invoice.bookingId) {
    const booking = await lockBooking(db, w, invoice.bookingId)
    await credit(db, w, booking, invoice, outstanding, `Written off ${invoice.number}: ${reason}`)
  } else if (invoice.paidAmount === 0) await db.delete(t.invoices).where(eq(t.invoices.id, invoice.id))
  else throw new Conflict(`${invoice.number} belongs to no agreement, so its balance cannot be written off.`)
  await log(db, w, invoice.clientId, `Charge written off · ${invoice.number}`, `${ugx(outstanding)}: ${reason}`)
}

/** They have left. A deposit secures the stay, so what was never paid of it is no longer asked for. */
export async function dropUnpaidDeposits(db: Db, w: Workspace, bookingId: string) {
  const rows = await db.select().from(t.invoices).where(and(
    eq(t.invoices.organizationId, w.organizationId), eq(t.invoices.bookingId, bookingId),
    eq(t.invoices.type, 'deposit'), sql`${t.invoices.amount} > ${t.invoices.paidAmount}`,
  )).for('update')
  for (const row of rows) await dropUnpaidDeposit(db, row)
}

async function dropUnpaidDeposit(db: Db, invoice: InvoiceRow) {
  if (invoice.paidAmount === 0) await db.delete(t.invoices).where(eq(t.invoices.id, invoice.id))
  else {
    await db.update(t.invoices).set({ amount: invoice.paidAmount, status: 'paid' })
      .where(eq(t.invoices.id, invoice.id))
  }
}

/** Raises a credit note over the same days as a charge, and puts it to that charge first. */
async function credit(
  db: Db, w: Workspace, booking: typeof t.bookings.$inferSelect,
  invoice: InvoiceRow, amount: number, memo: string,
) {
  await raise(db, w, booking, {
    type: 'credit_note', amount, dueOn: today(w), memo,
    earnsFrom: invoice.earnsFrom, earnsTo: invoice.earnsTo,
  })
  await applyCredits(db, w, booking.id, invoice.id)
}

/**
 * Puts credit notes against what is still owed on the same agreement.
 *
 * A guest who leaves early without having paid used to be left with a
 * bill and a refund side by side, both open for good: chased for one and
 * owed the other. Now the two cancel, each side carrying the same entry,
 * and whatever credit is left over is a real refund.
 */
export async function applyCredits(db: Db, w: Workspace, bookingId: string, first?: string) {
  const rows = await db.select().from(t.invoices).where(and(
    eq(t.invoices.organizationId, w.organizationId),
    eq(t.invoices.bookingId, bookingId),
    sql`${t.invoices.amount} > ${t.invoices.paidAmount}`,
  )).orderBy(asc(t.invoices.dueOn), asc(t.invoices.number)).for('update')
  const notes = rows.filter((r) => r.type === 'credit_note').map((r) => ({ ...r, left: r.amount - r.paidAmount }))
  const owed = rows.filter((r) => r.type !== 'credit_note' && r.type !== 'deposit')
    .map((r) => ({ ...r, left: r.amount - r.paidAmount }))
    .sort((a, b) => Number(b.id === first) - Number(a.id === first))
  const touched = new Map<string, InvoiceRow>()
  for (const note of notes) {
    for (const charge of owed) {
      const amount = Math.min(note.left, charge.left)
      if (amount <= 0) continue
      const m = { amount, method: 'credit' as const, paidOn: today(w) }
      await write(db, w, charge.id, 'payment', 'ADJ', { ...m, note: `From ${note.number}` })
      await write(db, w, note.id, 'payment', 'ADJ', { ...m, note: `Put against ${charge.number}` })
      note.left -= amount
      charge.left -= amount
      touched.set(note.id, note).set(charge.id, charge)
    }
  }
  for (const invoice of touched.values()) await settleFigure(db, invoice)
}

/* ------------------------------ deposits --------------------------- */

/** Handing back some or all of a deposit. */
export async function refundDeposit(db: Db, w: Workspace, bookingId: string, input: unknown) {
  const body = asBody(input ?? {}, 'a refund')
  const booking = await lockBooking(db, w, bookingId)
  const held = heldIn(await movementsOn(db, w, bookingId))
  if (held <= 0) throw new Conflict('No deposit is held on this agreement.')
  const amount = body.amount === undefined || body.amount === null ? held : money(body.amount, 'the refund', 1)
  if (amount > held) throw new BadInput(`Only ${ugx(held)} is held, so ${ugx(amount)} is more than there is to return.`)
  const movement = movementFrom(w, body)
  const [deposit] = await db.select({ id: t.invoices.id }).from(t.invoices)
    .where(and(eq(t.invoices.bookingId, bookingId), eq(t.invoices.type, 'deposit'), sql`${t.invoices.paidAmount} > 0`))
    .orderBy(asc(t.invoices.dueOn)).limit(1)
  const receipt = await write(db, w, deposit!.id, 'refund', 'RFD', { ...movement, amount })
  await log(db, w, booking.clientId, `Deposit returned · ${receipt.number}`,
    `${ugx(amount)} returned on ${booking.reference}. ${held - amount > 0 ? `${ugx(held - amount)} still held.` : 'Nothing still held.'}`)
  return receipt
}

/**
 * Keeping part of a deposit, for a reason somebody can read.
 *
 * Either it settles a charge already on the account, or it raises one for
 * the damage and settles that. Both ways the tenant can see what it went
 * on, and from that moment it is income instead of money held.
 */
export async function deductDeposit(db: Db, w: Workspace, bookingId: string, input: unknown) {
  const body = asBody(input, 'a deduction')
  const booking = await lockBooking(db, w, bookingId)
  const held = heldIn(await movementsOn(db, w, bookingId))
  if (held <= 0) throw new Conflict('No deposit is held on this agreement.')
  const amount = money(body.amount, 'the deduction', 1)
  if (amount > held) throw new BadInput(`Only ${ugx(held)} is held, so ${ugx(amount)} cannot be taken from it.`)

  let invoice: InvoiceRow
  let reason: string
  if (body.invoiceId) {
    invoice = await lockInvoice(db, w, text(body.invoiceId, 'a charge', 64, true))
    if (invoice.bookingId !== bookingId || invoice.type === 'credit_note' || invoice.type === 'deposit') {
      throw new BadInput('A deposit can only settle a charge on the same agreement.')
    }
    const owed = invoice.amount - invoice.paidAmount
    if (amount > owed) throw new BadInput(`${invoice.number} has ${ugx(owed)} outstanding, so ${ugx(amount)} is more than it owes.`)
    reason = `Settles ${invoice.number}`
  } else {
    reason = text(body.reason, 'a reason', 200, true)
    invoice = await raise(db, w, booking, {
      type: 'maintenance_recharge', amount, dueOn: today(w), memo: reason,
    }) as InvoiceRow
  }
  await write(db, w, invoice.id, 'payment', 'ADJ', {
    amount, method: 'deposit', paidOn: today(w), note: 'Taken from the deposit',
  })
  await settleFigure(db, invoice)
  await log(db, w, booking.clientId, `Deposit used · ${booking.reference}`, `${ugx(amount)}: ${reason}`)
}

/**
 * Closing the account of an agreement that never ran.
 *
 * What was asked for and not paid is no longer owed. What was paid comes
 * back as a credit note, unless whoever is cancelling keeps it. A deposit
 * already paid stays held, to be returned on its own.
 */
export async function closeCancelled(
  db: Db, w: Workspace, booking: typeof t.bookings.$inferSelect, refund: boolean,
) {
  const rows = await db.select().from(t.invoices).where(and(
    eq(t.invoices.organizationId, w.organizationId), eq(t.invoices.bookingId, booking.id),
  )).orderBy(asc(t.invoices.dueOn)).for('update')
  const credits = await db.select({ invoiceId: t.payments.invoiceId, amount: t.payments.amount })
    .from(t.payments).innerJoin(t.invoices, eq(t.invoices.id, t.payments.invoiceId))
    .where(and(eq(t.invoices.bookingId, booking.id), eq(t.payments.method, 'credit'), isNull(t.payments.voidedAt)))
  for (const invoice of rows) {
    const outstanding = invoice.amount - invoice.paidAmount
    if (invoice.type === 'credit_note') continue
    if (invoice.type === 'deposit') {
      if (outstanding > 0) await dropUnpaidDeposit(db, invoice)
      continue
    }
    /* Already credited in part: only the rest is still to come back. */
    const before = credits.filter((c) => c.invoiceId === invoice.id).reduce((a, c) => a + c.amount, 0)
    const amount = refund ? Math.max(outstanding, invoice.amount - before) : outstanding
    if (amount > 0) await credit(db, w, booking, invoice, amount, `Cancelled ${booking.reference}: ${invoice.number}`)
  }
}

/** Whether any money has moved, or been credited, on an agreement. */
export async function hasMoney(db: Db, bookingId: string) {
  const [row] = await db.select({
    n: sql<number>`count(*) filter (where ${t.invoices.type} = 'credit_note' or exists (
      select 1 from payments p where p.invoice_id = ${t.invoices.id}))::int`,
  }).from(t.invoices).where(eq(t.invoices.bookingId, bookingId))
  return Number(row?.n ?? 0) > 0
}

