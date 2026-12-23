import { useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import {
  BellOff, BellRing, CalendarClock, CheckCheck, DoorOpen, FileWarning, Home, Inbox,
  Receipt, Settings2, TriangleAlert, Wrench,
} from 'lucide-react'
import { PageHeader } from '../components/layout/PageHeader.js'
import {
  Button, ButtonLink, Card, Chip, EmptyState, Field, Modal, SearchInput, SegmentedControl, Select, cx,
  usePages,
} from '../components/ui'
import { api } from '../lib/api.js'
import { can } from '../lib/rbac.js'
import { linkFor } from '../lib/notify.js'
import { useStore } from '../lib/store.js'
import { useSave } from '../components/forms/useSave.js'
import { relativeDay, shortDate } from '../lib/format.js'
import { itemVariants, listVariants } from '../lib/motion.js'
import type { AppNotification, NotificationKind, NotificationPriority, ReminderSettings } from '../lib/types.js'

const KIND_META: Record<NotificationKind, { label: string; icon: React.ReactNode }> = {
  payment_due: { label: 'Payment due', icon: <Receipt size={15} /> },
  payment_overdue: { label: 'Overdue', icon: <TriangleAlert size={15} /> },
  lease_expiry: { label: 'Lease expiry', icon: <CalendarClock size={15} /> },
  check_in: { label: 'Check-in', icon: <DoorOpen size={15} /> },
  check_out: { label: 'Check-out', icon: <DoorOpen size={15} /> },
  vacancy: { label: 'Vacancy', icon: <Home size={15} /> },
  maintenance: { label: 'Maintenance', icon: <Wrench size={15} /> },
  document: { label: 'Document', icon: <FileWarning size={15} /> },
  system: { label: 'System', icon: <Inbox size={15} /> },
}

const PRIORITY_META: Record<NotificationPriority, { label: string; chip: string; bar: string }> = {
  critical: { label: 'Critical', chip: 'bg-status-critical-soft text-status-critical-ink', bar: 'bg-status-critical' },
  high: { label: 'High', chip: 'bg-status-serious-soft text-status-serious-ink', bar: 'bg-status-serious' },
  normal: { label: 'Normal', chip: 'bg-status-info-soft text-status-info-ink', bar: 'bg-status-info' },
  low: { label: 'Low', chip: 'bg-surface-inset text-ink-muted', bar: 'bg-line-strong' },
}

export default function Notifications() {
  const { state, markNotifications } = useStore()
  const [read, setRead] = useState<'all' | 'unread' | 'read'>('all')
  const [priority, setPriority] = useState<'all' | NotificationPriority>('all')
  const [kind, setKind] = useState<'all' | NotificationKind>('all')
  const [query, setQuery] = useState('')
  const [tuning, setTuning] = useState(false)

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return state.notifications.filter((n) => {
      if (read === 'unread' && n.read) return false
      if (read === 'read' && !n.read) return false
      if (priority !== 'all' && n.priority !== priority) return false
      if (kind !== 'all' && n.kind !== kind) return false
      if (!q) return true
      return `${n.title} ${n.body}`.toLowerCase().includes(q)
    })
  }, [state.notifications, read, priority, kind, query])

  const unread = state.notifications.filter((n) => !n.read).length
  const critical = state.notifications.filter((n) => n.priority === 'critical').length
  const tunable = can(state.role, 'manage:settings')
  const page = usePages(rows)

  const grouped = useMemo(() => {
    const map = new Map<string, AppNotification[]>()
    page.rows.forEach((n) => {
      const arr = map.get(n.createdAt) ?? []
      arr.push(n)
      map.set(n.createdAt, arr)
    })
    return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))
  }, [page.rows])

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Notifications"
        description="Rent due, late balances, agreements ending, arrivals, empty units and jobs running late."
        actions={
          <>
            {tunable && (
              <Button variant="secondary" icon={<Settings2 size={15} />} onClick={() => setTuning(true)}>Reminder timing</Button>
            )}
            <Button
              variant="primary"
              icon={<CheckCheck size={15} />}
              disabled={unread === 0}
              onClick={() => { void markNotifications(state.notifications.filter((n) => !n.read).map((n) => n.id), 'read') }}
            >
              Mark all read
            </Button>
          </>
        }
      />

      <motion.div variants={listVariants} initial="initial" animate="animate" className="mb-4 grid gap-3 sm:grid-cols-3">
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Unread</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{unread}</p>
          <p className="mt-2 text-[12px] text-ink-muted">of {state.notifications.length} total</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad relative overflow-hidden">
          <span className="absolute inset-y-0 left-0 w-[3px] bg-status-critical" aria-hidden />
          <p className="text-[12.5px] font-medium text-ink-secondary">Critical</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-status-critical-ink">{critical}</p>
          <p className="mt-2 text-[12px] text-ink-muted">to deal with first</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Reminder lead time</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{state.reminders.rentDueLeadDays}d</p>
          <p className="mt-2 text-[12px] text-ink-muted">before a rent charge falls due</p>
        </motion.div>
      </motion.div>

      <div className="mb-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput value={query} onChange={setQuery} placeholder="Search notifications…" className="min-w-[220px] flex-1" />
          <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Filter by notification type" className="w-auto min-w-[170px]">
            <option value="all">All types</option>
            {Object.entries(KIND_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
          <Select value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)} aria-label="Filter by priority" className="w-auto min-w-[150px]">
            <option value="all">All priorities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="normal">Normal</option>
            <option value="low">Low</option>
          </Select>
        </div>
        <SegmentedControl
          ariaLabel="Filter by read state"
          value={read}
          onChange={setRead}
          size="sm"
          options={[
            { value: 'all', label: 'All', count: state.notifications.length },
            { value: 'unread', label: 'Unread', count: unread },
            { value: 'read', label: 'Read', count: state.notifications.length - unread },
          ]}
        />
      </div>

      {rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={<BellOff size={22} />}
            title={state.notifications.length === 0
              ? 'Nothing needs your attention'
              : unread === 0 && read === 'unread' ? 'You are all caught up' : 'Nothing matches'}
            body={
              state.notifications.length === 0
                ? 'Every alert here is worked out from your own records: due dates approaching, rent lapsing, leases ending, jobs falling behind. Nothing is outstanding.'
                : unread === 0 && read === 'unread'
                  ? 'Every reminder has been read. New alerts appear here as due dates approach and jobs fall behind.'
                  : 'No notifications match this combination of filters. Try widening the type or priority.'
            }
            action={state.notifications.length === 0
              ? undefined
              : <Button variant="secondary" onClick={() => { setRead('all'); setPriority('all'); setKind('all'); setQuery('') }}>Show everything</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {grouped.map(([date, items]) => (
            <Card key={date} className="overflow-hidden">
              <div className="flex items-baseline justify-between gap-3 border-b border-line bg-surface-inset/40 px-5 py-2.5 sm:px-6">
                <p className="text-[12px] font-semibold text-ink-secondary">{shortDate(date)}</p>
                <p className="text-[11.5px] text-ink-muted">{relativeDay(date)}</p>
              </div>
              <motion.ul variants={listVariants} initial="initial" animate="animate" className="divide-y divide-[rgb(var(--c-border))]">
                {items.map((n) => {
                  const meta = KIND_META[n.kind]
                  const pri = PRIORITY_META[n.priority]
                  const link = n.entity ? linkFor(n.entity) : null
                  return (
                    <motion.li key={n.id} variants={itemVariants} className={cx('relative transition-colors', !n.read && 'bg-accent-soft/25')}>
                      <span className={cx('absolute inset-y-0 left-0 w-[3px]', !n.read ? pri.bar : 'bg-transparent')} aria-hidden />
                      <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:px-6">
                        <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', pri.chip)} aria-hidden>
                          {meta.icon}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className={cx('text-[13.5px]', n.read ? 'font-medium text-ink-secondary' : 'font-semibold text-ink')}>{n.title}</p>
                            <Chip className={pri.chip}>{pri.label}</Chip>
                            <Chip className="bg-surface-inset text-ink-muted">{meta.label}</Chip>
                          </div>
                          <p className="mt-1 text-[12.5px] leading-relaxed text-ink-secondary">{n.body}</p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          {link && n.actionLabel && (
                            <ButtonLink size="sm" to={link} onClick={() => { if (!n.read) void markNotifications([n.id], 'read') }}>{n.actionLabel}</ButtonLink>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => { void markNotifications([n.id], n.read ? 'unread' : 'read') }}
                          >
                            {n.read ? 'Mark unread' : 'Mark read'}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => { void markNotifications([n.id], 'dismissed') }} aria-label={`Clear: ${n.title}`}>Clear</Button>
                        </div>
                      </div>
                    </motion.li>
                  )
                })}
              </motion.ul>
            </Card>
          ))}
          {page.more}
        </div>
      )}

      {tunable && <ReminderModal open={tuning} onClose={() => setTuning(false)} />}
    </>
  )
}

const LEADS: Array<{ key: keyof ReminderSettings; label: string; hint: string; unit: 'days' | 'hours'; options: number[] }> = [
  { key: 'rentDueLeadDays', label: 'Rent due', hint: 'Before a charge falls due.', unit: 'days', options: [1, 3, 5, 7, 10, 14] },
  { key: 'leaseExpiryLeadDays', label: 'Agreement ending', hint: 'Time to renew or find the next tenant.', unit: 'days', options: [30, 45, 60, 90, 120] },
  { key: 'checkInLeadHours', label: 'Arrival', hint: 'Before somebody is due to move in.', unit: 'hours', options: [6, 12, 24, 48, 72] },
  { key: 'vacancyAlertDays', label: 'Empty unit', hint: 'Once a unit has been empty this long.', unit: 'days', options: [7, 14, 21, 30, 45] },
  { key: 'maintenanceLeadDays', label: 'Job due', hint: 'Before a repair reaches its target date.', unit: 'days', options: [1, 2, 3, 5, 7] },
]

export function ReminderModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { state } = useStore()
  const { busy, run } = useSave()
  const [draft, setDraft] = useState(state.reminders)
  /* Start from what is saved each time it opens, not from a change that
     was abandoned last time. */
  useEffect(() => { if (open) setDraft(state.reminders) }, [open])
  const changed = LEADS.some(({ key }) => draft[key] !== state.reminders[key])

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Reminder timing"
      subtitle="How early each alert appears, for everyone in this workspace."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={busy || !changed}
            onClick={async () => { if (await run(() => api.updateReminders({ ...draft }), { title: 'Reminder timing saved' })) onClose() }}
          >
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {LEADS.map(({ key, label, hint, unit, options }) => (
          <Field key={key} label={label} id={`rem-${key}`} hint={hint}>
            <Select id={`rem-${key}`} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) })}>
              {/* Whatever is saved stays choosable, even off the usual steps. */}
              {[...new Set([...options, state.reminders[key]])].sort((a, b) => a - b).map((n) => (
                <option key={n} value={n}>{n} {n === 1 ? unit.slice(0, -1) : unit}</option>
              ))}
            </Select>
          </Field>
        ))}
      </div>
    </Modal>
  )
}
