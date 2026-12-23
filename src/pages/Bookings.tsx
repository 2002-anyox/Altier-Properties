import { useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Ban, CalendarPlus, LogIn, LogOut, Pencil, Printer, Search, Trash2,
} from 'lucide-react'
import { PageHeader } from '../components/layout/PageHeader.js'
import {
  Avatar, Button, Card, Checkbox, Chip, Drawer, EmptyState, Field, Input, Modal, SearchInput,
  SegmentedControl, Select, cx, pressable, usePages,
} from '../components/ui'
import {
  CancelBookingModal, ChargeModal, DeductModal, NoticeModal, PaymentModal,
} from '../components/forms/MoneyForms.js'
import { useSave } from '../components/forms/useSave.js'
import { api } from '../lib/api.js'
import { useLookups, useStore } from '../lib/store.js'
import { BookingFormModal } from '../components/forms/BookingFormModal.js'
import { ConfirmDelete } from '../components/forms/ConfirmDelete.js'
import { printAgreement } from '../lib/print.js'
import { can } from '../lib/rbac.js'
import { TODAY, daysBetween, iso } from '../lib/dates.js'
import { mediumDate, money, relativeDay, shortDate } from '../lib/format.js'
import { itemVariants, listVariants } from '../lib/motion.js'
import { depositPosition, isOpenEnded } from '../lib/derive.js'
import { settleStay, type Settlement } from '../lib/stay.js'
import type { Booking, BookingSource, BookingStatus, TenancyMode } from '../lib/types.js'
import { BOOKING_STATUS_LABEL } from '../lib/labels.js'

const SOURCE_LABEL: Record<BookingSource, string> = {
  direct: 'Direct', airbnb: 'Airbnb', booking_com: 'Booking.com', agency: 'Agency', corporate: 'Corporate',
}

const MODE_LABEL: Record<TenancyMode, string> = {
  long_term: 'Fixed-term lease',
  rental: 'Open-ended rental',
  short_stay: 'Short stay',
}

type Filter = 'all' | BookingStatus | 'to_arrive' | 'in_residence'

/** Somebody committed to a unit who has not walked through the door yet. */
const toArrive = (b: Booking) =>
  !b.arrivedOn && b.status !== 'completed' && b.status !== 'cancelled'

/** Somebody in the building right now. */
const inResidence = (b: Booking) => !!b.arrivedOn && !b.departedOn

const STATUS_CHIP: Record<BookingStatus, string> = {
  in_progress: 'bg-accent-soft text-accent-ink',
  upcoming: 'bg-status-info-soft text-status-info-ink',
  pending: 'bg-status-serious-soft text-status-serious-ink',
  completed: 'bg-surface-inset text-ink-secondary',
  cancelled: 'bg-status-critical-soft text-status-critical-ink',
}

export default function Bookings() {
  const { state, save } = useStore()
  const { propertyById, clientById, bookingById } = useLookups()
  const [params, setParams] = useSearchParams()
  /* Two of these are not statuses. "To check in" and "In residence" are
     what somebody at a front desk actually wants the list narrowed to,
     and neither is a column in the table — arriving is the absence of an
     arrival date, which no status records. */
  const [status, setStatus] = useState<Filter>('all')
  const [mode, setMode] = useState<'all' | TenancyMode>('all')
  const [source, setSource] = useState<'all' | BookingSource>('all')
  const [query, setQuery] = useState('')
  /* By id, so the panel always shows the agreement as it stands. */
  const [openId, setOpenId] = useState<string | null>(null)
  const selected = (openId && bookingById(openId)) || null
  const setSelected = (b: Booking | null) => setOpenId(b?.id ?? null)
  /* Deep link: /bookings?booking=b-12 opens the agreement. */
  useEffect(() => {
    const id = params.get('booking')
    if (!id) return
    setOpenId(id)
    const next = new URLSearchParams(params)
    next.delete('booking')
    setParams(next, { replace: true })
  }, [params, setParams])
  const mayEdit = can(state.role, 'edit:bookings')
  const mayMoney = can(state.role, 'edit:payments')
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Booking | null>(null)
  const [cancelling, setCancelling] = useState<Booking | null>(null)
  const [noticing, setNoticing] = useState<Booking | null>(null)
  const [refunding, setRefunding] = useState<Booking | null>(null)
  const [deducting, setDeducting] = useState<Booking | null>(null)
  const [charging, setCharging] = useState<Booking | null>(null)
  const [arriving, setArriving] = useState<Booking | null>(null)
  const [leaving, setLeaving] = useState<Booking | null>(null)
  const [removing, setRemoving] = useState<Booking | null>(null)
  /* The same test the server applies, so the dialog says what will happen
     rather than describing a deletion that is about to be refused. */
  const removingCharges = removing ? state.invoices.filter((i) => i.bookingId === removing.id) : []
  const removingBlockers = removing
    ? [
        removing.arrivedOn && `They checked in on ${mediumDate(removing.arrivedOn)}`,
        removingCharges.some((i) => i.paidAmount > 0)
          && `${removingCharges.filter((i) => i.paidAmount > 0).length} charges with money against them`,
        removingCharges.some((i) => i.type === 'credit_note')
          && `${removingCharges.filter((i) => i.type === 'credit_note').length} credit notes`,
      ].filter(Boolean) as string[]
    : []

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return state.bookings
      .filter((b) => {
        if (status === 'to_arrive') { if (!toArrive(b)) return false }
        else if (status === 'in_residence') { if (!inResidence(b)) return false }
        else if (status !== 'all' && b.status !== status) return false
        if (mode !== 'all' && b.mode !== mode) return false
        if (source !== 'all' && b.source !== source) return false
        if (!q) return true
        const p = propertyById(b.propertyId)
        const c = clientById(b.clientId)
        return `${b.reference} ${p?.name ?? ''} ${c?.name ?? ''}`.toLowerCase().includes(q)
      })
      .sort((a, b) => (a.start < b.start ? 1 : -1))
  }, [state.bookings, propertyById, clientById, status, mode, source, query])
  const page = usePages(rows)

  const counts = useMemo(() => {
    const by = (s: BookingStatus) => state.bookings.filter((b) => b.status === s).length
    return {
      all: state.bookings.length,
      in_progress: by('in_progress'),
      upcoming: by('upcoming'),
      pending: by('pending'),
      completed: by('completed'),
      cancelled: by('cancelled'),
      to_arrive: state.bookings.filter(toArrive).length,
      in_residence: state.bookings.filter(inResidence).length,
    }
  }, [state.bookings])

  const selectedProperty = selected ? propertyById(selected.propertyId) : undefined
  const selectedClient = selected ? clientById(selected.clientId) : undefined
  const selectedInvoices = selected ? state.invoices.filter((i) => i.bookingId === selected.id) : []
  const deposit = depositPosition(selectedInvoices)

  /* The money against the days, as things stand. Nobody who has not
     arrived has a position yet — an agreement signed for next month is
     not a debt about days. */
  const position = useMemo(
    () => (selected?.arrivedOn ? settleStay(selected, state.invoices, iso(TODAY)) : null),
    [selected, state.invoices],
  )

  return (
    <>
      <PageHeader
        eyebrow="Portfolio"
        title="Bookings & leases"
        description="Every lease, rental and short stay: who is coming, who is here, and who is leaving."
        actions={
          can(state.role, 'edit:bookings') && (
            <Button variant="primary" icon={<CalendarPlus size={15} />} onClick={() => setCreating(true)}>
              New agreement
            </Button>
          )
        }
      />

      <motion.div variants={listVariants} initial="initial" animate="animate" className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">In residence</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{counts.in_residence}</p>
          <p className="mt-2 text-[12px] text-ink-muted">checked in and not yet left</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">To check in</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{counts.to_arrive}</p>
          <p className="mt-2 text-[12px] text-ink-muted">agreed and not yet arrived</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Notice given</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{state.bookings.filter((b) => b.leavingOn && !b.departedOn && b.status !== 'cancelled').length}</p>
          <p className="mt-2 text-[12px] text-ink-muted">leaving on an agreed day</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Short-stay share</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">
            {state.bookings.length ? `${Math.round((state.bookings.filter((b) => b.mode === 'short_stay').length / state.bookings.length) * 100)}%` : '—'}
          </p>
          <p className="mt-2 text-[12px] text-ink-muted">of all agreements</p>
        </motion.div>
      </motion.div>

      <div className="mb-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput value={query} onChange={setQuery} placeholder="Search reference, property or client…" className="min-w-[220px] flex-1" />
          <Select value={mode} onChange={(e) => setMode(e.target.value as any)} aria-label="Filter by letting model" className="w-auto min-w-[160px]">
            <option value="all">All models</option>
            <option value="long_term">Fixed-term lease</option>
            <option value="rental">Open-ended rental</option>
            <option value="short_stay">Short stay</option>
          </Select>
          <Select value={source} onChange={(e) => setSource(e.target.value as any)} aria-label="Filter by booking source" className="w-auto min-w-[150px]">
            <option value="all">All sources</option>
            {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </div>
        <div className="scroll-x -mx-1 px-1">
          <SegmentedControl
            ariaLabel="Filter by agreement status"
            value={status}
            onChange={setStatus}
            size="sm"
            options={[
              { value: 'all', label: 'All', count: counts.all },
              { value: 'to_arrive', label: 'To check in', count: counts.to_arrive },
              { value: 'in_residence', label: 'In residence', count: counts.in_residence },
              { value: 'in_progress', label: 'Running', count: counts.in_progress },
              { value: 'upcoming', label: 'Upcoming', count: counts.upcoming },
              { value: 'pending', label: 'Unconfirmed', count: counts.pending },
              { value: 'completed', label: 'Completed', count: counts.completed },
              { value: 'cancelled', label: 'Cancelled', count: counts.cancelled },
            ]}
          />
        </div>
      </div>

      {rows.length === 0 ? (
        <Card>
          {state.bookings.length === 0 ? (
            <EmptyState
              icon={<CalendarPlus size={22} />}
              title="No agreements yet"
              body={state.properties.length === 0 || state.clients.length === 0
                ? 'An agreement puts a client in a property, so it needs at least one of each first.'
                : 'A lease, an open-ended rental or a short stay. Whichever it is, it starts here and raises its own opening charges.'}
              action={can(state.role, 'edit:bookings') && state.properties.length > 0 && state.clients.length > 0
                ? <Button variant="primary" icon={<CalendarPlus size={15} />} onClick={() => setCreating(true)}>Create the first agreement</Button>
                : undefined}
            />
          ) : (
            <EmptyState
              icon={<Search size={22} />}
              title="No agreements match"
              body="Try clearing the source filter, or searching by reference, client or property."
              action={<Button variant="secondary" onClick={() => { setQuery(''); setStatus('all'); setMode('all'); setSource('all') }}>Reset filters</Button>}
            />
          )}
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="scroll-x">
            <table className="w-full min-w-[860px] text-left text-[13px]">
              <thead className="text-ink-muted">
                <tr className="border-b border-line bg-surface-inset/50">
                  <th scope="col" className="px-5 py-3 font-medium sm:px-6">Reference</th>
                  <th scope="col" className="px-4 py-3 font-medium">Client</th>
                  <th scope="col" className="px-4 py-3 font-medium">Property</th>
                  <th scope="col" className="px-4 py-3 font-medium">Term</th>
                  <th scope="col" className="px-4 py-3 font-medium">Status</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Value</th>
                  <th scope="col" className="whitespace-nowrap px-5 py-3 font-medium sm:px-6">Arrival</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {page.rows.map((b) => {
                  const p = propertyById(b.propertyId)
                  const c = clientById(b.clientId)
                  const nights = Math.max(1, daysBetween(b.start, b.end ?? b.start))
                  const value = b.mode === 'short_stay' ? nights * b.rate : b.rate
                  return (
                    <tr key={b.id} {...pressable(() => setSelected(b), `Open ${b.reference}`)} className="cursor-pointer transition-colors hover:bg-surface-inset/60">
                      <td className="px-5 py-3 sm:px-6">
                        <span className="block font-medium text-ink">{b.reference}</span>
                        {/* The source used to have a column of its own on a
                            table already fighting for width — eight of them
                            meant a long property name broke over three lines
                            and every row stood four lines tall. It belongs
                            here, beside the shape of the term. */}
                        <span className="block whitespace-nowrap text-[11.5px] text-ink-muted">
                          {b.mode === 'short_stay' ? `${nights} nights` : b.mode === 'rental' ? `${b.advanceMonths}-month advance` : 'Fixed term'}
                          {' · '}{SOURCE_LABEL[b.source]}
                        </span>
                      </td>
                      <td className="max-w-[190px] px-4 py-3">
                        <span className="flex items-center gap-2">
                          <Avatar name={c?.name ?? '?'} size={26} tone="soft" />
                          <span className="truncate text-ink-secondary" title={c?.name}>{c?.name}</span>
                        </span>
                      </td>
                      <td className="max-w-[180px] px-4 py-3 text-ink-secondary">
                        <span className="block truncate" title={p?.name}>{p?.name}</span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-ink-secondary">
                        {shortDate(b.start)} – {b.leavingOn && !b.departedOn ? <span className="text-accent-text">leaving {shortDate(b.leavingOn)}</span>
                          : b.end ? shortDate(b.end) : <span className="text-accent-text">open-ended</span>}
                      </td>
                      <td className="px-4 py-3"><Chip className={STATUS_CHIP[b.status]}>{BOOKING_STATUS_LABEL[b.status]}</Chip></td>
                      <td className="tnum whitespace-nowrap px-4 py-3 text-right font-semibold text-ink">{money(value)}</td>
                      {/* Checking somebody in is the commonest thing anybody
                          does on this page, and it used to be two clicks
                          deep in a panel. It belongs on the row. */}
                      <td className="px-4 py-3">
                        {!can(state.role, 'edit:bookings') ? (
                          <span className="text-[12px] text-ink-muted">
                            {b.departedOn ? `Left ${shortDate(b.departedOn)}` : b.arrivedOn ? 'In residence' : '—'}
                          </span>
                        ) : toArrive(b) ? (
                          <Button size="sm" variant="secondary" icon={<LogIn size={13} />} onClick={() => setArriving(b)}>
                            Check in
                          </Button>
                        ) : inResidence(b) ? (
                          <Button size="sm" variant="secondary" icon={<LogOut size={13} />} onClick={() => setLeaving(b)}>
                            Check out
                          </Button>
                        ) : (
                          <span className="text-[12px] text-ink-muted">
                            {b.departedOn ? `Left ${shortDate(b.departedOn)}` : '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {page.more}
        </Card>
      )}

      <Drawer
        open={!!selected}
        onClose={() => setSelected(null)}
        title={selected?.reference ?? ''}
        subtitle={selected && <span>{MODE_LABEL[selected.mode]} · {SOURCE_LABEL[selected.source]}</span>}
        footer={
          <>
            <Button variant="secondary" onClick={() => setSelected(null)}>Close</Button>
            {can(state.role, 'edit:bookings') && selected && (
              <>
                {/* Arriving and leaving, in the order they happen. Only one
                    is ever offered, because only one is ever next. */}
                {toArrive(selected) && (
                  <Button variant="primary" icon={<LogIn size={14} />} onClick={() => setArriving(selected)}>
                    Check in
                  </Button>
                )}
                {selected.arrivedOn && !selected.departedOn && (
                  <Button variant="primary" icon={<LogOut size={14} />} onClick={() => setLeaving(selected)}>
                    Check out
                  </Button>
                )}
              </>
            )}
          </>
        }
      >
        {selected && (
          <div className="space-y-6">
            <div className="flex items-center gap-3 rounded-2xl border border-line bg-surface-inset/50 p-4">
              <Avatar name={selectedClient?.name ?? '?'} size={44} tone="obsidian" />
              <div className="min-w-0 flex-1">
                <Link to={`/clients/${selected.clientId}`} className="block truncate text-[14px] font-semibold text-ink hover:text-accent-text">{selectedClient?.name}</Link>
                <p className="truncate text-[12px] text-ink-muted">{selectedClient?.email}</p>
              </div>
              <Chip className={STATUS_CHIP[selected.status]}>{BOOKING_STATUS_LABEL[selected.status]}</Chip>
            </div>

            <div className="flex flex-wrap gap-2">
              {mayEdit && !selected.departedOn && selected.status !== 'cancelled' && (
                <Button size="sm" variant="secondary" icon={<Pencil size={13} />} onClick={() => { setEditing(selected); setSelected(null) }}>Edit or renew</Button>
              )}
              {selectedClient && selectedProperty && (
                <Button size="sm" variant="secondary" icon={<Printer size={13} />} onClick={() => printAgreement(selected, selectedClient, selectedProperty, state.business)}>Print agreement</Button>
              )}
              {mayEdit && selected.mode !== 'short_stay' && !selected.departedOn && selected.status !== 'cancelled' && (
                <Button size="sm" variant="secondary" onClick={() => setNoticing(selected)}>{selected.leavingOn ? 'Change notice' : 'Record notice'}</Button>
              )}
              {mayEdit && selected.leavingOn && !selected.departedOn && (
                <Button size="sm" variant="secondary" onClick={() => { void save(() => api.withdrawNotice(selected.id), { title: 'Notice withdrawn', body: 'They are staying on.' }) }}>Withdraw notice</Button>
              )}
              {mayMoney && selected.status !== 'cancelled' && (
                <Button size="sm" variant="secondary" onClick={() => setCharging(selected)}>Add a charge</Button>
              )}
              {mayEdit && toArrive(selected) && (
                <Button size="sm" variant="secondary" icon={<Ban size={13} />} onClick={() => setCancelling(selected)}>Cancel agreement</Button>
              )}
              {mayEdit && !selected.arrivedOn && (
                <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => setRemoving(selected)}>Delete</Button>
              )}
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-4 text-[13px]">
              <Detail label="Property" value={<Link to={`/properties/${selected.propertyId}`} className="text-ink hover:text-accent-text">{selectedProperty?.name}</Link>} />
              <Detail label="District" value={selectedProperty?.address.district ?? '—'} />
              <Detail label="Starts" value={`${mediumDate(selected.start)} · ${selected.checkIn}`} />
              <Detail
                label="Ends"
                value={selected.end ? `${mediumDate(selected.end)} · ${selected.checkOut}` : 'Open-ended, until notice is given'}
              />
              <Detail label="Rate" value={`${money(selected.rate)} ${selected.mode === 'short_stay' ? 'per night' : 'per month'}`} />
              {selected.leavingOn && !selected.departedOn && (
                <Detail label="Notice" value={`Given ${selected.noticeGivenOn ? mediumDate(selected.noticeGivenOn) : ''}, leaving ${mediumDate(selected.leavingOn)}`} />
              )}
              {selected.mode === 'rental' ? (
                <>
                  <Detail label="Paid in advance" value={`${selected.advanceMonths} month${selected.advanceMonths === 1 ? '' : 's'} · ${money(selected.rate * selected.advanceMonths)}`} />
                  <Detail label="Notice required" value={`${selected.noticeDays} days`} />
                  {can(state.role, 'view:payments') && <Detail label="Rent paid to" value={selected.paidThrough ? mediumDate(selected.paidThrough) : 'Advance not yet paid'} />}
                </>
              ) : (
                <Detail label="Guests" value={String(selected.guests)} />
              )}
              <Detail
                label="Arrived"
                value={selected.arrivedOn ? mediumDate(selected.arrivedOn) : 'Not yet checked in'}
              />
              <Detail
                label="Left"
                value={selected.departedOn
                  ? mediumDate(selected.departedOn)
                  : selected.arrivedOn ? 'Still here' : '—'}
              />
              <Detail label="Created" value={mediumDate(selected.createdAt)} />
            </dl>

            {/* Where the money stands against the days, as it stands right
                now. On an agreement still running this is what somebody
                would owe if they walked out today — worth being able to
                answer before anybody walks out, and worth seeing coming
                on one that is already over. */}
            {can(state.role, 'view:payments') && position && (
              <div className="rounded-xl border border-line bg-surface-inset/50 px-3.5 py-3">
                <h4 className="text-[13px] font-semibold text-ink">
                  {selected.departedOn ? 'Settled against the days spent' : 'As it stands today'}
                </h4>
                <dl className="mt-2.5 space-y-2 text-[12.5px]">
                  <div className="flex justify-between gap-3">
                    <dt className="text-ink-secondary">
                      {selected.departedOn ? 'Days in residence' : 'Days so far'}
                    </dt>
                    <dd className="tnum text-ink">{Math.round(position.daysStayed)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-ink-secondary">Days billed for</dt>
                    <dd className="tnum text-ink">{Math.round(position.daysBilled)}</dd>
                  </div>
                  {position.due > 0 && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-ink-secondary">
                        {Math.round(position.extraDays)} day{Math.round(position.extraDays) === 1 ? '' : 's'} not yet billed
                      </dt>
                      <dd className="tnum text-ink">+ {money(position.due)}</dd>
                    </div>
                  )}
                  {position.credit > 0 && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-ink-secondary">
                        {Math.round(position.unusedDays)} day{Math.round(position.unusedDays) === 1 ? '' : 's'} paid for and unused
                      </dt>
                      <dd className="tnum text-status-good-ink">− {money(position.credit)}</dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-3 border-t border-line pt-2 font-semibold">
                    <dt className="text-ink">
                      {position.balance < 0 ? 'Owed back to them' : 'Outstanding'}
                    </dt>
                    <dd className={cx('tnum', position.balance > 0 ? 'text-status-critical-ink' : position.balance < 0 ? 'text-status-good-ink' : 'text-ink')}>
                      {money(Math.abs(position.balance))}
                    </dd>
                  </div>
                </dl>
                {!selected.departedOn && position.adjusts && (
                  <p className="mt-2.5 text-[12px] leading-relaxed text-ink-muted">
                    Nothing has been raised for this yet. Checking them out settles it.
                  </p>
                )}
              </div>
            )}

            {can(state.role, 'view:payments') && (selected.deposit > 0 || deposit.taken > 0) && (
              <div className="rounded-xl border border-line px-3.5 py-3">
                <h4 className="text-[13px] font-semibold text-ink">Deposit</h4>
                <p className="tnum mt-1.5 text-[12.5px] leading-relaxed text-ink-secondary">
                  {deposit.taken === 0
                    ? `${money(selected.deposit)} agreed, nothing paid yet.`
                    : <>{money(deposit.held)} held for them{deposit.refunded > 0 ? `, ${money(deposit.refunded)} returned` : ''}{deposit.deducted > 0 ? `, ${money(deposit.deducted)} used` : ''}. It is theirs until returned or used, so it is not counted as income.</>}
                </p>
                {mayMoney && deposit.held > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setRefunding(selected)}>Return deposit</Button>
                    <Button size="sm" variant="secondary" onClick={() => setDeducting(selected)}>Use for damage or arrears</Button>
                  </div>
                )}
              </div>
            )}

            {selected.notes && <div>
              <h4 className="text-[13px] font-semibold text-ink">Notes</h4>
              <p className="mt-2 rounded-xl border border-line bg-surface-inset/60 p-3.5 text-[12.5px] leading-relaxed text-ink-secondary">{selected.notes}</p>
            </div>}

            {can(state.role, 'view:payments') && selectedInvoices.length > 0 && (
              <div>
                <h4 className="text-[13px] font-semibold text-ink">Linked charges</h4>
                <ul className="mt-2 divide-y divide-[rgb(var(--c-border))] rounded-xl border border-line">
                  {selectedInvoices.map((i) => (
                    <li key={i.id}><Link to={`/payments?invoice=${i.id}`} className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-surface-inset/60">
                      <span className="min-w-0">
                        <span className="block truncate text-[12.5px] font-medium text-ink">{i.number}</span>
                        <span className="block truncate text-[11.5px] text-ink-muted">{i.memo} · due {shortDate(i.dueOn)}</span>
                      </span>
                      <span className="tnum shrink-0 text-[12.5px] font-semibold text-ink">{i.type === 'credit_note' ? '− ' : ''}{money(i.amount)}</span>
                    </Link></li>
                  ))}
                </ul>
              </div>
            )}

            {selected.status !== 'completed' && selected.status !== 'cancelled' && (
              <div className="rounded-xl border border-accent/40 bg-accent-soft/40 p-3.5">
                <p className="text-[12.5px] font-medium text-accent-ink">
                  {!selected.arrivedOn
                    ? daysBetween(iso(TODAY), selected.start) >= 0
                      ? `Due to arrive ${relativeDay(selected.start)}. Check them in when the keys change hands.`
                      : `Due ${relativeDay(selected.start)} and not checked in. Check them in with the day they arrived, or cancel.`
                    : selected.leavingOn ? `Leaving ${relativeDay(selected.leavingOn)}. No rent is raised past that day.`
                      : isOpenEnded(selected)
                        ? !can(state.role, 'view:payments') ? `${selected.noticeDays} days' notice ends the tenancy.`
                          : selected.paidThrough && daysBetween(iso(TODAY), selected.paidThrough) < 0
                            ? `Rent is paid only to ${mediumDate(selected.paidThrough)}. Collect what is owing before it grows.`
                            : selected.paidThrough
                              ? `Rent is paid to ${mediumDate(selected.paidThrough)}. The next month is raised on its own as it falls due.`
                              : 'The opening advance has not been paid yet.'
                        : selected.end && daysBetween(iso(TODAY), selected.end) >= 0
                          ? `${selected.mode === 'short_stay' ? 'Check-out' : 'The term ends'} ${relativeDay(selected.end)}.`
                          : 'This has run past its end date. Agree a new one with Edit, or check them out.'}
                </p>
              </div>
            )}
          </div>
        )}
      </Drawer>

      <BookingFormModal open={creating} onClose={() => setCreating(false)} />
      <BookingFormModal open={!!editing} onClose={() => setEditing(null)} booking={editing ?? undefined} />

      <CancelBookingModal booking={cancelling} onClose={() => setCancelling(null)} />
      <NoticeModal booking={noticing} onClose={() => setNoticing(null)} />
      <PaymentModal deposit={refunding} onClose={() => setRefunding(null)} />
      <DeductModal booking={deducting} onClose={() => setDeducting(null)} />
      <ChargeModal open={!!charging} booking={charging ?? undefined} onClose={() => setCharging(null)} />

      <ArrivalModal
        booking={arriving}
        kind="in"
        onClose={() => setArriving(null)}
        onDone={() => { setArriving(null); setSelected(null) }}
      />
      <ArrivalModal
        booking={leaving}
        kind="out"
        onClose={() => setLeaving(null)}
        onDone={() => { setLeaving(null); setSelected(null) }}
      />

      <ConfirmDelete
        open={!!removing}
        onClose={() => setRemoving(null)}
        title="Delete this agreement"
        subject={removingBlockers.length
          ? `${removing?.reference} has money or history against it, so it is kept rather than deleted. `
            + 'Cancelling frees the unit and keeps the record.'
          : `${removing?.reference} will be removed entirely, as though it had never been made.`}
        blockers={removingBlockers}
        consequences={removingCharges.length
          ? [`${removingCharges.length} unpaid ${removingCharges.length === 1 ? 'charge' : 'charges'} it raised`]
          : []}
        alternative={removing && toArrive(removing) ? {
          label: 'Cancel it instead',
          onSelect: () => setCancelling(removing),
        } : undefined}
        confirmLabel="Delete agreement"
        onConfirm={() => save(() => api.deleteBooking(removing!.id), { title: `${removing!.reference} deleted` })}
      />
    </>
  )
}

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[12px] text-ink-muted">{label}</dt>
      <dd className="mt-1 text-[13px] text-ink-secondary">{value}</dd>
    </div>
  )
}


/**
 * Recording an arrival or a departure.
 *
 * The date is a field rather than an assumption. A guest who arrived on
 * Friday is often checked in on Monday, and stamping today would put the
 * wrong day on the occupancy record and on the property's history — which
 * is what the reports read.
 */
function ArrivalModal({
  booking, kind, onClose, onDone,
}: {
  booking: Booking | null
  kind: 'in' | 'out'
  onClose: () => void
  onDone: () => void
}) {
  const { state } = useStore()
  const { busy, run } = useSave()
  const [on, setOn] = useState(iso(TODAY))
  const arriving = kind === 'in'

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (booking) setOn(iso(TODAY)) }, [booking?.id])

  const property = state.properties.find((p) => p.id === booking?.propertyId)
  const client = state.clients.find((c) => c.id === booking?.clientId)

  /* Whether to reconcile the bill against the days actually spent. On by
     default, because the days are what the home was worth; off is a
     deliberate decision — a late cancellation nobody is refunding. */
  const [settle, setSettle] = useState(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (booking) setSettle(true) }, [booking?.id])

  /* What the days come to, recomputed on every change of the date, so the
     figure somebody is agreeing to is the one on screen when they press
     the button rather than a surprise on the ledger afterwards. */
  const settlement = useMemo<Settlement | null>(
    () => (booking && !arriving ? settleStay({ ...booking, departedOn: on }, state.invoices, on) : null),
    [booking, arriving, on, state.invoices],
  )

  /* What they still owe on this agreement, which is the question somebody
     asks at exactly the moment a guest is leaving. */
  const owed = settlement?.outstanding ?? 0
  const balance = settle && settlement ? settlement.balance : owed

  const today = iso(TODAY)
  const problem = !on ? 'Choose the date.' : on > today ? 'That day has not happened yet.'
    : !arriving && booking?.arrivedOn && on < booking.arrivedOn ? `They arrived on ${mediumDate(booking.arrivedOn)}, so they cannot have left before that.` : null

  const early = !!booking && arriving && on < booking.start
  const late = !!booking && !arriving && !!booking.end && on > booking.end

  const confirm = async () => {
    if (!booking || problem) return
    const who = client?.name ?? 'Guest'
    const where = property?.name ?? 'The unit'
    const ok = await run(
      () => (arriving ? api.checkIn(booking.id, on) : api.checkOut(booking.id, on, settle)),
      arriving
        ? { title: `${who} checked in`, body: `${where} is now occupied.` }
        : {
          title: `${who} checked out`,
          body: balance > 0 ? `${where} is available. ${money(balance)} is still outstanding.`
            : balance < 0 ? `${where} is available. ${money(Math.abs(balance))} is owed back to them.`
              : `${where} is available and nothing is outstanding.`,
        },
    )
    if (ok) onDone()
  }

  return (
    <Modal
      open={!!booking}
      onClose={onClose}
      title={arriving ? 'Check in' : 'Check out'}
      subtitle={booking
        ? `${client?.name ?? 'The client'} · ${property?.name ?? 'the unit'} · ${booking.reference}`
        : ''}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            icon={arriving ? <LogIn size={14} /> : <LogOut size={14} />}
            disabled={busy || !!problem}
            onClick={() => { void confirm() }}
          >
            {busy ? 'Saving…' : arriving ? 'Check in' : 'Check out'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field
          label={arriving ? 'Date they arrived' : 'Date they left'}
          id="ar-date"
          error={problem ?? undefined}
          hint={arriving
            ? 'Today unless they came on a different day.'
            : 'The unit becomes available from this date, not from today.'}
        >
          <Input id="ar-date" type="date" max={today} min={arriving ? undefined : booking?.arrivedOn ?? undefined} value={on} onChange={(e) => setOn(e.target.value)} />
        </Field>

        {early && (
          <p className="rounded-xl border border-line bg-surface-inset/60 px-3.5 py-3 text-[12.5px] leading-relaxed text-ink-secondary">
            That is before the agreement starts on {mediumDate(booking!.start)}. The dates on the
            agreement stay as they are; this only records when they actually arrived.
          </p>
        )}
        {late && (
          <p className="rounded-xl border border-line bg-surface-inset/60 px-3.5 py-3 text-[12.5px] leading-relaxed text-ink-secondary">
            That is after the agreement ends on {mediumDate(booking!.end!)}. The extra days are
            charged below unless you choose not to.
          </p>
        )}

        {!arriving && settlement && can(state.role, 'view:payments') && (
          <SettlementPanel
            settlement={settlement}
            settle={settle}
            onSettle={setSettle}
            deposit={depositPosition(state.invoices.filter((i) => i.bookingId === booking?.id)).held}
            reference={booking?.reference ?? ''}
          />
        )}
      </div>
    </Modal>
  )
}

/**
 * The bill, reconciled against the days actually spent.
 *
 * Shown before the button is pressed rather than reported after it,
 * because a refund somebody was not expecting and a charge somebody did
 * not agree to are the same kind of problem. The days are on screen, the
 * rate they were charged at is on screen, and the arithmetic between them
 * is one line — so a guest standing at the desk can be shown why.
 */
function SettlementPanel({
  settlement, settle, onSettle, deposit, reference,
}: {
  settlement: Settlement
  settle: boolean
  onSettle: (v: boolean) => void
  deposit: number
  reference: string
}) {
  const { credit, due, unusedDays, extraDays, daysStayed, daysBilled, dailyRate } = settlement
  const balance = settle ? settlement.balance : settlement.outstanding
  const days = (n: number) => `${Math.round(n)} day${Math.round(n) === 1 ? '' : 's'}`

  return (
    <div className="rounded-xl border border-line bg-surface-inset/50 px-3.5 py-3">
      <dl className="space-y-2 text-[13px]">
        <div className="flex justify-between gap-3">
          <dt className="text-ink-secondary">Days in residence</dt>
          <dd className="tnum text-ink">{days(daysStayed)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ink-secondary">Days billed for</dt>
          <dd className="tnum text-ink">{days(daysBilled)}</dd>
        </div>

        {settlement.adjusts && (
          <div className="flex justify-between gap-3">
            <dt className="text-ink-secondary">Charged at</dt>
            <dd className="tnum text-ink">{money(Math.round(dailyRate))} a day</dd>
          </div>
        )}

        {settle && credit > 0 && (
          <div className="flex justify-between gap-3 border-t border-line pt-2">
            <dt className="text-ink-secondary">{days(unusedDays)} not used, credited</dt>
            <dd className="tnum text-status-good-ink">− {money(credit)}</dd>
          </div>
        )}
        {settle && due > 0 && (
          <div className="flex justify-between gap-3 border-t border-line pt-2">
            <dt className="text-ink-secondary">{days(extraDays)} beyond the agreement</dt>
            <dd className="tnum text-ink">+ {money(due)}</dd>
          </div>
        )}

        <div className="flex justify-between gap-3 border-t border-line pt-2 font-semibold">
          <dt className="text-ink">{balance < 0 ? 'Owed back to them' : 'Still outstanding'}</dt>
          <dd className={cx('tnum', balance > 0 ? 'text-status-critical-ink' : balance < 0 ? 'text-status-good-ink' : 'text-ink')}>
            {money(Math.abs(balance))}
          </dd>
        </div>
      </dl>

      {settlement.adjusts ? (
        <div className="mt-3 border-t border-line pt-3">
          <Checkbox
            checked={settle}
            onChange={onSettle}
            label="Adjust the bill to the days actually spent"
          />
          <p className="mt-2 text-[12px] leading-relaxed text-ink-muted">
            {credit > 0 && due > 0
              ? `Raises a credit note for the ${days(unusedDays)} nobody used and a charge for the ${days(extraDays)} beyond what was billed, both against ${reference}.`
              : credit > 0
                ? `Raises a credit note against ${reference}. It takes the unused days off what they owe, and anything left over is yours to refund.`
                : `Raises a charge against ${reference} for the days lived through that nothing covered, at the rate that was already running.`}
          </p>
        </div>
      ) : (
        <p className="mt-3 border-t border-line pt-3 text-[12px] leading-relaxed text-ink-muted">
          The days billed and the days spent agree, so there is nothing to adjust.
        </p>
      )}

      {deposit > 0 && (
        <p className="mt-2 text-[12px] leading-relaxed text-ink-muted">
          {money(deposit)} of their deposit is still held. After you have inspected the unit,
          return it or use it from this agreement.
        </p>
      )}
    </div>
  )
}
