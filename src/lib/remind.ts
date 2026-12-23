/* ------------------------------------------------------------------ *
 * Sending a payment reminder
 *
 * Altier has no mail server or SMS account, so it does not claim to send
 * anything. It writes the message and opens the sender's own WhatsApp,
 * messages or email with it filled in. They press send, from a number
 * the tenant already knows, and the reminder is then logged.
 * ------------------------------------------------------------------ */

import { TODAY, iso } from './dates.js'
import { mediumDate } from './format.js'
import { shillings } from './print.js'
import type { Business, Client, Invoice, Property } from './types.js'

export type ReminderChannel = 'whatsapp' | 'sms' | 'email'

/** A number as WhatsApp wants it: country code, digits only. */
export function dialable(phone: string): string {
  const digits = phone.replace(/[^\d+]/g, '')
  if (digits.startsWith('+')) return digits.slice(1)
  if (digits.startsWith('00')) return digits.slice(2)
  /* A number written the local way. Uganda, because that is where the
     product is used; anywhere else is written with its country code. */
  if (/^0\d{9}$/.test(digits)) return `256${digits.slice(1)}`
  return digits
}

export function reminderText(inv: Invoice, client: Client, property: Property | undefined, business: Business) {
  const owed = shillings(inv.amount - inv.paidAmount)
  const late = inv.dueOn < iso(TODAY)
  return [
    `Hello ${client.name},`,
    `This is a reminder that ${owed} for ${property?.name ?? 'your unit'} (${inv.memo.split(' — ')[0]}) ${late ? 'was' : 'is'} due on ${mediumDate(inv.dueOn)}.`,
    `Reference: ${inv.number}.`,
    business.paymentDetails && `How to pay: ${business.paymentDetails.replace(/\s*\n\s*/g, ', ')}`,
    'If you have already paid, please send us the transaction reference. Thank you.',
    business.name,
  ].filter(Boolean).join('\n')
}

/** Where a message goes, or null when there is no way to reach them. */
export function reminderLink(channel: ReminderChannel, client: Client, text: string, subject: string): string | null {
  if (channel === 'email') {
    return client.email ? `mailto:${client.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}` : null
  }
  const number = dialable(client.phone)
  if (number.length < 9) return null
  return channel === 'whatsapp'
    ? `https://wa.me/${number}?text=${encodeURIComponent(text)}`
    : `sms:+${number}?body=${encodeURIComponent(text)}`
}
