import { useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import {
  CalendarDays, Download, FileText, KeyRound, LogOut, MapPin, Printer, Receipt, ShieldCheck, Wrench,
} from 'lucide-react'
import {
  Button, Card, Chip, EmptyState, Field, Input, InvoiceChip, MaintenanceChip, Modal, Select, Textarea, Toaster, usePages,
} from '../components/ui'
import { Wordmark } from '../components/layout/Wordmark.js'
import { useStore } from '../lib/store.js'
import { api, auth } from '../lib/api.js'
import { useSave } from '../components/forms/useSave.js'
import { balanceOf, depositPosition, entriesOf } from '../lib/derive.js'
import { printInvoice, printReceipt } from '../lib/print.js'
import { DOCUMENT_CATEGORY_LABEL, MAINTENANCE_CATEGORY_LABEL, PAYMENT_METHOD_LABEL } from '../lib/labels.js'
import { MAINTENANCE_CATEGORIES, type MaintenanceCategory } from '../lib/types.js'
import { TODAY, daysBetween, iso } from '../lib/dates.js'
import { longDate, mediumDate, money } from '../lib/format.js'
import { itemVariants, listVariants } from '../lib/motion.js'
import type { Booking } from '../lib/types.js'

/**
 * What a renter sees.
 *
 * Everything on this page is about one person, because that is all the
 * database will hand a tenant login: their agreements, the charges with
 * their name on, what they have paid, the repairs they reported and the
 * documents they gave us. There is no portfolio
 * here, no occupancy rate and no maintenance board — a renter has no use
 * for any of it, and until this page existed they were shown all three,
 * including a dashboard that told them a payment needed chasing when they
 * were the one who owed it.
 *
 * It is one page rather than a small app. A tenant opens this a few times
 * a year, to check what is owed and when their stay ends, and navigation
 * would be four clicks in place of a scroll.
 */
export default function Portal() {
  const { state, signOut, toasts, dismissToast } = useStore()
  const me = state.clients[0]
  const today = iso(TODAY)
  const landlord = state.business.name || 'your landlord'
  const [reporting, setReporting] = useState(false)

  const property = (id: string) => state.properties.find((p) => p.id === id)
  const propertyName = (id: string) => property(id)?.name ?? 'Your home'

  /* Current first, then what is coming, then what is done. */
  const { current, upcoming, past } = useMemo(() => {
    const open = (b: Booking) => b.status !== 'cancelled' && b.status !== 'completed'
    const sorted = [...state.bookings].sort((a, b) => (a.start < b.start ? 1 : -1))
    return {
      current: sorted.filter((b) => open(b) && b.start <= today),
      upcoming: sorted.filter((b) => open(b) && b.start > today),
      past: sorted.filter((b) => b.status === 'completed'),
    }
  }, [state.bookings, today])

  /* A credit note is money owed to them, so it comes off what they owe
     rather than joining it. */
  const { owing, credit, received } = useMemo(() => {
    const open = state.invoices.filter((i) => i.amount > i.paidAmount)
    return {
      owing: open.filter((i) => i.type !== 'credit_note' && i.status !== 'upcoming').sort((a, b) => (a.dueOn < b.dueOn ? -1 : 1)),
      credit: open.filter((i) => i.type === 'credit_note').reduce((sum, i) => sum - balanceOf(i), 0),
      received: state.invoices
        .flatMap((invoice) => entriesOf(invoice).filter((entry) => entry.method !== 'credit' && entry.number).map((entry) => ({ entry, invoice })))
        .sort((a, b) => (a.entry.paidOn < b.entry.paidOn ? 1 : -1)),
    }
  }, [state.invoices])
  const receipts = usePages(received, 10)

  const total = owing.reduce((sum, i) => sum + balanceOf(i), 0)
  const overdue = owing.filter((i) => i.dueOn < today)
  const home = current[0] ?? upcoming[0]
  const contact = [state.business.phone, state.business.email].filter(Boolean)

  return (
    <div className="min-h-screen bg-surface">
      <header className="border-b border-line bg-surface-raised">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-5 py-4 sm:gap-4 sm:px-6">
          {/* The wordmark is drawn for the dark rail, so on a light header it
              needs the rail brought with it. */}
          <span className="rounded-xl bg-surface-rail px-3.5 py-2.5 ring-1 ring-white/10">
            <Wordmark />
          </span>
          <span className="ml-auto hidden min-w-0 text-right sm:block">
            <span className="block truncate text-[13px] font-medium text-ink">{state.member?.name}</span>
            <span className="block truncate text-[12px] text-ink-muted">{state.member?.email}</span>
          </span>
          <Button size="sm" variant="ghost" className="ml-auto shrink-0 sm:ml-0" icon={<LogOut size={14} />} onClick={() => { void signOut() }}>
            Sign out
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-5 pb-20 pt-8 sm:px-6">
        <p className="text-[12.5px] text-ink-muted">
          {longDate(today)}
        </p>
        <h1 className="mt-1.5 font-display text-[26px] font-semibold leading-tight text-ink sm:text-[30px]">
          {greeting()}, {(state.member?.name ?? '').split(' ')[0]}
        </h1>
        <p className="mt-2 max-w-xl text-[13.5px] leading-relaxed text-ink-secondary">
          {current.length
            ? `${current[0]!.arrivedOn ? 'You are at' : 'You are due at'} ${propertyName(current[0]!.propertyId)}.`
            : upcoming.length
              ? `Your agreement begins ${mediumDate(upcoming[0]!.start)}.`
              : `You have no current agreement with ${landlord}.`}
          {total > 0
            ? ` You owe ${money(total)}.`
            : ' You owe nothing.'}
          {credit > 0 && ` ${landlord} owes you ${money(credit)}.`}
        </p>

        {/* --------------------------- what is owed --------------------- */}
        <section className="mt-8" aria-labelledby="portal-charges">
          <h2 id="portal-charges" className="mb-3 flex items-center gap-2 text-[15px] font-semibold text-ink">
            <Receipt size={16} className="text-accent-text" /> What you owe
          </h2>

          {owing.length === 0 ? (
            <Card className="card-pad">
              <EmptyState
                icon={<ShieldCheck size={20} />}
                title="Nothing to pay"
                body="Rent and other charges appear here when they are due."
              />
            </Card>
          ) : (
            <Card className="overflow-hidden">
              <div className="border-b border-line bg-surface-inset/50 px-5 py-3.5 sm:px-6">
                <p className="tnum font-display text-[22px] font-semibold text-ink">{money(total)}</p>
                <p className="mt-0.5 text-[12px] text-ink-muted">
                  across {owing.length} {owing.length === 1 ? 'charge' : 'charges'}
                  {overdue.length ? ` · ${overdue.length} past its due date` : ''}
                </p>
              </div>
              <motion.ul variants={listVariants} initial="initial" animate="animate" className="divide-y divide-[rgb(var(--c-border))]">
                {owing.map((invoice) => (
                  <motion.li key={invoice.id} variants={itemVariants} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3.5 sm:px-6">
                    <span className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                      <span className="block text-[13.5px] font-medium text-ink">{invoice.memo}</span>
                      <span className="block text-[11.5px] text-ink-muted">
                        {propertyName(invoice.propertyId)} · {invoice.number}
                      </span>
                    </span>
                    <span className="mr-auto sm:mr-0 sm:text-right">
                      <span className="tnum block text-[13.5px] font-medium text-ink">
                        {money(invoice.amount - invoice.paidAmount)}
                      </span>
                      <span className="block text-[11.5px] text-ink-muted">{dueWording(invoice.dueOn, today)}</span>
                    </span>
                    <InvoiceChip status={invoice.status} />
                    <Button size="sm" variant="ghost" icon={<Printer size={14} />} onClick={() => printInvoice(invoice, me, property(invoice.propertyId), state.business)}>
                      <span className="sr-only">Print {invoice.number}</span>
                    </Button>
                  </motion.li>
                ))}
              </motion.ul>
              <div className="border-t border-line px-5 py-4 text-[13px] leading-relaxed text-ink-secondary sm:px-6">
                <p className="font-medium text-ink">How to pay</p>
                <p className="mt-1 whitespace-pre-line">
                  {state.business.paymentDetails || `Pay ${landlord} the way you agreed.`}
                </p>
                <p className="mt-2 text-[12px] text-ink-muted">
                  Put the invoice number with your payment. Your receipt appears below once {landlord} records it.
                </p>
              </div>
            </Card>
          )}
        </section>

        {/* --------------------------- receipts ------------------------- */}
        {received.length > 0 && (
          <section className="mt-8" aria-labelledby="portal-receipts">
            <h2 id="portal-receipts" className="mb-3 flex items-center gap-2 text-[15px] font-semibold text-ink">
              <ShieldCheck size={16} className="text-accent-text" /> What you have paid
            </h2>
            <Card className="overflow-hidden">
              <ul className="divide-y divide-[rgb(var(--c-border))]">
                {receipts.rows.map(({ entry, invoice }) => {
                  const back = entry.kind === 'refund' || invoice.type === 'credit_note'
                  return (
                    <li key={entry.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3.5 sm:px-6">
                      <span className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                        <span className="block text-[13.5px] font-medium text-ink">{back ? 'Returned to you: ' : ''}{invoice.memo}</span>
                        <span className="block text-[12px] text-ink-muted">
                          {mediumDate(entry.paidOn)} · {PAYMENT_METHOD_LABEL[entry.method]} · {entry.number}
                        </span>
                      </span>
                      <span className="tnum mr-auto text-[13.5px] font-medium text-ink sm:mr-0">{money(entry.amount)}</span>
                      <Button size="sm" variant="ghost" icon={<Printer size={14} />} onClick={() => printReceipt(entry, invoice, me, property(invoice.propertyId), state.business)}>
                        Receipt
                      </Button>
                    </li>
                  )
                })}
              </ul>
              {receipts.more}
            </Card>
          </section>
        )}

        {/* --------------------------- repairs -------------------------- */}
        <section className="mt-8" aria-labelledby="portal-repairs">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 id="portal-repairs" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
              <Wrench size={16} className="text-accent-text" /> Repairs
            </h2>
            {home && <Button size="sm" variant="secondary" onClick={() => setReporting(true)}>Report a problem</Button>}
          </div>
          <Card className="overflow-hidden">
            {state.maintenance.length === 0 ? (
              <EmptyState icon={<Wrench size={20} />} title="Nothing reported" body={home ? 'Tell us when something breaks, and follow it here.' : 'Problems you report during an agreement appear here.'} />
            ) : (
              <ul className="divide-y divide-[rgb(var(--c-border))]">
                {state.maintenance.map((job) => (
                  <li key={job.id} className="px-5 py-3.5 sm:px-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[13.5px] font-medium text-ink">{job.title}</p>
                      <MaintenanceChip status={job.status} />
                    </div>
                    <p className="mt-0.5 text-[12px] text-ink-muted">
                      {propertyName(job.propertyId)} · reported {mediumDate(job.reportedOn)}
                      {job.completedOn ? ` · finished ${mediumDate(job.completedOn)}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>

        {/* --------------------------- agreements ----------------------- */}
        <section className="mt-8" aria-labelledby="portal-stays">
          <h2 id="portal-stays" className="mb-3 flex items-center gap-2 text-[15px] font-semibold text-ink">
            <CalendarDays size={16} className="text-accent-text" /> Your agreements
          </h2>

          {current.length === 0 && upcoming.length === 0 && past.length === 0 ? (
            <Card className="card-pad">
              <EmptyState
                icon={<CalendarDays size={20} />}
                title="Nothing on file yet"
                body={`Your agreement appears here once ${landlord} opens it.`}
              />
            </Card>
          ) : (
            <div className="grid gap-3">
              {[...current, ...upcoming].map((booking) => (
                <Stay
                  key={booking.id} booking={booking} name={propertyName(booking.propertyId)} today={today}
                  held={depositPosition(state.invoices.filter((i) => i.bookingId === booking.id)).held}
                />
              ))}
              {past.length > 0 && <PastStays stays={past} propertyName={propertyName} />}
            </div>
          )}
        </section>

        {/* --------------------------- documents ------------------------ */}
        <section className="mt-8" aria-labelledby="portal-docs">
          <h2 id="portal-docs" className="mb-3 flex items-center gap-2 text-[15px] font-semibold text-ink">
            <FileText size={16} className="text-accent-text" /> Your documents
          </h2>
          <Card className="overflow-hidden">
            {(me?.idDocuments ?? []).length === 0 ? (
              <div className="card-pad">
                <EmptyState
                  icon={<FileText size={20} />}
                  title="No documents on file"
                  body={`Papers ${landlord} keeps for you, such as a signed agreement, appear here.`}
                />
              </div>
            ) : (
              <ul className="divide-y divide-[rgb(var(--c-border))]">
                {(me?.idDocuments ?? []).map((doc) => (
                  <li key={doc.id} className="flex items-center gap-3 px-5 py-3.5 sm:px-6">
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-surface-inset text-ink-muted" aria-hidden>
                      <FileText size={15} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] text-ink">{doc.name}</span>
                      <span className="block text-[11.5px] text-ink-muted">
                        {DOCUMENT_CATEGORY_LABEL[doc.category]} · added {mediumDate(doc.uploadedAt)}
                      </span>
                    </span>
                    {doc.hasFile && (
                      <a
                        href={api.documentUrl(doc.id)} download
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-accent-text hover:bg-surface-inset"
                      >
                        <Download size={14} /> Download<span className="sr-only"> {doc.name}</span>
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>

        <ChangePassword />

        <p className="mt-8 text-[12px] leading-relaxed text-ink-muted">
          Only you and {landlord} can see this page. If something looks wrong,
          {contact.length ? ` contact them on ${contact.join(' or ')}.` : ' speak to them and they can correct it.'}
        </p>
      </main>

      {home && <ReportModal open={reporting} onClose={() => setReporting(false)} homes={[...current, ...upcoming]} name={propertyName} />}
      <Toaster toasts={toasts} onDismiss={dismissToast} />
    </div>
  )
}

/* ------------------------------ pieces ----------------------------- */

function Stay({ booking, name, today, held }: { booking: Booking; name: string; today: string; held: number }) {
  const running = !!booking.arrivedOn
  const ends = booking.end
  const daysLeft = ends ? daysBetween(today, ends) : null

  return (
    <Card className="card-pad">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[14px] font-semibold text-ink">
            <MapPin size={14} className="shrink-0 text-ink-muted" /> {name}
          </p>
          <p className="mt-1 text-[12.5px] text-ink-secondary">
            {mediumDate(booking.start)}
            {ends ? ` to ${mediumDate(ends)}` : ', no end date'}
          </p>
        </div>
        <Chip className={running ? 'bg-status-good-soft text-status-good-ink' : 'bg-status-info-soft text-status-info-ink'}>
          {running ? 'Current' : 'Upcoming'}
        </Chip>
      </div>

      <dl className="mt-4 grid gap-3 sm:grid-cols-3">
        <Detail label={booking.mode === 'short_stay' ? 'Nightly rate' : 'Monthly rent'} value={money(booking.rate)} />
        {held > 0 && <Detail label="Deposit held for you" value={money(held)} />}
        {daysLeft !== null && daysLeft >= 0 && (
          <Detail
            label="Ends in"
            value={daysLeft === 0 ? 'Today' : `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`}
          />
        )}
        {booking.noticeDays > 0 && <Detail label="Notice period" value={`${booking.noticeDays} days`} />}
      </dl>

    </Card>
  )
}

function PastStays({
  stays, propertyName,
}: { stays: Booking[]; propertyName: (id: string) => string }) {
  const [open, setOpen] = useState(false)
  return (
    <Card className="overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-5 py-3.5 text-left text-[13.5px] font-medium text-ink-secondary transition-colors hover:bg-surface-inset/60 hover:text-ink sm:px-6"
      >
        {stays.length} past {stays.length === 1 ? 'stay' : 'stays'}
        <span className="ml-auto text-[12px] text-ink-muted">{open ? 'Hide' : 'Show'}</span>
      </button>
      {open && (
        <ul className="divide-y divide-[rgb(var(--c-border))] border-t border-line">
          {stays.map((booking) => (
            <li key={booking.id} className="flex flex-wrap items-center gap-3 px-5 py-3 sm:px-6">
              <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                {propertyName(booking.propertyId)}
              </span>
              <span className="text-[12px] text-ink-muted">
                {mediumDate(booking.start)}{booking.departedOn ?? booking.end ? ` to ${mediumDate((booking.departedOn ?? booking.end)!)}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

const Detail = ({ label, value }: { label: string; value: string }) => (
  <div>
    <dt className="text-[12px] text-ink-muted">{label}</dt>
    <dd className="tnum mt-0.5 text-[14px] font-medium text-ink">{value}</dd>
  </div>
)

/** Telling the landlord something needs fixing. It lands on their board. */
function ReportModal({
  open, onClose, homes, name,
}: { open: boolean; onClose: () => void; homes: Booking[]; name: (id: string) => string }) {
  const { busy, run } = useSave()
  const blank = {
    propertyId: homes[0]?.propertyId ?? '', title: '', description: '',
    category: 'plumbing' as MaintenanceCategory, urgent: false,
  }
  const [draft, setDraft] = useState(blank)
  const places = [...new Set(homes.map((b) => b.propertyId))]

  const send = async () => {
    const ok = await run(
      () => api.reportRepair({ ...draft, title: draft.title.trim(), description: draft.description.trim() }),
      { title: 'Problem reported', body: 'You can follow it on this page.' },
    )
    if (ok) { setDraft(blank); onClose() }
  }

  return (
    <Modal
      open={open} onClose={onClose} title="Report a problem"
      subtitle="If anybody is in danger, call the emergency services first."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => { void send() }} disabled={busy || !draft.title.trim()}>
            {busy ? 'Sending…' : 'Report it'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="What is wrong?" id="rp-title">
          <Input id="rp-title" value={draft.title} maxLength={120} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="The kitchen tap is leaking" />
        </Field>
        {places.length > 1 && (
          <Field label="Where?" id="rp-place">
            <Select id="rp-place" value={draft.propertyId} onChange={(e) => setDraft({ ...draft, propertyId: e.target.value })}>
              {places.map((id) => <option key={id} value={id}>{name(id)}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Kind of problem" id="rp-kind">
          <Select id="rp-kind" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as MaintenanceCategory })}>
            {MAINTENANCE_CATEGORIES.map((c) => <option key={c} value={c}>{MAINTENANCE_CATEGORY_LABEL[c]}</option>)}
          </Select>
        </Field>
        <Field label="Anything that would help" id="rp-more" hint="When it started, and when somebody can come in.">
          <Textarea id="rp-more" value={draft.description} maxLength={2000} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        </Field>
        <label className="flex min-h-[44px] items-center gap-3 text-[13.5px] text-ink">
          <input type="checkbox" className="h-5 w-5 accent-[rgb(var(--c-accent))]" checked={draft.urgent} onChange={(e) => setDraft({ ...draft, urgent: e.target.checked })} />
          It is urgent: water, power, a lock, or anything unsafe
        </label>
      </div>
    </Modal>
  )
}

/** The one thing a tenant can change here: how they get in. */
function ChangePassword() {
  const { state, toast } = useStore()
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (next.length < 10 || busy) return
    setBusy(true)
    setProblem(null)
    try {
      await auth.changePassword(current, next)
      toast({
        title: 'Password changed',
        body: 'Every other device you were signed in on has been signed out.',
        tone: 'success',
      })
      setOpen(false)
      setCurrent('')
      setNext('')
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mt-8">
      <Card className="card-pad">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
              <KeyRound size={16} className="text-accent-text" /> Your sign-in
            </h2>
            <p className="mt-1 text-[12.5px] text-ink-secondary">
              {state.member?.email}
            </p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => setOpen((o) => !o)}>
            {open ? 'Cancel' : 'Change password'}
          </Button>
        </div>

        {open && (
          <form onSubmit={submit} className="mt-5 grid gap-4">
            {state.hasPassword && (
              <Field label="Current password" id="pt-current">
                <Input
                  id="pt-current" type="password" autoComplete="current-password"
                  value={current} onChange={(e) => setCurrent(e.target.value)}
                />
              </Field>
            )}
            <Field label="New password" id="pt-next" hint="At least 10 characters.">
              <Input
                id="pt-next" type="password" autoComplete="new-password"
                value={next} onChange={(e) => setNext(e.target.value)}
              />
            </Field>
            {problem && (
              <p role="alert" className="text-[12.5px] text-status-critical-ink">{problem}</p>
            )}
            <Button type="submit" variant="primary" disabled={next.length < 10 || busy}>
              {busy ? 'Saving…' : 'Change password'}
            </Button>
          </form>
        )}
      </Card>
    </section>
  )
}

/* ------------------------------ wording ---------------------------- */

function greeting() {
  const hour = new Date().getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

/** "Due in 4 days" reads better than a date somebody has to subtract from. */
function dueWording(dueOn: string, today: string) {
  const gap = daysBetween(today, dueOn)
  if (gap < 0) return `${Math.abs(gap)} ${Math.abs(gap) === 1 ? 'day' : 'days'} overdue`
  if (gap === 0) return 'Due today'
  if (gap === 1) return 'Due tomorrow'
  if (gap <= 30) return `Due in ${gap} days`
  return `Due ${mediumDate(dueOn)}`
}
