import { useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { Link } from 'react-router-dom'
import { OwnerStatement, RentalTaxEstimate } from '../components/OwnerReports.js'
import { Download } from 'lucide-react'
import { PageHeader } from '../components/layout/PageHeader.js'
import { AreaTrendChart, BarList, ChartFrame, ColumnChart, DonutChart, VIZ } from '../components/charts'
import {
  Button, Card, CardHeader, Meter, SegmentedControl, Select, cx, statusLabel, usePages,
} from '../components/ui'
import { useStore } from '../lib/store.js'
import { money, num, pct } from '../lib/format.js'
import { exportCsv } from '../lib/csv.js'
import { amountIn } from '../lib/money.js'
import type { TenancyMode } from '../lib/types.js'
import {
  ageingBuckets, balanceOf, chargeSign, computeKpis, deferredPortion, depositPosition, earnedInMonth, occupancyMix,
  propertyPerformance, revenueSeries, type Range,
} from '../lib/derive.js'
import { TODAY, addDays, iso } from '../lib/dates.js'
import { itemVariants, listVariants } from '../lib/motion.js'

const MODEL_LABEL: Record<TenancyMode, string> = {
  long_term: 'Fixed lease', rental: 'Open rental', short_stay: 'Short stay',
}

type Period = '6m' | '12m'

export default function Reports() {
  const { state, toast } = useStore()
  const [range, setRange] = useState<Period>('12m')
  const [sort, setSort] = useState<'net' | 'revenue' | 'collection' | 'outstanding'>('net')

  const kpis = useMemo(
    () => computeKpis(state.properties, state.invoices, state.clients, state.maintenance),
    [state.properties, state.invoices, state.clients, state.maintenance],
  )
  const months = range === '6m' ? 6 : 12
  const words = range === '6m' ? 'six months' : 'twelve months'
  const span: Range = {
    from: iso(new Date(TODAY.getFullYear(), TODAY.getMonth() - months + 1, 1)), to: iso(addDays(TODAY, 1)),
  }
  const revenue = useMemo(() => revenueSeries(state.invoices, months), [state.invoices, months])
  const mix = useMemo(() => occupancyMix(state.properties), [state.properties])
  const ageing = useMemo(() => ageingBuckets(state.invoices), [state.invoices])
  const performance = useMemo(
    () => propertyPerformance(state.properties, state.invoices, state.maintenance, state.bookings, state.expenses, span),
    [state.properties, state.invoices, state.maintenance, state.bookings, state.expenses, span.from, span.to],
  )

  const ranked = useMemo(() => {
    return [...performance].sort((a, b) => {
      if (sort === 'revenue') return b.revenue - a.revenue
      if (sort === 'collection') return (b.collection ?? -1) - (a.collection ?? -1)
      if (sort === 'outstanding') return b.outstanding - a.outstanding
      return b.net - a.net
    })
  }, [performance, sort])
  const page = usePages(ranked)

  const byDistrict = useMemo(() => {
    const map = new Map<string, number>()
    performance.forEach((p) => {
      const where = p.property.address.district || 'No district'
      map.set(where, (map.get(where) ?? 0) + p.revenue)
    })
    return [...map.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 8)
  }, [performance])

  const byModel = useMemo(() => {
    const rows = [
      { label: 'Fixed lease', mode: 'long_term' as const },
      { label: 'Open rental', mode: 'rental' as const },
      { label: 'Short stay', mode: 'short_stay' as const },
    ]
    return rows.map((r) => {
      const set = performance.filter((p) => p.property.mode === r.mode)
      return {
        label: r.label,
        revenue: set.reduce((a, p) => a + p.revenue, 0),
        costs: set.reduce((a, p) => a + p.costs, 0),
      }
    })
  }, [performance])

  const revenueMix = useMemo(() => {
    const month = iso(TODAY).slice(0, 7)
    return [
      { label: 'Earned', value: earnedInMonth(state.invoices, month), note: 'income this month' },
      { label: 'Paid ahead', value: state.invoices.reduce((a, i) => a + deferredPortion(i, month), 0), note: 'for months to come' },
      { label: 'Deposits held', value: depositPosition(state.invoices).held, note: 'belongs to tenants' },
    ]
  }, [state.invoices])

  const clientActivity = useMemo(() => {
    const today = iso(TODAY)
    const totals = new Map<string, { paid: number; due: number }>()
    for (const i of state.invoices) {
      const t = totals.get(i.clientId) ?? { paid: 0, due: 0 }
      if (i.type !== 'deposit') t.paid += chargeSign(i.type) * i.paidAmount
      if (i.dueOn <= today) t.due += balanceOf(i)
      totals.set(i.clientId, t)
    }
    return state.clients.filter((c) => totals.has(c.id))
      .map((client) => ({ client, ...totals.get(client.id)! }))
      .sort((a, b) => b.paid - a.paid)
      .slice(0, 8)
  }, [state.clients, state.invoices])

  const statusColors: Record<string, string> = {
    occupied: VIZ[0], reserved: VIZ[1], available: VIZ[2], maintenance: VIZ[4], inactive: VIZ[3],
  }

  /* Every panel below reads from one of these two, so name the condition
     once rather than repeating the test in five places. */
  const noCharges = state.invoices.length === 0
    ? 'Charges appear here once an agreement has raised some.' : undefined
  const noProperties = state.properties.length === 0
    ? 'Nothing to show until the portfolio has a property in it.' : undefined

  return (
    <>
      <PageHeader
        eyebrow="Insight"
        title="Reports"
        description="How full the properties are, what came in, what is late, what each unit makes, and what each owner is due."
        actions={
          <>
            <SegmentedControl<Period>
              ariaLabel="Change reporting period"
              value={range}
              onChange={setRange}
              size="sm"
              options={[{ value: '6m', label: '6 months' }, { value: '12m', label: '12 months' }]}
            />
            <Button
              variant="secondary"
              icon={<Download size={15} />}
              disabled={ranked.length === 0}
              onClick={() => {
                const n = exportCsv('altier-property-performance', ranked, [
                  { header: 'Property', value: (r) => r.property.name },
                  { header: 'Code', value: (r) => r.property.code },
                  { header: 'District', value: (r) => r.property.address.district },
                  { header: 'Letting model', value: (r) => MODEL_LABEL[r.property.mode] },
                  { header: 'Status', value: (r) => r.property.status },
                  { header: `Revenue (${state.currency})`, value: (r) => amountIn(r.revenue) },
                  { header: `Repairs (${state.currency})`, value: (r) => amountIn(r.repairs) },
                  { header: `Expenses (${state.currency})`, value: (r) => amountIn(r.expenses) },
                  { header: `Net (${state.currency})`, value: (r) => amountIn(r.net) },
                  { header: `Outstanding (${state.currency})`, value: (r) => amountIn(r.outstanding) },
                  { header: 'Collection %', value: (r) => (r.collection === null ? '' : Math.round(r.collection * 10) / 10) },
                  { header: 'Nights let %', value: (r) => (r.utilisation === null ? '' : Math.round(r.utilisation * 10) / 10) },
                ])
                toast({
                  title: 'Export downloaded',
                  body: `${num(n)} properties, over the last ${words}.`,
                  tone: 'success',
                })
              }}
            >
              Export
            </Button>
          </>
        }
      />

      <motion.div variants={listVariants} initial="initial" animate="animate" className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Let or reserved today</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{pct(kpis.occupancyRate, 1)}</p>
          <Meter className="mt-3" value={kpis.occupancyRate ?? 0} tone="good" label="Occupancy rate" />
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Empty today</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{pct(kpis.vacancyRate, 1)}</p>
          <Meter className="mt-3" value={kpis.vacancyRate ?? 0} tone="critical" label="Vacancy rate" />
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Collected of all that fell due</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{pct(kpis.collectionRate, 1)}</p>
          <Meter className="mt-3" value={kpis.collectionRate ?? 0} tone="accent" label="Collection rate" />
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Overdue now</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-status-critical-ink">{money(kpis.overdueAmount)}</p>
          <p className="mt-3 text-[12px] text-ink-muted">{kpis.overdueCount} charge{kpis.overdueCount === 1 ? '' : 's'} past due</p>
        </motion.div>
      </motion.div>

      <div className="grid gap-4 xl:grid-cols-3">
        <ChartFrame
          className="xl:col-span-2"
          title="Collected and billed"
          empty={noCharges}
          subtitle={`Money collected against charges falling due, last ${words}. Deposits are in neither.`}
          legend={[{ label: 'Collected', color: VIZ[0] }, { label: 'Billed', color: VIZ[1] }]}
          table={
            <table className="w-full text-left text-[12.5px]">
              <thead className="text-ink-muted"><tr className="border-b border-line"><th className="py-2 pr-4 font-medium">Month</th><th className="py-2 pr-4 text-right font-medium">Collected</th><th className="py-2 pr-4 text-right font-medium">Billed</th><th className="py-2 text-right font-medium">Rate</th></tr></thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {revenue.map((r) => (
                  <tr key={r.key}>
                    <td className="py-2 pr-4 text-ink-secondary">{r.key}</td>
                    <td className="tnum py-2 pr-4 text-right text-ink">{money(r.collected)}</td>
                    <td className="tnum py-2 pr-4 text-right text-ink-secondary">{money(r.billed)}</td>
                    <td className="tnum py-2 text-right text-ink-secondary">{r.billed ? pct((r.collected / r.billed) * 100) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          <AreaTrendChart
            data={revenue}
            xKey="label"
            series={[
              { key: 'collected', label: 'Collected', color: VIZ[0] },
              { key: 'billed', label: 'Billed', color: VIZ[1], dashed: true },
            ]}
            format={(n) => money(n, true)}
            height={252}
          />
        </ChartFrame>

        <ChartFrame
          title="Properties by status"
          empty={noProperties}
          subtitle="Today"
          table={
            <table className="w-full text-left text-[12.5px]">
              <thead className="text-ink-muted"><tr className="border-b border-line"><th className="py-2 pr-4 font-medium">Status</th><th className="py-2 text-right font-medium">Count</th></tr></thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {mix.map((m) => <tr key={m.status}><td className="py-2 pr-4 text-ink-secondary">{statusLabel(m.status)}</td><td className="tnum py-2 text-right text-ink">{m.count}</td></tr>)}
              </tbody>
            </table>
          }
        >
          <div className="px-3 py-2">
            <DonutChart
              segments={mix.filter((m) => m.count > 0).map((m) => ({ label: statusLabel(m.status), value: m.count, color: statusColors[m.status] }))}
              centerValue={String(kpis.totalProperties)}
              centerLabel="Properties"
              size={162}
            />
          </div>
        </ChartFrame>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <ChartFrame
          title="Where this month's money stands"
          empty={noCharges}
          subtitle="Rent is earned day by day across the period it pays for"
          table={
            <table className="w-full text-left text-[12.5px]">
              <thead className="text-ink-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="py-2 pr-4 font-medium">Kind</th>
                  <th scope="col" className="py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {revenueMix.map((r) => (
                  <tr key={r.label}>
                    <td className="py-2 pr-4 text-ink-secondary">{r.label}</td>
                    <td className="tnum py-2 text-right text-ink">{money(r.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          <div className="pt-2">
            <BarList items={revenueMix} format={(n) => money(n, true)} color={VIZ[0]} />
          </div>
          <p className="mt-4 px-3 text-[11.5px] leading-relaxed text-ink-muted">
            Only the first line is income. Rent paid ahead becomes income as those months arrive. A
            deposit stays the tenant's unless something is properly taken from it.
          </p>
        </ChartFrame>

        <ChartFrame
          title="Revenue by district"
          empty={noCharges}
          subtitle={`Last ${words}, top eight`}
          table={
            <table className="w-full text-left text-[12.5px]">
              <thead className="text-ink-muted"><tr className="border-b border-line"><th className="py-2 pr-4 font-medium">District</th><th className="py-2 text-right font-medium">Collected</th></tr></thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {byDistrict.map((d) => <tr key={d.label}><td className="py-2 pr-4 text-ink-secondary">{d.label}</td><td className="tnum py-2 text-right text-ink">{money(d.value)}</td></tr>)}
              </tbody>
            </table>
          }
        >
          <div className="pt-2"><BarList items={byDistrict} format={(n) => money(n, true)} color={VIZ[0]} /></div>
        </ChartFrame>

        <ChartFrame
          title="By kind of letting"
          empty={noProperties}
          subtitle={`Revenue against costs, last ${words}`}
          legend={[{ label: 'Revenue', color: VIZ[0] }, { label: 'Costs', color: VIZ[4] }]}
          table={
            <table className="w-full text-left text-[12.5px]">
              <thead className="text-ink-muted"><tr className="border-b border-line"><th className="py-2 pr-4 font-medium">Model</th><th className="py-2 pr-4 text-right font-medium">Revenue</th><th className="py-2 text-right font-medium">Costs</th></tr></thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {byModel.map((m) => <tr key={m.label}><td className="py-2 pr-4 text-ink-secondary">{m.label}</td><td className="tnum py-2 pr-4 text-right text-ink">{money(m.revenue)}</td><td className="tnum py-2 text-right text-ink-secondary">{money(m.costs)}</td></tr>)}
              </tbody>
            </table>
          }
        >
          <ColumnChart
            data={byModel}
            xKey="label"
            series={[{ key: 'revenue', label: 'Revenue', color: VIZ[0] }, { key: 'costs', label: 'Costs', color: VIZ[4] }]}
            format={(n) => money(n, true)}
            height={218}
          />
        </ChartFrame>
      </div>

      <Card className="mt-4 overflow-hidden">
        <CardHeader
          title="Property performance"
          subtitle={`What each unit brought in and cost, last ${words}`}
          action={
            <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort property performance" className="w-auto min-w-[168px]">
              <option value="net">Sort: net</option>
              <option value="revenue">Sort: revenue</option>
              <option value="collection">Sort: collected</option>
              <option value="outstanding">Sort: owing</option>
            </Select>
          }
        />
        <div className="scroll-x mt-3">
          <table className="w-full min-w-[880px] text-left text-[13px]">
            <thead className="text-ink-muted">
              <tr className="border-y border-line bg-surface-inset/50">
                <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Property</th>
                <th scope="col" className="px-4 py-2.5 font-medium">District</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Revenue</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Costs</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Net</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Owing now</th>
                <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Collected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgb(var(--c-border))]">
              {ranked.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-[13px] text-ink-muted sm:px-6">
                    No properties to rank yet.
                  </td>
                </tr>
              )}
              {page.rows.map((r) => (
                <tr key={r.property.id} className="transition-colors hover:bg-surface-inset/60">
                  <td className="px-5 py-3 sm:px-6">
                    <Link to={`/properties/${r.property.id}`} className="font-medium text-ink hover:text-accent-text">{r.property.name}</Link>
                    <span className="block text-[11.5px] text-ink-muted">{r.property.code} · {r.property.mode === 'short_stay' ? 'Short stay' : r.property.mode === 'rental' ? 'Open rental' : 'Fixed lease'}</span>
                  </td>
                  <td className="px-4 py-3 text-ink-secondary">{r.property.address.district}</td>
                  <td className="tnum px-4 py-3 text-right text-ink">{money(r.revenue)}</td>
                  <td className="tnum px-4 py-3 text-right text-ink-secondary">{money(r.costs)}</td>
                  <td className={cx('tnum px-4 py-3 text-right font-semibold', r.net >= 0 ? 'text-ink' : 'text-status-critical-ink')}>{money(r.net)}</td>
                  <td className={cx('tnum px-4 py-3 text-right', r.outstanding > 0 ? 'text-status-critical-ink' : 'text-ink-muted')}>{money(r.outstanding)}</td>
                  <td className="px-5 py-3 sm:px-6">
                    {r.collection === null ? <span className="text-[12px] text-ink-muted">Nothing fell due</span> : (
                      <span className="flex items-center gap-2">
                        <Meter value={Math.max(0, Math.min(100, r.collection))} tone={r.collection > 95 ? 'good' : r.collection > 80 ? 'accent' : 'critical'} className="w-20" label={`Collected ${r.collection.toFixed(0)}%`} />
                        <span className="tnum text-[12px] text-ink-secondary">{r.collection.toFixed(0)}%</span>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {page.more}
        </div>
        <p className="border-t border-line px-5 py-3 text-[11.5px] text-ink-muted sm:px-6">
          Revenue is rent, stays and fees collected, less anything returned. Deposits are left out. Costs
          are finished repairs and recorded expenses.
        </p>
      </Card>

      <div className="mt-4 grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <OwnerStatement />
        <RentalTaxEstimate />
      </div>

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHeader title="Clients" subtitle="By how much each has paid, all time" />
          <div className="scroll-x mt-3">
            <table className="w-full min-w-[420px] text-left text-[13px]">
              <thead className="text-ink-muted">
                <tr className="border-y border-line bg-surface-inset/50">
                  <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Client</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">Collected</th>
                  <th scope="col" className="px-5 py-2.5 text-right font-medium sm:px-6">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {clientActivity.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-5 py-8 text-center text-[13px] text-ink-muted sm:px-6">
                      Nobody has been charged yet.
                    </td>
                  </tr>
                )}
                {clientActivity.map((r) => (
                  <tr key={r.client.id} className="transition-colors hover:bg-surface-inset/60">
                    <td className="px-5 py-3 sm:px-6">
                      <Link to={`/clients/${r.client.id}`} className="font-medium text-ink hover:text-accent-text">{r.client.name}</Link>
                    </td>
                    <td className="tnum px-4 py-3 text-right text-ink">{money(r.paid)}</td>
                    <td className={cx('tnum px-5 py-3 text-right sm:px-6', r.due > 0 ? 'text-status-critical-ink' : 'text-ink-muted')}>
                      {r.due < 0 ? `${money(-r.due)} to return` : r.due > 0 ? `${money(r.due)} owing` : 'Settled'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <CardHeader title="How late the overdue money is" subtitle="By days past the due date" />
          <ul className="mt-3 divide-y divide-[rgb(var(--c-border))]">
            {ageing.map((b) => (
              <li key={b.label} className="flex items-center justify-between gap-4 px-5 py-3.5 sm:px-6">
                <span className="text-[13px] text-ink-secondary">{b.label}</span>
                <span className="flex items-center gap-3">
                  <span className="tnum text-[11.5px] text-ink-muted">{b.count} charge{b.count === 1 ? '' : 's'}</span>
                  <span className="tnum min-w-[6rem] text-right text-[13.5px] font-semibold text-ink">{money(b.amount)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  )
}
