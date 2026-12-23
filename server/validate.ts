/* ------------------------------------------------------------------ *
 * What a request may say
 *
 * A body is whatever the caller typed. Each helper returns the value the
 * database should hold, or refuses with a sentence naming the field, so
 * nothing is stored that nobody meant and nothing surfaces as a driver
 * error.
 * ------------------------------------------------------------------ */

import { BadInput } from './errors.js'

type Body = Record<string, unknown>

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export const asBody = (value: unknown, what: string): Body => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadInput(`${cap(what)} is required.`)
  }
  return value as Body
}

/** Text, trimmed and bounded. An absent optional value is an empty string. */
export function text(value: unknown, label: string, max: number, required = false): string {
  if (value === undefined || value === null) {
    if (required) throw new BadInput(`${cap(label)} is required.`)
    return ''
  }
  if (typeof value !== 'string') throw new BadInput(`${cap(label)} has to be text.`)
  const out = value.trim()
  if (required && !out) throw new BadInput(`${cap(label)} is required.`)
  if (out.length > max) throw new BadInput(`${cap(label)} has to be ${max.toLocaleString('en-UG')} characters or fewer.`)
  return out
}

/** One of a fixed list. */
export function oneOf<T extends string>(value: unknown, label: string, list: readonly T[]): T {
  if (typeof value !== 'string' || !(list as readonly string[]).includes(value)) {
    throw new BadInput(`${cap(label)} has to be one of ${list.join(', ').replace(/_/g, ' ')}.`)
  }
  return value as T
}

/** A whole number inside a range. */
export function whole(value: unknown, label: string, min: number, max: number, fallback?: number): number {
  if ((value === undefined || value === null) && fallback !== undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new BadInput(`${cap(label)} has to be a whole number from ${min.toLocaleString('en-UG')} to ${max.toLocaleString('en-UG')}.`)
  }
  return value
}

/** The largest amount accepted anywhere, in shillings. */
export const MAX_MONEY = 1_000_000_000_000

export const money = (value: unknown, label: string, min = 0, fallback?: number) =>
  whole(value, label, min, MAX_MONEY, fallback)

/** A day that exists. '2026-02-30' and 'infinity' do not. */
export function day(value: unknown, label: string): string {
  const s = typeof value === 'string' ? value.trim() : ''
  const at = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : Number.NaN
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== s) {
    throw new BadInput(`${cap(label)} has to be a calendar date, as YYYY-MM-DD.`)
  }
  if (s < '1900-01-01' || s > '2200-12-31') throw new BadInput(`${cap(label)} is too far away to be right.`)
  return s
}

export const dayOrNull = (value: unknown, label: string) =>
  (value === undefined || value === null || value === '' ? null : day(value, label))

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** An address, lower-cased, or empty when none was given. */
export function email(value: unknown, label = 'the email address', required = false): string {
  const out = text(value, label, 200, required).toLowerCase()
  if (out && !EMAIL.test(out)) throw new BadInput('That does not look like an email address.')
  return out
}

/** A time of day. */
export function clock(value: unknown, label: string, fallback: string): string {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new BadInput(`${cap(label)} has to be a time, as HH:MM.`)
  }
  return value
}

/** A list of ids or names, without repeats. */
export function list(value: unknown, label: string, maxItems: number, maxLength = 80): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new BadInput(`${cap(label)} has to be a list.`)
  }
  if (value.length > maxItems) throw new BadInput(`${cap(label)} can hold ${maxItems} at most.`)
  const out = [...new Set((value as string[]).map((v) => v.trim()).filter(Boolean))]
  if (out.some((v) => v.length > maxLength)) {
    throw new BadInput(`Each entry in ${label} has to be ${maxLength} characters or fewer.`)
  }
  return out
}

/** An id the browser made up, if it is shaped like one. */
export const suppliedId = (value: unknown) =>
  (typeof value === 'string' && /^[A-Za-z0-9_-]{3,64}$/.test(value) ? value : null)
