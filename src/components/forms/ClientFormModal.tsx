import { useEffect, useState } from 'react'
import { UserPlus } from 'lucide-react'
import { Button, Checkbox, Field, Input, Modal, Select, Textarea } from '../ui'
import { useStore } from '../../lib/store.js'
import { api } from '../../lib/api.js'
import { useSave } from './useSave.js'
import {
  clientDraftFrom, editClient, emptyClientDraft, newClient, type ClientDraft,
} from '../../lib/create.js'
import { holdsOf } from '../../lib/occupancy.js'
import type { Client, ClientKind } from '../../lib/types.js'

const KINDS: Array<[ClientKind, string]> = [
  ['tenant', 'Tenant'],
  ['guest', 'Short-stay guest'],
  ['corporate', 'Corporate'],
  ['owner', 'Property owner'],
]

const STATUSES: Array<[Client['status'], string, string]> = [
  ['prospect', 'Prospect', 'Enquired but not yet committed to a unit.'],
  ['active', 'Active', 'Currently in one of your properties.'],
  ['past', 'Past', 'Has left, kept for history.'],
]

/** One form for both intake and editing, as with properties. */
export function ClientFormModal({
  open, onClose, client, onCreated,
}: {
  open: boolean
  onClose: () => void
  client?: Client
  /**
   * Called with the new client once they are on file.
   *
   * Somebody adding a client almost always came to place them in a home;
   * making them find the name again on another screen is a step for
   * nothing. The page that opens this decides what to do with it.
   */
  onCreated?: (client: Client) => void
}) {
  const { state } = useStore()
  const { busy, run } = useSave()
  const editing = !!client
  const [draft, setDraft] = useState<ClientDraft>(() =>
    client ? clientDraftFrom(client) : emptyClientDraft())

  useEffect(() => {
    if (open) setDraft(client ? clientDraftFrom(client) : emptyClientDraft())
    // Only when the form opens, so a refresh cannot wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, client?.id])

  const set = <K extends keyof ClientDraft>(key: K, value: ClientDraft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }))

  const nameGiven = draft.name.trim().length > 0
  const badEmail = !!draft.email.trim() && !/^\S+@\S+\.\S+$/.test(draft.email.trim())

  /* The homes they have not moved out of. Named here rather than inferred
     from the ticks below, because a tick is a link and this is a tenancy. */
  const living = client
    ? holdsOf(state.bookings, client.id)
        .map((b) => state.properties.find((p) => p.id === b.propertyId)?.name)
        .filter((name): name is string => !!name)
    : []

  const submit = async () => {
    if (!nameGiven || badEmail) return
    if (client) {
      if (await run(() => api.updateClient(editClient(client, draft)), { title: 'Client updated', body: draft.name.trim() })) onClose()
      return
    }
    const created = newClient(draft)
    if (await run(() => api.addClient(created), { title: 'Client added', body: `${created.name} is on file.` })) {
      onClose()
      onCreated?.(created)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={editing ? `Edit ${client.name}` : 'Add a client'}
      subtitle={editing
        ? 'Documents, payments and past messages are unaffected.'
        : 'Only the name is required. Identity documents are added from their page afterwards.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<UserPlus size={14} />} onClick={() => { void submit() }} disabled={!nameGiven || badEmail || busy}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add client'}
          </Button>
        </>
      }
    >
      <div className="grid gap-5">
        <Field label="Full name" id="cf-name">
          <Input
            id="cf-name" value={draft.name} autoFocus
            onChange={(e) => set('name', e.target.value)}
            placeholder="Their full name, or the company's"
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kind" id="cf-kind">
            <Select id="cf-kind" value={draft.kind} onChange={(e) => set('kind', e.target.value as ClientKind)}>
              {KINDS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </Select>
          </Field>
          <Field
            label="Standing"
            id="cf-status"
            hint={STATUSES.find(([v]) => v === draft.status)?.[2]}
          >
            <Select id="cf-status" value={draft.status} onChange={(e) => set('status', e.target.value as Client['status'])}>
              {STATUSES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </Select>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Email" id="cf-email" error={badEmail ? 'That does not look like an email address.' : undefined}>
            <Input id="cf-email" type="email" value={draft.email} onChange={(e) => set('email', e.target.value)} placeholder="name@example.com" />
          </Field>
          <Field label="Phone" id="cf-phone" hint="With the country code, so reminders open in WhatsApp.">
            <Input id="cf-phone" value={draft.phone} onChange={(e) => set('phone', e.target.value)} placeholder="+256 7…" />
          </Field>
          <Field label="Nationality" id="cf-nat">
            <Input id="cf-nat" value={draft.nationality} onChange={(e) => set('nationality', e.target.value)} />
          </Field>
          <Field label="Emergency contact" id="cf-emg" hint="Name and number.">
            <Input id="cf-emg" value={draft.emergencyContact} onChange={(e) => set('emergencyContact', e.target.value)} placeholder="Samuel Odongo · +256 7…" />
          </Field>
        </div>

        {state.properties.length > 0 && (
          <fieldset>
            <legend className="mb-1 text-[12.5px] font-medium text-ink-secondary">Properties they are linked to</legend>
            <p className="mb-2.5 text-[12px] leading-relaxed text-ink-muted">
              A link records a connection — enquired, viewed, next in line — and
              bills nobody. Several are fine. Living somewhere is a different
              thing: that takes an agreement, which takes its rent from the
              property, and a client is in one home at a time.
            </p>
            {living.length > 0 && (
              <p className="mb-2.5 rounded-xl bg-surface-inset px-3 py-2 text-[12px] text-ink-secondary">
                Currently in <span className="font-semibold text-ink">{living.join(', ')}</span>.
                Check them out before placing them anywhere else.
              </p>
            )}
            <div className="grid max-h-44 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2">
              {state.properties.map((p) => (
                <Checkbox
                  key={p.id}
                  label={p.name}
                  checked={draft.propertyIds.includes(p.id)}
                  onChange={(on) => set('propertyIds', on
                    ? [...draft.propertyIds, p.id]
                    : draft.propertyIds.filter((id) => id !== p.id))}
                />
              ))}
            </div>
          </fieldset>
        )}

        <Field label="Notes" id="cf-notes">
          <Textarea id="cf-notes" value={draft.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Referral source, payment preferences, anything worth remembering…" />
        </Field>
      </div>
    </Modal>
  )
}
