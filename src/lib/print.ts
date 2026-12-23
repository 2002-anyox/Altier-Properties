/* ------------------------------------------------------------------ *
 * Papers
 *
 * Receipts, statements and agreements, as pages the browser prints or
 * saves as a PDF. Amounts are always in shillings, whatever currency the
 * screen is set to: this is what was paid, not what it is worth today.
 *
 * Everything that came from a record is escaped. A tenant's name is text,
 * never markup.
 * ------------------------------------------------------------------ */

import { landlordStatement, chargeSign, depositPosition, entriesOf, type Range } from './derive.js'
import { iso, addDays, daysBetween } from './dates.js'
import { CHARGE_TYPE_LABEL, PAYMENT_METHOD_LABEL, TENANCY_MODE_LABEL } from './labels.js'
import type { Booking, Business, Client, Invoice, PaymentEntry, Property } from './types.js'

export const shillings = (n: number) => `UGX ${Math.round(n).toLocaleString('en-UG')}`

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const day = (d: string | null | undefined) => (d
  ? new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
  : '—')
const lines = (text: string) => esc(text).replace(/\n/g, '<br>')

/* A navy title band, gold headings and rules, thin ivory rows. Printers
   drop coloured grounds unless told not to, and the title is pale, hence
   print-color-adjust. */
const STYLE = `
  @page { size: A4; margin: 16mm }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact }
  body { font: 13px/1.55 "Inter Variable", Inter, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #0F1620; margin: 0; font-variant-numeric: tabular-nums }
  h1, h2, h3, .who b { font-family: "Plus Jakarta Sans Variable", "Plus Jakarta Sans", Inter, Arial, sans-serif; letter-spacing: -0.02em }
  header { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; background: #0F1620; color: #F4EFE6; border-bottom: 3px solid #A87C22; border-radius: 8px; padding: 18px 20px; margin-bottom: 22px }
  h1 { font-size: 22px; line-height: 1.25; margin: 0; font-weight: 700 } h2 { font-size: 15px; margin: 22px 0 8px; color: #7E5A14 } h3 { font-size: 13px; margin: 16px 0 4px; color: #7E5A14 }
  .who { font-size: 12px; font-weight: 500; text-align: right } .who b { font-size: 15px }
  dl { display: grid; grid-template-columns: 170px 1fr; gap: 5px 16px; margin: 0 } dt, .dim { color: #5E6875 } dd { margin: 0 }
  table { width: 100%; border-collapse: collapse; margin-top: 8px } th { text-align: left; font-size: 11px; font-weight: 600; color: #7E5A14; border-bottom: 2px solid #A87C22; padding: 6px 8px 6px 0 }
  td { border-bottom: 1px solid #E2DACC; padding: 6px 8px 6px 0; vertical-align: top } td:first-child { font-weight: 600 } .n { text-align: right; white-space: nowrap }
  tfoot td { font-weight: 700; border-bottom: 0; border-top: 1px solid #0F1620 } tr { break-inside: avoid }
  .total { margin: 18px 0; padding: 12px 14px; border: 1px solid #E2DACC; border-left: 4px solid #A87C22; border-radius: 8px; display: flex; justify-content: space-between; font-size: 17px; font-weight: 700 }
  .small { font-size: 11px; color: #5E6875; margin-top: 24px } .sign { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 46px } .sign div { border-top: 1px solid #0F1620; padding-top: 6px }
  .dim { font-weight: 400 } .void { color: #B52B2B; font-weight: 700 }
`

/** The app's own fonts, so a paper is set in the same type as the screen. */
const fontRules = () => [...document.styleSheets].flatMap((sheet) => {
  try {
    return [...sheet.cssRules].filter((r) => r instanceof CSSFontFaceRule)
      .map((r) => r.cssText.replace(/url\("?([^")]+)"?\)/g, (_, u: string) => `url("${new URL(u, sheet.href ?? document.baseURI).href}")`))
  } catch { return [] } // another site's stylesheet, which cannot be read
}).join('')

/** Prints a page without leaving the app. */
export function printPage(title: string, business: Business, body: string) {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0'
  document.body.appendChild(frame)
  const doc = frame.contentDocument!
  doc.open()
  doc.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${fontRules()}${STYLE}</style></head><body>
    <header><h1>${esc(title)}</h1><div class="who"><b>${esc(business.name)}</b><br>${[
      business.address, business.phone, business.email, business.tin && `TIN ${business.tin}`,
    ].filter(Boolean).map((x) => lines(String(x))).join('<br>')}</div></header>${body}</body></html>`)
  doc.close()
  /* The browser names a saved PDF after the page that opened the dialog. */
  const was = document.title
  document.title = title
  const done = () => { document.title = was; window.setTimeout(() => frame.remove(), 500) }
  frame.contentWindow!.addEventListener('afterprint', done, { once: true })
  const print = () => { frame.contentWindow!.focus(); frame.contentWindow!.print() }
  // The type is usually in the cache already. A slow line is not worth waiting on.
  void Promise.race([
    Promise.all(['400', '600', '700'].flatMap((w) => ['Inter Variable', 'Plus Jakarta Sans Variable'].map((f) => doc.fonts.load(`${w} 13px "${f}"`)))),
    new Promise((r) => window.setTimeout(r, 1200)),
  ]).catch(() => undefined).then(() => window.setTimeout(print, 60))
  // Some phones never say the dialog closed.
  window.setTimeout(() => { if (frame.isConnected) done() }, 120_000)
}

const facts = (rows: Array<[string, unknown]>) =>
  `<dl>${rows.filter(([, v]) => v).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${lines(String(v))}</dd>`).join('')}</dl>`

/** Proof of one payment, in or out. */
export function printReceipt(
  entry: PaymentEntry, inv: Invoice, client: Client | undefined, property: Property | undefined, business: Business,
) {
  const out = entry.kind === 'refund' || inv.type === 'credit_note'
  const balance = chargeSign(inv.type) * (inv.amount - inv.paidAmount)
  printPage(`${out ? 'Refund' : 'Receipt'} ${entry.number}`, business, `
    ${entry.voided ? `<p class="void">CANCELLED: ${esc(entry.voided.reason)}</p>` : ''}
    ${facts([
      ['Date', day(entry.paidOn)],
      [out ? 'Paid to' : 'Received from', client?.name],
      ['Property', property && [property.name, property.address.line1, property.address.district].filter(Boolean).join(', ')],
      ['For', inv.memo],
      ['Charge', `${inv.number} · ${CHARGE_TYPE_LABEL[inv.type]} · ${shillings(inv.amount)}`],
      ['How', [PAYMENT_METHOD_LABEL[entry.method], entry.provider].filter(Boolean).join(', ')],
      ['Transaction reference', entry.reference],
      ['Note', entry.note],
      ['Recorded by', entry.recordedBy],
    ])}
    <div class="total"><span>${out ? 'Amount returned' : 'Amount received'}</span><span>${shillings(entry.amount)}</span></div>
    ${out ? '' : `<p>${balance > 0 ? `Balance still owing on this charge: <b>${shillings(balance)}</b>` : 'This charge is settled in full.'}</p>`}
    <div class="sign"><div>For ${esc(business.name)}</div><div>${out ? 'Received by' : 'Paid by'}</div></div>`)
}

/** One charge, as something to pay against. */
export function printInvoice(inv: Invoice, client: Client | undefined, property: Property | undefined, business: Business) {
  const note = inv.type === 'credit_note'
  printPage(`${note ? 'Credit note' : 'Invoice'} ${inv.number}`, business, `
    ${facts([
      ['To', client?.name], ['Property', property && [property.name, property.address.line1, property.address.district].filter(Boolean).join(', ')],
      ['Issued', day(inv.issuedOn)], [note ? '' : 'Due', note ? '' : day(inv.dueOn)],
    ])}
    <table><thead><tr><th>Description</th><th class="n">Amount</th></tr></thead><tbody>
      <tr><td>${esc(inv.memo)}</td><td class="n">${shillings(inv.amount)}</td></tr>
      ${entriesOf(inv).filter((p) => p.kind === 'payment').map((p) => `<tr><td>${esc(PAYMENT_METHOD_LABEL[p.method])}, ${day(p.paidOn)}${p.number ? ` (${esc(p.number)})` : ''}</td><td class="n">− ${shillings(p.amount)}</td></tr>`).join('')}
    </tbody></table>
    <div class="total"><span>${note ? 'Credit left' : 'To pay'}</span><span>${shillings(inv.amount - inv.paidAmount)}</span></div>
    ${!note && business.paymentDetails ? `<h2>How to pay</h2><p>${lines(business.paymentDetails)}<br>Quote ${esc(inv.number)}.</p>` : ''}`)
}

/** Everything charged and paid for one client, with a running balance. */
export function printClientStatement(client: Client, invoices: Invoice[], properties: Property[], business: Business) {
  const place = new Map(properties.map((p) => [p.id, p.name]))
  const rows = invoices.flatMap((inv) => {
    const sign = chargeSign(inv.type)
    return [
      { on: inv.issuedOn, order: 0, what: `${inv.number} · ${CHARGE_TYPE_LABEL[inv.type]}`, detail: `${place.get(inv.propertyId) ?? ''}: ${inv.memo}`, charge: sign * inv.amount, paid: 0 },
      /* A credit note put against a bill is written on both. The note above
         already took it off, so the pair would cancel; neither is shown. */
      ...entriesOf(inv).filter((p) => p.kind === 'payment' && p.method !== 'credit').map((p) => ({
        on: p.paidOn, order: 1, what: `${p.number || 'Payment'} · ${PAYMENT_METHOD_LABEL[p.method]}`,
        detail: [p.provider, p.reference].filter(Boolean).join(' '), charge: 0, paid: sign * p.amount,
      })),
    ]
  }).sort((a, b) => (a.on !== b.on ? (a.on < b.on ? -1 : 1) : a.order - b.order))
  let balance = 0
  const held = depositPosition(invoices).held
  printPage(`Statement of account: ${client.name}`, business, `
    <p>As at ${day(iso(new Date()))}</p>
    <table><thead><tr><th>Date</th><th>Entry</th><th class="n">Charged</th><th class="n">Paid</th><th class="n">Balance</th></tr></thead><tbody>
    ${rows.map((row) => {
      balance += row.charge - row.paid
      return `<tr><td>${day(row.on)}</td><td>${esc(row.what)}<br><span class="dim">${esc(row.detail)}</span></td>
        <td class="n">${row.charge ? shillings(row.charge) : ''}</td><td class="n">${row.paid ? shillings(row.paid) : ''}</td><td class="n">${shillings(balance)}</td></tr>`
    }).join('')}</tbody></table>
    <div class="total"><span>${balance < 0 ? 'Owed to you' : 'Balance to pay'}</span><span>${shillings(Math.abs(balance))}</span></div>
    ${held > 0 ? `<p>Deposit held for you, separate from this balance: <b>${shillings(held)}</b></p>` : ''}
    ${balance > 0 && business.paymentDetails ? `<h2>How to pay</h2><p>${lines(business.paymentDetails)}</p>` : ''}`)
}

/** What a landlord is owed for the period, unit by unit. */
export function printLandlordStatement(
  landlord: Client, statement: ReturnType<typeof landlordStatement>, range: Range, business: Business,
) {
  printPage(`Owner statement: ${landlord.name}`, business, `
    <p>${day(range.from)} to ${day(iso(addDays(range.to, -1)))} (${daysBetween(range.from, range.to)} days)</p>
    <table><thead><tr><th>Property</th><th class="n">Collected</th><th class="n">Management fee</th><th class="n">Repairs</th><th class="n">Expenses</th><th class="n">Net</th></tr></thead><tbody>
    ${statement.lines.map((l) => `<tr><td>${esc(l.property.name)}<br><span class="dim">${esc(l.property.code)} · fee ${l.property.managementFeePct}%</span></td>
      <td class="n">${shillings(l.collected)}</td><td class="n">− ${shillings(l.fee)}</td><td class="n">− ${shillings(l.repairs)}</td><td class="n">− ${shillings(l.expenses)}</td><td class="n">${shillings(l.net)}</td></tr>`).join('')}
    </tbody><tfoot><tr><td>Total</td><td class="n">${shillings(statement.collected)}</td><td class="n">− ${shillings(statement.fee)}</td><td class="n">− ${shillings(statement.repairs)}</td><td class="n">− ${shillings(statement.expenses)}</td><td class="n">${shillings(statement.net)}</td></tr></tfoot></table>
    <div class="total"><span>${statement.net < 0 ? 'Owed by the owner' : 'Due to the owner'}</span><span>${shillings(Math.abs(statement.net))}</span></div>
    <p class="small">Collected means money received in the period, whenever it was charged. Tenants' deposits are held separately and are not included.${statement.uncosted ? ` ${statement.uncosted} finished repair${statement.uncosted === 1 ? ' has' : 's have'} no cost entered yet and will appear on a later statement.` : ''}</p>`)
}

/**
 * The agreement in writing, filled in from the record.
 *
 * A plain statement of the terms agreed, for both sides to sign. It is a
 * starting point and says so: whoever lets property should have their own
 * lawyer settle the wording they rely on.
 */
export function printAgreement(b: Booking, client: Client, property: Property, business: Business) {
  const stay = b.mode === 'short_stay'
  const per = stay ? 'night' : 'month'
  const clauses: Array<[string, string]> = [
    ['The premises', `${property.name}, ${[property.address.line1, property.address.district, property.address.city, property.address.country].filter(Boolean).join(', ')} (${property.code}).`],
    ['Term', b.end
      ? `From ${day(b.start)} to ${day(b.end)}.`
      : `From ${day(b.start)}, continuing month by month until either side gives notice.`],
    [stay ? 'Charge' : 'Rent', `${shillings(b.rate)} per ${per}${stay ? ', payable for the whole stay' : b.advanceMonths > 1 ? `. The first ${b.advanceMonths} months are payable in advance, and each month after that on the day it begins` : ', payable in advance on the day each month begins'}. A receipt is given for every payment.`],
    ['Deposit', b.deposit > 0
      ? `${shillings(b.deposit)}, held for the tenant and returned at the end, less the cost of any damage beyond fair wear and tear and any amount still owing. Deductions are itemised in writing.`
      : 'None.'],
    ...(stay ? [['Arrival and departure', `Check-in from ${b.checkIn}; check-out by ${b.checkOut}. Up to ${b.guests} ${b.guests === 1 ? 'person' : 'people'}.`] as [string, string]] : [
      ['Notice', b.noticeDays > 0 ? `Either side may end this agreement with ${b.noticeDays} days' notice in writing.` : 'As the law requires.'] as [string, string],
      ['Rent increases', 'The rent may be raised only with written notice, and only as far as the law allows.'] as [string, string],
      ['The landlord', 'Keeps the premises fit to live in, repairs the structure, water, drainage and wiring, and gives reasonable notice before entering.'] as [string, string],
      ['The tenant', 'Pays the rent on time, keeps the premises clean and undamaged, reports repairs promptly, and does not sublet without written consent.'] as [string, string],
      ['Ending', 'On leaving, the tenant returns the keys and both sides inspect the premises together. The tenant is not to be removed except as the law provides.'] as [string, string],
    ]),
    ...(b.notes ? [['Also agreed', b.notes] as [string, string]] : []),
  ]
  printPage(`${stay ? 'Booking' : 'Tenancy'} agreement ${b.reference}`, business, `
    <p>Between <b>${esc(business.name)}</b> (the landlord or their agent) and <b>${esc(client.name)}</b>${client.phone ? `, ${esc(client.phone)}` : ''} (the ${stay ? 'guest' : 'tenant'}). ${TENANCY_MODE_LABEL[b.mode]}.</p>
    ${clauses.map(([title, body], i) => `<h3>${i + 1}. ${esc(title)}</h3><div>${lines(body)}</div>`).join('')}
    <div class="sign"><div>Landlord or agent<br>Name, signature, date</div><div>${stay ? 'Guest' : 'Tenant'}<br>Name, signature, date</div></div>
    <div class="sign"><div>Witness<br>Name, signature, date</div><div>Witness<br>Name, signature, date</div></div>
    <p class="small">Prepared from the terms recorded in Altier. It is a summary of what was agreed and not legal advice. Have your own lawyer settle the wording you rely on.</p>`)
}
