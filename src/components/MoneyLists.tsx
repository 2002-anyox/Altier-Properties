import { useMemo, useState } from 'react'
import { Download, Pencil, Receipt, Trash2, Wallet } from 'lucide-react'
import { Button, Card, EmptyState, IconButton, Input, SearchInput, Select, cx, usePages } from './ui'
import { ConfirmDelete } from './forms/ConfirmDelete.js'
import { ExpenseModal } from './forms/MoneyForms.js'
import { useLookups, useStore } from '../lib/store.js'
import { can } from '../lib/rbac.js'
import { api } from '../lib/api.js'
import { exportCsv } from '../lib/csv.js'
import { amountIn } from '../lib/money.js'
import { mediumDate, money } from '../lib/format.js'
import { printReceipt } from '../lib/print.js'
import { TODAY, addDays, iso } from '../lib/dates.js'
import { EXPENSE_CATEGORY_LABEL, PAYMENT_METHOD_LABEL } from '../lib/labels.js'
import { EXPENSE_CATEGORIES, PAYMENT_METHODS, type Expense, type Invoice, type PaymentEntry } from '../lib/types.js'

const TH = ({ children, right }: { children: React.ReactNode; right?: boolean }) => (
  <th scope="col" className={cx('px-4 py-3 font-medium first:pl-5 last:pr-5 sm:first:pl-6 sm:last:pr-6', right && 'text-right')}>{children}</th>
)
const TD = 'px-4 py-3 first:pl-5 last:pr-5 sm:first:pl-6 sm:last:pr-6'

/** From and to, as two dates that start at the beginning of this month. */
function useRange() {
  const [from, setFrom] = useState(`${iso(TODAY).slice(0, 7)}-01`)
  const [to, setTo] = useState(iso(TODAY))
  const inputs = (
    <span className="flex items-center gap-2">
      <Input type="date" aria-label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="w-auto" />
      <span className="text-[12.5px] text-ink-muted">to</span>
      <Input type="date" aria-label="To" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="w-auto" />
    </span>
  )
  return { has: (d: string) => (!from || d >= from) && (!to || d <= to), inputs, from, to }
}

/**
 * Every payment, in the order it arrived: the list somebody holds next to
 * a bank or mobile money statement to check that the two agree.
 */
export function ReceiptsView({ onOpen }: { onOpen: (inv: Invoice) => void }) {
  const { state, toast } = useStore()
  const { propertyById, clientById } = useLookups()
  const range = useRange()
  const [query, setQuery] = useState('')
  const [method, setMethod] = useState('all')

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return state.invoices
      .flatMap((inv) => (inv.payments ?? []).map((p) => ({ inv, p })))
      /* A credit note or deposit put against a bill moves no money. */
      .filter(({ p }) => p.method !== 'credit' && p.method !== 'deposit' && range.has(p.paidOn))
      .filter(({ p }) => method === 'all' || p.method === method)
      .filter(({ inv, p }) => !q || [
        p.number, p.reference, p.provider, inv.number, clientById(inv.clientId)?.name, propertyById(inv.propertyId)?.name,
      ].join(' ').toLowerCase().includes(q))
      .sort((a, b) => (a.p.paidOn !== b.p.paidOn ? (a.p.paidOn < b.p.paidOn ? 1 : -1) : a.p.number < b.p.number ? 1 : -1))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.invoices, query, method, range.from, range.to, clientById, propertyById])
  const page = usePages(rows)

  const out = ({ inv, p }: { inv: Invoice; p: PaymentEntry }) => p.kind === 'refund' || inv.type === 'credit_note'
  const live = rows.filter((x) => !x.p.voided)
  const sum = (list: typeof rows) => list.reduce((a, x) => a + x.p.amount, 0)
  const deposits = sum(live.filter((x) => x.inv.type === 'deposit' && !out(x)))

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 p-5 sm:p-6">
        <SearchInput value={query} onChange={setQuery} placeholder="Receipt, reference, client or property…" className="min-w-[220px] flex-1" />
        <Select value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Filter by method" className="w-auto min-w-[150px]">
          <option value="all">All methods</option>
          {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>)}
        </Select>
        {range.inputs}
        <Button
          variant="secondary" icon={<Download size={15} />} disabled={!rows.length}
          onClick={() => {
            const n = exportCsv('altier-receipts', rows, [
              { header: 'Receipt', value: (x) => x.p.number },
              { header: 'Date', value: (x) => x.p.paidOn },
              { header: 'Client', value: (x) => clientById(x.inv.clientId)?.name ?? '' },
              { header: 'Property', value: (x) => propertyById(x.inv.propertyId)?.name ?? '' },
              { header: 'Charge', value: (x) => x.inv.number },
              { header: `Amount (${state.currency})`, value: (x) => amountIn(out(x) ? -x.p.amount : x.p.amount) },
              { header: 'Method', value: (x) => PAYMENT_METHOD_LABEL[x.p.method] },
              { header: 'Provider', value: (x) => x.p.provider },
              { header: 'Reference', value: (x) => x.p.reference },
              { header: 'Recorded by', value: (x) => x.p.recordedBy },
              { header: 'Cancelled', value: (x) => (x.p.voided ? x.p.voided.reason : '') },
            ])
            toast({ title: 'Export downloaded', body: `${n} entries.`, tone: 'success' })
          }}
        >
          Export
        </Button>
      </div>
      <p className="tnum border-t border-line px-5 py-3 text-[12.5px] text-ink-secondary sm:px-6">
        {money(sum(live.filter((x) => !out(x))))} in, {money(sum(live.filter(out)))} sent back
        {deposits > 0 ? `. ${money(deposits)} of the money in is deposits.` : '.'}
      </p>
      {rows.length === 0 ? (
        <EmptyState icon={<Receipt size={22} />} title="No payments in these dates" body="Record a payment against a charge, or widen the dates." />
      ) : (
        <div className="scroll-x border-t border-line">
          <table className="w-full min-w-[820px] text-left text-[13px]">
            <thead className="text-ink-muted"><tr className="border-b border-line bg-surface-inset/50">
              <TH>Receipt</TH><TH>Date</TH><TH>Client</TH><TH>How</TH><TH right>Amount</TH><TH right>Actions</TH>
            </tr></thead>
            <tbody className="divide-y divide-[rgb(var(--c-border))]">
              {page.rows.map((x) => (
                <tr key={x.p.id} className={cx(x.p.voided && 'text-ink-muted')}>
                  <td className={TD}>
                    <span className={cx('block font-medium text-ink', x.p.voided && 'line-through')}>{x.p.number}</span>
                    <button type="button" className="block text-[12px] text-ink-muted underline-offset-2 hover:text-ink hover:underline" onClick={() => onOpen(x.inv)}>{x.inv.number}</button>
                  </td>
                  <td className={cx(TD, 'text-ink-secondary')}>{mediumDate(x.p.paidOn)}</td>
                  <td className={TD}>
                    <span className="block text-ink-secondary">{clientById(x.inv.clientId)?.name}</span>
                    <span className="block text-[12px] text-ink-muted">{propertyById(x.inv.propertyId)?.name}</span>
                  </td>
                  <td className={TD}>
                    <span className="block text-ink-secondary">{[PAYMENT_METHOD_LABEL[x.p.method], x.p.provider].filter(Boolean).join(', ')}</span>
                    <span className="block text-[12px] text-ink-muted">{x.p.voided ? `Cancelled: ${x.p.voided.reason}` : x.p.reference || 'No reference'}</span>
                  </td>
                  <td className={cx(TD, 'tnum text-right font-semibold text-ink', x.p.voided && 'line-through')}>{out(x) ? '− ' : ''}{money(x.p.amount)}</td>
                  <td className={cx(TD, 'text-right')}>
                    <Button size="sm" variant="ghost" onClick={() => printReceipt(x.p, x.inv, clientById(x.inv.clientId), propertyById(x.inv.propertyId), state.business)}>
                      Print<span className="sr-only"> {x.p.number}</span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {page.more}
        </div>
      )}
    </Card>
  )
}

/** What has been spent, across the portfolio or on one unit. */
export function ExpensesView({ propertyId }: { propertyId?: string }) {
  const { state, save, toast } = useStore()
  const { propertyById } = useLookups()
  const [category, setCategory] = useState('all')
  const [editing, setEditing] = useState<Expense | null>(null)
  const [removing, setRemoving] = useState<Expense | null>(null)
  const mayEdit = can(state.role, 'edit:payments')
  const rows = useMemo(() => state.expenses
    .filter((e) => (!propertyId || e.propertyId === propertyId) && (category === 'all' || e.category === category))
    .sort((a, b) => (a.spentOn < b.spentOn ? 1 : -1)), [state.expenses, propertyId, category])
  const page = usePages(rows, 25)
  const yearAgo = iso(addDays(TODAY, -365))

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 p-5 sm:p-6">
        <p className="tnum min-w-0 flex-1 text-[13px] text-ink-secondary">
          {money(rows.filter((e) => e.spentOn > yearAgo).reduce((a, e) => a + e.amount, 0))} in the last twelve months, besides repair jobs
        </p>
        <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category" className="w-auto min-w-[170px]">
          <option value="all">All categories</option>
          {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{EXPENSE_CATEGORY_LABEL[c]}</option>)}
        </Select>
        <Button
          variant="secondary" icon={<Download size={15} />} disabled={!rows.length}
          onClick={() => {
            const n = exportCsv('altier-expenses', rows, [
              { header: 'Date', value: (e) => e.spentOn },
              { header: 'Property', value: (e) => propertyById(e.propertyId)?.name ?? '' },
              { header: 'Category', value: (e) => EXPENSE_CATEGORY_LABEL[e.category] },
              { header: 'Description', value: (e) => e.description },
              { header: 'Paid to', value: (e) => e.vendor },
              { header: 'Reference', value: (e) => e.reference },
              { header: `Amount (${state.currency})`, value: (e) => amountIn(e.amount) },
            ])
            toast({ title: 'Export downloaded', body: `${n} expenses.`, tone: 'success' })
          }}
        >
          Export
        </Button>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={<Wallet size={22} />} title="No expenses recorded" body="Security, cleaning, water, insurance and rates go here. They come off the profit in Reports and the owner's statement." />
      ) : (
        <div className="scroll-x border-t border-line">
          <table className="w-full min-w-[680px] text-left text-[13px]">
            <thead className="text-ink-muted"><tr className="border-b border-line bg-surface-inset/50">
              <TH>What for</TH>{!propertyId && <TH>Property</TH>}<TH>Date</TH><TH right>Amount</TH>{mayEdit && <TH right>Actions</TH>}
            </tr></thead>
            <tbody className="divide-y divide-[rgb(var(--c-border))]">
              {page.rows.map((e) => (
                <tr key={e.id}>
                  <td className={TD}>
                    <span className="block font-medium text-ink">{e.description}</span>
                    <span className="block text-[12px] text-ink-muted">{[EXPENSE_CATEGORY_LABEL[e.category], e.vendor, e.reference].filter(Boolean).join(' · ')}</span>
                  </td>
                  {!propertyId && <td className={cx(TD, 'text-ink-secondary')}>{propertyById(e.propertyId)?.name}</td>}
                  <td className={cx(TD, 'text-ink-secondary')}>{mediumDate(e.spentOn)}</td>
                  <td className={cx(TD, 'tnum text-right font-semibold text-ink')}>{money(e.amount)}</td>
                  {mayEdit && (
                    <td className={cx(TD, 'text-right')}>
                      <span className="inline-flex gap-1">
                        <IconButton label={`Edit ${e.description}`} onClick={() => setEditing(e)}><Pencil size={15} /></IconButton>
                        <IconButton label={`Delete ${e.description}`} onClick={() => setRemoving(e)}><Trash2 size={15} /></IconButton>
                      </span>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {page.more}
        </div>
      )}
      <ExpenseModal open={!!editing} expense={editing} propertyId={propertyId} onClose={() => setEditing(null)} />
      <ConfirmDelete
        open={!!removing} onClose={() => setRemoving(null)} title="Delete this expense?"
        subject={removing ? `${removing.description}, ${money(removing.amount)}, comes out of every report it was in.` : ''}
        onConfirm={() => save(() => api.deleteExpense(removing!.id), { title: 'Expense deleted' })}
      />
    </Card>
  )
}
