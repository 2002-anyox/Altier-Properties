/* ------------------------------------------------------------------ *
 * Expenses, documents, business details, and what somebody has read
 * ------------------------------------------------------------------ */

import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from './db/client.js'
import * as t from './db/schema.js'
import { BadInput, Conflict, NotFound, requireOne, type Workspace } from './errors.js'
import { newId, nextNumber } from './ledger.js'
import { asBody, day, email, list, money, oneOf, text } from './validate.js'
import { addDays, dayIn, iso } from '../src/lib/dates.js'
import { TRADE_FOR } from '../src/lib/labels.js'
import {
  DOCUMENT_CATEGORIES, EXPENSE_CATEGORIES, FILE_TYPES, MAINTENANCE_CATEGORIES, MAX_FILE_BYTES,
} from '../src/lib/types.js'

const today = (w: Workspace) => dayIn(w.timezone)

async function propertyHere(db: Db, w: Workspace, id: string) {
  return requireOne(
    await db.select().from(t.properties)
      .where(and(eq(t.properties.id, id), eq(t.properties.organizationId, w.organizationId))),
    'That property was',
  )
}

/* ------------------------------ expenses --------------------------- */

async function expenseFields(db: Db, w: Workspace, input: unknown) {
  const body = asBody(input, 'an expense')
  const property = await propertyHere(db, w, text(body.propertyId, 'a property', 64, true))
  const spentOn = day(body.spentOn, 'the date it was spent')
  if (spentOn > today(w)) throw new BadInput('An expense cannot be dated in the future.')
  return {
    propertyId: property.id, spentOn,
    category: oneOf(body.category, 'a kind of expense', EXPENSE_CATEGORIES),
    description: text(body.description, 'what it was for', 200, true),
    vendor: text(body.vendor, 'who was paid', 120),
    reference: text(body.reference, 'the reference', 80),
    amount: money(body.amount, 'the amount', 1),
  }
}

export async function addExpense(db: Db, w: Workspace, input: unknown) {
  await db.insert(t.expenses).values({
    ...await expenseFields(db, w, input),
    id: newId('x'), organizationId: w.organizationId, recordedBy: w.name,
  })
}

const expenseHere = (w: Workspace, id: string) =>
  and(eq(t.expenses.id, id), eq(t.expenses.organizationId, w.organizationId))

export async function updateExpense(db: Db, w: Workspace, id: string, input: unknown) {
  requireOne(await db.select({ id: t.expenses.id }).from(t.expenses).where(expenseHere(w, id)), 'That expense was')
  await db.update(t.expenses).set(await expenseFields(db, w, input)).where(expenseHere(w, id))
}

export async function deleteExpense(db: Db, w: Workspace, id: string) {
  requireOne(await db.select({ id: t.expenses.id }).from(t.expenses).where(expenseHere(w, id)), 'That expense was')
  await db.delete(t.expenses).where(expenseHere(w, id))
}

/* ------------------------------ documents -------------------------- */

/** What a file says it is, by its first bytes. A name proves nothing. */
function sniff(content: Buffer): string | null {
  const head = content.subarray(0, 16)
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (head.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  if (head.subarray(4, 8).toString('latin1') === 'ftyp' && /^(hei|hev|mif)/.test(head.subarray(8, 12).toString('latin1'))) return 'image/heic'
  if (head.subarray(0, 4).toString('hex') === '504b0304') {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  }
  if (head.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1') return 'application/msword'
  return null
}

export async function addDocument(
  db: Db, w: Workspace, parent: { kind: 'property' | 'client'; id: string },
  meta: { name: unknown; category: unknown }, content: unknown,
) {
  if (!Buffer.isBuffer(content) || content.length === 0) throw new BadInput('Choose a file to attach.')
  if (content.length > MAX_FILE_BYTES) throw new BadInput('A file can be 4 MB at most.')
  const mime = sniff(content)
  if (!mime || !FILE_TYPES[mime]) throw new BadInput('Attach a PDF, a photo or a Word document.')
  const category = oneOf(meta.category, 'a kind of document', DOCUMENT_CATEGORIES)
  // eslint-disable-next-line no-control-regex
  const name = text(meta.name, 'a name', 160, true).replace(/[\x00-\x1f\\/]+/g, ' ').trim() || 'Document'
  const id = newId('doc')
  const row = {
    id, organizationId: w.organizationId, name, category,
    sizeKb: Math.max(1, Math.round(content.length / 1024)), uploadedAt: today(w), uploadedBy: w.name,
  }
  if (parent.kind === 'property') {
    await propertyHere(db, w, parent.id)
    await db.insert(t.propertyDocuments).values({ ...row, propertyId: parent.id })
  } else {
    requireOne(
      await db.select({ id: t.clients.id }).from(t.clients)
        .where(and(eq(t.clients.id, parent.id), eq(t.clients.organizationId, w.organizationId))),
      'That client was',
    )
    await db.insert(t.clientDocuments).values({ ...row, clientId: parent.id })
  }
  await db.insert(t.documentFiles).values({
    id: newId('f'), organizationId: w.organizationId, mime, content,
    propertyDocumentId: parent.kind === 'property' ? id : null,
    clientDocumentId: parent.kind === 'client' ? id : null,
  })
}

/** Which record a document belongs to, so the route can ask the right permission. */
export async function documentKind(db: Db, w: Workspace, id: string): Promise<'property' | 'client'> {
  const [p] = await db.select({ id: t.propertyDocuments.id }).from(t.propertyDocuments)
    .where(and(eq(t.propertyDocuments.id, id), eq(t.propertyDocuments.organizationId, w.organizationId)))
  if (p) return 'property'
  const [c] = await db.select({ id: t.clientDocuments.id }).from(t.clientDocuments)
    .where(and(eq(t.clientDocuments.id, id), eq(t.clientDocuments.organizationId, w.organizationId)))
  if (c) return 'client'
  throw new NotFound('That document was not found.')
}

export async function readDocument(db: Db, w: Workspace, id: string, kind: 'property' | 'client') {
  const docs = kind === 'property' ? t.propertyDocuments : t.clientDocuments
  const link = kind === 'property' ? t.documentFiles.propertyDocumentId : t.documentFiles.clientDocumentId
  const [file] = await db.select({ name: docs.name, mime: t.documentFiles.mime, content: t.documentFiles.content })
    .from(t.documentFiles).innerJoin(docs, eq(docs.id, link))
    .where(and(eq(link, id), eq(t.documentFiles.organizationId, w.organizationId)))
  if (!file) throw new NotFound('No file is attached to that document.')
  const ending = FILE_TYPES[file.mime] ?? 'bin'
  return {
    ...file,
    content: Buffer.from(file.content),
    filename: new RegExp(`\\.${ending}$`, 'i').test(file.name) ? file.name : `${file.name}.${ending}`,
  }
}

export async function deleteDocument(db: Db, id: string, kind: 'property' | 'client') {
  /* The file first: its policy finds it through the row describing it. */
  await db.delete(t.documentFiles).where(eq(
    kind === 'property' ? t.documentFiles.propertyDocumentId : t.documentFiles.clientDocumentId, id))
  const docs = kind === 'property' ? t.propertyDocuments : t.clientDocuments
  await db.delete(docs).where(eq(docs.id, id))
}

/* ------------------------------ business --------------------------- */

export async function updateBusiness(db: Db, w: Workspace, input: unknown) {
  const body = asBody(input, 'the business details')
  await db.update(t.organizations).set({
    name: text(body.name, 'a name', 120, true),
    phone: text(body.phone, 'the phone number', 40),
    email: email(body.email),
    address: text(body.address, 'the address', 200),
    tin: text(body.tin, 'the TIN', 20),
    paymentDetails: text(body.paymentDetails, 'how tenants pay', 500),
  }).where(eq(t.organizations.id, w.organizationId))
}

/* ---------------------------- notifications ------------------------ */

/** Records what this person has read, unread or cleared. */
export async function markNotifications(db: Db, w: Workspace, input: unknown) {
  const body = asBody(input, 'a list of notifications')
  const ids = list(body.ids, 'the notifications', 2000, 120)
  const state = oneOf(body.state, 'what happened to them', ['read', 'unread', 'dismissed'] as const)
  if (!ids.length) return
  if (state === 'unread') {
    await db.delete(t.notificationReads).where(and(
      eq(t.notificationReads.memberId, w.memberId), inArray(t.notificationReads.notificationId, ids),
    ))
    return
  }
  const dismissed = state === 'dismissed'
  await db.insert(t.notificationReads)
    .values(ids.map((notificationId) => ({
      organizationId: w.organizationId, memberId: w.memberId, notificationId, dismissed,
    })))
    .onConflictDoUpdate({
      target: [t.notificationReads.memberId, t.notificationReads.notificationId],
      set: { dismissed: dismissed ? true : sql`${t.notificationReads.dismissed}` },
    })
}

/* ---------------------------- tenant repairs ----------------------- */

/** A repair reported by the person living there. */
export async function reportRepair(db: Db, w: Workspace, clientId: string, input: unknown) {
  const body = asBody(input, 'a report')
  const title = text(body.title, 'what is wrong', 120, true)
  const description = text(body.description, 'the details', 2000)
  const category = oneOf(body.category, 'a kind of problem', MAINTENANCE_CATEGORIES)
  const urgent = body.urgent === true
  /* The home they live in, or are about to: read off their own agreement
     rather than taken from the request. */
  const [home] = await db.select({ propertyId: t.bookings.propertyId, managerId: t.properties.managerId })
    .from(t.bookings).innerJoin(t.properties, eq(t.properties.id, t.bookings.propertyId))
    .where(and(
      eq(t.bookings.clientId, clientId),
      sql`${t.bookings.departedOn} is null and ${t.bookings.status} <> 'cancelled'`,
      body.propertyId ? eq(t.bookings.propertyId, text(body.propertyId, 'the property', 64)) : undefined,
    )).orderBy(sql`${t.bookings.arrivedOn} is null`, t.bookings.startsOn).limit(1)
  if (!home) throw new Conflict('There is no current agreement to report a repair against.')
  const [open] = await db.select({ n: sql<number>`count(*)::int` }).from(t.maintenanceRequests)
    .where(and(eq(t.maintenanceRequests.clientId, clientId), sql`${t.maintenanceRequests.status} <> 'completed'`))
  if (Number(open?.n ?? 0) >= 20) throw new Conflict('Twenty repairs are already open. Call your landlord about these first.')

  const id = newId('m')
  await db.insert(t.maintenanceRequests).values({
    id, organizationId: w.organizationId, reference: `MNT-${await nextNumber(db, 'maintenance')}`,
    propertyId: home.propertyId, clientId, title,
    description: description || 'Reported from the tenant portal.',
    category, priority: urgent ? 'urgent' : 'medium', status: 'reported',
    vendor: '', trade: TRADE_FOR[category], assigneeId: home.managerId,
    reportedBy: w.name, reportedOn: today(w), dueOn: iso(addDays(today(w), urgent ? 1 : 7)),
    completedOn: null, estimatedCost: 0, actualCost: null,
  })
  await db.insert(t.maintenanceEvents).values({
    id: `${id}-event-0`, organizationId: w.organizationId, requestId: id, position: 0,
    at: today(w), label: 'Reported by the tenant', by: w.name,
  })
}
