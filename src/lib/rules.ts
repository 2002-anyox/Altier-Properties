/* ------------------------------------------------------------------ *
 * What the law says about a tenancy's terms
 *
 * Uganda's Landlord and Tenant Act (Cap. 238), as published summaries of
 * it read: rent in advance of more than three months may not be required,
 * a deposit may not exceed one month's rent, rent rises by ten per cent a
 * year at most with sixty days' notice, and an agreement worth UGX
 * 500,000 or more is put in writing.
 *
 * These warn and never block. Some limits can be varied by agreement or
 * by the Minister, short stays sit outside them, and the person signing
 * may have advice this file has not. The figures live here, once, so a
 * change in the law is a change to one line.
 * ------------------------------------------------------------------ */

import type { TenancyMode } from './types.js'

export const LAW = {
  depositMonths: 1,
  advanceMonths: 3,
  increasePct: 10,
  increaseNoticeDays: 60,
  writtenFrom: 500_000,
} as const

export interface Terms {
  mode: TenancyMode
  rate: number
  deposit: number
  advanceMonths: number
}

/** What stands out about a tenancy's terms, in words for the person agreeing them. */
export function termsWarnings(terms: Terms, previousRate?: number): string[] {
  if (terms.mode === 'short_stay') return []
  const out: string[] = []
  if (terms.rate > 0 && terms.deposit > terms.rate * LAW.depositMonths) {
    out.push('The deposit is more than one month\'s rent, which is the most the Landlord and Tenant Act allows.')
  }
  if (terms.mode === 'rental' && terms.advanceMonths > LAW.advanceMonths) {
    out.push('A tenant cannot be required to pay more than three months in advance. Take more only if they offered it, and keep that in writing.')
  }
  if (previousRate && previousRate > 0 && terms.rate > previousRate) {
    const pct = ((terms.rate - previousRate) / previousRate) * 100
    if (pct > LAW.increasePct + 0.05) {
      out.push(`This raises the rent by ${pct.toFixed(1)}%. The Act limits an increase to ${LAW.increasePct}% a year.`)
    }
    out.push(`A rent increase needs at least ${LAW.increaseNoticeDays} days' notice to the tenant. The new rent applies to charges raised from now on.`)
  }
  return out
}

/* ------------------------------- tax ------------------------------- *
 * Uganda's rental tax, as an estimate to plan with. Individuals pay 12%
 * of gross rent above a yearly threshold and deduct nothing; companies
 * pay 30% of rent less expenses, the expenses capped at half the rent.
 * The return is the taxpayer's own, and the rates are the URA's to change.
 * ------------------------------------------------------------------- */

export const RENTAL_TAX = {
  individual: { threshold: 2_820_000, rate: 0.12 },
  company: { rate: 0.3, expenseCap: 0.5 },
} as const

export type Taxpayer = 'individual' | 'company'

export function rentalTax(who: Taxpayer, rent: number, costs: number, monthsCovered = 12) {
  const gross = Math.max(0, rent)
  if (who === 'individual') {
    const allowance = Math.round(RENTAL_TAX.individual.threshold * (Math.min(12, monthsCovered) / 12))
    const taxable = Math.max(0, gross - allowance)
    return { gross, allowed: Math.min(gross, allowance), taxable, tax: Math.round(taxable * RENTAL_TAX.individual.rate) }
  }
  const allowed = Math.min(Math.max(0, costs), Math.round(gross * RENTAL_TAX.company.expenseCap))
  const taxable = gross - allowed
  return { gross, allowed, taxable, tax: Math.round(taxable * RENTAL_TAX.company.rate) }
}
