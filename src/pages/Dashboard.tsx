import { useMemo } from 'react'
import { motion } from 'framer-motion'
import { Link, useNavigate } from 'react-router-dom'
import {
  ArrowRight, Banknote, BedDouble, Building2, CalendarCheck, CalendarClock, CircleDollarSign,
  DoorOpen, Plus, TriangleAlert, Users, Wrench,
} from 'lucide-react'
import { PageHeader } from '../components/layout/PageHeader.js'
import { StatTile } from '../components/StatTile.js'
import { AreaTrendChart, ChartFrame, DonutChart, VIZ, VIZ_STATUS } from '../components/charts'
import { Button, ButtonLink, Card, CardHeader, Chip, EmptyState, Meter, cx, pressable, statusLabel } from '../components/ui'
import { currentMember, useLookups, useStore } from '../lib/store.js'
import { can } from '../lib/rbac.js'
import { TODAY, daysBetween, iso } from '../lib/dates.js'
import { money, pct, relativeDay, shortDate } from '../lib/format.js'
import { ageingBuckets, computeKpis, occupancyMix, receivable, revenueSeries, upcomingAvailability } from '../lib/derive.js'
import { listVariants } from '../lib/motion.js'
import { CHARGE_TYPE_LABEL } from '../lib/labels.js'

export default function Dashboard() {
  const { state } = useStore()
  const navigate = useNavigate()
  const { properties, invoices, clients, maintenance, bookings, role } = state
  const me = currentMember(state)
  const { propertyById, clientById } = useLookups()

  const kpis = useMemo(() => computeKpis(properties, invoices, clients, maintenance), [properties, invoices, clients, maintenance])
  const revenue = useMemo(() => revenueSeries(invoices), [invoices])
  const mix = useMemo(() => occupancyMix(properties), [properties])
  const ageing = useMemo(() => ageingBuckets(invoices), [invoices])
  const freeingUp = useMemo(() => upcomingAvailability(properties, 45).slice(0, 5), [properties])
  const today = iso(TODAY)

  const movements = useMemo(() => {
    return bookings
      .filter((b) => b.status !== 'cancelled')
      .flatMap((b) => {
        const rows: Array<{ id: string; kind: 'in' | 'out'; date: string; booking: typeof b }> = []
        const inGap = daysBetween(today, b.start)
        /* Somebody who has already arrived, or already left, is not due to. */
        if (!b.arrivedOn && b.status !== 'completed' && inGap >= 0 && inGap <= 7) rows.push({ id: `${b.id}-in`, kind: 'in', date: b.start, booking: b })
        if (b.end && !b.departedOn && b.status !== 'completed') {
          const outGap = daysBetween(today, b.end)
          if (outGap >= 0 && outGap <= 7) rows.push({ id: `${b.id}-out`, kind: 'out', date: b.end, booking: b })
        }
        return rows
      })
      .sort((a, b) => (a.date < b.date ? -1 : 1))
      .slice(0, 6)
  }, [bookings, today])

  const overdue = useMemo(
    () => invoices.filter((i) => receivable(i) && i.status === 'overdue')
      .sort((a, b) => (a.dueOn < b.dueOn ? -1 : 1)).slice(0, 5),
    [invoices],
  )

  const upcoming = useMemo(
    () =>
      invoices
        .filter((i) => receivable(i) && i.status !== 'paid' && i.amount > i.paidAmount && daysBetween(today, i.dueOn) >= 0 && daysBetween(today, i.dueOn) <= 14)
        .sort((a, b) => (a.dueOn < b.dueOn ? -1 : 1))
        .slice(0, 5),
    [invoices, today],
  )

  const maintenanceStages = useMemo(() => {
    const open = maintenance.filter((m) => m.status !== 'completed')
    return [
      { label: 'Reported', count: open.filter((m) => m.status === 'reported').length },
      { label: 'Scheduled', count: open.filter((m) => m.status === 'scheduled').length },
      { label: 'In progress', count: open.filter((m) => m.status === 'in_progress').length },
      { label: 'Awaiting parts', count: open.filter((m) => m.status === 'awaiting_parts').length },
    ]
  }, [maintenance])

  const greeting = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 18 ? 'Good afternoon' : 'Good evening'
  const showMoney = can(role, 'view:financials')

  const statusColors: Record<string, string> = {
    occupied: VIZ[0],
    reserved: VIZ[1],
    available: VIZ[2],
    maintenance: VIZ[4],
    inactive: VIZ[3],
  }

  /* Where the portfolio actually is, rather than where a sample one was.
     Two districts are named; beyond that the list stops being a summary. */
  const districts = [...new Set(state.properties.map((p) => p.address.district).filter(Boolean))]
  const where = districts.length === 0 ? ''
    : districts.length <= 2 ? ` in ${districts.join(' and ')}`
    : ` across ${districts.length} districts`

  const portfolioLine = kpis.totalProperties === 0
    ? 'No properties yet. Add the first one and the figures here start filling in.'
    : `${kpis.totalProperties} ${kpis.totalProperties === 1 ? 'property' : 'properties'}${where}. `
      + (!can(role, 'view:payments') ? '' : kpis.overdueCount > 0
        ? `${kpis.overdueCount} ${kpis.overdueCount === 1 ? 'payment is' : 'payments are'} overdue.`
        : 'Nothing is overdue.')

  return (
    <>
      <PageHeader
        eyebrow={new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
        title={`${greeting}, ${me.name.split(' ')[0]}`}
        description={portfolioLine}
        actions={
          <>
            {can(role, 'view:calendar') && <ButtonLink to="/availability" icon={<CalendarClock size={15} />}>Availability</ButtonLink>}
            {can(role, 'edit:properties') && (
              <Button variant="primary" icon={<Plus size={15} />} onClick={() => navigate('/properties?new=1')}>
                Add property
              </Button>
            )}
          </>
        }
      />

      {/* ---------------------------- Hero + KPI row --------------------------- */}
      <motion.div variants={listVariants} initial="initial" animate="animate" className="grid gap-4 lg:grid-cols-3">
        {showMoney && (
          <motion.div variants={listVariants} className="lg:col-span-1">
            <div className="on-dark card relative h-full overflow-hidden bg-obsidian-900 p-6 text-[rgb(var(--c-text-onrail))] dark:bg-surface-card dark:ring-1 dark:ring-inset dark:ring-accent/25">
              <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-accent/10 blur-3xl" aria-hidden />
              <div className="relative">
                <p className="text-[13px] font-medium text-accent-text">Income earned this month</p>
                <p
                  className="mt-4 text-[clamp(34px,3.4vw,44px)] font-semibold leading-none tracking-[-0.03em] text-white dark:text-ink"
                  title={money(kpis.recurringRevenue)}
                >
                  {money(kpis.recurringRevenue, true)}
                </p>
                <p className="mt-2.5 text-[13px] text-[rgb(var(--c-text-onrail-muted))] dark:text-ink-muted">
                  {kpis.recurringDelta === null ? (
                    // No last month to compare against, so no comparison is drawn.
                    'Rent and stays, day by day'
                  ) : (
                    <>
                      <span className={cx('font-medium', kpis.recurringDelta >= 0 ? 'text-status-good-ink' : 'text-status-critical-ink')}>
                        {kpis.recurringDelta >= 0 ? '+' : ''}{kpis.recurringDelta.toFixed(1)}%
                      </span>{' '}
                      vs last month
                    </>
                  )}
                </p>

                {/* Lump money is shown beside the headline, never inside it: a
                    single six-month advance would otherwise read as growth. */}
                <div className="mt-6 space-y-3.5 border-t border-white/10 pt-5 dark:border-line">
                  <Row
                    label="Cash collected"
                    value={money(kpis.monthlyRevenue, true)}
                    note={kpis.monthlyRevenueDelta === null
                      ? 'rent, stays and fees, without deposits'
                      : `${kpis.monthlyRevenueDelta >= 0 ? '+' : ''}${kpis.monthlyRevenueDelta.toFixed(1)}% on the same days last month`}
                  />
                  <Row
                    label="Paid ahead"
                    value={money(kpis.advanceCollected, true)}
                    note="part of that cash, for months still to come"
                  />
                  <Row
                    label="Deposits held"
                    value={money(kpis.depositsHeld, true)}
                    note="belongs to tenants, not income"
                  />
                  <div className="border-t border-white/10 pt-3.5 dark:border-line" />
                  <Row label="Collected of what fell due" value={pct(kpis.collectionRate, 1)} meter={kpis.collectionRate ?? undefined} />
                  <Row label="Overdue balance" value={money(kpis.overdueAmount, true)} tone={kpis.overdueAmount > 0 ? 'critical' : undefined} />
                </div>
              </div>
            </div>
          </motion.div>
        )}

        <motion.div
          variants={listVariants}
          className={cx('grid gap-4 sm:grid-cols-2', showMoney ? 'lg:col-span-2' : 'lg:col-span-3 xl:grid-cols-4')}
        >
          <StatTile
            label="Total properties" value={String(kpis.totalProperties)} rawValue={kpis.totalProperties}
            footnote={`${properties.filter((p) => p.mode !== 'short_stay').length} for rent · ${properties.filter((p) => p.mode === 'short_stay').length} short stay`}
            to="/properties" icon={<Building2 size={15} />} tone="accent"
          />
          <StatTile
            label="Occupied units" value={String(kpis.occupiedUnits)} rawValue={kpis.occupiedUnits}
            footnote={kpis.occupancyRate === null ? 'Nothing to let yet' : `${pct(kpis.occupancyRate)} let, counting reserved`}
            to="/properties?status=occupied" icon={<BedDouble size={15} />}
          />
          <StatTile
            label="Vacant units" value={String(kpis.vacantUnits)} rawValue={kpis.vacantUnits}
            footnote={kpis.vacancyRate === null ? 'Nothing to let yet' : `${pct(kpis.vacancyRate)} of what can be let`}
            to="/properties?status=available" icon={<DoorOpen size={15} />}
          />
          <StatTile
            label="Active clients" value={String(kpis.activeClients)} rawValue={kpis.activeClients}
            footnote={`${clients.length} on file`}
            to="/clients" icon={<Users size={15} />}
          />
          {showMoney && (
            <>
              <StatTile
                label="Overdue payments" value={money(kpis.overdueAmount, true)} rawValue={kpis.overdueAmount}
                format={(n) => money(n, true)}
                footnote={`${kpis.overdueCount} charge${kpis.overdueCount === 1 ? '' : 's'} past due`} to="/payments?status=overdue"
                icon={<TriangleAlert size={15} />} tone={kpis.overdueCount > 0 ? 'critical' : 'default'}
              />
              <StatTile
                label="Upcoming payments" value={money(kpis.upcomingAmount, true)} rawValue={kpis.upcomingAmount}
                format={(n) => money(n, true)}
                footnote={`${kpis.upcomingCount} due in the next 30 days`} to="/payments?status=upcoming"
                icon={<CircleDollarSign size={15} />}
              />
            </>
          )}
          <StatTile
            label="Open maintenance" value={String(kpis.openMaintenance)} rawValue={kpis.openMaintenance}
            footnote={`${kpis.urgentMaintenance} urgent or high priority`} to="/maintenance"
            icon={<Wrench size={15} />} tone={kpis.urgentMaintenance > 0 ? 'critical' : 'default'}
          />
          {!showMoney && (
            <StatTile
              label="Reserved units" value={String(kpis.reservedUnits)} rawValue={kpis.reservedUnits}
              footnote="Confirmed, awaiting move-in" to="/properties?status=reserved" icon={<CalendarCheck size={15} />}
            />
          )}
        </motion.div>
      </motion.div>

      {/* ------------------------------ Charts row ----------------------------- */}
      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        {showMoney && (
          <ChartFrame
            className="xl:col-span-2"
            title="Earned against paid ahead"
            subtitle="Income earned each month, and money received for months still to come"
            empty={state.invoices.length === 0 ? 'Charges appear here once an agreement has raised some.' : undefined}
            legend={[
              { label: 'Earned', color: VIZ[0] },
              { label: 'Paid ahead', color: VIZ[1] },
            ]}
            table={
              <table className="w-full text-left text-[12.5px]">
                <thead className="text-ink-muted">
                  <tr className="border-b border-line">
                    <th scope="col" className="py-2 pr-4 font-medium">Month</th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">Earned</th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">Paid ahead</th>
                    <th scope="col" className="py-2 text-right font-medium">Cash in</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[rgb(var(--c-border))]">
                  {revenue.map((r) => (
                    <tr key={r.key}>
                      <td className="py-2 pr-4 text-ink-secondary">{r.key}</td>
                      <td className="tnum py-2 pr-4 text-right text-ink">{money(r.recurring)}</td>
                      <td className="tnum py-2 pr-4 text-right text-ink-secondary">{money(r.advance)}</td>
                      <td className="tnum py-2 text-right text-ink-secondary">{money(r.collected)}</td>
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
                { key: 'recurring', label: 'Earned', color: VIZ[0] },
                { key: 'advance', label: 'Paid ahead', color: VIZ[1], dashed: true },
              ]}
              format={(n) => money(n, true)}
              height={244}
            />
          </ChartFrame>
        )}

        <ChartFrame
          title="Portfolio status"
          subtitle={kpis.occupancyRate === null ? 'What each property is doing today' : `${pct(kpis.occupancyRate)} let or reserved · ${pct(kpis.vacancyRate)} empty`}
          empty={state.properties.length === 0 ? 'Nothing to show until the portfolio has a property in it.' : undefined}
          className={showMoney ? '' : 'xl:col-span-3'}
          table={
            <table className="w-full text-left text-[12.5px]">
              <thead className="text-ink-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="py-2 pr-4 font-medium">Status</th>
                  <th scope="col" className="py-2 text-right font-medium">Properties</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {mix.map((m) => (
                  <tr key={m.status}>
                    <td className="py-2 pr-4 text-ink-secondary">{statusLabel(m.status)}</td>
                    <td className="tnum py-2 text-right text-ink">{m.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          <div className="px-3 py-2">
            <DonutChart
              segments={mix.filter((m) => m.count > 0).map((m) => ({
                label: statusLabel(m.status),
                value: m.count,
                color: statusColors[m.status],
              }))}
              centerValue={pct(kpis.occupancyRate)}
              centerLabel="Occupancy"
              size={168}
            />
          </div>
        </ChartFrame>
      </div>

      {/* ---------------------------- Attention row ---------------------------- */}
      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        {showMoney && (
          <Card className="flex flex-col">
            <CardHeader
              title="Needs chasing"
              subtitle={`${money(kpis.overdueAmount)} outstanding`}
              action={<Link to="/payments?status=overdue" className="text-[12.5px] font-medium text-accent-text link-underline">View all</Link>}
            />
            <div className="mt-3 flex-1">
              {overdue.length === 0 ? (
                <EmptyState icon={<Banknote size={20} />} title="Nothing overdue" body={invoices.length === 0 ? 'Charges that pass their due date unpaid appear here.' : 'Everything due so far has been paid.'} />
              ) : (
                <ul className="divide-y divide-[rgb(var(--c-border))]">
                  {overdue.map((inv) => {
                    const p = propertyById(inv.propertyId)
                    const c = clientById(inv.clientId)
                    const late = Math.abs(daysBetween(today, inv.dueOn))
                    return (
                      <li key={inv.id}>
                        <Link to={`/payments?invoice=${inv.id}`} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-surface-inset sm:px-6">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13.5px] font-medium text-ink">{c?.name}</span>
                            <span className="block truncate text-[12px] text-ink-muted">{p?.name} · {inv.number}</span>
                          </span>
                          <span className="shrink-0 text-right">
                            <span className="tnum block text-[13.5px] font-semibold text-ink">{money(inv.amount - inv.paidAmount)}</span>
                            <span className="block text-[11.5px] text-status-critical-ink">{late} day{late === 1 ? '' : 's'} late</span>
                          </span>
                        </Link>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
            {overdue.length > 0 && (
              <p className="border-t border-line px-5 py-3 text-[12px] text-ink-muted sm:px-6">
                Oldest is {ageing.filter((b) => b.count).slice(-1)[0]?.label} late
              </p>
            )}
          </Card>
        )}

        <Card className="flex flex-col">
          <CardHeader
            title="Arrivals & departures"
            subtitle="Next seven days"
            action={<Link to="/bookings" className="text-[12.5px] font-medium text-accent-text link-underline">All agreements</Link>}
          />
          <div className="mt-3 flex-1">
            {movements.length === 0 ? (
              <EmptyState icon={<CalendarCheck size={20} />} title="Nobody is due" body="No arrivals or departures in the next seven days." />
            ) : (
              <ul className="divide-y divide-[rgb(var(--c-border))]">
                {movements.map((m) => {
                  const p = propertyById(m.booking.propertyId)
                  const c = clientById(m.booking.clientId)
                  return (
                    <li key={m.id}>
                      <Link to={`/bookings?booking=${m.booking.id}`} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-surface-inset sm:px-6">
                      <span
                        className={cx(
                          'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                          m.kind === 'in' ? 'bg-status-good-soft text-status-good-ink' : 'bg-surface-inset text-ink-secondary',
                        )}
                        aria-hidden
                      >
                        {m.kind === 'in' ? <ArrowRight size={15} /> : <DoorOpen size={15} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium text-ink">{c?.name}</span>
                        <span className="block truncate text-[12px] text-ink-muted">{p?.name}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-[12.5px] font-medium text-ink">{m.kind === 'in' ? 'Arriving' : 'Leaving'}</span>
                        <span className="block text-[11.5px] text-ink-muted">{shortDate(m.date)} · {relativeDay(m.date)}</span>
                      </span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </Card>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader
              title="Open maintenance"
              subtitle={`${kpis.openMaintenance} job${kpis.openMaintenance === 1 ? '' : 's'}`}
              action={<Link to="/maintenance" className="text-[12.5px] font-medium text-accent-text link-underline">Open board</Link>}
            />
            <ul className="mt-4 space-y-3 px-5 pb-5 sm:px-6">
              {maintenanceStages.map((s) => (
                <li key={s.label}>
                  <div className="mb-1.5 flex items-baseline justify-between">
                    <span className="text-[12.5px] text-ink-secondary">{s.label}</span>
                    <span className="tnum text-[12.5px] font-semibold text-ink">{s.count}</span>
                  </div>
                  <Meter value={s.count} max={Math.max(1, kpis.openMaintenance)} tone="accent" label={`${s.label}: ${s.count} jobs`} />
                </li>
              ))}
            </ul>
          </Card>

          <Card className="flex-1">
            <CardHeader
              title="Becoming available"
              subtitle="Next 45 days"
              action={<Link to="/availability" className="text-[12.5px] font-medium text-accent-text link-underline">Calendar</Link>}
            />
            {freeingUp.length === 0 ? (
              <div className="px-5 pb-5 pt-3 text-[13px] text-ink-muted sm:px-6">
                {properties.length === 0 ? 'Units whose agreements are ending appear here.' : 'No unit becomes free in the next 45 days.'}
              </div>
            ) : (
              <ul className="mt-2 divide-y divide-[rgb(var(--c-border))]">
                {freeingUp.map(({ property, inDays }) => (
                  <li key={property.id}>
                    <Link to={`/properties/${property.id}`} className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-surface-inset sm:px-6">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-ink">{property.name}</span>
                        <span className="block truncate text-[11.5px] text-ink-muted">{property.address.district}</span>
                      </span>
                      <Chip className={inDays <= 14 ? 'bg-accent-soft text-accent-ink' : 'bg-surface-inset text-ink-secondary'}>
                        {inDays === 0 ? 'Now' : `${inDays} day${inDays === 1 ? '' : 's'}`}
                      </Chip>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {showMoney && upcoming.length > 0 && (
        <Card className="mt-4">
          <CardHeader
            title="Due in the next fortnight"
            subtitle="The next few charges falling due"
            action={<Link to="/payments" className="text-[12.5px] font-medium text-accent-text link-underline">All payments</Link>}
          />
          <div className="scroll-x mt-3">
            <table className="w-full min-w-[640px] text-left text-[13px]">
              <thead className="text-ink-muted">
                <tr className="border-y border-line bg-surface-inset/50">
                  <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Client</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Property</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Type</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">Amount</th>
                  <th scope="col" className="px-5 py-2.5 text-right font-medium sm:px-6">Due</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {upcoming.map((inv) => {
                  const p = propertyById(inv.propertyId)
                  const c = clientById(inv.clientId)
                  return (
                    <tr key={inv.id} {...pressable(() => navigate(`/payments?invoice=${inv.id}`), `Open ${inv.number}`)} className="cursor-pointer transition-colors hover:bg-surface-inset/60">
                      <td className="px-5 py-3 font-medium text-ink sm:px-6">{c?.name}</td>
                      <td className="px-4 py-3 text-ink-secondary">{p?.name}</td>
                      <td className="px-4 py-3 text-ink-secondary">{CHARGE_TYPE_LABEL[inv.type]}</td>
                      <td className="tnum px-4 py-3 text-right font-semibold text-ink">{money(inv.amount - inv.paidAmount)}</td>
                      <td className="px-5 py-3 text-right text-ink-secondary sm:px-6">
                        {shortDate(inv.dueOn)} <span className="text-ink-muted">· {relativeDay(inv.dueOn)}</span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  )
}

function Row({
  label, value, meter, tone, note,
}: { label: string; value: string; meter?: number; tone?: 'critical'; note?: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[12.5px] text-[rgb(var(--c-text-onrail-muted))] dark:text-ink-muted">{label}</span>
        <span className={cx('tnum text-[13.5px] font-semibold', tone === 'critical' ? 'text-status-critical-ink' : 'text-white dark:text-ink')}>{value}</span>
      </div>
      {note && (
        <p className="mt-0.5 text-[11px] leading-snug text-[rgb(var(--c-text-onrail-muted))] opacity-80 dark:text-ink-muted">{note}</p>
      )}
      {meter !== undefined && (
        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/10 dark:bg-surface-inset">
          <motion.div
            className="h-full rounded-full bg-accent"
            initial={{ width: 0 }}
            animate={{ width: `${Math.min(100, meter)}%` }}
            transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
          />
        </div>
      )}
    </div>
  )
}
