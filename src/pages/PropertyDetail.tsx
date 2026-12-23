import { useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  Bath, BedDouble, CalendarRange, Check, Maximize2, MapPin, Pencil, Plus,
  Receipt, Trash2, User, Users, Wrench,
} from 'lucide-react'
import { PageHeader } from '../components/layout/PageHeader.js'
import { PortfolioMap } from '../components/PropertyMap.js'
import { mapsConfigured } from '../lib/maps.js'
import { pinOf } from '../lib/geo.js'
import { PropertyImage } from '../components/PropertyImage.js'
import { ChartFrame, ColumnChart, VIZ } from '../components/charts'
import {
  Avatar, Button, ButtonLink, Card, CardHeader, Chip, EmptyState, InvoiceChip, MaintenanceChip, Meter,
  PriorityChip, Select, StatusChip, Tabs, cx, pressable, usePages,
} from '../components/ui'
import { Documents } from '../components/Documents.js'
import { ExpensesView } from '../components/MoneyLists.js'
import { ExpenseModal } from '../components/forms/MoneyForms.js'
import { api } from '../lib/api.js'
import { cashBetween, chargeSign, entriesOf, receivable } from '../lib/derive.js'
import { useStore } from '../lib/store.js'
import { PropertyFormModal } from '../components/forms/PropertyFormModal.js'
import { ConfirmDelete } from '../components/forms/ConfirmDelete.js'
import { can } from '../lib/rbac.js'
import { TODAY, addDays, daysBetween, iso } from '../lib/dates.js'
import { mediumDate, money, relativeDay, shortDate } from '../lib/format.js'
import { itemVariants, listVariants } from '../lib/motion.js'
import { BOOKING_STATUS_LABEL, TENANCY_MODE_LABEL } from '../lib/labels.js'

type Tab = 'overview' | 'occupancy' | 'financials' | 'maintenance' | 'documents' | 'activity'

export default function PropertyDetail() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const { state, save } = useStore()
  const [tab, setTab] = useState<Tab>('overview')
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [spending, setSpending] = useState(false)

  const property = state.properties.find((p) => p.id === id)
  const invoices = useMemo(() => state.invoices.filter((i) => i.propertyId === id)
    .sort((a, b) => (a.dueOn < b.dueOn ? 1 : -1)), [state.invoices, id])
  const expenses = useMemo(() => state.expenses.filter((x) => x.propertyId === id), [state.expenses, id])
  const page = usePages(invoices, 12)
  const jobs = useMemo(() => state.maintenance.filter((m) => m.propertyId === id), [state.maintenance, id])
  const bookings = useMemo(
    () => state.bookings.filter((b) => b.propertyId === id).sort((a, b) => (a.start < b.start ? 1 : -1)),
    [state.bookings, id],
  )

  const monthly = useMemo(() => {
    const out: Array<{ label: string; income: number; costs: number }> = []
    for (let m = 5; m >= 0; m--) {
      const from = iso(new Date(TODAY.getFullYear(), TODAY.getMonth() - m, 1))
      const to = iso(new Date(TODAY.getFullYear(), TODAY.getMonth() - m + 1, 1))
      const within = (d: string | null) => !!d && d >= from && d < to
      out.push({
        label: new Date(`${from}T00:00:00`).toLocaleDateString('en-GB', { month: 'short' }),
        income: cashBetween(invoices, from, to),
        costs: jobs.filter((j) => within(j.completedOn)).reduce((a, j) => a + (j.actualCost ?? 0), 0)
          + expenses.filter((x) => within(x.spentOn)).reduce((a, x) => a + x.amount, 0),
      })
    }
    return out
  }, [invoices, jobs, expenses])

  if (!property) {
    return (
      <Card>
        <EmptyState icon={<MapPin size={22} />} title="Property not found" body="That property is no longer in the portfolio." action={<ButtonLink to="/properties">Back to properties</ButtonLink>} />
      </Card>
    )
  }

  const manager = state.team.find((t) => t.id === property.managerId)
  const landlord = property.landlordId ? state.clients.find((c) => c.id === property.landlordId) : undefined
  const current = bookings.find((b) => b.arrivedOn && !b.departedOn)
    ?? bookings.find((b) => b.status === 'in_progress')
  const currentClient = current ? state.clients.find((c) => c.id === current.clientId) : undefined
  const rentCovered = current?.paidThrough ? daysBetween(iso(TODAY), current.paidThrough) : 0
  const tomorrow = iso(addDays(TODAY, 1))
  const revenue = cashBetween(invoices, '0000', tomorrow)
  const outstanding = invoices.filter((i) => receivable(i) && i.dueOn < tomorrow).reduce((a, i) => a + (i.amount - i.paidAmount), 0)
  const spend = jobs.reduce((a, m) => a + (m.actualCost ?? 0), 0) + expenses.reduce((a, x) => a + x.amount, 0)
  /* Nights somebody was there: from arriving, or the agreed start on
     older records, to leaving or today. */
  const nights = bookings.filter((b) => b.status !== 'cancelled' && b.start <= iso(TODAY)).reduce((a, b) => {
    const until = b.departedOn ?? (b.status === 'completed' && b.end ? b.end : iso(TODAY))
    return a + Math.max(0, daysBetween(b.arrivedOn ?? b.start, until < iso(TODAY) ? until : iso(TODAY)))
  }, 0)
  const openJobs = jobs.filter((m) => m.status !== 'completed')

  const settable = property.status === 'maintenance' || property.status === 'inactive' ? property.status : 'available'
  const changeStatus = (next: string) => save(() => api.setPropertyStatus(property.id, next as typeof property.status), {
    title: next === 'available' ? `${property.name} is open to let` : next === 'maintenance' ? `${property.name} is under maintenance` : `${property.name} is not being let`,
  })

  const tabs: Array<{ value: Tab; label: string; count?: number }> = [
    { value: 'overview', label: 'Overview' },
    { value: 'occupancy', label: 'Occupancy', count: bookings.length },
    ...(can(state.role, 'view:financials') ? [{ value: 'financials' as Tab, label: 'Financials', count: invoices.length }] : []),
    { value: 'maintenance', label: 'Maintenance', count: openJobs.length },
    { value: 'documents', label: 'Documents', count: property.documents.length },
    { value: 'activity', label: 'Activity' },
  ]

  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: 'Properties', to: '/properties' }, { label: property.name }]}
        title={property.name}
        description={`${[property.address.line1, property.address.district, property.address.city].filter(Boolean).filter((x, i, all) => all.indexOf(x) === i).join(', ')} · ${property.code}`}
        actions={
          <>
            {can(state.role, 'edit:properties') && (
              <Select
                value={settable}
                onChange={(e) => { void changeStatus(e.target.value) }}
                aria-label="Whether this property can be let"
                className="w-auto min-w-[176px]"
              >
                <option value="available">Open to let</option>
                <option value="maintenance">Under maintenance</option>
                <option value="inactive">Not being let</option>
              </Select>
            )}
            {can(state.role, 'view:calendar') && <ButtonLink to="/availability" icon={<CalendarRange size={15} />}>Calendar</ButtonLink>}
            {can(state.role, 'edit:properties') && (
              <>
                <Button variant="secondary" icon={<Trash2 size={15} />} onClick={() => setRemoving(true)}>Delete</Button>
                <Button variant="primary" icon={<Pencil size={15} />} onClick={() => setEditing(true)}>
                  Edit
                </Button>
              </>
            )}
          </>
        }
      />

      {/* --------------------------------- Hero -------------------------------- */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="overflow-hidden lg:col-span-2">
          <div className="relative h-56 sm:h-72">
            <PropertyImage seed={property.photoSeed} type={property.type} className="h-full" rounded="" />
            <div className="absolute left-4 top-4 flex flex-wrap gap-2">
              <StatusChip status={property.status} onImage />
              <Chip className="bg-obsidian-950/75 text-white ring-1 ring-white/15 backdrop-blur-sm">
                {property.mode === 'short_stay' ? 'Short stay' : property.mode === 'rental' ? 'Open-ended rental' : 'Fixed-term lease'}
              </Chip>
            </div>
            <div className="absolute bottom-4 left-4 right-4 flex items-end justify-between gap-3">
              <div className="text-white">
                <p className="tnum text-2xl font-semibold leading-none">
                  {money(property.price)}
                  <span className="ml-1.5 text-[13px] font-normal opacity-80">{property.mode === 'short_stay' ? '/ night' : '/ month'}</span>
                </p>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 divide-x divide-[rgb(var(--c-border))] border-t border-line sm:grid-cols-4">
            <Fact icon={<BedDouble size={15} />} label="Bedrooms" value={property.bedrooms || '—'} />
            <Fact icon={<Bath size={15} />} label="Bathrooms" value={property.bathrooms || '—'} />
            <Fact icon={<Maximize2 size={15} />} label="Floor area" value={property.sizeSqm ? `${property.sizeSqm} m²` : '—'} />
            <Fact icon={<Users size={15} />} label="Owned by" value={landlord ? <Link to={`/clients/${landlord.id}`} className="hover:text-accent-text">{landlord.name}</Link> : 'Us'} />
          </div>
        </Card>

        <div className="flex flex-col gap-4">
          <Card className="card-pad">
            <p className="text-[12.5px] font-medium text-ink-secondary">Assigned manager</p>
            <div className="mt-3 flex items-center gap-3">
              <Avatar name={manager?.name ?? '—'} size={42} tone="obsidian" />
              <div className="min-w-0">
                <p className="truncate text-[14px] font-medium text-ink">{manager?.name ?? 'Nobody assigned'}</p>
                <p className="truncate text-[12px] text-ink-muted">{manager?.title}</p>
              </div>
            </div>
            <dl className="mt-4 space-y-2 border-t border-line pt-4 text-[12.5px]">
              <div className="flex justify-between gap-3"><dt className="text-ink-muted">Email</dt><dd className="truncate text-ink-secondary">{manager?.email || '—'}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-ink-muted">Direct line</dt><dd className="text-ink-secondary">{manager?.phone || '—'}</dd></div>
            </dl>
          </Card>

          <Card className="card-pad flex-1">
            <p className="text-[12.5px] font-medium text-ink-secondary">Current position</p>
            {current && currentClient ? (
              <div className="mt-3">
                <Link to={`/clients/${currentClient.id}`} className="group flex items-center gap-3">
                  <Avatar name={currentClient.name} size={38} tone="accent" />
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-medium text-ink group-hover:text-accent-text">{currentClient.name}</p>
                    <p className="truncate text-[12px] text-ink-muted">{current.reference} · {current.mode === 'short_stay' ? 'Short stay' : current.mode === 'rental' ? 'Open-ended rental' : 'Fixed-term lease'}</p>
                  </div>
                </Link>
                <div className="mt-4 space-y-3 border-t border-line pt-4">
                  {current.mode === 'rental' ? (
                    <>
                      <div className="flex justify-between text-[12.5px]">
                        <span className="text-ink-muted">Started</span>
                        <span className="text-ink-secondary">{mediumDate(current.start)} · open-ended</span>
                      </div>
                      <div className="flex justify-between text-[12.5px]">
                        <span className="text-ink-muted">Paid up front</span>
                        <span className="text-ink-secondary">{current.advanceMonths} month{current.advanceMonths === 1 ? '' : 's'}, then monthly</span>
                      </div>
                      <div className="flex justify-between text-[12.5px]">
                        <span className="text-ink-muted">Notice required</span>
                        <span className="text-ink-secondary">{current.noticeDays} days</span>
                      </div>
                      {can(state.role, 'view:payments') && <div>
                        <div className="mb-1.5 flex justify-between text-[12.5px]">
                          <span className="text-ink-muted">Rent paid to</span>
                          <span className={cx(rentCovered < 0 ? 'text-status-critical-ink' : 'text-ink-secondary')}>
                            {current.paidThrough ? mediumDate(current.paidThrough) : '—'}
                          </span>
                        </div>
                        <Meter
                          value={Math.max(0, Math.min(rentCovered, 90))}
                          max={90}
                          tone={rentCovered < 0 ? 'critical' : rentCovered < 14 ? 'accent' : 'good'}
                          label="Days of rent remaining before the tenancy lapses"
                        />
                        <p className="mt-1.5 text-[11.5px] text-ink-muted">
                          {!current.paidThrough ? 'The opening advance has not been paid'
                            : rentCovered < 0
                              ? `${Math.abs(rentCovered)} day${rentCovered === -1 ? '' : 's'} behind`
                              : `${rentCovered} day${rentCovered === 1 ? '' : 's'} of rent left`}
                        </p>
                      </div>}
                    </>
                  ) : (
                    <>
                      <div className="flex justify-between text-[12.5px]">
                        <span className="text-ink-muted">Term</span>
                        <span className="text-ink-secondary">
                          {mediumDate(current.start)} – {current.end ? mediumDate(current.end) : 'open-ended'}
                        </span>
                      </div>
                      <div>
                        <div className="mb-1.5 flex justify-between text-[12.5px]">
                          <span className="text-ink-muted">Term elapsed</span>
                          <span className="text-ink-secondary">
                            {current.end ? `${Math.max(0, daysBetween(iso(TODAY), current.end))} days remaining` : 'no fixed end'}
                          </span>
                        </div>
                        <Meter
                          value={Math.max(0, daysBetween(current.start, iso(TODAY)))}
                          max={Math.max(1, current.end ? daysBetween(current.start, current.end) : 365)}
                          tone="accent"
                          label="Proportion of the term elapsed"
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="mt-3 space-y-3">
                <p className="text-[13px] leading-relaxed text-ink-secondary">
                  {property.status === 'available'
                    ? property.availableFrom && property.availableFrom <= iso(TODAY) ? `Empty and open to let since ${mediumDate(property.availableFrom)}.` : 'Empty and open to let.'
                    : property.status === 'reserved'
                      ? 'Reserved. The next tenant has an agreement and has not moved in yet.'
                      : property.status === 'maintenance'
                        ? 'Off the market while work is done.'
                        : 'Not being let, so it is left out of availability.'}
                </p>
                {property.availableFrom && daysBetween(iso(TODAY), property.availableFrom) > 0 && (
                  <Chip className="bg-accent-soft text-accent-ink">Available from {shortDate(property.availableFrom)}</Chip>
                )}
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* --------------------------------- Tabs -------------------------------- */}
      <div className="mt-6">
        <Tabs<Tab> ariaLabel="Property sections" value={tab} onChange={setTab} tabs={tabs} />
      </div>

      <motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }} className="mt-5">
        {tab === 'overview' && (
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="card-pad lg:col-span-2">
              <h3 className="text-[15px] font-semibold text-ink">Amenities</h3>
              {property.amenities.length === 0 && <p className="mt-2 text-[13px] text-ink-muted">None listed. Add them with Edit.</p>}
              <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {property.amenities.map((a) => (
                  <li key={a} className="flex items-center gap-2 text-[13px] text-ink-secondary">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-ink"><Check size={12} strokeWidth={3} /></span>
                    {a}
                  </li>
                ))}
              </ul>

              <h3 className="mt-7 text-[15px] font-semibold text-ink">Manager notes</h3>
              <p className="mt-2 rounded-xl border border-line bg-surface-inset/60 p-4 text-[13.5px] leading-relaxed text-ink-secondary">
                {property.notes || 'Nothing written yet.'}
              </p>
            </Card>

            <Card className="card-pad">
              <h3 className="text-[15px] font-semibold text-ink">Key facts</h3>
              <dl className="mt-4 divide-y divide-[rgb(var(--c-border))] text-[13px]">
                {[
                  ['Reference', property.code],
                  ['Type', { apartment: 'Apartment', house: 'House', villa: 'Villa', serviced: 'Serviced apartment', short_stay: 'Short-stay listing', commercial: 'Commercial' }[property.type]],
                  ['Letting model', property.mode === 'short_stay' ? 'Short stay' : property.mode === 'rental' ? 'Open-ended rental' : 'Fixed-term lease'],
                  ['District', property.address.district],
                  ['On file since', mediumDate(property.acquiredOn)],
                  ...(landlord ? [['Management fee', `${property.managementFeePct}% of rent collected`]] : []),
                  ['Documents', `${property.documents.length} on file`],
                  ['Open jobs', String(openJobs.length)],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="text-ink-muted">{k}</dt>
                    <dd className="text-right text-ink-secondary">{v}</dd>
                  </div>
                ))}
              </dl>
            </Card>

            {/* Where it actually is. Only when somebody has pinned it — an
                empty map centred on Kampala says nothing true. */}
            {mapsConfigured() && pinOf(property.address) && (
              <Card className="overflow-hidden lg:col-span-3">
                <CardHeader
                  title="Location"
                  subtitle={`${property.address.line1}, ${property.address.district}, ${property.address.city}`}
                />
                <PortfolioMap
                  properties={[property]}
                  className="mt-4 h-64 rounded-none border-0 border-t"
                />
              </Card>
            )}
          </div>
        )}

        {tab === 'occupancy' && (
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title="Occupancy history" subtitle="Every agreement on this property" />
              {bookings.length + property.occupancyHistory.length === 0 && <EmptyState icon={<User size={20} />} title="Nobody has lived here yet" body="Agreements opened on this property appear here." />}
              <ol className="mt-4 px-5 pb-5 sm:px-6">
                {[...bookings.map((b) => ({
                  key: b.id,
                  who: state.clients.find((c) => c.id === b.clientId)?.name ?? 'Client',
                  from: b.start, to: b.end, mode: b.mode, status: b.status, ref: b.reference,
                })), ...property.occupancyHistory.map((h) => ({
                  key: h.id, who: h.clientName, from: h.from, to: h.to ?? '', mode: h.mode, status: 'completed' as const, ref: 'Archived',
                }))].map((row, i, arr) => (
                  <li key={row.key} className="relative flex gap-4 pb-5 last:pb-0">
                    <span className="relative flex flex-col items-center">
                      <span className={cx('mt-1 h-2.5 w-2.5 shrink-0 rounded-full ring-4 ring-[rgb(var(--c-surface-card))]', row.status === 'in_progress' ? 'bg-accent' : row.status === 'upcoming' ? 'bg-status-info' : 'bg-line-strong')} />
                      {i < arr.length - 1 && <span className="mt-1 w-px flex-1 bg-line" />}
                    </span>
                    <div className="min-w-0 flex-1 pb-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <p className="text-[13.5px] font-medium text-ink">{row.who}</p>
                        <p className="text-[12px] text-ink-muted">{shortDate(row.from)} – {row.to ? shortDate(row.to) : 'ongoing'}</p>
                      </div>
                      <p className="mt-0.5 text-[12px] text-ink-muted">
                        {row.ref} · {TENANCY_MODE_LABEL[row.mode]} · {BOOKING_STATUS_LABEL[row.status]}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            </Card>

            <Card className="card-pad">
              <h3 className="text-[15px] font-semibold text-ink">Utilisation</h3>
              <p className="mt-1 text-[12.5px] text-ink-muted">Nights occupied up to today, across every agreement</p>
              <p className="tnum mt-5 text-[32px] font-semibold leading-none text-ink">
                {nights.toLocaleString('en-GB')}
              </p>
              <p className="mt-1.5 text-[12.5px] text-ink-muted">nights across {bookings.length} agreement{bookings.length === 1 ? '' : 's'}</p>
              <div className="mt-6 space-y-3 border-t border-line pt-5 text-[13px]">
                <div className="flex justify-between"><span className="text-ink-muted">Completed</span><span className="tnum text-ink-secondary">{bookings.filter((b) => b.status === 'completed').length}</span></div>
                <div className="flex justify-between"><span className="text-ink-muted">Living there now</span><span className="tnum text-ink-secondary">{bookings.filter((b) => b.arrivedOn && !b.departedOn).length}</span></div>
                <div className="flex justify-between"><span className="text-ink-muted">Still to arrive</span><span className="tnum text-ink-secondary">{bookings.filter((b) => !b.arrivedOn && b.status !== 'cancelled' && b.status !== 'completed').length}</span></div>
              </div>
            </Card>
          </div>
        )}

        {tab === 'financials' && (
          <div className="grid gap-4">
            <motion.div variants={listVariants} initial="initial" animate="animate" className="grid gap-4 sm:grid-cols-3">
              <motion.div variants={itemVariants}><MiniStat label="Income received" value={money(revenue)} tone="good" /></motion.div>
              <motion.div variants={itemVariants}><MiniStat label="Owing now" value={money(outstanding)} tone={outstanding > 0 ? 'critical' : 'default'} /></motion.div>
              <motion.div variants={itemVariants}><MiniStat label="Repairs and expenses" value={money(spend)} /></motion.div>
            </motion.div>

            <ChartFrame
              title="Income against costs"
              subtitle="Money in and money spent, last six months"
              legend={[{ label: 'Income', color: VIZ[0] }, { label: 'Costs', color: VIZ[4] }]}
              table={
                <table className="w-full text-left text-[12.5px]">
                  <thead className="text-ink-muted"><tr className="border-b border-line"><th className="py-2 pr-4 font-medium">Month</th><th className="py-2 pr-4 text-right font-medium">Income</th><th className="py-2 text-right font-medium">Costs</th></tr></thead>
                  <tbody className="divide-y divide-[rgb(var(--c-border))]">
                    {monthly.map((m) => (
                      <tr key={m.label}><td className="py-2 pr-4 text-ink-secondary">{m.label}</td><td className="tnum py-2 pr-4 text-right text-ink">{money(m.income)}</td><td className="tnum py-2 text-right text-ink-secondary">{money(m.costs)}</td></tr>
                    ))}
                  </tbody>
                </table>
              }
            >
              <ColumnChart
                data={monthly}
                xKey="label"
                series={[{ key: 'income', label: 'Income', color: VIZ[0] }, { key: 'costs', label: 'Costs', color: VIZ[4] }]}
                format={(n) => money(n, true)}
                height={210}
              />
            </ChartFrame>

            <Card className="overflow-hidden">
              <CardHeader title="Charges" subtitle={`${invoices.length} on this property`} />
              {invoices.length === 0 && <EmptyState icon={<Receipt size={20} />} title="No charges yet" body="Rent and deposits appear here once an agreement is opened." />}
              <div className="scroll-x mt-3">
                <table className="w-full min-w-[640px] text-left text-[13px]">
                  <thead className="text-ink-muted">
                    <tr className="border-y border-line bg-surface-inset/50">
                      <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Invoice</th>
                      <th scope="col" className="px-4 py-2.5 font-medium">Memo</th>
                      <th scope="col" className="px-4 py-2.5 font-medium">Due</th>
                      <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                      <th scope="col" className="px-5 py-2.5 text-right font-medium sm:px-6">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[rgb(var(--c-border))]">
                    {page.rows.map((i) => (
                      <tr key={i.id} {...pressable(() => navigate(`/payments?invoice=${i.id}`), `Open ${i.number}`)} className="cursor-pointer transition-colors hover:bg-surface-inset/60">
                        <td className="px-5 py-3 font-medium text-ink sm:px-6">{i.number}</td>
                        <td className="px-4 py-3 text-ink-secondary">{i.memo}</td>
                        <td className="px-4 py-3 text-ink-secondary">{shortDate(i.dueOn)}</td>
                        <td className="px-4 py-3"><InvoiceChip status={i.status} /></td>
                        <td className="tnum px-5 py-3 text-right font-semibold text-ink sm:px-6">{chargeSign(i.type) < 0 ? '− ' : ''}{money(i.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {page.more}
              </div>
            </Card>

            <div className="flex items-center justify-between gap-3 pt-2">
              <h3 className="text-[15px] font-semibold text-ink">Expenses</h3>
              {can(state.role, 'edit:payments') && <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setSpending(true)}>Record an expense</Button>}
            </div>
            <ExpensesView propertyId={property.id} />
          </div>
        )}

        {tab === 'maintenance' && (
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title="Maintenance jobs" subtitle={`${openJobs.length} open · ${jobs.length} total`} />
              {jobs.length === 0 ? (
                <EmptyState icon={<Wrench size={20} />} title="No maintenance recorded" body="Nothing has been reported against this property. Jobs raised against it appear here." />
              ) : (
                <ul className="mt-3 divide-y divide-[rgb(var(--c-border))]">
                  {jobs.map((m) => (
                    <li key={m.id} {...pressable(() => navigate(`/maintenance?job=${m.id}`), `Open ${m.title}`)} className="cursor-pointer px-5 py-4 transition-colors hover:bg-surface-inset/60 sm:px-6">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[13.5px] font-medium text-ink">{m.title}</p>
                          <p className="mt-0.5 text-[12px] text-ink-muted">{[m.reference, m.vendor, `due ${shortDate(m.dueOn)}`].filter(Boolean).join(' · ')}</p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <PriorityChip priority={m.priority} />
                          <MaintenanceChip status={m.status} />
                        </div>
                      </div>
                      <p className="mt-2 text-[12.5px] leading-relaxed text-ink-secondary">{m.description}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card className="card-pad">
              <h3 className="text-[15px] font-semibold text-ink">Maintenance notes</h3>
              {property.maintenanceNotes.length === 0 && <p className="mt-2 text-[13px] text-ink-muted">None on file.</p>}
              <ul className="mt-4 space-y-3">
                {property.maintenanceNotes.map((n, i) => (
                  <li key={i} className="rounded-xl border border-line bg-surface-inset/60 p-3.5 text-[12.5px] leading-relaxed text-ink-secondary">
                    {n}
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        )}

        {tab === 'documents' && (
          <Documents owner="properties" id={property.id} documents={property.documents} canEdit={can(state.role, 'edit:properties')} />
        )}

        {tab === 'activity' && (
          <Card>
            <CardHeader title="Activity" subtitle="The latest on this property, newest first" />
            <ol className="mt-4 px-5 pb-6 sm:px-6">
              {[
                ...jobs.flatMap((j) => j.timeline.map((t) => ({ at: t.at, label: `${t.label}: ${j.title}`, by: t.by, icon: <Wrench size={13} /> }))),
                ...invoices.flatMap((i) => entriesOf(i).filter((x) => x.method !== 'credit').map((x) => ({
                  at: x.paidOn, by: x.recordedBy, icon: <Receipt size={13} />,
                  label: `${money(x.amount)} ${x.kind === 'refund' || i.type === 'credit_note' ? 'returned' : 'received'} on ${i.number}`,
                }))),
                ...bookings.map((b) => ({ at: b.createdAt.slice(0, 10), label: `Agreement ${b.reference} opened`, by: '', icon: <User size={13} /> })),
              ]
                .sort((a, b) => (a.at < b.at ? 1 : -1))
                .slice(0, 14)
                .map((e, i, arr) => (
                  <li key={`${e.at}-${i}`} className="relative flex gap-4 pb-5 last:pb-0">
                    <span className="relative flex flex-col items-center">
                      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-inset text-ink-muted ring-4 ring-[rgb(var(--c-surface-card))]">{e.icon}</span>
                      {i < arr.length - 1 && <span className="mt-1 w-px flex-1 bg-line" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] text-ink">{e.label}</p>
                      <p className="mt-0.5 text-[11.5px] text-ink-muted">{[mediumDate(e.at.slice(0, 10)), e.by].filter(Boolean).join(' · ')}</p>
                    </div>
                  </li>
                ))}
            </ol>
          </Card>
        )}
      </motion.div>

      <ExpenseModal open={spending} propertyId={property.id} onClose={() => setSpending(false)} />
      <PropertyFormModal open={editing} onClose={() => setEditing(false)} property={property} />

      <ConfirmDelete
        open={removing}
        onClose={() => setRemoving(false)}
        title="Delete this property"
        subject={bookings.length || invoices.length
          ? `${property.name} has agreements and charges, which are the record of what was owed and paid, so it is kept. `
            + 'Mark it as not being let to take it out of availability.'
          : `${property.name} will be removed from the portfolio.`}
        blockers={[
          bookings.length && `${bookings.length} agreements against this unit`,
          invoices.length && `${invoices.length} charges, paid and outstanding`,
          expenses.length && `${expenses.length} recorded expense${expenses.length === 1 ? '' : 's'}`,
        ].filter(Boolean) as string[]}
        consequences={[
          jobs.length && `${jobs.length} maintenance job${jobs.length === 1 ? '' : 's'}`,
        ].filter(Boolean) as string[]}
        alternative={property.status === 'inactive' ? undefined : {
          label: 'Stop letting it',
          onSelect: () => { void changeStatus('inactive') },
        }}
        confirmLabel="Delete property"
        onConfirm={async () => {
          const ok = await save(() => api.deleteProperty(property.id), { title: `${property.name} deleted` })
          if (ok) navigate('/properties')
          return ok
        }}
      />
    </>
  )
}

function Fact({ icon, label, value }: { icon: React.ReactNode; label: string; value: React.ReactNode }) {
  return (
    <div className="px-4 py-4 text-center sm:px-5">
      <span className="inline-flex text-ink-muted">{icon}</span>
      <p className="tnum mt-1.5 text-[16px] font-semibold text-ink">{value}</p>
      <p className="mt-0.5 text-[11.5px] text-ink-muted">{label}</p>
    </div>
  )
}

function MiniStat({ label, value, tone = 'default' }: { label: string; value: string; tone?: 'default' | 'good' | 'critical' }) {
  const colors = { default: 'text-ink', good: 'text-status-good-ink', critical: 'text-status-critical-ink' }
  return (
    <div className="card card-pad">
      <p className="text-[12.5px] font-medium text-ink-secondary">{label}</p>
      <p className={cx('tnum mt-2 text-[24px] font-semibold leading-none', colors[tone])}>{value}</p>
    </div>
  )
}
