/* ------------------------------------------------------------------ *
 * Refusals, and who is asking
 *
 * Shared by everything that writes. The routes turn each one into its
 * own status, so what a person reads is the sentence thrown here.
 * ------------------------------------------------------------------ */

/**
 * Which workspace a write is going into, and on whose behalf.
 *
 * Every writer takes it, and every row they create carries the
 * organization. That is belt to the database's braces: the policies would
 * refuse a row belonging elsewhere anyway, but a writer that has to be
 * told where it is writing cannot quietly write nowhere.
 */
export interface Workspace {
  organizationId: string
  memberId: string
  /** Signs notes, receipts and timeline entries. */
  name: string
  /** Which calendar "today" means. */
  timezone: string
}

/** Answered as 404. */
export class NotFound extends Error {}

/** A figure, date or word the caller got wrong. Answered as 400. */
export class BadInput extends Error {}

/** Well formed, but the records stand in the way. Answered as 409. */
export class Conflict extends Error {}

export function requireOne<T>(rows: T[], what: string): T {
  const row = rows[0]
  if (!row) throw new NotFound(`${what} not found`)
  return row
}
