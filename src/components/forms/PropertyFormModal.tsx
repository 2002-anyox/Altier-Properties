import { useEffect, useState } from 'react'
import { Building2 } from 'lucide-react'
import {
  Button, Checkbox, Field, Input, Modal, NumberInput, Select, Textarea,
} from '../ui'
import { useStore } from '../../lib/store.js'
import { api } from '../../lib/api.js'
import { useSave } from './useSave.js'
import {
  AMENITY_CHOICES, editProperty, emptyPropertyDraft, newProperty, propertyDraftFrom,
  type PropertyDraft,
} from '../../lib/create.js'
import { BASE_CURRENCY } from '../../lib/money.js'
import { PinPicker } from '../PropertyMap.js'
import type { Property, PropertyStatus, PropertyType, TenancyMode } from '../../lib/types.js'

/* What a person decides. Occupied and reserved are read off the agreements. */
const STATUSES: Array<[PropertyStatus, string]> = [
  ['available', 'Open to let'], ['maintenance', 'Under maintenance'], ['inactive', 'Not being let'],
]

const TYPES: Array<[PropertyType, string]> = [
  ['apartment', 'Apartment'],
  ['house', 'House'],
  ['villa', 'Villa'],
  ['serviced', 'Serviced apartment'],
  ['short_stay', 'Short-stay unit'],
  ['commercial', 'Commercial'],
]

const MODES: Array<[TenancyMode, string, string]> = [
  ['long_term', 'Fixed-term lease', 'A lease with an agreed end date.'],
  ['rental', 'Open-ended rental', 'Runs until the tenant gives notice; opened with an advance.'],
  ['short_stay', 'Short stay', 'Nightly bookings. The rate below is per night.'],
]

/**
 * One form for both intake and editing. `property` present means edit; the
 * fields it does not cover — occupancy history, documents, the record's
 * identity — are carried through untouched by editProperty.
 */
export function PropertyFormModal({
  open, onClose, property,
}: { open: boolean; onClose: () => void; property?: Property }) {
  const { state } = useStore()
  const { busy, run } = useSave()
  const editing = !!property
  const [draft, setDraft] = useState<PropertyDraft>(() =>
    property ? propertyDraftFrom(property) : emptyPropertyDraft(state.currentUserId))

  /* Reopening for a different record must not show the last one's values. */
  useEffect(() => {
    if (open) setDraft(property ? propertyDraftFrom(property) : emptyPropertyDraft(state.currentUserId))
    /* Only when the form opens. A refresh arriving in the background must
       not wipe out what somebody is halfway through typing. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, property?.id])

  const set = <K extends keyof PropertyDraft>(key: K, value: PropertyDraft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }))

  const nameGiven = draft.name.trim().length > 0
  const rateLabel = draft.mode === 'short_stay' ? 'Nightly rate' : 'Monthly rent'

  const landlords = state.clients.filter((c) => c.kind === 'owner' || c.id === draft.landlordId)

  const submit = async () => {
    if (!nameGiven) return
    let ok: boolean
    if (property) {
      ok = await run(() => api.updateProperty(editProperty(property, draft)), { title: 'Property updated', body: draft.name.trim() })
    } else {
      const created = newProperty(draft, state.properties)
      ok = await run(() => api.addProperty(created), (p) => ({
        title: 'Property added',
        body: `${created.name} joins the portfolio as ${p.properties.find((x) => x.id === created.id)?.code ?? created.code}.`,
      }))
    }
    if (ok) onClose()
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={editing ? `Edit ${property.name}` : 'Add a property'}
      subtitle={editing
        ? 'Occupancy history, documents and charges are unaffected.'
        : 'Only the name is required. The rest can be filled in later.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<Building2 size={14} />} onClick={() => { void submit() }} disabled={!nameGiven || busy}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add property'}
          </Button>
        </>
      }
    >
      <div className="grid gap-5">
        <Field label="Property name" id="pf-name" hint="How it appears everywhere in the platform.">
          <Input
            id="pf-name" value={draft.name} autoFocus
            onChange={(e) => set('name', e.target.value)}
            placeholder="The name you call it by"
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Type" id="pf-type">
            <Select id="pf-type" value={draft.type} onChange={(e) => set('type', e.target.value as PropertyType)}>
              {TYPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </Select>
          </Field>
          <Field label="Status" id="pf-status" hint="Occupied and reserved follow the agreements.">
            <Select id="pf-status" value={draft.status === 'maintenance' || draft.status === 'inactive' ? draft.status : 'available'} onChange={(e) => set('status', e.target.value as PropertyStatus)}>
              {STATUSES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </Select>
          </Field>
        </div>

        <Field
          label="How it is let"
          id="pf-mode"
          hint={MODES.find(([v]) => v === draft.mode)?.[2]}
        >
          <Select id="pf-mode" value={draft.mode} onChange={(e) => set('mode', e.target.value as TenancyMode)}>
            {MODES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </Select>
        </Field>

        <fieldset className="grid gap-4 rounded-2xl border border-line p-4 sm:grid-cols-2">
          <legend className="px-1.5 text-[12px] font-semibold uppercase tracking-[0.1em] text-ink-muted">Address</legend>
          <Field label="Street or building" id="pf-line1">
            <Input id="pf-line1" value={draft.line1} onChange={(e) => set('line1', e.target.value)} placeholder="e.g. 14 Acacia Avenue" />
          </Field>
          <Field label="Area or suburb" id="pf-district" hint="Groups the unit on the portfolio map.">
            <Input id="pf-district" value={draft.district} onChange={(e) => set('district', e.target.value)} placeholder="e.g. Kololo" />
          </Field>
          <Field label="District" id="pf-city">
            <Input id="pf-city" value={draft.city} onChange={(e) => set('city', e.target.value)} />
          </Field>
          <Field label="Country" id="pf-country">
            <Input id="pf-country" value={draft.country} onChange={(e) => set('country', e.target.value)} />
          </Field>

          {/* A written address gets somebody to the neighbourhood. A pin
              gets a plumber to the door, which is what the address is for. */}
          <div className="sm:col-span-2">
            <p className="mb-1.5 text-[12.5px] font-medium text-ink-secondary">Where it is</p>
            <PinPicker
              value={draft.lat !== null && draft.lng !== null ? { lat: draft.lat, lng: draft.lng } : null}
              address={[draft.line1, draft.district, draft.city, draft.country].filter(Boolean).join(', ')}
              onChange={(pin) => setDraft((d) => ({ ...d, lat: pin?.lat ?? null, lng: pin?.lng ?? null }))}
            />
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Bedrooms" id="pf-beds">
            <NumberInput id="pf-beds" min={0} max={30} stepper value={draft.bedrooms} onChange={(v) => set('bedrooms', v)} />
          </Field>
          <Field label="Bathrooms" id="pf-baths">
            <NumberInput id="pf-baths" min={0} max={30} stepper value={draft.bathrooms} onChange={(v) => set('bathrooms', v)} />
          </Field>
          <Field label="Size (m²)" id="pf-size">
            <NumberInput id="pf-size" min={0} suffix="m²" value={draft.sizeSqm} onChange={(v) => set('sizeSqm', v)} />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={rateLabel} id="pf-price" hint={`Held in ${BASE_CURRENCY}, shown in your chosen currency.`}>
            <NumberInput id="pf-price" money min={0} step={10_000} value={draft.price} onChange={(v) => set('price', v)} />
          </Field>
          <Field label="Assigned manager" id="pf-manager">
            <Select id="pf-manager" value={draft.managerId} onChange={(e) => set('managerId', e.target.value)}>
              {state.team.filter((m) => m.role !== 'tenant' && m.role !== 'accountant').map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </Field>
        </div>

        <fieldset className="grid gap-4 rounded-2xl border border-line p-4 sm:grid-cols-2">
          <legend className="px-1.5 text-[12px] font-semibold uppercase tracking-[0.1em] text-ink-muted">Owner</legend>
          <Field
            label="Who owns it" id="pf-landlord"
            hint={landlords.length ? 'Leave as yourselves if you own it.' : 'To manage a unit for somebody, add them under Clients as an owner first.'}
          >
            <Select id="pf-landlord" value={draft.landlordId} onChange={(e) => set('landlordId', e.target.value)}>
              <option value="">Ourselves</option>
              {landlords.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          {draft.landlordId && (
            <Field label="Management fee" id="pf-fee" hint="Taken from the rent collected, on their statement.">
              <NumberInput id="pf-fee" min={0} max={100} suffix="%" value={draft.managementFeePct} onChange={(v) => set('managementFeePct', v)} />
            </Field>
          )}
        </fieldset>

        {draft.status === 'available' && (
          <Field label="Available from" id="pf-available" hint="Drives the “becoming available” views.">
            <Input
              id="pf-available" type="date" value={draft.availableFrom ?? ''}
              onChange={(e) => set('availableFrom', e.target.value || null)}
            />
          </Field>
        )}

        <fieldset>
          <legend className="mb-2.5 text-[12.5px] font-medium text-ink-secondary">Amenities</legend>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {AMENITY_CHOICES(draft.type).map((amenity) => (
              <Checkbox
                key={amenity}
                label={amenity}
                checked={draft.amenities.includes(amenity)}
                onChange={(on) => set('amenities', on
                  ? [...draft.amenities, amenity]
                  : draft.amenities.filter((a) => a !== amenity))}
              />
            ))}
          </div>
        </fieldset>

        <Field label="Notes" id="pf-notes" hint="Anything a manager should know before viewing.">
          <Textarea id="pf-notes" value={draft.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Access, quirks, owner preferences…" />
        </Field>
      </div>
    </Modal>
  )
}
