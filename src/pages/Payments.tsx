import { useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { Link, useSearchParams } from 'react-router-dom'
import {
  BellRing, Download, Plus, Printer, Receipt, Search, TriangleAlert,
} from 'lucide-react'
import { PageHeader } from '../components/layout/PageHeader.js'
import { BarList, ChartFrame, VIZ } from '../components/charts'
import {
  Avatar, Button, ButtonLink, Card, Drawer, EmptyState, InvoiceChip, SearchInput,
  INVOICE_STATUS_META, SegmentedControl, Select, cx, pressable, usePages,
} from '../components/ui'
import {
  ChargeModal, ExpenseModal, PaymentModal, RemindModal, VoidPaymentModal, WaiveModal,
} from '../components/forms/MoneyForms.js'
import { ExpensesView, ReceiptsView } from '../components/MoneyLists.js'
import { useStore, useLookups } from '../lib/store.js'
import { can } from '../lib/rbac.js'
import { TODAY, addDays, daysBetween, iso } from '../lib/dates.js'
import { mediumDate, money, num, relativeDay, shortDate } from '../lib/format.js'
import { exportCsv } from '../lib/csv.js'
import { amountIn } from '../lib/money.js'
import { ageingBuckets, cashBetween, chargeSign, computeKpis, outstandingOn, refundableOn } from '../lib/derive.js'
import { printInvoice, printReceipt } from '../lib/print.js'
import { itemVariants, listVariants } from '../lib/motion.js'
import type { ChargeType, Invoice, InvoiceStatus, PaymentEntry } from '../lib/types.js'
import { CHARGE_TYPE_LABEL, PAYMENT_METHOD_LABEL } from '../lib/labels.js'

export default function Payments() {
  const { state, toast } = useStore()
  const { propertyById, clientById, invoiceById } = useLookups()
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState('')
  const [type, setType] = useState<'all' | ChargeType>('all')
  const [sort, setSort] = useState<'due-asc' | 'due-desc' | 'amount-desc'>('due-desc')
  /* By id, so the panel shows the charge as it is now and not as it was
     when it was opened. */
  const [openId, setOpenId] = useState<string | null>(null)
  const openInvoice = openId ? invoiceById(openId) ?? null : null
  const setOpenInvoice = (inv: Invoice | null) => setOpenId(inv?.id ?? null)
  const [paying, setPaying] = useState<Invoice | null>(null)
  const [reminding, setReminding] = useState<Invoice | null>(null)
  const [waiving, setWaiving] = useState<Invoice | null>(null)
  const [voiding, setVoiding] = useState<PaymentEntry | null>(null)
  const [charging, setCharging] = useState(false)
  const [spending, setSpending] = useState(false)
  const mayEdit = can(state.role, 'edit:payments')

  const view = (['receipts', 'expenses'].includes(params.get('view') ?? '') ? params.get('view') : 'charges') as 'charges' | 'receipts' | 'expenses'
  const setView = (v: string) => {
    const next = new URLSearchParams(params)
    if (v === 'charges') next.delete('view')
    else next.set('view', v)
    setParams(next, { replace: true })
  }

  const asked = params.get('status') ?? 'all'
  const status = (asked in INVOICE_STATUS_META ? asked : 'all') as 'all' | InvoiceStatus
  const setStatus = (s: string) => {
    const next = new URLSearchParams(params)
    if (s === 'all') next.delete('status')
    else next.set('status', s)
    setParams(next, { replace: true })
  }

  /* Deep link: /payments?invoice=i-4231 opens the record directly. */
  useEffect(() => {
    const id = params.get('invoice')
    if (!id) return
    setOpenId(id)
    const next = new URLSearchParams(params)
    next.delete('invoice')
    setParams(next, { replace: true })
  }, [params, setParams])

  const kpis = useMemo(
    () => computeKpis(state.properties, state.invoices, state.clients, state.maintenance),
    [state.properties, state.invoices, state.clients, state.maintenance],
  )
  const ageing = useMemo(() => ageingBuckets(state.invoices), [state.invoices])

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = state.invoices.filter((i) => {
      if (status !== 'all' && i.status !== status) return false
      if (type !== 'all' && i.type !== type) return false
      if (!q) return true
      const refs = (i.payments ?? []).map((x) => `${x.number} ${x.reference}`).join(' ')
      return `${i.number} ${i.memo} ${propertyById(i.propertyId)?.name ?? ''} ${clientById(i.clientId)?.name ?? ''} ${refs}`.toLowerCase().includes(q)
    })
    return [...filtered].sort((a, b) => {
      if (sort === 'amount-desc') return b.amount - a.amount
      if (sort === 'due-asc') return a.dueOn < b.dueOn ? -1 : 1
      return a.dueOn < b.dueOn ? 1 : -1
    })
  }, [state.invoices, propertyById, clientById, status, type, query, sort])
  const page = usePages(rows)

  const counts = useMemo(() => {
    const by = (s: InvoiceStatus) => state.invoices.filter((i) => i.status === s).length
    return { all: state.invoices.length, paid: by('paid'), pending: by('pending'), overdue: by('overdue'), upcoming: by('upcoming'), partial: by('partial') }
  }, [state.invoices])

  /* Money in less money sent back, on the days it moved. Deposits are the
     tenants' and are not in it. */
  const monthStart = `${iso(TODAY).slice(0, 7)}-01`
  const paidThisMonth = cashBetween(state.invoices, monthStart, iso(addDays(TODAY, 1)))
  const pending = state.invoices.filter((i) => i.status === 'pending' && i.type !== 'credit_note')

  const openClient = openInvoice ? clientById(openInvoice.clientId) : undefined
  const openProperty = openInvoice ? propertyById(openInvoice.propertyId) : undefined
  const refundable = openInvoice?.type === 'credit_note' ? refundableOn(openInvoice, state.invoices) : 0

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Payments & invoices"
        description="What has been charged, what has been paid, and what is still owing."
        actions={<>
          {mayEdit && view !== 'expenses' && (
            <Button variant="primary" icon={<Plus size={15} />} onClick={() => setCharging(true)}>Add a charge</Button>
          )}
          {mayEdit && view === 'expenses' && (
            <Button variant="primary" icon={<Plus size={15} />} onClick={() => setSpending(true)}>Record an expense</Button>
          )}
          {view === 'charges' && <Button
            variant="secondary"
            icon={<Download size={15} />}
            disabled={rows.length === 0}
            onClick={() => {
              /* What is on screen, not the whole ledger: the filters are
                 the point of the export. */
              const n = exportCsv('altier-charges', rows, [
                { header: 'Invoice', value: (i) => i.number },
                { header: 'Status', value: (i) => i.status },
                { header: 'Type', value: (i) => CHARGE_TYPE_LABEL[i.type] },
                { header: 'Client', value: (i) => clientById(i.clientId)?.name ?? '' },
                { header: 'Property', value: (i) => propertyById(i.propertyId)?.name ?? '' },
                { header: 'Issued', value: (i) => i.issuedOn },
                { header: 'Due', value: (i) => i.dueOn },
                /* Signed, so a credit note subtracts in a spreadsheet the
                   same way it subtracts on the screen. */
                { header: `Amount (${state.currency})`, value: (i) => amountIn(chargeSign(i.type) * i.amount) },
                { header: `Paid (${state.currency})`, value: (i) => amountIn(chargeSign(i.type) * i.paidAmount) },
                { header: `Outstanding (${state.currency})`, value: (i) => amountIn(chargeSign(i.type) * (i.amount - i.paidAmount)) },
                { header: 'Method', value: (i) => (i.method ? PAYMENT_METHOD_LABEL[i.method] : '') },
                { header: 'Receipts', value: (i) => (i.payments ?? []).filter((x) => !x.voided).map((x) => x.number).join(' ') },
                { header: 'Paid on', value: (i) => i.paidOn ?? '' },
                { header: 'Memo', value: (i) => i.memo },
              ])
              toast({ title: 'Export downloaded', body: `${num(n)} charges, as they are filtered here.`, tone: 'success' })
            }}
          >
            Export
          </Button>}
        </>}
      />

      <motion.div variants={listVariants} initial="initial" animate="animate" className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <motion.div variants={itemVariants} className="card card-pad relative overflow-hidden">
          <span className="absolute inset-y-0 left-0 w-[3px] bg-status-good" aria-hidden />
          <p className="text-[12.5px] font-medium text-ink-secondary">Collected this month</p>
          <p className="tnum mt-2 truncate text-[21px] 2xl:text-[25px] font-semibold leading-none text-ink">{money(paidThisMonth)}</p>
          <p className="mt-2 text-[12px] text-ink-muted">Income received less refunds, without deposits</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad relative overflow-hidden">
          <span className="absolute inset-y-0 left-0 w-[3px] bg-status-warning" aria-hidden />
          <p className="text-[12.5px] font-medium text-ink-secondary">Pending</p>
          <p className="tnum mt-2 truncate text-[21px] 2xl:text-[25px] font-semibold leading-none text-ink">
            {money(outstandingOn(pending))}
          </p>
          <p className="mt-2 text-[12px] text-ink-muted">{pending.length} charge{pending.length === 1 ? '' : 's'} not yet due or just due</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad relative overflow-hidden">
          <span className="absolute inset-y-0 left-0 w-[3px] bg-status-critical" aria-hidden />
          <p className="text-[12.5px] font-medium text-ink-secondary">Overdue</p>
          <p className="tnum mt-2 truncate text-[21px] 2xl:text-[25px] font-semibold leading-none text-status-critical-ink">{money(kpis.overdueAmount)}</p>
          <p className="mt-2 text-[12px] text-ink-muted">{kpis.overdueCount} charge{kpis.overdueCount === 1 ? '' : 's'} past due</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad relative overflow-hidden">
          <span className="absolute inset-y-0 left-0 w-[3px] bg-status-info" aria-hidden />
          <p className="text-[12.5px] font-medium text-ink-secondary">Upcoming 30 days</p>
          <p className="tnum mt-2 truncate text-[21px] 2xl:text-[25px] font-semibold leading-none text-ink">{money(kpis.upcomingAmount)}</p>
          <p className="mt-2 text-[12px] text-ink-muted">{kpis.upcomingCount} charge{kpis.upcomingCount === 1 ? '' : 's'} falling due</p>
        </motion.div>
      </motion.div>

      <div className="mb-4">
        <SegmentedControl
          ariaLabel="What to show" value={view} onChange={setView}
          options={[{ value: 'charges', label: 'Charges' }, { value: 'receipts', label: 'Money received' }, { value: 'expenses', label: 'Expenses' }]}
        />
      </div>

      {view === 'receipts' && <ReceiptsView onOpen={(inv) => setOpenInvoice(inv)} />}
      {view === 'expenses' && <ExpensesView />}
      {view === 'charges' && <>
      <div className="mb-4 grid gap-4 xl:grid-cols-3">
        <ChartFrame
          title="Overdue balance by age"
          subtitle="How long money has been outstanding"
          empty={state.invoices.length === 0 ? 'Nothing is outstanding, because nothing has been billed yet.' : undefined}
          table={
            <table className="w-full text-left text-[12.5px]">
              <thead className="text-ink-muted"><tr className="border-b border-line"><th className="py-2 pr-4 font-medium">Bucket</th><th className="py-2 pr-4 text-right font-medium">Balance</th><th className="py-2 text-right font-medium">Invoices</th></tr></thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {ageing.map((b) => (
                  <tr key={b.label}><td className="py-2 pr-4 text-ink-secondary">{b.label}</td><td className="tnum py-2 pr-4 text-right text-ink">{money(b.amount)}</td><td className="tnum py-2 text-right text-ink-secondary">{b.count}</td></tr>
                ))}
              </tbody>
            </table>
          }
        >
          <div className="pt-2">
            <BarList
              items={ageing.map((b) => ({ label: b.label, value: b.amount, note: `· ${b.count}` }))}
              format={(n) => money(n, true)}
              color={VIZ[4]}
            />
          </div>
        </ChartFrame>

        <Card className="xl:col-span-2">
          <div className="flex flex-col gap-3 p-5 sm:p-6">
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput value={query} onChange={setQuery} placeholder="Search invoice, memo, client or property…" className="min-w-[220px] flex-1" />
              <Select value={type} onChange={(e) => setType(e.target.value as any)} aria-label="Filter by charge type" className="w-auto min-w-[160px]">
                <option value="all">All charge types</option>
                <option value="rent">Rent</option>
                <option value="advance">Advance</option>
                <option value="booking">Booking</option>
                <option value="deposit">Deposit</option>
                <option value="credit_note">Credit note</option>
                <option value="utilities">Utilities</option>
                <option value="service_fee">Service fee</option>
                <option value="late_fee">Late fee</option>
                <option value="maintenance_recharge">Maintenance recharge</option>
              </Select>
              <Select value={sort} onChange={(e) => setSort(e.target.value as any)} aria-label="Sort invoices" className="w-auto min-w-[160px]">
                <option value="due-desc">Sort: newest due</option>
                <option value="due-asc">Sort: oldest due</option>
                <option value="amount-desc">Sort: largest amount</option>
              </Select>
            </div>
            <div className="scroll-x -mx-1 px-1">
              <SegmentedControl
                ariaLabel="Filter by payment status"
                value={status}
                onChange={setStatus}
                size="sm"
                options={[
                  { value: 'all', label: 'All', count: counts.all },
                  { value: 'overdue', label: 'Overdue', count: counts.overdue },
                  { value: 'pending', label: 'Pending', count: counts.pending },
                  { value: 'partial', label: 'Part paid', count: counts.partial },
                  { value: 'upcoming', label: 'Upcoming', count: counts.upcoming },
                  { value: 'paid', label: 'Paid', count: counts.paid },
                ]}
              />
            </div>
            <p className="text-[12.5px] text-ink-muted">
              Showing <span className="font-medium text-ink-secondary">{rows.length}</span> of {state.invoices.length} charges
            </p>
          </div>
        </Card>
      </div>

      {rows.length === 0 ? (
        <Card>
          {/* Charges are never typed in directly — they come from agreements,
              so the way out of an empty ledger is to create one. */}
          {state.invoices.length === 0 ? (
            <EmptyState
              icon={<Receipt size={22} />}
              title="The ledger is empty"
              body="Charges are raised by agreements: rent, deposits and advances appear here as soon as one exists."
              action={<ButtonLink to="/bookings">Go to agreements</ButtonLink>}
            />
          ) : (
            <EmptyState
              icon={<Search size={22} />}
              title="No charges match"
              body="Nothing in the ledger matches this combination. Clear the status filter or widen the charge type."
              action={<Button variant="secondary" onClick={() => { setQuery(''); setType('all'); setStatus('all') }}>Reset filters</Button>}
            />
          )}
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="scroll-x">
            <table className="w-full min-w-[900px] text-left text-[13px]">
              <thead className="text-ink-muted">
                <tr className="border-b border-line bg-surface-inset/50">
                  <th scope="col" className="px-5 py-3 font-medium sm:px-6">Invoice</th>
                  <th scope="col" className="px-4 py-3 font-medium">Client</th>
                  <th scope="col" className="px-4 py-3 font-medium">Property</th>
                  <th scope="col" className="px-4 py-3 font-medium">Due</th>
                  <th scope="col" className="px-4 py-3 font-medium">Status</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Amount</th>
                  <th scope="col" className="px-5 py-3 text-right font-medium sm:px-6">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {page.rows.map((i) => {
                  const p = propertyById(i.propertyId)
                  const c = clientById(i.clientId)
                  const late = i.status === 'overdue' ? Math.abs(daysBetween(iso(TODAY), i.dueOn)) : 0
                  return (
                    <tr key={i.id} {...pressable(() => setOpenInvoice(i), `Open ${i.number}`)} className="group cursor-pointer transition-colors hover:bg-surface-inset/60">
                      <td className="px-5 py-3 sm:px-6">
                        <span className="block font-medium text-ink">{i.number}</span>
                        <span className="block max-w-[210px] truncate text-[11.5px] text-ink-muted" title={i.memo}>{i.memo}</span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="flex items-center gap-2">
                          <Avatar name={c?.name ?? '?'} size={26} tone="soft" />
                          <span className="max-w-[150px] truncate text-ink-secondary" title={c?.name}>{c?.name}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3 text-ink-secondary">{p?.name}</td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <span className="block text-ink-secondary">{shortDate(i.dueOn)}</span>
                        <span className={cx('block text-[11.5px]', late > 0 ? 'text-status-critical-ink' : 'text-ink-muted')}>
                          {late > 0 ? `${late} days late` : relativeDay(i.dueOn)}
                        </span>
                      </td>
                      <td className="px-4 py-3"><InvoiceChip status={i.status} /></td>
                      <td className={cx(
                        'tnum px-4 py-3 text-right font-semibold',
                        i.type === 'credit_note' ? 'text-status-good-ink' : 'text-ink',
                      )}>
                        {/* A credit note is stored positive and counts the
                            other way, so the sign is put back on here — a
                            refund sitting in a column of charges with no
                            mark on it reads as more money owed. */}
                        {i.type === 'credit_note' ? `− ${money(i.amount)}` : money(i.amount)}
                        {i.type === 'credit_note' && <span className="block text-[11px] font-normal text-ink-muted">credit to the client</span>}
                        {i.status === 'partial' && <span className="block text-[11px] font-normal text-ink-muted">{money(i.paidAmount)} received</span>}
                      </td>
                      <td className="px-5 py-3 text-right sm:px-6">
                        {mayEdit && i.status !== 'paid' ? (
                          <span className="inline-flex gap-1">
                            {i.type !== 'credit_note' && (
                              <Button size="sm" variant="ghost" onClick={() => setReminding(i)} title="Send a reminder">
                                <BellRing size={14} /><span className="sr-only">Send a reminder for {i.number}</span>
                              </Button>
                            )}
                            <Button size="sm" variant="secondary" onClick={() => (i.type === 'credit_note' ? setOpenInvoice(i) : setPaying(i))}>
                              {i.type === 'credit_note' ? 'Refund' : 'Record payment'}<span className="sr-only"> for {i.number}</span>
                            </Button>
                          </span>
                        ) : (
                          <span className="text-[12px] text-ink-muted">{i.paidOn ? shortDate(i.paidOn) : '—'}</span>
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
      </>}

      <Drawer
        open={!!openInvoice}
        onClose={() => setOpenInvoice(null)}
        title={openInvoice?.number ?? ''}
        subtitle={openInvoice && <span>{CHARGE_TYPE_LABEL[openInvoice.type]} · issued {mediumDate(openInvoice.issuedOn)}</span>}
        footer={
          openInvoice && mayEdit && openInvoice.status !== 'paid' ? (
            <>
              {openInvoice.type !== 'credit_note' && <>
                <Button variant="ghost" onClick={() => setWaiving(openInvoice)}>Write off</Button>
                <Button variant="secondary" icon={<BellRing size={14} />} onClick={() => setReminding(openInvoice)}>Remind</Button>
              </>}
              {(openInvoice.type !== 'credit_note' || refundable > 0) && (
                <Button variant="primary" onClick={() => setPaying(openInvoice)}>
                  {openInvoice.type === 'credit_note' ? 'Record refund' : 'Record payment'}
                </Button>
              )}
            </>
          ) : (
            <Button variant="secondary" onClick={() => setOpenInvoice(null)}>Close</Button>
          )
        }
      >
        {openInvoice && (
          <div className="space-y-6">
            <div className="rounded-2xl border border-line bg-surface-inset/50 p-5 text-center">
              <p className="text-[12px] text-ink-muted">{openInvoice.type === 'credit_note' ? 'Credit still to give back' : 'Still to pay'}</p>
              <p className="tnum mt-2 text-[34px] font-semibold leading-none text-ink">{money(openInvoice.amount - openInvoice.paidAmount)}</p>
              <div className="mt-3 flex justify-center"><InvoiceChip status={openInvoice.status} /></div>
              {openInvoice.type === 'credit_note' && openInvoice.status !== 'paid' && refundable === 0 && (
                <p className="mt-3 text-[12.5px] text-ink-secondary">Nothing was collected that could be sent back, so no refund is owed. This takes the amount off what they were charged.</p>
              )}
              {openInvoice.status === 'overdue' && openInvoice.type !== 'credit_note' && (
                <p className="mt-3 inline-flex items-center gap-1.5 text-[12.5px] text-status-critical-ink">
                  <TriangleAlert size={13} /> {Math.abs(daysBetween(iso(TODAY), openInvoice.dueOn))} days past the due date
                </p>
              )}
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-4 text-[13px]">
              <Detail label="Client" value={<Link to={`/clients/${openInvoice.clientId}`} className="text-ink hover:text-accent-text">{openClient?.name}</Link>} />
              <Detail label="Property" value={<Link to={`/properties/${openInvoice.propertyId}`} className="text-ink hover:text-accent-text">{openProperty?.name}</Link>} />
              <Detail label="Issued" value={mediumDate(openInvoice.issuedOn)} />
              <Detail label="Due" value={`${mediumDate(openInvoice.dueOn)} · ${relativeDay(openInvoice.dueOn)}`} />
              <Detail label={openInvoice.type === 'credit_note' ? 'Credit' : 'Charged'} value={money(openInvoice.amount)} />
              <Detail label={openInvoice.type === 'credit_note' ? 'Used or returned' : 'Paid'} value={money(openInvoice.paidAmount)} />
            </dl>

            <div>
              <h4 className="text-[13px] font-semibold text-ink">What it is for</h4>
              <p className="mt-2 rounded-xl border border-line bg-surface-inset/60 p-3.5 text-[12.5px] leading-relaxed text-ink-secondary">{openInvoice.memo}</p>
            </div>

            <div>
              <div className="flex items-center justify-between gap-3">
                <h4 className="text-[13px] font-semibold text-ink">Payments</h4>
                <Button size="sm" variant="ghost" icon={<Printer size={14} />} onClick={() => printInvoice(openInvoice, openClient, openProperty, state.business)}>
                  Print {openInvoice.type === 'credit_note' ? 'credit note' : 'invoice'}
                </Button>
              </div>
              {(openInvoice.payments ?? []).length === 0 ? (
                <p className="mt-2 text-[12.5px] text-ink-muted">Nothing recorded yet.</p>
              ) : (
                <ul className="mt-2 divide-y divide-[rgb(var(--c-border))] rounded-xl border border-line">
                  {openInvoice.payments.map((x) => (
                    <li key={x.id} className="flex items-start gap-3 p-3.5 text-[12.5px]">
                      <span className={cx('min-w-0 flex-1', x.voided && 'text-ink-muted')}>
                        <span className={cx('tnum block font-medium text-ink', x.voided && 'line-through')}>
                          {x.kind === 'refund' ? '− ' : ''}{money(x.amount)} · {PAYMENT_METHOD_LABEL[x.method]}
                        </span>
                        <span className="block text-ink-muted">
                          {[x.number, mediumDate(x.paidOn), x.provider, x.reference, x.note].filter(Boolean).join(' · ')}
                        </span>
                        {x.voided && <span className="block text-status-critical-ink">Cancelled by {x.voided.by}: {x.voided.reason}</span>}
                      </span>
                      <Button size="sm" variant="ghost" onClick={() => printReceipt(x, openInvoice, openClient, openProperty, state.business)}>
                        Print<span className="sr-only"> {x.number}</span>
                      </Button>
                      {mayEdit && !x.voided && x.method !== 'credit' && (
                        <Button size="sm" variant="ghost" onClick={() => setVoiding(x)}>Cancel<span className="sr-only"> {x.number}</span></Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Drawer>

      <PaymentModal invoice={paying} onClose={() => setPaying(null)} />
      <RemindModal invoice={reminding} onClose={() => setReminding(null)} />
      <WaiveModal invoice={waiving} onClose={() => setWaiving(null)} />
      <VoidPaymentModal payment={voiding} onClose={() => setVoiding(null)} />
      <ChargeModal open={charging} onClose={() => setCharging(false)} />
      <ExpenseModal open={spending} onClose={() => setSpending(false)} />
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
