import { useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  Building2, FilePlus2, FileText, Mail, MessageSquare, NotebookPen,
  Pencil, Phone, Printer, Receipt, Send, Trash2, Users,
} from 'lucide-react'
import { PageHeader } from '../components/layout/PageHeader.js'
import {
  Avatar, Button, ButtonLink, Card, CardHeader, Chip, EmptyState, InvoiceChip, Meter, StatusChip, Tabs,
  Textarea, cx, pressable, usePages,
} from '../components/ui'
import { Documents } from '../components/Documents.js'
import { api } from '../lib/api.js'
import { depositPosition, outstandingOn, receivable, receivedOn } from '../lib/derive.js'
import { printClientStatement } from '../lib/print.js'
import { useStore } from '../lib/store.js'
import { ClientFormModal } from '../components/forms/ClientFormModal.js'
import { BookingFormModal } from '../components/forms/BookingFormModal.js'
import { ConfirmDelete } from '../components/forms/ConfirmDelete.js'
import { can } from '../lib/rbac.js'
import { mediumDate, money, relativeDay, shortDate } from '../lib/format.js'
import { itemVariants, listVariants } from '../lib/motion.js'
import { BOOKING_STATUS_LABEL, PAYMENT_METHOD_LABEL, titleOf } from '../lib/labels.js'

/* Links dressed as the buttons beside them: they open the phone or mail app. */
const LINK = 'inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-line bg-surface-card px-4 text-[13.5px] font-medium text-ink hover:border-line-strong sm:h-10'

type Tab = 'overview' | 'agreements' | 'payments' | 'documents' | 'communications'

export default function ClientDetail() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const { state, save } = useStore()
  const [tab, setTab] = useState<Tab>('overview')
  const [note, setNote] = useState('')
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  /* Which property an agreement is being opened on, from the list below. */
  const [letting, setLetting] = useState<string | null>(null)

  const client = state.clients.find((c) => c.id === id)
  const bookings = useMemo(
    () => state.bookings.filter((b) => b.clientId === id).sort((a, b) => (a.start < b.start ? 1 : -1)),
    [state.bookings, id],
  )
  const invoices = useMemo(
    () => state.invoices.filter((i) => i.clientId === id).sort((a, b) => (a.dueOn < b.dueOn ? 1 : -1)),
    [state.invoices, id],
  )
  const page = usePages(invoices)

  if (!client) {
    return (
      <Card>
        <EmptyState icon={<Users size={22} />} title="Client not found" body="That client record is no longer available." action={<ButtonLink to="/clients">Back to clients</ButtonLink>} />
      </Card>
    )
  }

  const properties = client.propertyIds.map((pid) => state.properties.find((p) => p.id === pid)).filter(Boolean)
  /* Linked, but with no agreement behind them — so nothing is being
     charged for them, whatever the asking price beside them says. */
  const unbilled = properties.filter((p) => !bookings.some((b) => b.propertyId === p!.id))
  const paid = receivedOn(invoices)
  const outstanding = outstandingOn(invoices)
  const held = depositPosition(invoices).held
  const overdue = invoices.filter((i) => receivable(i) && i.status === 'overdue').length
  /* Of the charges that have fallen due, how many were settled by their
     date. A charge paid three months late is paid, and it was not on time. */
  const fell = invoices.filter((i) => receivable(i) && i.status !== 'upcoming' && (i.status === 'paid' || i.status === 'overdue'))
  const onTime = fell.filter((i) => i.status === 'paid' && (!i.paidOn || i.paidOn <= i.dueOn)).length
  const reliability = fell.length ? (onTime / fell.length) * 100 : null
  const owns = state.properties.filter((p) => p.landlordId === client.id)

  const addNote = async () => {
    if (!note.trim()) return
    if (await save(() => api.addNote(client.id, note.trim()), { title: 'Note added' })) setNote('')
  }

  const tabs: Array<{ value: Tab; label: string; count?: number }> = [
    { value: 'overview', label: 'Overview' },
    { value: 'agreements', label: 'Agreements', count: bookings.length },
    ...(can(state.role, 'view:payments') ? [{ value: 'payments' as Tab, label: 'Payments', count: invoices.length }] : []),
    { value: 'documents', label: 'Documents', count: client.idDocuments.length },
    { value: 'communications', label: 'History', count: client.communications.length },
  ]

  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: 'Clients', to: '/clients' }, { label: client.name }]}
        title={client.name}
        description={`${client.kind === 'corporate' ? 'Corporate account' : client.kind === 'guest' ? 'Short-stay guest' : client.kind === 'owner' ? 'Property owner' : 'Tenant'} · on file since ${mediumDate(client.since)}${client.nationality ? ` · ${client.nationality}` : ''}`}
        actions={
          <>
            {can(state.role, 'edit:clients') && (
              <>
                <Button variant="secondary" icon={<Pencil size={15} />} onClick={() => setEditing(true)}>Edit</Button>
                <Button variant="secondary" icon={<Trash2 size={15} />} onClick={() => setRemoving(true)}>Delete</Button>
              </>
            )}
            {/* Real links rather than a composer Altier does not have: the
                phone and mail apps already on the device do this better,
                and a button that only announces itself is worse than none. */}
            {client.phone && (
              <a href={`tel:${client.phone.replace(/[^+\d]/g, '')}`} className={LINK}><Phone size={15} aria-hidden /> Call</a>
            )}
            {client.email && (
              <a href={`mailto:${client.email}`} className={LINK}><Mail size={15} aria-hidden /> Email</a>
            )}
            {can(state.role, 'view:payments') && invoices.length > 0 && (
              <Button variant="secondary" icon={<Printer size={15} />} onClick={() => printClientStatement(client, invoices, state.properties, state.business)}>Statement</Button>
            )}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-4">
        <Card className="card-pad lg:col-span-1">
          <div className="flex items-center gap-3">
            <Avatar name={client.name} size={52} tone="obsidian" />
            <div className="min-w-0">
              <p className="truncate text-[15px] font-semibold text-ink">{client.name}</p>
              <p className="mt-0.5 text-[12px] capitalize text-ink-muted">{client.status}</p>
            </div>
          </div>
          <dl className="mt-5 space-y-3 border-t border-line pt-4 text-[12.5px]">
            <div><dt className="text-ink-muted">Email</dt><dd className="mt-0.5 truncate text-ink-secondary">{client.email || 'Not given'}</dd></div>
            <div><dt className="text-ink-muted">Phone</dt><dd className="mt-0.5 text-ink-secondary">{client.phone || 'Not given'}</dd></div>
            <div><dt className="text-ink-muted">Emergency contact</dt><dd className="mt-0.5 text-ink-secondary">{client.emergencyContact || 'Not given'}</dd></div>
          </dl>
        </Card>

        {can(state.role, 'view:payments') && <motion.div variants={listVariants} initial="initial" animate="animate" className="grid gap-4 sm:grid-cols-3 lg:col-span-3">
          <motion.div variants={itemVariants} className="card card-pad">
            <p className="text-[12.5px] font-medium text-ink-secondary">Paid so far</p>
            <p className="tnum mt-2 truncate text-[22px] xl:text-[25px] font-semibold leading-none text-ink">{money(paid)}</p>
            <p className="mt-2 text-[12px] text-ink-muted">{held > 0 ? `And ${money(held)} held as a deposit` : 'Less refunds. No deposit held.'}</p>
          </motion.div>
          <motion.div variants={itemVariants} className="card card-pad">
            <p className="text-[12.5px] font-medium text-ink-secondary">{outstanding < 0 ? 'Owed to them' : 'Outstanding'}</p>
            <p className={cx('tnum mt-2 truncate text-[22px] xl:text-[25px] font-semibold leading-none', outstanding > 0 ? 'text-status-critical-ink' : 'text-ink')}>{money(Math.abs(outstanding))}</p>
            <p className="mt-2 text-[12px] text-ink-muted">{overdue} charge{overdue === 1 ? '' : 's'} overdue</p>
          </motion.div>
          <motion.div variants={itemVariants} className="card card-pad">
            <p className="text-[12.5px] font-medium text-ink-secondary">Paid on time</p>
            <p className="tnum mt-2 truncate text-[22px] xl:text-[25px] font-semibold leading-none text-ink">{reliability === null ? '—' : `${reliability.toFixed(0)}%`}</p>
            {reliability === null
              ? <p className="mt-2 text-[12px] text-ink-muted">Nothing has fallen due yet</p>
              : <Meter className="mt-3" value={reliability} tone={reliability > 90 ? 'good' : reliability > 70 ? 'accent' : 'critical'} label="Paid on time" />}
          </motion.div>
        </motion.div>}
      </div>

      <div className="mt-6">
        <Tabs<Tab> ariaLabel="Client sections" value={tab} onChange={setTab} tabs={tabs} />
      </div>

      <motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }} className="mt-5">
        {tab === 'overview' && (
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader
                title="Properties"
                subtitle={properties.length === 0 ? undefined : unbilled.length
                  ? `${properties.length} linked · ${unbilled.length} with no agreement, so nothing is being charged for ${unbilled.length === 1 ? 'it' : 'them'}`
                  : `${properties.length} linked, each with an agreement behind it`}
              />
              {properties.length === 0 ? (
                <EmptyState
                  icon={<Building2 size={20} />}
                  title="No properties linked"
                  body="Opening an agreement links a property to this client and starts the charges. A link can also be made by hand from Edit, which records an interest without billing for it."
                />
              ) : (
                <ul className="mt-3 divide-y divide-[rgb(var(--c-border))]">
                  {properties.map((p) => {
                    /* An agreement is what turns a link into money. Without
                       one this is a note that these two are connected —
                       worth recording, and worth being plain that it is
                       not a tenancy, since the rent is right there beside
                       it and reads like a bill. */
                    const live = bookings.find((b) => b.propertyId === p!.id
                      && b.status !== 'completed' && b.status !== 'cancelled')
                    const past = bookings.find((b) => b.propertyId === p!.id)
                    return (
                      <li key={p!.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5 sm:px-6">
                        <Link to={`/properties/${p!.id}`} className="min-w-0 flex-1">
                          <span className="block truncate text-[13.5px] font-medium text-ink hover:text-accent-text">{p!.name}</span>
                          <span className="block truncate text-[12px] text-ink-muted">
                            {p!.address.district} · {money(p!.price)}{p!.mode === 'short_stay' ? '/night' : '/month'} asking
                          </span>
                        </Link>

                        {live ? (
                          <span className="text-right">
                            <span className="tnum block text-[12.5px] font-medium text-ink">
                              {money(live.rate)}{live.mode === 'short_stay' ? '/night' : '/month'}
                            </span>
                            <span className="block text-[11.5px] text-ink-muted">
                              {live.reference} · {live.arrivedOn ? 'checked in' : 'not yet arrived'}
                            </span>
                          </span>
                        ) : past ? (
                          <Chip className="bg-surface-inset text-ink-muted">Past agreement</Chip>
                        ) : (
                          <>
                            <Chip className="bg-surface-inset text-ink-muted">Not charged</Chip>
                            {can(state.role, 'edit:bookings') && (
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<FilePlus2 size={13} />}
                                onClick={() => setLetting(p!.id)}
                              >
                                Open agreement
                              </Button>
                            )}
                          </>
                        )}
                        <StatusChip status={p!.status} />
                      </li>
                    )
                  })}
                </ul>
              )}
            </Card>

            <Card className="card-pad">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink"><NotebookPen size={15} className="text-ink-muted" /> Internal notes</h3>
              <p className="mt-3 rounded-xl border border-line bg-surface-inset/60 p-3.5 text-[13px] leading-relaxed text-ink-secondary">{client.notes || 'Nothing written yet.'}</p>
              {can(state.role, 'edit:clients') && (
                <div className="mt-4">
                  <label htmlFor="new-note" className="text-[12px] font-medium text-ink-secondary">Add a note</label>
                  <Textarea id="new-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Your team sees this. The client does not." className="mt-1.5" />
                  <Button variant="primary" size="sm" className="mt-2.5" icon={<Send size={13} />} onClick={() => { void addNote() }} disabled={!note.trim()}>
                    Save note
                  </Button>
                </div>
              )}
            </Card>
          </div>
        )}

        {tab === 'overview' && owns.length > 0 && can(state.role, 'view:financials') && (
          <Card className="mt-4">
            <CardHeader
              title="Properties they own" subtitle={`${owns.length} managed for them. Their statement of rent, fees and costs is in Reports.`}
              action={<ButtonLink size="sm" to={`/reports?landlord=${client.id}`}>Owner statement</ButtonLink>}
            />
            <ul className="mt-3 divide-y divide-[rgb(var(--c-border))]">
              {owns.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-5 py-3 sm:px-6">
                  <Link to={`/properties/${p.id}`} className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink hover:text-accent-text">{p.name}</Link>
                  <span className="text-[12.5px] text-ink-muted">{p.managementFeePct}% fee</span>
                  <StatusChip status={p.status} />
                </li>
              ))}
            </ul>
          </Card>
        )}

        {tab === 'agreements' && (
          <Card className="overflow-hidden">
            <CardHeader title="Leases & bookings" subtitle="Every agreement this client holds or has held" />
            {bookings.length === 0 ? (
              <EmptyState icon={<FileText size={20} />} title="No agreements" body="Nothing has been signed with this client yet." />
            ) : (
              <div className="scroll-x mt-3">
                <table className="w-full min-w-[720px] text-left text-[13px]">
                  <thead className="text-ink-muted">
                    <tr className="border-y border-line bg-surface-inset/50">
                      <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Reference</th>
                      <th scope="col" className="px-4 py-2.5 font-medium">Property</th>
                      <th scope="col" className="px-4 py-2.5 font-medium">Model</th>
                      <th scope="col" className="px-4 py-2.5 font-medium">Term</th>
                      <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                      <th scope="col" className="px-5 py-2.5 text-right font-medium sm:px-6">Rate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[rgb(var(--c-border))]">
                    {bookings.map((b) => {
                      const p = state.properties.find((x) => x.id === b.propertyId)
                      return (
                        <tr key={b.id} {...pressable(() => navigate(`/bookings?booking=${b.id}`), `Open ${b.reference}`)} className="cursor-pointer transition-colors hover:bg-surface-inset/60">
                          <td className="px-5 py-3 font-medium text-ink sm:px-6">{b.reference}</td>
                          <td className="px-4 py-3">
                            <Link to={`/properties/${b.propertyId}`} className="text-ink-secondary hover:text-accent-text">{p?.name}</Link>
                          </td>
                          <td className="px-4 py-3 text-ink-secondary">{b.mode === 'short_stay' ? 'Short stay' : b.mode === 'rental' ? 'Open-ended rental' : 'Fixed-term lease'}</td>
                          <td className="px-4 py-3 text-ink-secondary">
                            {shortDate(b.start)} – {b.end ? shortDate(b.end) : <span className="text-accent-text">open-ended</span>}
                          </td>
                          <td className="px-4 py-3">
                            <Chip className={
                              b.status === 'in_progress' ? 'bg-accent-soft text-accent-ink'
                                : b.status === 'upcoming' ? 'bg-status-info-soft text-status-info-ink'
                                  : b.status === 'cancelled' ? 'bg-status-critical-soft text-status-critical-ink'
                                    : 'bg-surface-inset text-ink-secondary'
                            }>
                              {BOOKING_STATUS_LABEL[b.status]}
                            </Chip>
                          </td>
                          <td className="tnum px-5 py-3 text-right font-semibold text-ink sm:px-6">
                            {money(b.rate)}<span className="ml-1 text-[11px] font-normal text-ink-muted">{b.mode === 'short_stay' ? '/n' : '/m'}</span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}

        {tab === 'payments' && (
          <Card className="overflow-hidden">
            <CardHeader title="Payment history" subtitle={`${invoices.length} charge${invoices.length === 1 ? '' : 's'} · ${money(Math.abs(outstanding))} ${outstanding < 0 ? 'owed to them' : 'outstanding'}`} />
            {invoices.length === 0 && <EmptyState icon={<Receipt size={20} />} title="No charges" body="Charges appear when an agreement is opened for them." />}
            {invoices.length > 0 && <div className="scroll-x mt-3">
              <table className="w-full min-w-[720px] text-left text-[13px]">
                <thead className="text-ink-muted">
                  <tr className="border-y border-line bg-surface-inset/50">
                    <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Invoice</th>
                    <th scope="col" className="px-4 py-2.5 font-medium">Memo</th>
                    <th scope="col" className="px-4 py-2.5 font-medium">Due</th>
                    <th scope="col" className="px-4 py-2.5 font-medium">Method</th>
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
                      <td className="px-4 py-3 text-ink-secondary">{i.method ? titleOf(i.method, PAYMENT_METHOD_LABEL) : '—'}</td>
                      <td className="px-4 py-3"><InvoiceChip status={i.status} /></td>
                      <td className="tnum px-5 py-3 text-right font-semibold text-ink sm:px-6">{i.type === 'credit_note' ? '− ' : ''}{money(i.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {page.more}
            </div>}
          </Card>
        )}

        {tab === 'documents' && (
          <Documents owner="clients" id={client.id} documents={client.idDocuments} canEdit={can(state.role, 'edit:clients')} />
        )}

        {tab === 'communications' && (
          <Card>
            <CardHeader title="History" subtitle="Notes, reminders and what happened on their account" />
            {client.communications.length === 0 && <EmptyState icon={<MessageSquare size={20} />} title="Nothing yet" body="Notes you add and reminders you send are kept here." />}
            <ol className="mt-4 px-5 pb-6 sm:px-6">
              {client.communications.map((c, i, arr) => (
                <li key={c.id} className="relative flex gap-4 pb-5 last:pb-0">
                  <span className="relative flex flex-col items-center">
                    <span className={cx(
                      'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ring-4 ring-[rgb(var(--c-surface-card))]',
                      c.direction === 'inbound' ? 'bg-accent-soft text-accent-ink' : 'bg-surface-inset text-ink-secondary',
                    )}>
                      {c.channel === 'call' ? <Phone size={13} /> : c.channel === 'note' ? <NotebookPen size={13} /> : c.channel === 'sms' ? <MessageSquare size={13} /> : <Mail size={13} />}
                    </span>
                    {i < arr.length - 1 && <span className="mt-1 w-px flex-1 bg-line" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-[13.5px] font-medium text-ink">{c.subject}</p>
                      <p className="text-[11.5px] text-ink-muted">{shortDate(c.at)} · {relativeDay(c.at)}</p>
                    </div>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-ink-secondary">{c.preview}</p>
                    <p className="mt-1.5 text-[11.5px] capitalize text-ink-muted">{[c.channel, c.author].filter(Boolean).join(' · ')}</p>
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        )}
      </motion.div>
      <ClientFormModal open={editing} onClose={() => setEditing(false)} client={client} />

      {/* Opened from a property in the list, so it already knows which
          unit and which client — and takes its rent from the property. */}
      <BookingFormModal
        open={!!letting}
        onClose={() => setLetting(null)}
        propertyId={letting ?? undefined}
        clientId={client.id}
      />

      <ConfirmDelete
        open={removing}
        onClose={() => setRemoving(false)}
        title="Delete this client"
        subject={bookings.length || invoices.length
          ? `${client.name} has history on this portfolio, so the record is kept rather than deleted.`
          : `${client.name} will be removed from the portfolio.`}
        blockers={[
          bookings.length && `${bookings.length} agreements reference them`,
          invoices.length && `${invoices.length} charges reference them`,
        ].filter(Boolean) as string[]}
        alternative={client.status === 'past' ? undefined : {
          label: 'Mark as past',
          onSelect: () => { void save(() => api.updateClient({ ...client, status: 'past' }), { title: `${client.name} marked as past` }) },
        }}
        confirmLabel="Delete client"
        onConfirm={async () => {
          const ok = await save(() => api.deleteClient(client.id), { title: `${client.name} deleted` })
          if (ok) navigate('/clients')
          return ok
        }}
      />

    </>
  )
}
