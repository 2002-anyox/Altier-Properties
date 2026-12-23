import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Printer } from 'lucide-react'
import { Button, Card, CardHeader, Field, Input, SegmentedControl, Select } from './ui'
import { useStore } from '../lib/store.js'
import { landlordStatement, propertyPerformance, type Range } from '../lib/derive.js'
import { RENTAL_TAX, rentalTax, type Taxpayer } from '../lib/rules.js'
import { TODAY, addDays, iso } from '../lib/dates.js'
import { money } from '../lib/format.js'
import { printLandlordStatement } from '../lib/print.js'

const firstOf = (monthsBack: number) => iso(new Date(TODAY.getFullYear(), TODAY.getMonth() - monthsBack, 1))

/**
 * What each owner is due, for a period the manager picks.
 *
 * Collected money less the agreed fee and what was spent, never including
 * a tenant's deposit.
 */
export function OwnerStatement() {
  const { state } = useStore()
  const [params, setParams] = useSearchParams()
  const owners = useMemo(() => {
    const ids = new Set(state.properties.map((p) => p.landlordId).filter(Boolean))
    return state.clients.filter((c) => ids.has(c.id)).sort((a, b) => a.name.localeCompare(b.name))
  }, [state.properties, state.clients])
  const [from, setFrom] = useState(firstOf(1))
  const [last, setLast] = useState(iso(addDays(firstOf(0), -1)))

  const owner = owners.find((c) => c.id === params.get('landlord')) ?? owners[0]
  const wrong = !from || !last || last < from
  const range: Range = { from, to: wrong ? from : iso(addDays(last, 1)) }
  const statement = useMemo(() => owner && landlordStatement(
    state.properties.filter((p) => p.landlordId === owner.id),
    state.invoices, state.maintenance, state.expenses, range,
  ), [owner, state.properties, state.invoices, state.maintenance, state.expenses, range.from, range.to])

  if (!owner || !statement) {
    return (
      <Card>
        <CardHeader title="Owner statements" subtitle="For properties you look after on somebody else's behalf" />
        <p className="px-5 pb-6 pt-3 text-[13px] leading-relaxed text-ink-secondary sm:px-6">
          No property has an owner set. Open a property, press Edit and choose who owns it and your
          management fee. Their statement then appears here.
        </p>
      </Card>
    )
  }

  return (
    <Card className="overflow-hidden" id="owner-statement">
      <CardHeader
        title="Owner statements"
        subtitle="What was collected, less your fee and what was spent"
        action={
          <Button
            size="sm" variant="secondary" icon={<Printer size={14} />} disabled={wrong}
            onClick={() => printLandlordStatement(owner, statement, range, state.business)}
          >
            Print
          </Button>
        }
      />
      <div className="mt-4 grid gap-4 px-5 sm:grid-cols-3 sm:px-6">
        <Field label="Owner" id="stmt-owner">
          <Select
            id="stmt-owner" value={owner.id}
            onChange={(e) => setParams((now) => { const next = new URLSearchParams(now); next.set('landlord', e.target.value); return next }, { replace: true })}
          >
            {owners.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="From" id="stmt-from">
          <Input id="stmt-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To, including that day" id="stmt-to" error={wrong ? 'This has to be on or after the first date.' : undefined}>
          <Input id="stmt-to" type="date" value={last} onChange={(e) => setLast(e.target.value)} />
        </Field>
      </div>
      <div className="scroll-x mt-4">
        <table className="w-full min-w-[720px] text-left text-[13px]">
          <thead className="text-ink-muted">
            <tr className="border-y border-line bg-surface-inset/50">
              <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Property</th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">Collected</th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">Your fee</th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">Repairs</th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">Expenses</th>
              <th scope="col" className="px-5 py-2.5 text-right font-medium sm:px-6">Due to owner</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[rgb(var(--c-border))]">
            {statement.lines.map((l) => (
              <tr key={l.property.id}>
                <td className="px-5 py-3 text-ink sm:px-6">
                  {l.property.name}
                  <span className="block text-[12px] text-ink-muted">Fee {l.property.managementFeePct}%</span>
                </td>
                <td className="tnum px-4 py-3 text-right text-ink">{money(l.collected)}</td>
                <td className="tnum px-4 py-3 text-right text-ink-secondary">{money(l.fee)}</td>
                <td className="tnum px-4 py-3 text-right text-ink-secondary">{money(l.repairs)}</td>
                <td className="tnum px-4 py-3 text-right text-ink-secondary">{money(l.expenses)}</td>
                <td className="tnum px-5 py-3 text-right font-semibold text-ink sm:px-6">{money(l.net)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line-strong font-semibold text-ink">
              <td className="px-5 py-3 sm:px-6">Total</td>
              <td className="tnum px-4 py-3 text-right">{money(statement.collected)}</td>
              <td className="tnum px-4 py-3 text-right">{money(statement.fee)}</td>
              <td className="tnum px-4 py-3 text-right">{money(statement.repairs)}</td>
              <td className="tnum px-4 py-3 text-right">{money(statement.expenses)}</td>
              <td className="tnum px-5 py-3 text-right sm:px-6">{money(statement.net)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="border-t border-line px-5 py-3 text-[12px] leading-relaxed text-ink-muted sm:px-6">
        Deposits are left out: they are held for the tenant.
        {statement.uncosted > 0 && ` ${statement.uncosted} finished job${statement.uncosted === 1 ? ' has' : 's have'} no cost entered yet, so this total may fall.`}
      </p>
    </Card>
  )
}

/** Uganda's tax year runs from 1 July. */
const taxYear = (back: number): Range & { label: string } => {
  const start = (TODAY.getMonth() >= 6 ? TODAY.getFullYear() : TODAY.getFullYear() - 1) - back
  return { from: `${start}-07-01`, to: `${start + 1}-07-01`, label: `July ${start} to June ${start + 1}` }
}

/** A planning figure for rental tax, with everything it leaves out said. */
export function RentalTaxEstimate() {
  const { state } = useStore()
  const [who, setWho] = useState<Taxpayer>('individual')
  const [back, setBack] = useState('0')
  const [owner, setOwner] = useState('')
  const years = [taxYear(0), taxYear(1)]
  const year = years[Number(back)]

  const owners = useMemo(() => {
    const ids = new Set(state.properties.map((p) => p.landlordId).filter(Boolean))
    return state.clients.filter((c) => ids.has(c.id))
  }, [state.properties, state.clients])

  const figures = useMemo(() => {
    const mine = state.properties.filter((p) => (p.landlordId ?? '') === owner && p.mode !== 'short_stay')
    const rows = propertyPerformance(mine, state.invoices, state.maintenance, [], state.expenses, year)
    const rent = rows.reduce((a, r) => a + r.revenue, 0)
    const costs = rows.reduce((a, r) => a + r.costs + Math.round(Math.max(0, r.revenue) * (r.property.managementFeePct / 100) * (owner ? 1 : 0)), 0)
    return { units: mine.length, ...rentalTax(who, rent, costs) }
  }, [state.properties, state.invoices, state.maintenance, state.expenses, year.from, who, owner])

  return (
    <Card>
      <CardHeader title="Rental tax estimate" subtitle="Uganda, on rent received so far in the tax year" />
      <div className="space-y-4 px-5 pb-5 pt-4 sm:px-6">
        <SegmentedControl<Taxpayer>
          ariaLabel="Who pays the tax" size="sm" value={who} onChange={setWho}
          options={[{ value: 'individual', label: 'Individual' }, { value: 'company', label: 'Company' }]}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tax year" id="tax-year">
            <Select id="tax-year" value={back} onChange={(e) => setBack(e.target.value)}>
              {years.map((y, i) => <option key={y.from} value={i}>{y.label}</option>)}
            </Select>
          </Field>
          <Field label="Owner" id="tax-owner">
            <Select id="tax-owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">Our own properties</option>
              {owners.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        </div>
        <dl className="divide-y divide-[rgb(var(--c-border))] text-[13px]">
          {[
            [`Rent received, ${figures.units} unit${figures.units === 1 ? '' : 's'}`, money(figures.gross)],
            [who === 'individual' ? 'Tax-free amount' : 'Costs allowed', `− ${money(figures.allowed)}`],
            ['Taxable', money(figures.taxable)],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 py-2.5">
              <dt className="text-ink-secondary">{k}</dt><dd className="tnum text-ink">{v}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-4 py-2.5 font-semibold text-ink">
            <dt>Estimated tax</dt><dd className="tnum">{money(figures.tax)}</dd>
          </div>
        </dl>
        <p className="text-[12px] leading-relaxed text-ink-muted">
          {who === 'individual'
            ? `${RENTAL_TAX.individual.rate * 100}% of rent above UGX ${RENTAL_TAX.individual.threshold.toLocaleString('en-GB')} a year, with no costs deducted.`
            : `${RENTAL_TAX.company.rate * 100}% of rent after costs, with costs limited to half of the rent.`}
          {' '}Short stays, VAT and rent from anywhere else are not included. Check the current rates with
          the URA or your accountant before filing.
        </p>
      </div>
    </Card>
  )
}
