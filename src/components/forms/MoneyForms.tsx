import { useEffect, useState } from 'react'
import { Button, Checkbox, Field, Input, Modal, NumberInput, Select, Textarea } from '../ui'
import { useStore } from '../../lib/store.js'
import { api, type PaymentInput } from '../../lib/api.js'
import { TODAY, addDays, iso } from '../../lib/dates.js'
import { mediumDate, money } from '../../lib/format.js'
import { depositPosition, refundableOn } from '../../lib/derive.js'
import { CHARGE_TYPE_LABEL, EXPENSE_CATEGORY_LABEL, PAYMENT_METHOD_LABEL } from '../../lib/labels.js'
import {
  EXPENSE_CATEGORIES, MANUAL_CHARGES, PAYMENT_METHODS,
  type Booking, type Expense, type ExpenseCategory, type Invoice, type ManualCharge, type PaymentEntry,
} from '../../lib/types.js'
import { reminderLink, reminderText, type ReminderChannel } from '../../lib/remind.js'
import { BASE_CURRENCY } from '../../lib/money.js'
import { useSave } from './useSave.js'

const today = () => iso(TODAY)

/** The buttons every one of these ends with. */
function Actions({ busy, problem, label, onClose, onSubmit, danger }: {
  busy: boolean; problem?: string | null; label: string; onClose: () => void; onSubmit: () => void; danger?: boolean
}) {
  return (
    <>
      {problem && <p className="mr-auto max-w-[60%] self-center text-[12px] leading-snug text-ink-muted">{problem}</p>}
      <Button variant="secondary" onClick={onClose}>Cancel</Button>
      <Button variant={danger ? 'danger' : 'primary'} disabled={busy || !!problem} onClick={onSubmit}>
        {busy ? 'Saving…' : label}
      </Button>
    </>
  )
}

/**
 * Money in, or money out: a payment against a charge, a refund against a
 * credit note, or a deposit handed back.
 *
 * The whole balance is filled in because it usually is the whole balance,
 * and it can be changed because rent often arrives in parts.
 */
export function PaymentModal({ invoice, deposit, onClose }: {
  invoice?: Invoice | null
  /** Hand back the deposit held on this agreement instead. */
  deposit?: Booking | null
  onClose: () => void
}) {
  const { state } = useStore()
  const { busy, run } = useSave()
  const open = !!invoice || !!deposit
  const note = invoice?.type === 'credit_note'
  const out = note || !!deposit
  const onBooking = (id: string | null | undefined) => state.invoices.filter((i) => i.bookingId === id)
  const most = deposit ? depositPosition(onBooking(deposit.id)).held
    : invoice ? (note ? refundableOn(invoice, state.invoices) : invoice.amount - invoice.paidAmount) : 0
  const [draft, setDraft] = useState<PaymentInput>({ amount: 0, method: 'mobile_money', paidOn: today(), provider: '', reference: '', note: '' })

  const about = invoice?.id ?? deposit?.id
  useEffect(() => {
    if (about) setDraft({ amount: most, method: 'mobile_money', paidOn: today(), provider: '', reference: '', note: '' })
    // Only when a different charge is opened, never while one is being typed into.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [about])

  const set = (patch: Partial<PaymentInput>) => setDraft((d) => ({ ...d, ...patch }))
  const problem = most <= 0 ? 'Nothing was collected that could be returned.'
    : draft.amount <= 0 ? 'Enter the amount.'
      : draft.amount > most ? `The most is ${money(most)}.`
        : !draft.paidOn || draft.paidOn > today() ? 'Choose the day it happened, today or earlier.' : null
  const client = state.clients.find((c) => c.id === (invoice?.clientId ?? deposit?.clientId))

  const submit = async () => {
    const ok = await run(
      () => (invoice ? api.recordPayment(invoice.id, draft) : api.refundDeposit(deposit!.id, draft)),
      {
        title: `${out ? 'Refund' : 'Payment'} of ${money(draft.amount)} recorded`,
        body: draft.amount < most
          ? `${money(most - draft.amount)} is still ${deposit ? 'held' : note ? 'to be returned' : 'owing'}.`
          : 'A receipt is ready to print.',
      },
    )
    if (ok) onClose()
  }

  return (
    <Modal
      open={open} onClose={onClose}
      title={deposit ? 'Return the deposit' : note ? 'Record a refund' : 'Record a payment'}
      subtitle={[client?.name, invoice?.number ?? deposit?.reference].filter(Boolean).join(' · ')}
      footer={<Actions busy={busy} problem={problem} label={out ? 'Record refund' : 'Record payment'} onClose={onClose} onSubmit={() => { void submit() }} />}
    >
      <div className="grid gap-4">
        <Field
          label={`Amount (${BASE_CURRENCY})`} id="pay-amount"
          hint={`${money(most)} ${deposit ? 'is held' : note ? 'can be returned' : 'is owing'}. ${out ? '' : 'Enter less for a part payment.'}`}
        >
          <NumberInput id="pay-amount" money min={0} step={10_000} value={draft.amount} onChange={(amount) => set({ amount })} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={out ? 'How it was sent' : 'How it was paid'} id="pay-method">
            <Select id="pay-method" value={draft.method} onChange={(e) => set({ method: e.target.value })}>
              {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>)}
            </Select>
          </Field>
          <Field label={out ? 'Sent on' : 'Received on'} id="pay-on">
            <Input id="pay-on" type="date" max={today()} value={draft.paidOn} onChange={(e) => set({ paidOn: e.target.value })} />
          </Field>
          {draft.method !== 'cash' && (
            <>
              <Field label={draft.method === 'mobile_money' ? 'Network' : 'Bank'} id="pay-provider">
                {draft.method === 'mobile_money' ? (
                  <Select id="pay-provider" value={draft.provider} onChange={(e) => set({ provider: e.target.value })}>
                    <option value="">Not stated</option>
                    <option>MTN MoMo</option>
                    <option>Airtel Money</option>
                    <option>M-Pesa</option>
                    <option>Other</option>
                  </Select>
                ) : <Input id="pay-provider" maxLength={60} value={draft.provider} onChange={(e) => set({ provider: e.target.value })} />}
              </Field>
              <Field label={draft.method === 'cheque' ? 'Cheque number' : 'Transaction reference'} id="pay-ref" hint="Printed on the receipt.">
                <Input id="pay-ref" maxLength={80} value={draft.reference} onChange={(e) => set({ reference: e.target.value })} />
              </Field>
            </>
          )}
        </div>
        <Field label="Note" id="pay-note">
          <Input id="pay-note" maxLength={300} value={draft.note} onChange={(e) => set({ note: e.target.value })} placeholder="Optional" />
        </Field>
      </div>
    </Modal>
  )
}

/** Something that needs a reason, because somebody will ask for one later. */
export function ReasonModal({ open, title, body, label, placeholder, children, danger = true, required = true, onSubmit, onClose }: {
  open: boolean; title: string; body: string; label: string; placeholder?: string; danger?: boolean; required?: boolean
  children?: React.ReactNode
  onSubmit: (reason: string) => Promise<boolean>
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) setReason('') }, [open])
  const submit = async () => {
    setBusy(true)
    const ok = await onSubmit(reason.trim())
    setBusy(false)
    if (ok) onClose()
  }
  return (
    <Modal
      open={open} onClose={onClose} title={title}
      footer={<Actions busy={busy} danger={danger} problem={required && !reason.trim() ? 'Give a reason.' : null} label={label} onClose={onClose} onSubmit={() => { void submit() }} />}
    >
      <p className="mb-4 text-[13.5px] leading-relaxed text-ink-secondary">{body}</p>
      <Field label="Reason" id="why" hint="Kept on the client's file.">
        <Textarea id="why" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={placeholder} />
      </Field>
      {children}
    </Modal>
  )
}

export function VoidPaymentModal({ payment, onClose }: { payment: PaymentEntry | null; onClose: () => void }) {
  const { save } = useStore()
  return (
    <ReasonModal
      open={!!payment} onClose={onClose}
      title={`Cancel ${payment?.number ?? 'this entry'}?`}
      body={`${money(payment?.amount ?? 0)} comes back off the ledger and the balance goes back to what it was. The entry stays on file, marked as cancelled. Use this for a mistake, not for returning money.`}
      label="Cancel the entry" placeholder="e.g. entered against the wrong tenant"
      onSubmit={(reason) => save(() => api.voidPayment(payment!.id, reason), { title: `${payment!.number} cancelled` })}
    />
  )
}

export function WaiveModal({ invoice, onClose }: { invoice: Invoice | null; onClose: () => void }) {
  const { save } = useStore()
  const deposit = invoice?.type === 'deposit'
  return (
    <ReasonModal
      open={!!invoice} onClose={onClose}
      title={`Write off ${invoice?.number ?? ''}?`}
      body={`${money((invoice?.amount ?? 0) - (invoice?.paidAmount ?? 0))} will no longer be owed. ${deposit ? 'The unpaid part of the deposit is dropped.' : 'It is raised as a credit note, so the ledger still shows what was charged.'}`}
      label="Write it off" placeholder="e.g. agreed as a goodwill gesture"
      onSubmit={(reason) => save(() => api.waiveCharge(invoice!.id, reason), { title: `${invoice!.number} written off` })}
    />
  )
}

/** A charge raised by hand against an agreement. */
export function ChargeModal({ open, booking, onClose }: { open: boolean; booking?: Booking; onClose: () => void }) {
  const { state } = useStore()
  const { busy, run } = useSave()
  const agreements = state.bookings.filter((b) => b.status !== 'cancelled')
  const blank = () => ({ bookingId: booking?.id ?? '', type: 'utilities' as ManualCharge, amount: 0, dueOn: iso(addDays(TODAY, 7)), memo: '' })
  const [draft, setDraft] = useState(blank)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) setDraft(blank()) }, [open])
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }))
  const nameOf = new Map([...state.clients, ...state.properties].map((x) => [x.id, x.name]))
  const problem = !draft.bookingId ? 'Choose the agreement.' : !draft.memo.trim() ? 'Say what it is for.'
    : draft.amount <= 0 ? 'Enter the amount.' : draft.dueOn < today() ? 'The due date has passed.' : null
  const submit = async () => {
    if (await run(() => api.addCharge(draft), { title: `${money(draft.amount)} charged`, body: `Due ${mediumDate(draft.dueOn)}.` })) onClose()
  }
  return (
    <Modal
      open={open} onClose={onClose} title="Add a charge"
      subtitle="For anything besides rent, which is raised on its own each month."
      footer={<Actions busy={busy} problem={problem} label="Add charge" onClose={onClose} onSubmit={() => { void submit() }} />}
    >
      <div className="grid gap-4">
        <Field label="Agreement" id="ch-booking">
          <Select id="ch-booking" value={draft.bookingId} disabled={!!booking} onChange={(e) => set({ bookingId: e.target.value })}>
            <option value="">Choose…</option>
            {agreements.map((b) => (
              <option key={b.id} value={b.id}>{nameOf.get(b.clientId)} · {nameOf.get(b.propertyId)} · {b.reference}</option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kind" id="ch-type">
            <Select id="ch-type" value={draft.type} onChange={(e) => set({ type: e.target.value as ManualCharge })}>
              {MANUAL_CHARGES.map((t) => <option key={t} value={t}>{CHARGE_TYPE_LABEL[t]}</option>)}
            </Select>
          </Field>
          <Field label="Due on" id="ch-due">
            <Input id="ch-due" type="date" min={today()} value={draft.dueOn} onChange={(e) => set({ dueOn: e.target.value })} />
          </Field>
        </div>
        <Field label="What it is for" id="ch-memo" hint="The tenant sees this.">
          <Input id="ch-memo" maxLength={200} value={draft.memo} onChange={(e) => set({ memo: e.target.value })} placeholder="e.g. Water bill, November" />
        </Field>
        <Field label={`Amount (${BASE_CURRENCY})`} id="ch-amount">
          <NumberInput id="ch-amount" money min={0} step={10_000} value={draft.amount} onChange={(amount) => set({ amount })} />
        </Field>
      </div>
    </Modal>
  )
}

/** Keeping some of a deposit: for damage, or against a charge still owing. */
export function DeductModal({ booking, onClose }: { booking: Booking | null; onClose: () => void }) {
  const { state } = useStore()
  const { busy, run } = useSave()
  const charges = state.invoices.filter((i) => i.bookingId === booking?.id)
  const held = depositPosition(charges).held
  const owing = charges.filter((i) => i.type !== 'deposit' && i.type !== 'credit_note' && i.amount > i.paidAmount)
  const [draft, setDraft] = useState({ against: '', amount: 0, reason: '' })
  useEffect(() => { if (booking) setDraft({ against: '', amount: 0, reason: '' }) }, [booking?.id])
  const chosen = owing.find((i) => i.id === draft.against)
  const most = chosen ? Math.min(held, chosen.amount - chosen.paidAmount) : held
  const problem = draft.amount <= 0 ? 'Enter the amount.' : draft.amount > most ? `The most is ${money(most)}.`
    : !chosen && !draft.reason.trim() ? 'Say what it is for.' : null
  const submit = async () => {
    const ok = await run(
      () => api.deductDeposit(booking!.id, { amount: draft.amount, ...(chosen ? { invoiceId: chosen.id } : { reason: draft.reason }) }),
      { title: `${money(draft.amount)} taken from the deposit`, body: `${money(held - draft.amount)} is still held.` },
    )
    if (ok) onClose()
  }
  return (
    <Modal
      open={!!booking} onClose={onClose} title="Use the deposit" subtitle={`${money(held)} is held on ${booking?.reference ?? ''}`}
      footer={<Actions busy={busy} problem={problem} label="Take from deposit" onClose={onClose} onSubmit={() => { void submit() }} />}
    >
      <div className="grid gap-4">
        <Field label="What it pays for" id="dd-against">
          <Select id="dd-against" value={draft.against} onChange={(e) => {
            const inv = owing.find((i) => i.id === e.target.value)
            setDraft((d) => ({ ...d, against: e.target.value, amount: inv ? Math.min(held, inv.amount - inv.paidAmount) : 0 }))
          }}>
            <option value="">Damage or something new</option>
            {owing.map((i) => <option key={i.id} value={i.id}>{i.number} · {i.memo} · {money(i.amount - i.paidAmount)} owing</option>)}
          </Select>
        </Field>
        {!chosen && (
          <Field label="What happened" id="dd-reason" hint="The tenant sees this, so be specific. Fair wear and tear is not a reason.">
            <Input id="dd-reason" maxLength={200} value={draft.reason} onChange={(e) => setDraft((d) => ({ ...d, reason: e.target.value }))} placeholder="e.g. Replace the broken bathroom window" />
          </Field>
        )}
        <Field label={`Amount (${BASE_CURRENCY})`} id="dd-amount">
          <NumberInput id="dd-amount" money min={0} step={10_000} value={draft.amount} onChange={(amount) => setDraft((d) => ({ ...d, amount }))} />
        </Field>
      </div>
    </Modal>
  )
}

/** The day somebody said they are going, and the day they go. */
export function NoticeModal({ booking, onClose }: { booking: Booking | null; onClose: () => void }) {
  const { busy, run } = useSave()
  const [given, setGiven] = useState(today())
  const [leaving, setLeaving] = useState('')
  useEffect(() => {
    if (!booking) return
    setGiven(booking.noticeGivenOn ?? today())
    setLeaving(booking.leavingOn ?? iso(addDays(TODAY, booking.noticeDays)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking?.id])
  const short = booking && leaving && given
    ? booking.noticeDays - Math.round((Date.parse(leaving) - Date.parse(given)) / 86_400_000) : 0
  const problem = !given || !leaving ? 'Both dates are needed.' : given > today() ? 'Notice cannot be given in the future.'
    : leaving < given ? 'They cannot leave before giving notice.' : null
  const submit = async () => {
    if (await run(() => api.giveNotice(booking!.id, { givenOn: given, leavingOn: leaving }),
      { title: 'Notice recorded', body: `Leaving ${mediumDate(leaving)}. No rent is raised past that day.` })) onClose()
  }
  return (
    <Modal
      open={!!booking} onClose={onClose} title="Record notice" subtitle={booking?.reference}
      footer={<Actions busy={busy} problem={problem} label="Record notice" onClose={onClose} onSubmit={() => { void submit() }} />}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Notice given on" id="no-given">
          <Input id="no-given" type="date" max={today()} value={given} onChange={(e) => setGiven(e.target.value)} />
        </Field>
        <Field label="Leaving on" id="no-leaving">
          <Input id="no-leaving" type="date" min={given} value={leaving} onChange={(e) => setLeaving(e.target.value)} />
        </Field>
      </div>
      <p className="mt-4 text-[12.5px] leading-relaxed text-ink-muted">
        {short > 0
          ? `That is ${short} day${short === 1 ? '' : 's'} less than the ${booking!.noticeDays} days the agreement asks for. You can still record it.`
          : 'The unit shows as coming free on that day. Check them out when they have actually gone.'}
      </p>
    </Modal>
  )
}

export function CancelBookingModal({ booking, onClose }: { booking: Booking | null; onClose: () => void }) {
  const { state, save } = useStore()
  const [refund, setRefund] = useState(true)
  useEffect(() => { if (booking) setRefund(true) }, [booking?.id])
  const charges = state.invoices.filter((i) => i.bookingId === booking?.id)
  const paid = charges.filter((i) => i.type !== 'deposit' && i.type !== 'credit_note').reduce((a, i) => a + i.paidAmount, 0)
  const held = depositPosition(charges).held
  return (
    <ReasonModal
      open={!!booking} onClose={onClose} required={false}
      title={`Cancel ${booking?.reference ?? ''}?`}
      body={`Nobody has moved in, so the unit goes back on the market and nothing more is owed.${held > 0 ? ` The ${money(held)} deposit is still held for them, to return from this agreement.` : ''}`}
      label="Cancel agreement" placeholder="e.g. they found somewhere closer to work"
      onSubmit={(reason) => save(() => api.cancelBooking(booking!.id, { reason, refund }), {
        title: `${booking!.reference} cancelled`,
        body: paid > 0 && refund ? `A credit note for ${money(paid)} is in Payments, ready to refund.` : undefined,
      })}
    >
      {paid > 0 && (
        <div className="mt-4">
          <Checkbox checked={refund} onChange={setRefund} label={`Refund the ${money(paid)} they have paid`} />
        </div>
      )}
    </ReasonModal>
  )
}

/** Money spent on a unit that was not a repair job. */
export function ExpenseModal({ open, propertyId, expense, onClose }: {
  open: boolean; propertyId?: string; expense?: Expense | null; onClose: () => void
}) {
  const { state } = useStore()
  const { busy, run } = useSave()
  const blank = () => (expense ? { ...expense } : {
    propertyId: propertyId ?? '', category: 'utilities' as ExpenseCategory, description: '', vendor: '', reference: '', amount: 0, spentOn: today(),
  })
  const [draft, setDraft] = useState(blank)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) setDraft(blank()) }, [open])
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }))
  const problem = !draft.propertyId ? 'Choose the property.' : !draft.description.trim() ? 'Say what it was for.'
    : draft.amount <= 0 ? 'Enter the amount.' : !draft.spentOn || draft.spentOn > today() ? 'Choose the day it was spent, today or earlier.' : null
  const submit = async () => {
    const input = {
      propertyId: draft.propertyId, category: draft.category, description: draft.description,
      vendor: draft.vendor, reference: draft.reference, amount: draft.amount, spentOn: draft.spentOn,
    }
    if (await run(() => (expense ? api.updateExpense(expense.id, input) : api.addExpense(input)),
      { title: expense ? 'Expense updated' : `${money(draft.amount)} expense recorded` })) onClose()
  }
  return (
    <Modal
      open={open} onClose={onClose} title={expense ? 'Edit expense' : 'Record an expense'}
      subtitle="Repairs logged as jobs are counted already. Do not enter them twice."
      footer={<Actions busy={busy} problem={problem} label={expense ? 'Save changes' : 'Record expense'} onClose={onClose} onSubmit={() => { void submit() }} />}
    >
      <div className="grid gap-4">
        <Field label="Property" id="ex-prop">
          <Select id="ex-prop" value={draft.propertyId} disabled={!!propertyId} onChange={(e) => set({ propertyId: e.target.value })}>
            <option value="">Choose…</option>
            {state.properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="What it was for" id="ex-what">
          <Input id="ex-what" maxLength={200} value={draft.description} onChange={(e) => set({ description: e.target.value })} placeholder="e.g. Night guard, November" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Category" id="ex-cat">
            <Select id="ex-cat" value={draft.category} onChange={(e) => set({ category: e.target.value as ExpenseCategory })}>
              {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{EXPENSE_CATEGORY_LABEL[c]}</option>)}
            </Select>
          </Field>
          <Field label="Spent on" id="ex-on">
            <Input id="ex-on" type="date" max={today()} value={draft.spentOn} onChange={(e) => set({ spentOn: e.target.value })} />
          </Field>
          <Field label={`Amount (${BASE_CURRENCY})`} id="ex-amount">
            <NumberInput id="ex-amount" money min={0} step={10_000} value={draft.amount} onChange={(amount) => set({ amount })} />
          </Field>
          <Field label="Paid to" id="ex-vendor">
            <Input id="ex-vendor" maxLength={120} value={draft.vendor} onChange={(e) => set({ vendor: e.target.value })} placeholder="Optional" />
          </Field>
        </div>
        <Field label="Receipt or reference number" id="ex-ref">
          <Input id="ex-ref" maxLength={80} value={draft.reference} onChange={(e) => set({ reference: e.target.value })} placeholder="Optional" />
        </Field>
      </div>
    </Modal>
  )
}

/**
 * Chasing a payment. The message is written here and sent from the
 * person's own phone or mail, then logged on the client's file.
 */
export function RemindModal({ invoice, onClose }: { invoice: Invoice | null; onClose: () => void }) {
  const { state, save, toast } = useStore()
  const client = state.clients.find((c) => c.id === invoice?.clientId)
  const property = state.properties.find((p) => p.id === invoice?.propertyId)
  const [text, setText] = useState('')
  useEffect(() => {
    if (invoice && client) setText(reminderText(invoice, client, property, state.business))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice?.id])
  if (!invoice || !client) return null

  const log = (channel: ReminderChannel | 'call' | 'note') =>
    save(() => api.logReminder(invoice.id, channel), { title: 'Reminder logged', body: `Kept on ${client.name}'s file.` }, `remind ${invoice.id}`)
  const send = (channel: ReminderChannel, label: string) => {
    const href = reminderLink(channel, client, text, `Payment reminder ${invoice.number}`)
    return href ? (
      <a
        key={channel} href={href} target={channel === 'whatsapp' ? '_blank' : undefined} rel="noreferrer"
        onClick={() => { void log(channel); onClose() }}
        className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-surface-card px-4 text-[13.5px] font-medium text-ink hover:border-line-strong sm:h-10"
      >
        {label}
      </a>
    ) : null
  }
  const ways = [send('whatsapp', 'Open WhatsApp'), send('sms', 'Open Messages'), send('email', 'Open email')].filter(Boolean)
  return (
    <Modal open onClose={onClose} title="Send a reminder" subtitle={`${client.name} · ${invoice.number}`}>
      <Field label="Message" id="rm-text" hint="You press send in your own app. The reminder is then logged here.">
        <Textarea id="rm-text" rows={9} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      {ways.length === 0 && (
        <p className="mt-3 text-[12.5px] text-ink-muted">There is no phone number or email on file for {client.name}. Copy the message, or log a call.</p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {ways}
        <Button variant="secondary" onClick={() => {
          navigator.clipboard.writeText(text)
            .then(() => toast({ title: 'Message copied', tone: 'success' }))
            .catch(() => toast({ title: 'Could not copy', body: 'Select the message and copy it by hand.', tone: 'critical' }))
        }}>Copy message</Button>
        <Button variant="ghost" onClick={() => { void log('call'); onClose() }}>I called them</Button>
      </div>
    </Modal>
  )
}
