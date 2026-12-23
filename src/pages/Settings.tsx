import { useState } from 'react'
import { motion } from 'framer-motion'
import {
  Building2, Check, Coins, Globe2, KeyRound, Laptop, Link2, Moon, Palette, RotateCcw, ShieldCheck, Sun, Unlink,
} from 'lucide-react'
import { PageHeader } from '../components/layout/PageHeader.js'
import {
  Avatar, Button, Card, CardHeader, Chip, Field, Input, Select, Tabs, Textarea, cx,
} from '../components/ui'
import { ReminderModal } from './Notifications.js'
import { SsoButtons, useSsoProviders } from '../components/auth/SsoButtons.js'
import { currentMember, useStore } from '../lib/store.js'
import { api, auth } from '../lib/api.js'
import { useSave } from '../components/forms/useSave.js'
import {
  DEFAULT_PERMISSIONS, STAFF_ROLE_OPTIONS, can, isLocked, roleLabel, type Permission,
} from '../lib/rbac.js'
import { mediumDate, money, num } from '../lib/format.js'
import { BASE_CURRENCY, CURRENCIES, REGIONS, currencyDef } from '../lib/money.js'
import { LANGUAGES, type Language } from '../lib/strings.js'
import type { Role } from '../lib/types.js'

type Tab = 'profile' | 'business' | 'localisation' | 'roles' | 'reminders' | 'appearance'

const PERMISSION_ROWS: Array<{ label: string; permission: Permission }> = [
  { label: 'View dashboard', permission: 'view:dashboard' },
  { label: 'View properties', permission: 'view:properties' },
  { label: 'Edit properties', permission: 'edit:properties' },
  { label: 'View availability', permission: 'view:calendar' },
  { label: 'View bookings & leases', permission: 'view:bookings' },
  { label: 'Edit bookings & leases', permission: 'edit:bookings' },
  { label: 'View clients', permission: 'view:clients' },
  { label: 'Edit clients', permission: 'edit:clients' },
  { label: 'View payments', permission: 'view:payments' },
  { label: 'Record payments', permission: 'edit:payments' },
  { label: 'View maintenance', permission: 'view:maintenance' },
  { label: 'Edit maintenance', permission: 'edit:maintenance' },
  { label: 'View financial figures', permission: 'view:financials' },
  { label: 'View reports', permission: 'view:reports' },
  { label: 'Manage team', permission: 'manage:team' },
  { label: 'Change reminder timing', permission: 'manage:settings' },
]

export default function Settings() {
  const { state, dispatch, theme, themeChoice, setThemeChoice, toast, refreshAccount, resetPermissions } = useStore()

  const ssoProviders = useSsoProviders()
  const [unlinking, setUnlinking] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('profile')
  const [tuning, setTuning] = useState(false)
  const tunable = can(state.role, 'manage:settings')
  const me = currentMember(state)
  /* Only an owner rewrites the matrix; everybody else reads it. The
     server refuses the write either way — this decides what is drawn. */
  const editable = state.role === 'owner'
  /* Whether this workspace has departed from the product's defaults, which
     is the only time offering to put them back means anything. */
  const changed = !!state.permissions && STAFF_ROLE_OPTIONS.some((r) => {
    const mine = state.permissions?.[r.id as Role]
    if (!mine) return false
    const base = DEFAULT_PERMISSIONS[r.id as Role] ?? []
    return mine.length !== base.length || mine.some((p) => !base.includes(p))
  })
  const [pw, setPw] = useState({ current: '', next: '' })
  const [pwError, setPwError] = useState<string | null>(null)
  const [pwBusy, setPwBusy] = useState(false)

  return (
    <>
      <PageHeader
        eyebrow="Insight"
        title="Settings"
        description="Your details, your business, what each role can do, and when reminders appear."
      />

      <Tabs<Tab>
        ariaLabel="Settings sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'profile', label: 'Profile' },
          ...(editable ? [{ value: 'business' as Tab, label: 'Business' }] : []),
          { value: 'localisation', label: 'Region & currency' },
          { value: 'roles', label: 'Roles & access' },
          { value: 'reminders', label: 'Reminders' },
          { value: 'appearance', label: 'Appearance' },
        ]}
      />

      <motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }} className="mt-5">
        {tab === 'profile' && (
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="card-pad lg:col-span-2">
              <h3 className="text-[15px] font-semibold text-ink">Your details</h3>
              <ProfileForm />
            </Card>

            {state.member && (
              <Card className="card-pad lg:col-span-2">
                <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
                  <KeyRound size={16} className="text-accent-text" /> Your password
                </h3>
                <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-ink-secondary">
                  {state.hasPassword
                    ? 'Changing it signs out every other device.'
                    : 'You sign in with a linked account and have no password yet. Setting one gives you a second way in.'}
                </p>
                <div className="mt-5 grid gap-4 sm:grid-cols-2">
                  {state.hasPassword && (
                    <Field label="Current password" id="pw-current">
                      <Input id="pw-current" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
                    </Field>
                  )}
                  <Field label="New password" id="pw-next" hint="At least 10 characters.">
                    <Input id="pw-next" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
                  </Field>
                </div>
                {pwError && (
                  <p role="alert" className="mt-3 text-[12.5px] text-status-critical-ink">{pwError}</p>
                )}
                <div className="mt-5 flex justify-end">
                  <Button
                    variant="primary"
                    disabled={(state.hasPassword && pw.current.length === 0) || pw.next.length < 10 || pwBusy}
                    onClick={async () => {
                      setPwBusy(true); setPwError(null)
                      try {
                        await auth.changePassword(pw.current, pw.next)
                        setPw({ current: '', next: '' })
                        await refreshAccount().catch(() => { /* cosmetic */ })
                        toast({
                          title: state.hasPassword ? 'Password changed' : 'Password set',
                          body: 'Every other session has been signed out.',
                          tone: 'success',
                        })
                      } catch (err) {
                        setPwError((err as Error).message)
                      } finally {
                        setPwBusy(false)
                      }
                    }}
                  >
                    {pwBusy ? 'Saving…' : state.hasPassword ? 'Change password' : 'Set a password'}
                  </Button>
                </div>
              </Card>
            )}

            {state.member && ssoProviders.length > 0 && (
              <Card className="card-pad lg:col-span-2">
                <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
                  <Link2 size={16} className="text-accent-text" /> Linked sign-in accounts
                </h3>
                <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-ink-secondary">
                  A linked account is another way into <em>this</em> account. It never creates a
                  new one. Linking works when the address on the provider matches the email on your
                  Altier profile.
                </p>

                {state.identities.length > 0 && (
                  <ul className="mt-5 space-y-2.5">
                    {state.identities.map((identity) => {
                      const provider = ssoProviders.find((p) => p.id === identity.provider)
                      const onlyWayIn = !state.hasPassword && state.identities.length === 1
                      return (
                        <li
                          key={identity.provider}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface-inset/50 px-4 py-3"
                        >
                          <div className="min-w-0">
                            <p className="text-[13.5px] font-medium text-ink">
                              {provider?.label ?? identity.provider}
                            </p>
                            <p className="truncate text-[12px] text-ink-muted">
                              {identity.email ?? 'address not shared'}
                              {' · '}
                              {identity.lastUsedAt
                                ? `last used ${mediumDate(identity.lastUsedAt.slice(0, 10))}`
                                : `linked ${mediumDate(identity.linkedAt.slice(0, 10))}`}
                            </p>
                          </div>
                          <Button
                            variant="ghost"
                            icon={<Unlink size={14} />}
                            disabled={onlyWayIn || unlinking === identity.provider}
                            onClick={async () => {
                              setUnlinking(identity.provider)
                              try {
                                await auth.unlink(identity.provider)
                                await refreshAccount()
                                toast({
                                  title: 'Account unlinked',
                                  body: `${provider?.label ?? identity.provider} can no longer sign you in.`,
                                  tone: 'success',
                                })
                              } catch (err) {
                                toast({ title: 'Not unlinked', body: (err as Error).message, tone: 'critical' })
                              } finally {
                                setUnlinking(null)
                              }
                            }}
                          >
                            {onlyWayIn ? 'Only way in' : 'Unlink'}
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                )}

                {/* Only what is not already linked; a second Google account
                    would replace the first rather than sit beside it. */}
                {ssoProviders.some((p) => !state.identities.some((i) => i.provider === p.id)) && (
                  <div className="mt-5 max-w-sm">
                    <SsoButtons
                      verb="Link"
                      providers={ssoProviders.filter((p) => !state.identities.some((i) => i.provider === p.id))}
                    />
                  </div>
                )}

                {state.identities.length === 0 && (
                  <p className="mt-4 text-[12px] leading-relaxed text-ink-muted">
                    Your Altier email is <strong className="text-ink-secondary">{state.member.email}</strong>.
                    Link the provider account that uses that same address.
                  </p>
                )}
              </Card>
            )}

            <Card className="card-pad">
              <div className="flex items-center gap-3">
                <Avatar name={me.name} size={52} tone="obsidian" />
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-semibold text-ink">{me.name}</p>
                  <p className="truncate text-[12.5px] text-ink-muted">{roleLabel(state.role)}</p>
                </div>
              </div>
              <dl className="mt-5 space-y-3 border-t border-line pt-4 text-[12.5px]">
                <div className="flex justify-between gap-3"><dt className="text-ink-muted">Joined</dt><dd className="text-ink-secondary">{mediumDate(me.since)}</dd></div>
                <div className="flex justify-between gap-3">
                  <dt className="text-ink-muted">{state.role === 'owner' ? 'Properties overseen' : 'Properties managed'}</dt>
                  <dd className="text-ink-secondary">
                    {state.role === 'owner'
                      ? state.properties.length
                      : state.properties.filter((p) => p.managerId === me.id).length}
                  </dd>
                </div>
                <div className="flex justify-between gap-3"><dt className="text-ink-muted">Access level</dt><dd className="text-ink-secondary">{roleLabel(state.role)}</dd></div>
              </dl>
            </Card>
          </div>
        )}

        {tab === 'business' && editable && <BusinessForm />}

        {tab === 'localisation' && (
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="card-pad lg:col-span-2">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
                <Globe2 size={16} className="text-accent-text" /> Where you operate
              </h3>
              <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-ink-secondary">
                Region sets how dates and numbers are written. Currency sets what amounts are shown in on this
                device. Choosing a region changes the currency too, and you can change it back.
              </p>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <Field label="Region" id="set-region" hint="Controls date and number formatting.">
                  <Select
                    id="set-region"
                    value={state.locale}
                    onChange={(e) => {
                      dispatch({ type: 'set-region', locale: e.target.value })
                    }}
                  >
                    {REGIONS.map((r) => <option key={r.locale} value={r.locale}>{r.label}</option>)}
                  </Select>
                </Field>

                <Field label="Currency" id="set-currency" hint="Only changes what you see. Records stay in shillings.">
                  <Select
                    id="set-currency"
                    value={state.currency}
                    onChange={(e) => {
                      dispatch({ type: 'set-currency', currency: e.target.value })
                    }}
                  >
                    {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.label}</option>)}
                  </Select>
                </Field>

                <Field label="Interface language" id="set-language" hint="Records you have already saved keep the language they were entered in.">
                  <Select
                    id="set-language"
                    value={state.language}
                    onChange={(e) => {
                      dispatch({ type: 'set-language', language: e.target.value as Language })
                    }}
                  >
                    {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.native} ({l.coverage.toLowerCase()})</option>)}
                  </Select>
                </Field>
              </div>

              <div className="mt-6 rounded-xl border border-line bg-surface-inset/60 p-4">
                <p className="text-[13px] font-medium text-ink">How it will look</p>
                <dl className="mt-3 grid gap-3 text-[13px] sm:grid-cols-3">
                  <div>
                    <dt className="text-ink-muted">Monthly rent</dt>
                    <dd className="tnum mt-0.5 text-[15px] font-semibold text-ink">{money(3_500_000)}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">A large total</dt>
                    <dd className="tnum mt-0.5 text-[15px] font-semibold text-ink">{money(842_000_000, true)}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">Today</dt>
                    <dd className="mt-0.5 text-[15px] font-semibold text-ink">{mediumDate(new Date().toISOString().slice(0, 10))}</dd>
                  </div>
                </dl>
              </div>
            </Card>

            <Card className="card-pad">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
                <Coins size={16} className="text-accent-text" /> Conversion
              </h3>
              <p className="mt-2 text-[13px] leading-relaxed text-ink-secondary">
                Everything is recorded in Ugandan shillings. Choosing another currency only changes what you see.
              </p>
              <dl className="mt-4 space-y-2.5 border-t border-line pt-4 text-[13px]">
                <div className="flex justify-between gap-3">
                  <dt className="text-ink-muted">Recorded in</dt>
                  <dd className="text-ink-secondary">{BASE_CURRENCY}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-ink-muted">Showing</dt>
                  <dd className="text-ink-secondary">{state.currency}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-ink-muted">Rate applied</dt>
                  <dd className="tnum text-ink-secondary">
                    {state.currency === BASE_CURRENCY
                      ? 'None needed'
                      : `1 ${state.currency} = ${num(currencyDef(state.currency).ugxPerUnit, currencyDef(state.currency).ugxPerUnit < 10 ? 2 : 0)} UGX`}
                  </dd>
                </div>
              </dl>
              {state.currency !== BASE_CURRENCY && (
                <p className="mt-4 rounded-lg border border-accent/40 bg-accent-soft/40 p-3 text-[12px] leading-relaxed text-accent-ink">
                  This is a fixed rate built into Altier, not today's market rate. Use it as a guide, and
                  bill, receipt and report in shillings.
                </p>
              )}
            </Card>
          </div>
        )}

        {tab === 'roles' && (
          <div className="grid gap-4">
            <Card className="card-pad">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink"><ShieldCheck size={16} className="text-accent-text" /> What each role can do</h3>
              <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-ink-secondary">
                Your role decides what you can see and change. An owner can adjust what each role is allowed to do.
              </p>
              <p className="mt-4 inline-flex items-center gap-2 rounded-xl border border-line bg-surface-inset/60 px-3.5 py-2.5 text-[13px] text-ink-secondary">
                Signed in as <span className="font-medium text-ink">{state.member?.name}</span>
                <Chip className="bg-accent-soft text-accent-ink">{roleLabel(state.role)}</Chip>
              </p>
            </Card>

            <Card className="overflow-hidden">
              <CardHeader
                title="Permissions"
                subtitle={editable
                  ? 'What each role can see and do here. Press a box to change it.'
                  : 'What each role can see and do here.'}
                action={editable && changed && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<RotateCcw size={13} />}
                    onClick={() => { void resetPermissions() }}
                  >
                    Reset all
                  </Button>
                )}
              />
              <div className="scroll-x mt-3">
                <table className="w-full min-w-[680px] text-left text-[13px]">
                  <thead className="text-ink-muted">
                    <tr className="border-y border-line bg-surface-inset/50">
                      <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Permission</th>
                      {STAFF_ROLE_OPTIONS.map((r) => (
                        <th key={r.id} scope="col" className="px-4 py-2.5 text-center font-medium">{r.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[rgb(var(--c-border))]">
                    {PERMISSION_ROWS.map((row) => (
                      <tr key={row.permission} className="transition-colors hover:bg-surface-inset/60">
                        <td className="px-5 py-2.5 text-ink-secondary sm:px-6">{row.label}</td>
                        {STAFF_ROLE_OPTIONS.map((r) => (
                          <td key={r.id} className="px-4 py-2.5 text-center">
                            <PermissionBox
                              role={r.id as Role}
                              label={r.label}
                              capability={row.label}
                              permission={row.permission}
                              editable={editable}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="border-t border-line px-5 py-3 text-[12px] leading-relaxed text-ink-muted sm:px-6">
                {editable
                  ? 'A change applies the next time that person does something. Owners always keep team and settings access.'
                  : 'Only an owner can change these.'}
              </p>
            </Card>
          </div>
        )}

        {tab === 'reminders' && (
          <div className="grid max-w-2xl gap-4">
            <Card className="card-pad">
              <h3 className="text-[15px] font-semibold text-ink">Reminder timing</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-ink-secondary">
                How early each alert appears under Notifications. Alerts show inside Altier; nothing is sent to
                tenants on its own. To remind a tenant, open the charge and press Remind.
              </p>
              <dl className="mt-5 divide-y divide-[rgb(var(--c-border))] text-[13px]">
                {[
                  ['Rent due', `${state.reminders.rentDueLeadDays} days before due`],
                  ['Agreement ending', `${state.reminders.leaseExpiryLeadDays} days before it ends`],
                  ['Arrival', `${state.reminders.checkInLeadHours} hours before`],
                  ['Empty unit', `after ${state.reminders.vacancyAlertDays} days empty`],
                  ['Job due', `${state.reminders.maintenanceLeadDays} days before its target date`],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-3 py-3">
                    <dt className="text-ink-muted">{k}</dt>
                    <dd className="text-ink-secondary">{v}</dd>
                  </div>
                ))}
              </dl>
              {tunable && <Button variant="primary" className="mt-5" onClick={() => setTuning(true)}>Change timing</Button>}
            </Card>

          </div>
        )}

        {tab === 'appearance' && (
          <div className="grid max-w-2xl gap-4">
            <Card className="card-pad">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink"><Palette size={16} className="text-accent-text" /> Theme</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-ink-secondary">
                Applies to this device.
              </p>
              {/* Three choices, not two. "System" is the default and the
                  way back: without it, one tap on the toolbar toggle used
                  to pin an appearance for good, and a laptop that dimmed
                  itself at dusk was ignored from then on. */}
              <div
                role="radiogroup"
                aria-label="Appearance"
                className="mt-5 grid grid-cols-3 gap-3"
              >
                {(['system', 'light', 'dark'] as const).map((choice) => {
                  const chosen = themeChoice === choice
                  const shows = choice === 'system' ? theme : choice
                  return (
                    <button
                      key={choice}
                      role="radio"
                      aria-checked={chosen}
                      onClick={() => setThemeChoice(choice)}
                      className={cx(
                        'rounded-2xl border p-4 text-left transition-all duration-200',
                        chosen ? 'border-accent ring-2 ring-accent/25' : 'border-line hover:border-line-strong',
                      )}
                    >
                      <span className="flex items-center gap-2 text-[13px] font-medium text-ink">
                        {choice === 'system' ? <Laptop size={15} /> : choice === 'light' ? <Sun size={15} /> : <Moon size={15} />}
                        {choice === 'system' ? 'System' : choice === 'light' ? 'Light' : 'Dark'}
                      </span>
                      <span className={cx('mt-3 flex h-14 overflow-hidden rounded-lg border border-line', shows === 'light' ? 'bg-[#F8FAFC]' : 'bg-[#0F172A]')}>
                        <span className={cx('w-1/3', shows === 'light' ? 'bg-[#0F172A]' : 'bg-[#0B1222]')} />
                        <span className="flex-1 p-2">
                          <span className={cx('block h-2 w-3/4 rounded', shows === 'light' ? 'bg-[#CCD0CF]' : 'bg-[#384661]')} />
                          <span className="mt-1.5 block h-2 w-1/2 rounded bg-accent/70" />
                        </span>
                      </span>
                      {choice === 'system' && (
                        <span className="mt-2 block text-[12px] text-ink-muted">
                          Follows your device. Now {theme === 'dark' ? 'dark' : 'light'}.
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </Card>

          </div>
        )}
      </motion.div>

      {tunable && <ReminderModal open={tuning} onClose={() => setTuning(false)} />}
    </>
  )
}


/**
 * One cell of the matrix.
 *
 * A real control, not a tick: it was drawn as a coloured square for long
 * enough that people reasonably tried to press it. Locked cells stay
 * fixed and say why — an owner who could take team access away from the
 * owner role would shut the only door back to this screen.
 */
function PermissionBox({
  role, label, capability, permission, editable,
}: {
  role: Role
  label: string
  capability: string
  permission: Permission
  editable: boolean
}) {
  const { setPermission } = useStore()
  const allowed = can(role, permission)
  const locked = isLocked(role, permission)

  const description = `${capability} for ${label}`

  if (!editable || locked) {
    return (
      <span
        role="img"
        aria-label={`${description}: ${allowed ? 'allowed' : 'not allowed'}${locked ? ', fixed' : ''}`}
        title={locked ? 'An owner always keeps this, or nobody could change it back.' : undefined}
        className={cx(
          'inline-flex h-5 w-5 items-center justify-center rounded-md',
          allowed
            ? 'bg-status-good-soft text-status-good-ink'
            : 'bg-surface-inset',
          locked && 'ring-1 ring-accent/40',
        )}
      >
        {allowed && <Check size={12} strokeWidth={3} />}
      </span>
    )
  }

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={allowed}
      aria-label={description}
      onClick={() => setPermission(role, permission, !allowed)}
      className={cx(
        'inline-flex h-5 w-5 items-center justify-center rounded-md transition-colors',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        allowed
          ? 'bg-status-good-soft text-status-good-ink hover:bg-status-good-soft'
          : 'bg-surface-inset hover:bg-line',
      )}
    >
      {allowed && <Check size={12} strokeWidth={3} />}
    </button>
  )
}

/** What prints at the top of receipts, invoices, agreements and statements. */
function BusinessForm() {
  const { state } = useStore()
  const { busy, run } = useSave()
  const [draft, setDraft] = useState(state.business)
  const set = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch })
  const changed = (Object.keys(draft) as Array<keyof typeof draft>).some((k) => draft[k].trim() !== state.business[k])
  const badEmail = draft.email.trim() !== '' && !/^\S+@\S+\.\S+$/.test(draft.email.trim())

  return (
    <Card className="card-pad max-w-3xl">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
        <Building2 size={16} className="text-accent-text" /> Your business
      </h3>
      <p className="mt-2 text-[13px] leading-relaxed text-ink-secondary">
        Printed on receipts, invoices, agreements and owner statements, and shown to tenants when they sign in.
      </p>
      <form
        className="mt-5 grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault()
          void run(() => api.updateBusiness({
            name: draft.name.trim(), phone: draft.phone.trim(), email: draft.email.trim(),
            address: draft.address.trim(), tin: draft.tin.trim(), paymentDetails: draft.paymentDetails.trim(),
          }), { title: 'Business details saved' })
        }}
      >
        <Field label="Business name" id="b-name">
          <Input id="b-name" value={draft.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} autoComplete="organization" />
        </Field>
        <Field label="Phone" id="b-phone">
          <Input id="b-phone" type="tel" value={draft.phone} maxLength={40} onChange={(e) => set({ phone: e.target.value })} autoComplete="tel" />
        </Field>
        <Field label="Email" id="b-email" error={badEmail ? 'That does not look like an email address.' : undefined}>
          <Input id="b-email" type="email" value={draft.email} onChange={(e) => set({ email: e.target.value })} autoComplete="email" />
        </Field>
        <Field label="TIN" id="b-tin" hint="Your URA tax identification number, if you have one.">
          <Input id="b-tin" value={draft.tin} maxLength={20} inputMode="numeric" onChange={(e) => set({ tin: e.target.value })} />
        </Field>
        <Field label="Address" id="b-address" className="sm:col-span-2">
          <Input id="b-address" value={draft.address} maxLength={200} onChange={(e) => set({ address: e.target.value })} autoComplete="street-address" />
        </Field>
        <Field label="How tenants pay you" id="b-pay" className="sm:col-span-2" hint="For example a mobile money number, or a bank and account number.">
          <Textarea id="b-pay" value={draft.paymentDetails} maxLength={500} onChange={(e) => set({ paymentDetails: e.target.value })} />
        </Field>
        <div className="flex justify-end sm:col-span-2">
          <Button type="submit" variant="primary" disabled={busy || !changed || badEmail || draft.name.trim().length === 0}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
    </Card>
  )
}

/**
 * Your own name, title and phone.
 *
 * This used to be four uncontrolled inputs and a button whose whole
 * handler was a "Profile saved" toast: nothing was read and nothing was
 * sent, so a corrected phone number was confirmed and forgotten on every
 * visit. It saves now, and only says so once the server has.
 */
function ProfileForm() {
  const { state, dispatch, toast } = useStore()
  const me = currentMember(state)
  const live = state.source === 'database'
  const [name, setName] = useState(me.name)
  const [title, setTitle] = useState(me.title)
  const [phone, setPhone] = useState(me.phone)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const changed = name.trim() !== me.name || title.trim() !== me.title || phone.trim() !== me.phone

  const save = async () => {
    if (!live || busy || !changed) return
    setBusy(true)
    setProblem(null)
    try {
      const { member } = await auth.updateProfile({ name: name.trim(), title: title.trim(), phone: phone.trim() })
      dispatch({ type: 'profile-saved', member })
      toast({ title: 'Profile saved', tone: 'success' })
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Field label="Full name" id="p-name">
          <Input id="p-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
        </Field>
        <Field label="Job title" id="p-title">
          <Input id="p-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Email" id="p-email" hint="This is how you sign in, so it is not changed here.">
          <Input id="p-email" type="email" value={me.email} readOnly aria-readonly="true" />
        </Field>
        <Field label="Direct line" id="p-phone">
          <Input id="p-phone" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
        </Field>
      </div>
      {problem && (
        <p role="alert" className="mt-3 text-[12.5px] text-status-critical-ink">{problem}</p>
      )}
      <div className="mt-5 flex justify-end">
        <Button variant="primary" onClick={save} disabled={!live || busy || !changed || name.trim().length < 2}>
          {busy ? 'Saving…' : 'Save changes'}
        </Button>
      </div>
    </>
  )
}

