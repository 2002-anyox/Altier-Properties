/**
 * The bill follows the days actually spent.
 *
 * Run with `npm run check:stay`. Settlement is the kind of arithmetic
 * nobody notices is wrong until a guest disputes it at the desk, so every
 * case here is a real one somebody could walk in with: left early, stayed
 * on, turned up two days late, moved out and came back.
 *
 * The invariant underneath all of them is the one that matters most: once
 * a settlement is raised, the revenue recognised for the agreement equals
 * the value of the days actually occupied — no more, no less. That is
 * what makes a refund a refund rather than a number somebody typed.
 */
import { earnedInMonth, chargeSign } from '../src/lib/derive.js'
import { cashBetween, computeKpis, depositPosition, propertyStatusOn, refundableOn } from '../src/lib/derive.js'
import { rentalTax, termsWarnings } from '../src/lib/rules.js'
import { settleStay, stayWindow, valueOver, timeCharges, gapsIn, mergeWindows } from '../src/lib/stay.js'
import { paidThroughOf, rentFallingDue, settlementCharges } from '../src/lib/create.js'
import type { Booking, Invoice, PaymentEntry, Property } from '../src/lib/types.js'
import { addMonths } from '../src/lib/dates.js'

const fail: string[] = []
let ran = 0
const ok = (cond: boolean, msg: string) => {
  ran++
  if (!cond) fail.push(msg)
}
const near = (a: number, b: number, msg: string, slack = 1) => {
  ran++
  if (Math.abs(a - b) > slack) fail.push(`${msg}: got ${Math.round(a)}, expected ${Math.round(b)}`)
}

/* ------------------------------ fixtures --------------------------- */

const booking = (over: Partial<Booking> = {}): Booking => ({
  id: 'b-1', reference: 'ALT-4001', propertyId: 'p-1', clientId: 'c-1',
  mode: 'short_stay', status: 'in_progress',
  start: '2026-01-10', end: '2026-01-17',
  rate: 200_000, deposit: 300_000, advanceMonths: 0, paidThrough: null,
  noticeDays: 0, guests: 2, source: 'direct',
  checkIn: '15:00', checkOut: '11:00',
  arrivedOn: '2026-01-10', departedOn: null, noticeGivenOn: null, leavingOn: null,
  notes: '', createdAt: '2026-01-01',
  ...over,
})

let seq = 0
const charge = (over: Partial<Invoice> = {}): Invoice => ({
  id: `i-${++seq}`, number: `ALT-INV-${5000 + seq}`,
  propertyId: 'p-1', clientId: 'c-1', bookingId: 'b-1',
  type: 'booking', issuedOn: '2026-01-05', dueOn: '2026-01-10',
  amount: 1_400_000, earnsFrom: '2026-01-10', earnsTo: '2026-01-17',
  paidAmount: 0, status: 'pending', method: null, paidOn: null, memo: 'stay', payments: [],
  ...over,
})

/* Every month a charge could touch, so recognition can be summed whole. */
const MONTHS: string[] = []
for (let y = 2025; y <= 2027; y++) {
  for (let m = 1; m <= 12; m++) MONTHS.push(`${y}-${String(m).padStart(2, '0')}`)
}
const recognised = (invoices: Invoice[]) =>
  MONTHS.reduce((a, k) => a + earnedInMonth(invoices, k), 0)

/* --------------------------- window arithmetic --------------------- */

{
  const w = stayWindow({ start: '2026-01-10', arrivedOn: '2026-01-10', departedOn: '2026-01-13' }, '2026-02-01')
  near(w.days, 3, 'ten to thirteen is three nights')

  const held = stayWindow({ start: '2026-01-10', arrivedOn: '2026-01-12', departedOn: '2026-01-17' }, '2026-02-01')
  ok(held.from === '2026-01-10', 'a late arrival still pays from the day the home came off the market')

  const earlyBird = stayWindow({ start: '2026-01-10', arrivedOn: '2026-01-08', departedOn: '2026-01-17' }, '2026-02-01')
  ok(earlyBird.from === '2026-01-08', 'somebody who turns up early is in residence from the day they turn up')

  const running = stayWindow({ start: '2026-01-10', arrivedOn: '2026-01-10', departedOn: null }, '2026-01-20')
  near(running.days, 10, 'still in residence counts to today')

  const sameDay = stayWindow({ start: '2026-01-10', arrivedOn: '2026-01-10', departedOn: '2026-01-10' }, '2026-01-10')
  near(sameDay.days, 0, 'in and out on one day is no nights')

  const backwards = stayWindow({ start: '2026-01-10', arrivedOn: '2026-01-10', departedOn: '2026-01-01' }, '2026-01-20')
  near(backwards.days, 0, 'a departure before the start is not a negative stay')
}

{
  const merged = mergeWindows([
    { from: '2026-01-01', to: '2026-02-01' },
    { from: '2026-02-01', to: '2026-03-01' },
    { from: '2026-01-15', to: '2026-01-20' },
  ])
  ok(merged.length === 1 && merged[0].from === '2026-01-01' && merged[0].to === '2026-03-01',
     `touching and overlapping windows merge into one, got ${JSON.stringify(merged)}`)

  const gaps = gapsIn(
    { from: '2026-01-01', to: '2026-04-01', days: 90 },
    [{ from: '2026-01-01', to: '2026-02-01' }, { from: '2026-03-01', to: '2026-04-01' }],
  )
  ok(gaps.length === 1 && gaps[0].from === '2026-02-01' && gaps[0].to === '2026-03-01',
     `a hole in the middle is found, got ${JSON.stringify(gaps)}`)
}

/* ------------------------- 1. left early, short stay --------------- */
{
  const b = booking({ departedOn: '2026-01-13' })
  const stay = charge()
  const s = settleStay(b, [stay], '2026-01-13')

  near(s.daysStayed, 3, 'stayed three nights of seven')
  near(s.daysBilled, 7, 'billed for seven')
  near(s.unusedDays, 4, 'four nights unused')
  near(s.credit, 800_000, 'four unused nights at 200,000 comes back')
  near(s.due, 0, 'nothing extra is owed by somebody who left early')
  ok(s.adjusts, 'an early departure is an adjustment')

  const raised = settlementCharges(b, [stay], '2026-01-13', 9001)
  ok(raised.length === 1 && raised[0].type === 'credit_note', 'one credit note is raised')
  ok(raised[0].bookingId === b.id, 'the credit note belongs to the agreement, as the schema insists')
  near(raised[0].amount, 800_000, 'the credit note carries the credit')
  ok(raised[0].amount > 0, 'the credit note is stored as a positive amount')
  ok(raised[0].number !== stay.number, 'the credit note takes the next free number')

  /* The invariant. Three nights were used, so three nights are earned. */
  near(recognised([stay, ...raised]), 600_000, 'after settling, only the nights slept are revenue')
  near(recognised([stay, ...raised]), valueOver([stay], s.stay), 'recognised equals the value of the days occupied')
}

/* --------------------- 2. paid in full, then left early ------------ */
{
  const b = booking({ departedOn: '2026-01-13' })
  const stay = charge({ paidAmount: 1_400_000, status: 'paid', paidOn: '2026-01-10', method: 'mobile_money' })
  const s = settleStay(b, [stay], '2026-01-13')
  near(s.outstanding, 0, 'a settled charge leaves nothing outstanding')
  near(s.balance, -800_000, 'money already taken for nights not used is owed back')
}

/* ------------------ 3. billed but unpaid, then left early ---------- */
{
  const b = booking({ departedOn: '2026-01-13' })
  const stay = charge()
  const s = settleStay(b, [stay], '2026-01-13')
  near(s.outstanding, 1_400_000, 'the whole stay is still owed before settling')
  near(s.balance, 600_000, 'settling reduces the debt rather than creating a refund')
}

/* ---------------------------- 4. overstayed ------------------------ */
{
  const b = booking({ departedOn: '2026-01-20' })
  const stay = charge()
  const s = settleStay(b, [stay], '2026-01-20')

  near(s.daysStayed, 10, 'ten nights in the building')
  near(s.extraDays, 3, 'three of them beyond what was billed')
  near(s.dailyRate, 200_000, 'the overstay continues the rate that was running')
  near(s.due, 600_000, 'three extra nights are charged')
  near(s.credit, 0, 'nothing is refunded to somebody who stayed longer')

  const raised = settlementCharges(b, [stay], '2026-01-20', 9001)
  ok(raised.length === 1 && raised[0].type === 'booking', 'the overstay is a further stay charge, not a credit')
  ok(raised[0].earnsFrom === '2026-01-17' && raised[0].earnsTo === '2026-01-20',
     `the extra charge earns over the days it covers, got ${raised[0].earnsFrom}..${raised[0].earnsTo}`)
  near(recognised([stay, ...raised]), 2_000_000, 'ten nights at 200,000 are recognised in total')
}

/* --------------------- 5. rental, quarter up front ----------------- */
{
  const b = booking({
    mode: 'rental', rate: 1_500_000, advanceMonths: 3,
    start: '2026-01-15', end: null, arrivedOn: '2026-01-15', departedOn: '2026-02-14',
  })
  const advance = charge({
    type: 'advance', amount: 4_500_000,
    earnsFrom: '2026-01-15', earnsTo: '2026-04-15',
    paidAmount: 4_500_000, status: 'paid', paidOn: '2026-01-15', method: 'bank_transfer',
    memo: '3-month advance',
  })
  const s = settleStay(b, [advance], '2026-02-14')

  near(s.daysBilled, 90, 'the advance buys ninety days')
  near(s.daysStayed, 30, 'thirty of them were lived in')
  near(s.dailyRate, 50_000, 'a day of the advance is worth 50,000')
  near(s.credit, 3_000_000, 'the sixty days nobody used come back')
  near(s.balance, -3_000_000, 'the tenant is owed the unused part of what they paid')

  const raised = settlementCharges(b, [advance], '2026-02-14', 9001)
  near(recognised([advance, ...raised]), 1_500_000, 'one month lived in is one month of revenue')

  /* And the reversal lands on the months it was recognised in, not on
     the month somebody happened to press the button. */
  near(earnedInMonth([advance, ...raised], '2026-03'), 0, 'a month never lived in earns nothing')
  ok(earnedInMonth([advance, ...raised], '2026-01') > 0, 'the month that was lived in keeps its revenue')
}

/* ----------------- 6. deposits and fees are never touched ---------- */
{
  const b = booking({ departedOn: '2026-01-13' })
  const stay = charge()
  const deposit = charge({ type: 'deposit', amount: 300_000, earnsFrom: '2026-01-10', earnsTo: '2026-02-10' })
  const water = charge({ type: 'utilities', amount: 45_000, earnsFrom: '2026-01-10', earnsTo: '2026-01-17' })

  const s = settleStay(b, [stay, deposit, water], '2026-01-13')
  near(s.credit, 800_000, 'only the nights are refunded — not the deposit, not the water')
  near(s.outstanding, 1_445_000, 'what is unpaid is still owed, except a deposit nobody paid for a stay that is over')
  near(settleStay(booking(), [stay, deposit, water], '2026-01-13').outstanding, 1_745_000, 'which is owed for as long as they live there')

  const raised = settlementCharges(b, [stay, deposit, water], '2026-01-13', 9001)
  near(raised.reduce((a, i) => a + i.amount, 0), 800_000, 'the raised documents come to the same figure')
}

/* --------------------- 7. late arrival earns nothing --------------- */
{
  const b = booking({ arrivedOn: '2026-01-12', departedOn: '2026-01-17' })
  const s = settleStay(b, [charge()], '2026-01-17')
  near(s.credit, 0, 'a home held empty for a late guest is still a home that was let')
  ok(!s.adjusts, 'and there is nothing to adjust')
}

/* ------------------------ 8. ran its full course ------------------- */
{
  const b = booking({ departedOn: '2026-01-17' })
  const s = settleStay(b, [charge()], '2026-01-17')
  near(s.credit, 0, 'a stay that ran its course refunds nothing')
  near(s.due, 0, 'and charges nothing further')
  ok(!s.adjusts, 'so no documents are raised')
  ok(settlementCharges(b, [charge()], '2026-01-17', 9001).length === 0, 'literally none')
}

/* --------------------- 9. a gap in the middle of a term ------------ */
{
  const b = booking({
    mode: 'long_term', rate: 1_500_000,
    start: '2026-01-01', end: '2026-04-01',
    arrivedOn: '2026-01-01', departedOn: '2026-04-01',
  })
  const jan = charge({ type: 'rent', amount: 1_500_000, earnsFrom: '2026-01-01', earnsTo: '2026-02-01' })
  const mar = charge({ type: 'rent', amount: 1_500_000, earnsFrom: '2026-03-01', earnsTo: '2026-04-01' })
  const s = settleStay(b, [jan, mar], '2026-04-01')

  near(s.extraDays, 28, 'February was lived in and never billed')
  ok(s.due > 0, 'so February is charged')
  near(s.credit, 0, 'and nothing is refunded')

  const raised = settlementCharges(b, [jan, mar], '2026-04-01', 9001)
  ok(raised.length === 1 && raised[0].earnsFrom === '2026-02-01' && raised[0].earnsTo === '2026-03-01',
     `the charge covers exactly the gap, got ${JSON.stringify(raised.map((r) => [r.earnsFrom, r.earnsTo]))}`)
}

/* ------------- 10. the ledger knows which way a credit counts ------ */
{
  const b = booking({ departedOn: '2026-01-13' })
  const stay = charge({ paidAmount: 1_400_000, status: 'paid', paidOn: '2026-01-10', method: 'card' })
  const [credit] = settlementCharges(b, [stay], '2026-01-13', 9001)

  ok(chargeSign('credit_note') === -1, 'a credit note counts backwards')
  ok(chargeSign('rent') === 1 && chargeSign('deposit') === 1, 'everything else counts forwards')

  const property: Property = {
    id: 'p-1', code: 'ALT-P-001', name: 'Kololo two-bed', type: 'apartment',
    mode: 'short_stay', status: 'available',
    address: { line1: '', district: '', city: '', country: 'Uganda', x: 0.5, y: 0.5, lat: null, lng: null },
    bedrooms: 2, bathrooms: 1, sizeSqm: 80, amenities: [], price: 200_000, currency: 'UGX',
    managerId: 'm-1', rating: 4.5, availableFrom: null, acquiredOn: '2025-01-01',
    yieldPct: 8, notes: '', photoSeed: 1, documents: [], occupancyHistory: [], maintenanceNotes: [],
    landlordId: null, managementFeePct: 0,
  }

  /* An unpaid credit note is money we owe. It has no business swelling
     the overdue pile that somebody chases clients over. */
  const overdueCredit: Invoice = { ...credit, status: 'overdue', dueOn: '2025-12-01' }
  const k = computeKpis([property], [overdueCredit], [], [])
  near(k.overdueAmount, 0, 'a refund we owe is not an overdue receivable')
  ok(k.overdueCount === 0, 'and it is not counted as one either')
}

/* ------------------ 11. numbering never collides ------------------- */
{
  const b = booking({ departedOn: '2026-01-13' })
  const stay = charge({ number: 'ALT-INV-5099' })
  const raised = settlementCharges(b, [stay], '2026-01-13', 9001)
  ok(raised.every((r) => r.number > 'ALT-INV-5099'),
     `settlement numbering continues past the ledger, got ${raised.map((r) => r.number).join(', ')}`)
  ok(new Set(raised.map((r) => r.id)).size === raised.length, 'every raised document has its own id')
}

/* ---------- 12. both directions at once, on one agreement ---------- */
{
  const b = booking({
    mode: 'rental', rate: 1_500_000,
    start: '2026-01-01', end: null, arrivedOn: '2026-01-01', departedOn: '2026-05-01',
  })
  /* Paid January and February, then February's charge was for March too,
     and they stayed through April with nothing covering it. */
  const janFeb = charge({ type: 'advance', amount: 3_000_000, earnsFrom: '2026-01-01', earnsTo: '2026-03-01' })
  const jun = charge({ type: 'rent', amount: 1_500_000, earnsFrom: '2026-06-01', earnsTo: '2026-07-01' })
  const s = settleStay(b, [janFeb, jun], '2026-05-01')

  ok(s.credit > 0, 'June was paid for and never lived in')
  ok(s.due > 0, 'March and April were lived in and never billed')
  const raised = settlementCharges(b, [janFeb, jun], '2026-05-01', 9001)
  ok(raised.some((r) => r.type === 'credit_note') && raised.some((r) => r.type !== 'credit_note'),
     'both a credit and a charge are raised, and neither is netted away first')
  near(
    recognised([janFeb, jun, ...raised]),
    valueOver(timeCharges([janFeb, jun], b.id), s.stay) + s.due,
    'what is recognised is what the occupied days are worth',
  )
}

/* -------- 13. the screen and the documents agree to the shilling ---- */
{
  /* Three separate unused stretches, each rounding on its own. If the
     settlement rounded the total instead, the figure somebody agreed to
     at the desk would sit a shilling away from the credit note it
     produced — and a shilling is enough to make somebody wonder what
     else about the number is approximate. */
  const b = booking({
    mode: 'long_term', rate: 1_000_000,
    start: '2026-01-01', end: '2026-07-01',
    arrivedOn: '2026-01-01', departedOn: '2026-02-10',
  })
  const odd = [
    charge({ type: 'rent', amount: 999_999, earnsFrom: '2026-01-01', earnsTo: '2026-02-01' }),
    charge({ type: 'rent', amount: 1_000_001, earnsFrom: '2026-03-01', earnsTo: '2026-04-01' }),
    charge({ type: 'rent', amount: 333_333, earnsFrom: '2026-05-01', earnsTo: '2026-06-01' }),
  ]
  const s = settleStay(b, odd, '2026-02-10')
  const raised = settlementCharges(b, odd, '2026-02-10', 9001)
  const raisedCredit = raised.filter((r) => r.type === 'credit_note').reduce((a, r) => a + r.amount, 0)
  const raisedDue = raised.filter((r) => r.type !== 'credit_note').reduce((a, r) => a + r.amount, 0)
  ok(raisedCredit === s.credit, `the credit shown is the credit raised (${s.credit} vs ${raisedCredit})`)
  ok(raisedDue === s.due, `and the charge shown is the charge raised (${s.due} vs ${raisedDue})`)
  ok(raised.filter((r) => r.type === 'credit_note').length >= 2,
     `several unused stretches each get their own note (${raised.length} raised)`)
}

/* ------------------- 14. a charge with no length ------------------- */
{
  const b = booking({ departedOn: '2026-01-13' })
  const broken = charge({ earnsFrom: '2026-01-10', earnsTo: '2026-01-10' })
  const s = settleStay(b, [broken], '2026-01-13')
  ok(Number.isFinite(s.credit) && Number.isFinite(s.due), 'a zero-length charge does not divide by zero')
}

/* ----------------------- months that end early ---------------------- *
 * A month added to the 31st used to overflow into the next month: 31
 * January plus one became 3 March, so a month-end rental earned over 31
 * days where 28 were priced, and every per-day figure taken from it was
 * diluted for the life of the agreement.
 * ------------------------------------------------------------------- */
ok(addMonths('2026-01-31', 1) === '2026-02-28', `31 January plus a month is 28 February (${addMonths('2026-01-31', 1)})`)
ok(addMonths('2024-01-31', 1) === '2024-02-29', 'and 29 February in a leap year')
ok(addMonths('2026-03-31', 1) === '2026-04-30', '31 March plus a month is 30 April')
ok(addMonths('2026-08-31', 6) === '2027-02-28', 'six months on from 31 August is 28 February')
ok(addMonths('2026-01-31', 2) === '2026-03-31', 'stepping from the anchor keeps the 31st where the month has one')
ok(addMonths('2026-12-15', 1) === '2027-01-15', 'and the year turns over')
{
  const advance = charge({ type: 'advance', amount: 2_800_000, earnsFrom: '2026-01-31', earnsTo: addMonths('2026-01-31', 1) })
  const b = booking({ mode: 'rental', start: '2026-01-31', end: null, arrivedOn: '2026-01-31', departedOn: '2026-02-14' })
  const s = settleStay(b, [advance], '2026-02-14')
  ok(s.credit === 1_400_000,
     `leaving halfway through February returns half of February, not 14 of 31 days (${s.credit})`)
}

/* --------------------------- rent that recurs ------------------------ *
 * An agreement used to raise its opening charge and nothing after it: a
 * year-long lease billed one month. These hold the periods to the start
 * date, the end date, the lead time and each other.
 * ------------------------------------------------------------------- */
{
  const lease = { id: 'b-l', reference: 'AGR-L', propertyId: 'p', clientId: 'c', mode: 'long_term' as const,
    status: 'in_progress' as const, rate: 1_200_000, start: '2026-07-01', end: '2027-07-01', departedOn: null }
  const first = charge({ id: 'i-1', bookingId: 'b-l', type: 'rent', amount: 1_200_000,
    earnsFrom: '2026-07-01', earnsTo: '2026-08-01' })
  const due = rentFallingDue(lease, [first], '2026-10-07', 5002, 5)
  ok(due.map((i) => i.earnsFrom).join() === '2026-08-01,2026-09-01,2026-10-01',
     `a lease begun in July and read in October has August, September and October raised (${due.map((i) => i.earnsFrom).join()})`)
  ok(due.every((i) => i.amount === 1_200_000 && i.type === 'rent' && i.paidAmount === 0),
     'each a full month of rent, unpaid')
  ok(new Set(due.map((i) => i.number)).size === 3 && due[0].number === 'ALT-INV-5002',
     `numbered on from the highest already taken (${due.map((i) => i.number).join()})`)
  ok(rentFallingDue(lease, [first, ...due], '2026-10-07', 5002, 5).length === 0,
     'and reading again raises nothing more')
  ok(rentFallingDue(lease, [first, ...due], '2026-10-27', 5002, 5)[0]?.earnsFrom === '2026-11-01',
     'November is raised five days before it begins')

  const monthEnd = { ...lease, id: 'b-m', start: '2026-01-31', end: null }
  const jan = charge({ id: 'i-m', bookingId: 'b-m', type: 'rent', amount: 1_200_000,
    earnsFrom: '2026-01-31', earnsTo: '2026-02-28' })
  const months = rentFallingDue(monthEnd, [jan], '2026-05-01', 5002, 0).map((i) => i.earnsFrom)
  ok(months.join() === '2026-02-28,2026-03-31,2026-04-30',
     `a lease begun on the 31st stays on the last day of each month (${months.join()})`)

  const short = { ...lease, id: 'b-s', end: '2026-09-15' }
  const july = charge({ id: 'i-s', bookingId: 'b-s', type: 'rent', amount: 1_200_000,
    earnsFrom: '2026-07-01', earnsTo: '2026-08-01' })
  const tail = rentFallingDue(short, [july], '2026-10-07', 5002, 0)
  ok(tail.length === 2 && tail[1].earnsTo === '2026-09-15' && tail[1].amount === 560_000,
     `a term ending on the 15th bills August and fourteen days of September (${tail.map((i) => `${i.earnsFrom}→${i.earnsTo} ${i.amount}`).join(', ')})`)

  const rental = { ...lease, id: 'b-r', mode: 'rental' as const, end: null }
  const advance = charge({ id: 'i-r', bookingId: 'b-r', type: 'advance', amount: 3_600_000,
    earnsFrom: '2026-07-01', earnsTo: '2026-10-01' })
  const after = rentFallingDue(rental, [advance], '2026-10-07', 5002, 0)
  ok(after.length === 1 && after[0].earnsFrom === '2026-10-01',
     'a rental bills the month after its three-month advance runs out, and not before')

  ok(rentFallingDue({ ...lease, departedOn: '2026-08-15' }, [first], '2026-10-07', 5002, 0).length === 0,
     'nothing once they have left — the settlement decides from there')
  ok(rentFallingDue({ ...lease, status: 'cancelled' }, [first], '2026-10-07', 5002, 0).length === 0,
     'nor on a cancelled agreement')
  ok(rentFallingDue({ ...lease, mode: 'short_stay' }, [first], '2026-10-07', 5002, 0).length === 0,
     'nor on a short stay, billed in full when booked')

  const paid = (c: Invoice) => ({ ...c, paidAmount: c.amount })
  ok(paidThroughOf([paid(first), paid(due[0]), due[1]], 'b-l') === '2026-09-01',
     'rent is paid through the end of the last month in an unbroken paid run')
  ok(paidThroughOf([paid(first), due[0], paid(due[1])], 'b-l') === '2026-08-01',
     'a month paid out of order does not stretch it past one still owed')
  ok(paidThroughOf([first], 'b-l') === null, 'and nothing paid is paid through nothing')
}

/* ------------------- 17. money in parts, and deposits -------------- */
{
  const pay = (over: Partial<PaymentEntry>): PaymentEntry => ({
    id: `pay-${++seq}`, kind: 'payment', number: `RCT-${seq}`, amount: 0, method: 'cash', provider: '',
    reference: '', note: '', paidOn: '2026-01-10', recordedBy: '', voided: null, ...over,
  })
  const halves = charge({
    type: 'rent', amount: 1_000_000, earnsFrom: '2026-01-01', earnsTo: '2026-02-01', paidAmount: 1_000_000, status: 'paid',
    paidOn: '2026-02-05',
    payments: [pay({ amount: 400_000 }), pay({ amount: 600_000, paidOn: '2026-02-05' }),
      pay({ amount: 900_000, voided: { by: 'x', reason: 'typo' } })],
  })
  near(cashBetween([halves], '2026-01-01', '2026-02-01'), 400_000, 'the first half lands in the month it was paid')
  near(cashBetween([halves], '2026-02-01', '2026-03-01'), 600_000, 'the second half lands in the next, and a cancelled one nowhere')

  const deposit = charge({ type: 'deposit', amount: 500_000, paidAmount: 500_000, status: 'paid', paidOn: '2026-01-10',
    payments: [pay({ amount: 500_000 }), pay({ kind: 'refund', amount: 200_000, paidOn: '2026-01-18' })] })
  const damage = charge({ type: 'maintenance_recharge', amount: 100_000, paidAmount: 100_000, status: 'paid',
    paidOn: '2026-01-18', payments: [pay({ amount: 100_000, method: 'deposit', paidOn: '2026-01-18' })] })
  const held = depositPosition([deposit, damage])
  ok(held.held === 200_000 && held.refunded === 200_000 && held.deducted === 100_000,
     `half a million in, two back, one kept, two still held — got ${JSON.stringify(held)}`)
  near(cashBetween([deposit, damage], '2026-01-01', '2026-02-01'), 100_000,
       'only the part of a deposit that was kept is income')

  const note = charge({ type: 'credit_note', amount: 800_000 })
  near(refundableOn(note, [note, halves]), 800_000, 'a refund can be paid out of what came in')
  near(refundableOn(note, [note]), 0, 'and not at all when nothing did')
  near(refundableOn(note, [note, deposit]), 0, 'and never out of the deposit')
}

/* ------------------------ 18. notice, and leaving ------------------- */
{
  const lease = booking({ mode: 'rental', rate: 900_000, start: '2026-01-01', end: null, arrivedOn: '2026-01-01', leavingOn: '2026-04-16' })
  const paidTo = charge({ type: 'advance', amount: 2_700_000, earnsFrom: '2026-01-01', earnsTo: '2026-04-01' })
  const due = rentFallingDue(lease, [paidTo], '2026-08-01', 7000, 0)
  ok(due.length === 1 && due[0].earnsTo === '2026-04-16', 'rent stops at the day they said they would leave')
  near(due[0]?.amount ?? 0, 450_000, 'and the last part-month is charged by the day')
  const free = propertyStatusOn('available', null, [lease], '2026-03-20')
  ok(free.status === 'occupied' && free.availableFrom === '2026-04-16', 'and the unit shows when it frees up')

  const early = booking({ arrivedOn: '2026-01-10', departedOn: '2026-01-13' })
  const stay = charge()
  const waived = charge({ type: 'credit_note', amount: 1_400_000 })
  ok(settleStay(early, [stay, waived], '2026-01-13').credit === 0, 'days already credited are not credited twice')
}

/* -------------------- 19. what the law and the URA say --------------- */
{
  const terms = { mode: 'rental' as const, rate: 1_000_000, deposit: 1_000_000, advanceMonths: 3 }
  ok(termsWarnings(terms).length === 0, 'a month deposit and three in advance raises nothing')
  ok(termsWarnings({ ...terms, deposit: 2_000_000, advanceMonths: 6 }).length === 2, 'two months and six raises both')
  ok(termsWarnings({ ...terms, rate: 1_100_000 }, 1_000_000).length === 1, 'ten per cent needs notice only')
  ok(termsWarnings({ ...terms, rate: 1_200_000 }, 1_000_000).length === 2, 'twenty per cent is over the cap')
  near(rentalTax('individual', 12_820_000, 5_000_000).tax, 1_200_000, 'twelve per cent over the threshold, no costs')
  near(rentalTax('company', 10_000_000, 8_000_000).tax, 1_500_000, 'thirty per cent, with costs capped at half')
}

if (fail.length) {
  console.error(`FAILURES (${fail.length} of ${ran}):\n  ` + fail.join('\n  '))
  process.exit(1)
}
console.log(`ALL CHECKS PASS — ${ran} assertions about days, money and the arithmetic between them`)
