import { useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { Link, useSearchParams } from 'react-router-dom'
import { Columns3, LayoutList, Plus, Search, Timer, Wrench } from 'lucide-react'
import { PageHeader } from '../components/layout/PageHeader.js'
import {
  Button, Card, Chip, Drawer, EmptyState, Field, Input, MAINTENANCE_STATUS_META, MaintenanceChip,
  Modal, NumberInput, PRIORITY_META, PriorityChip, SearchInput, SegmentedControl, Select, Textarea, cx,
  pressable, usePages,
} from '../components/ui'
import { acceptable, readNumber } from '../lib/numeric.js'
import { api } from '../lib/api.js'
import { useLookups, useStore } from '../lib/store.js'
import { useSave } from '../components/forms/useSave.js'
import { can, roleLabel } from '../lib/rbac.js'
import { TODAY, dayOffset, daysBetween, iso } from '../lib/dates.js'
import { mediumDate, money, relativeDay, shortDate } from '../lib/format.js'
import { itemVariants, listVariants } from '../lib/motion.js'
import type {
  MaintenanceCategory, MaintenancePriority, MaintenanceRequest, MaintenanceStatus,
} from '../lib/types.js'
import { MAINTENANCE_CATEGORIES } from '../lib/types.js'
import { MAINTENANCE_CATEGORY_LABEL } from '../lib/labels.js'

const COLUMNS: MaintenanceStatus[] = ['reported', 'scheduled', 'in_progress', 'awaiting_parts', 'completed']

export default function Maintenance() {
  const { state } = useStore()
  const { propertyById, memberById } = useLookups()
  const { busy, run } = useSave()
  const [params, setParams] = useSearchParams()
  const [view, setView] = useState<'board' | 'list'>('board')
  const [query, setQuery] = useState('')
  const [priority, setPriority] = useState<'all' | MaintenancePriority>('all')
  const [propertyId, setPropertyId] = useState('all')
  /* The job on screen is looked up each time, so the drawer shows what was
     last saved rather than the copy it was opened with. */
  const openId = params.get('job')
  const open = useMemo(() => state.maintenance.find((m) => m.id === openId) ?? null, [state.maintenance, openId])
  const setOpen = (m: MaintenanceRequest | null) => setParams((now) => {
    const next = new URLSearchParams(now)
    if (m) next.set('job', m.id)
    else next.delete('job')
    return next
  }, { replace: true })
  const [creating, setCreating] = useState(false)
  /* The job being closed, while it is being asked what it cost. */
  const [closing, setClosing] = useState<MaintenanceRequest | null>(null)
  const [finalCost, setFinalCost] = useState('')
  /* Staff, not tenants — a portal login is not somebody to hand a job to. */
  const assignable = state.team.filter((t) => t.role !== 'tenant')
  const blank = () => ({
    title: '',
    propertyId: propertyId !== 'all' ? propertyId : state.properties[0]?.id ?? '',
    priority: 'medium' as MaintenancePriority,
    category: 'plumbing' as MaintenanceCategory,
    description: '',
    vendor: '',
    dueOn: dayOffset(7),
    estimatedCost: 0,
    /* Whoever is logging it, until they say otherwise. Somebody has to
       own a job from the moment it exists, and it is fairer that it is
       the person raising it than a name picked by the code. */
    assigneeId: assignable.some((t) => t.id === state.currentUserId) ? state.currentUserId : assignable[0]?.id ?? '',
  })
  const [draft, setDraft] = useState(blank)
  const start = () => { setDraft(blank()); setCreating(true) }
  useEffect(() => { setFinalCost('') }, [closing])

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return state.maintenance.filter((m) => {
      if (priority !== 'all' && m.priority !== priority) return false
      if (propertyId !== 'all' && m.propertyId !== propertyId) return false
      if (!q) return true
      return `${m.title} ${m.reference} ${m.vendor} ${propertyById(m.propertyId)?.name ?? ''}`.toLowerCase().includes(q)
    })
  }, [state.maintenance, propertyById, query, priority, propertyId])
  const page = usePages(rows)

  const openJobs = state.maintenance.filter((m) => m.status !== 'completed')
  const overdue = openJobs.filter((m) => daysBetween(iso(TODAY), m.dueOn) < 0)
  const finished = state.maintenance.filter((m) => m.status === 'completed')
  const spend = finished.reduce((a, m) => a + (m.actualCost ?? 0), 0)
  const uncosted = finished.filter((m) => m.actualCost === null).length
  const committed = openJobs.reduce((a, m) => a + m.estimatedCost, 0)

  const createRequest = async () => {
    const ok = await run(() => api.addMaintenance({
      title: draft.title.trim(), propertyId: draft.propertyId, description: draft.description.trim(),
      category: draft.category, priority: draft.priority, vendor: draft.vendor.trim(), dueOn: draft.dueOn,
      estimatedCost: Math.max(0, Math.round(draft.estimatedCost)), assigneeId: draft.assigneeId,
    }), { title: 'Job raised', body: `${draft.title.trim()} is on the board.` })
    if (ok) setCreating(false)
  }

  const setStatus = (m: MaintenanceRequest, status: MaintenanceStatus) => {
    /* Closing a job is when somebody knows what it cost, so that is when
       to ask. Everything else moves straight away. */
    if (status === 'completed') { setClosing(m); return }
    void run(() => api.setMaintenanceStatus(m.id, status), { title: `${m.reference} moved to ${MAINTENANCE_STATUS_META[status].label.toLowerCase()}` })
  }

  const openProperty = open ? propertyById(open.propertyId) : undefined
  const assignee = open ? memberById(open.assigneeId) : undefined

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Maintenance"
        description="Every job from report to finish, with who is doing it, what it cost and when."
        actions={
          <>
            <SegmentedControl
              ariaLabel="Change maintenance view"
              value={view}
              onChange={setView}
              options={[
                { value: 'board', label: <span className="inline-flex items-center gap-1.5"><Columns3 size={14} /><span className="sr-only sm:not-sr-only">Board</span></span> },
                { value: 'list', label: <span className="inline-flex items-center gap-1.5"><LayoutList size={14} /><span className="sr-only sm:not-sr-only">List</span></span> },
              ]}
            />
            {can(state.role, 'edit:maintenance') && (
              <Button variant="primary" icon={<Plus size={15} />} onClick={start} disabled={state.properties.length === 0}>
                Raise job
              </Button>
            )}
          </>
        }
      />

      <motion.div variants={listVariants} initial="initial" animate="animate" className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Open jobs</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{openJobs.length}</p>
          <p className="mt-2 text-[12px] text-ink-muted">{openJobs.filter((m) => m.priority === 'urgent').length} urgent</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad relative overflow-hidden">
          <span className="absolute inset-y-0 left-0 w-[3px] bg-status-critical" aria-hidden />
          <p className="text-[12.5px] font-medium text-ink-secondary">Past due</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-status-critical-ink">{overdue.length}</p>
          <p className="mt-2 text-[12px] text-ink-muted">jobs beyond their target date</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Spend to date</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{money(spend)}</p>
          <p className="mt-2 text-[12px] text-ink-muted">{uncosted > 0 ? `${uncosted} finished job${uncosted === 1 ? ' has' : 's have'} no cost yet` : 'on finished jobs'}</p>
        </motion.div>
        <motion.div variants={itemVariants} className="card card-pad">
          <p className="text-[12.5px] font-medium text-ink-secondary">Expected on open jobs</p>
          <p className="tnum mt-2 text-[26px] font-semibold leading-none text-ink">{money(committed)}</p>
          <p className="mt-2 text-[12px] text-ink-muted">from the estimates</p>
        </motion.div>
      </motion.div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Search job, reference, contractor or property…" className="min-w-[220px] flex-1" />
        <Select value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)} aria-label="Filter by priority" className="w-auto min-w-[150px]">
          <option value="all">All priorities</option>
          <option value="urgent">Urgent</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </Select>
        <Select value={propertyId} onChange={(e) => setPropertyId(e.target.value)} aria-label="Filter by property" className="w-auto min-w-[180px]">
          <option value="all">All properties</option>
          {state.properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      </div>

      {rows.length === 0 ? (
        <Card>
          {state.maintenance.length === 0 ? (
            <EmptyState
              icon={<Wrench size={22} />}
              title="Nothing to fix"
              body={state.properties.length === 0
                ? 'Jobs are raised against a property, so add one first.'
                : 'No jobs have been raised. Anything reported here moves across the board as it is scheduled, worked and closed.'}
              action={can(state.role, 'edit:maintenance') && state.properties.length > 0
                ? <Button variant="primary" icon={<Plus size={15} />} onClick={start}>Raise a job</Button>
                : undefined}
            />
          ) : (
            <EmptyState
              icon={<Search size={22} />}
              title="No jobs match"
              body="Nothing on the board matches this filter. Clear the priority or pick a different property."
              action={<Button variant="secondary" onClick={() => { setQuery(''); setPriority('all'); setPropertyId('all') }}>Reset filters</Button>}
            />
          )}
        </Card>
      ) : view === 'board' ? (
        <div className="scroll-x -mx-4 px-4 pb-2 sm:-mx-6 sm:px-6">
          <div className="flex gap-4" style={{ minWidth: 1080 }}>
            {COLUMNS.map((col) => {
              const items = rows.filter((m) => m.status === col)
              return (
                <div key={col} className="flex w-[216px] shrink-0 flex-col">
                  <div className="mb-2.5 flex items-center justify-between gap-2 px-1">
                    <span className="text-[12.5px] font-semibold text-ink">{MAINTENANCE_STATUS_META[col].label}</span>
                    <span className="tnum rounded-full bg-surface-inset px-1.5 py-0.5 text-[11px] text-ink-muted">{items.length}</span>
                  </div>
                  <motion.ul variants={listVariants} initial="initial" animate="animate" className="flex flex-col gap-2.5">
                    {items.map((m) => {
                      const p = propertyById(m.propertyId)
                      const late = daysBetween(iso(TODAY), m.dueOn) < 0 && m.status !== 'completed'
                      return (
                        <motion.li key={m.id} variants={itemVariants}>
                          <button
                            onClick={() => setOpen(m)}
                            className="card w-full p-3.5 text-left transition-[transform,box-shadow] duration-300 ease-premium hover:-translate-y-0.5 hover:shadow-lift"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <PriorityChip priority={m.priority} />
                              <span className="tnum shrink-0 text-[11px] text-ink-muted">{m.reference}</span>
                            </div>
                            <p className="mt-2.5 text-[13px] font-medium leading-snug text-ink">{m.title}</p>
                            <p className="mt-1 truncate text-[11.5px] text-ink-muted">{p?.name}</p>
                            <div className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-2.5">
                              <span className={cx('inline-flex items-center gap-1 text-[11px]', late ? 'text-status-critical-ink' : 'text-ink-muted')}>
                                <Timer size={11} /> {shortDate(m.dueOn)}
                              </span>
                              <span className="tnum text-[11px] text-ink-muted">{cost(m, true)}</span>
                            </div>
                          </button>
                        </motion.li>
                      )
                    })}
                    {items.length === 0 && (
                      <li className="rounded-2xl border border-dashed border-line px-3 py-6 text-center text-[11.5px] text-ink-muted">
                        Nothing here
                      </li>
                    )}
                  </motion.ul>
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        <Card className="overflow-hidden">
          <div className="scroll-x">
            <table className="w-full min-w-[900px] text-left text-[13px]">
              <thead className="text-ink-muted">
                <tr className="border-b border-line bg-surface-inset/50">
                  <th scope="col" className="px-5 py-3 font-medium sm:px-6">Job</th>
                  <th scope="col" className="px-4 py-3 font-medium">Property</th>
                  <th scope="col" className="px-4 py-3 font-medium">Contractor</th>
                  <th scope="col" className="px-4 py-3 font-medium">Priority</th>
                  <th scope="col" className="px-4 py-3 font-medium">Status</th>
                  <th scope="col" className="px-4 py-3 font-medium">Due</th>
                  <th scope="col" className="px-5 py-3 text-right font-medium sm:px-6">Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgb(var(--c-border))]">
                {page.rows.map((m) => {
                  const p = propertyById(m.propertyId)
                  const late = daysBetween(iso(TODAY), m.dueOn) < 0 && m.status !== 'completed'
                  return (
                    <tr key={m.id} {...pressable(() => setOpen(m), `Open ${m.title}`)} className="cursor-pointer transition-colors hover:bg-surface-inset/60">
                      <td className="px-5 py-3 sm:px-6">
                        <span className="block font-medium text-ink">{m.title}</span>
                        <span className="block text-[11.5px] text-ink-muted">{m.reference} · {m.trade}</span>
                      </td>
                      <td className="px-4 py-3 text-ink-secondary">{p?.name}</td>
                      <td className="px-4 py-3 text-ink-secondary">{m.vendor || '—'}</td>
                      <td className="px-4 py-3"><PriorityChip priority={m.priority} /></td>
                      <td className="px-4 py-3"><MaintenanceChip status={m.status} /></td>
                      <td className={cx('px-4 py-3', late ? 'text-status-critical-ink' : 'text-ink-secondary')}>{shortDate(m.dueOn)}</td>
                      <td className="tnum px-5 py-3 text-right font-semibold text-ink sm:px-6">{cost(m)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {page.more}
          </div>
        </Card>
      )}

      {/* --------------------------- Job detail drawer -------------------------- */}
      <Drawer
        open={!!open}
        onClose={() => setOpen(null)}
        title={open?.title ?? ''}
        subtitle={open && <span>{[open.reference, open.trade, `reported ${relativeDay(open.reportedOn)}`].filter(Boolean).join(' · ')}</span>}
        footer={
          open && can(state.role, 'edit:maintenance') ? (
            <>
              <Select
                value={open.status}
                disabled={busy}
                onChange={(e) => setStatus(open, e.target.value as MaintenanceStatus)}
                aria-label="Change job status"
                className="w-auto min-w-[170px]"
              >
                {COLUMNS.map((c) => <option key={c} value={c}>{MAINTENANCE_STATUS_META[c].label}</option>)}
              </Select>
              <Button variant="primary" onClick={() => setClosing(open)} disabled={busy}>
                {open.status !== 'completed' ? 'Mark complete' : open.actualCost === null ? 'Add the cost' : 'Change the cost'}
              </Button>
            </>
          ) : (
            <Button variant="secondary" onClick={() => setOpen(null)}>Close</Button>
          )
        }
      >
        {open && (
          <div className="space-y-6">
            <div className="flex flex-wrap gap-2">
              <PriorityChip priority={open.priority} />
              <MaintenanceChip status={open.status} />
              <Chip className="bg-surface-inset text-ink-secondary">{MAINTENANCE_CATEGORY_LABEL[open.category]}</Chip>
              {open.clientId && <Chip className="bg-accent-soft text-accent-ink">Reported by the tenant</Chip>}
            </div>

            <p className="text-[13.5px] leading-relaxed text-ink-secondary">{open.description}</p>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-4 text-[13px]">
              <Detail label="Property" value={<Link to={`/properties/${open.propertyId}`} className="text-ink hover:text-accent-text">{openProperty?.name}</Link>} />
              <Detail label="Reported by" value={open.reportedBy} />
              <Detail label="Contractor" value={open.vendor || 'Nobody yet'} />
              <Detail
                label="Assigned to"
                value={can(state.role, 'edit:maintenance') && open.status !== 'completed' ? (
                  <Select
                    aria-label={`Who is doing ${open.reference}`}
                    className="w-full"
                    value={open.assigneeId ?? ''}
                    disabled={busy}
                    onChange={(e) => {
                      const next = e.target.value
                      void run(() => api.reassignMaintenance(open.id, next), {
                        title: `${open.reference} handed on`,
                        body: `${memberById(next)?.name ?? 'A colleague'} is on it.`,
                      })
                    }}
                  >
                    {assignable.map((t) => (
                      <option key={t.id} value={t.id}>{t.name} · {roleLabel(t.role)}</option>
                    ))}
                  </Select>
                ) : (assignee?.name ?? '—')}
              />
              <Detail label="Reported" value={mediumDate(open.reportedOn)} />
              <Detail label="Target date" value={`${mediumDate(open.dueOn)} · ${relativeDay(open.dueOn)}`} />
              <Detail label="Estimate" value={open.estimatedCost ? money(open.estimatedCost) : 'None given'} />
              <Detail label="Actual cost" value={open.actualCost !== null ? money(open.actualCost) : open.status === 'completed' ? 'No cost entered yet' : 'Entered when it is finished'} />
            </dl>

            <div>
              <h4 className="flex items-center gap-2 text-[13px] font-semibold text-ink"><Timer size={14} className="text-ink-muted" /> Timeline</h4>
              <ol className="mt-3">
                {open.timeline.map((t, i, arr) => (
                  <li key={`${t.at}-${i}`} className="relative flex gap-3.5 pb-4 last:pb-0">
                    <span className="relative flex flex-col items-center">
                      <span className={cx('mt-1 h-2.5 w-2.5 shrink-0 rounded-full', i === arr.length - 1 ? 'bg-accent' : 'bg-line-strong')} />
                      {i < arr.length - 1 && <span className="mt-1 w-px flex-1 bg-line" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] text-ink">{t.label}</p>
                      <p className="mt-0.5 text-[11.5px] text-ink-muted">{mediumDate(t.at)} · {t.by}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </Drawer>

      {/* ------------------------------ New job modal --------------------------- */}
      {/* What it actually cost. Pre-filled with the estimate as a starting
          point, never as an answer: the estimate used to be copied into
          this column on completion, which made the spend figure a sum of
          guesses. Cleared, the job closes with "not yet invoiced", which
          is at least true. */}
      <Modal
        open={!!closing}
        onClose={() => setClosing(null)}
        title={closing?.status === 'completed' ? 'What this job cost' : 'Finish this job'}
        subtitle={closing ? `${closing.reference} · ${closing.title}` : ''}
        footer={
          <>
            <Button variant="secondary" onClick={() => setClosing(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={busy || (closing?.status === 'completed' && readNumber(finalCost, true) === null)}
              onClick={async () => {
                if (!closing) return
                /* Read as money, so 2,500,000 typed with its separators is
                   the figure and not NaN. */
                const typed = readNumber(finalCost, true)
                const spent = typed === null ? null : Math.max(0, Math.round(typed))
                const ok = await run(() => api.setMaintenanceStatus(closing.id, 'completed', spent), {
                  title: closing.status === 'completed' ? `${closing.reference} cost saved` : `${closing.reference} finished`,
                  body: spent === null ? 'Add the cost when the bill comes in.' : `${money(spent)} recorded against it.`,
                })
                if (ok) setClosing(null)
              }}
            >
              {busy ? 'Saving…' : closing?.status === 'completed' ? 'Save the cost' : 'Finish job'}
            </Button>
          </>
        }
      >
        <div className="grid gap-4">
          <Field
            label="What it came to"
            id="job-final"
            hint={closing?.status === 'completed' ? undefined : 'Leave it blank if the bill has not arrived yet.'}
          >
            <Input
              id="job-final" type="text" inputMode="decimal" autoFocus
              className="tnum"
              value={finalCost}
              onChange={(e) => { if (acceptable(e.target.value, true)) setFinalCost(e.target.value) }}
              placeholder={closing ? String(closing.estimatedCost || '') : ''}
            />
          </Field>
          {closing && closing.estimatedCost > 0 && (
            <p className="rounded-xl border border-line bg-surface-inset/50 px-3.5 py-3 text-[12.5px] leading-relaxed text-ink-secondary">
              Estimated at {money(closing.estimatedCost)}.
              {(() => {
                const typed = readNumber(finalCost, true)
                if (typed === null) return ''
                if (typed > closing.estimatedCost) return ` That is ${money(typed - closing.estimatedCost)} over.`
                if (typed < closing.estimatedCost) return ` That is ${money(closing.estimatedCost - typed)} under.`
                return ''
              })()}
            </p>
          )}
        </div>
      </Modal>

      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="Raise a maintenance job"
        subtitle="It starts in Reported and moves across the board as work goes on."
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreating(false)}>Cancel</Button>
            <Button variant="primary" onClick={createRequest} disabled={busy || !draft.title.trim() || !draft.propertyId || !draft.dueOn}>{busy ? 'Saving…' : 'Raise job'}</Button>
          </>
        }
      >
        <div className="grid gap-4">
          <Field label="What needs doing" id="job-title">
            <Input id="job-title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="e.g. Replace failed extractor fan" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Property" id="job-prop">
              <Select id="job-prop" value={draft.propertyId} onChange={(e) => setDraft({ ...draft, propertyId: e.target.value })}>
                {state.properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <Field label="Kind of job" id="job-category">
              <Select
                id="job-category"
                value={draft.category}
                onChange={(e) => setDraft({ ...draft, category: e.target.value as MaintenanceCategory })}
              >
                {MAINTENANCE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{MAINTENANCE_CATEGORY_LABEL[c]}</option>
                ))}
              </Select>
            </Field>
            <Field label="Priority" id="job-priority">
              <Select id="job-priority" value={draft.priority} onChange={(e) => setDraft({ ...draft, priority: e.target.value as MaintenancePriority })}>
                {(Object.keys(PRIORITY_META) as MaintenancePriority[]).map((p) => <option key={p} value={p}>{PRIORITY_META[p].label}</option>)}
              </Select>
            </Field>
            <Field label="Contractor" id="job-vendor" hint="Leave blank if nobody is booked yet.">
              <Input id="job-vendor" value={draft.vendor} onChange={(e) => setDraft({ ...draft, vendor: e.target.value })} />
            </Field>
            <Field label="Target date" id="job-due">
              <Input id="job-due" type="date" value={draft.dueOn} onChange={(e) => setDraft({ ...draft, dueOn: e.target.value })} />
            </Field>
            <Field
              label="Estimated cost"
              id="job-estimate"
              hint="What you expect it to come to."
            >
              <NumberInput
                id="job-estimate" money min={0} step={10_000}
                value={draft.estimatedCost}
                onChange={(v) => setDraft({ ...draft, estimatedCost: v })}
              />
            </Field>
            <Field
              label="Assigned to"
              id="job-assignee"
              hint="Who is seeing it through. It can be handed on from the board."
            >
              <Select
                id="job-assignee"
                value={draft.assigneeId}
                onChange={(e) => setDraft({ ...draft, assigneeId: e.target.value })}
              >
                {assignable.map((t) => (
                  <option key={t.id} value={t.id}>{t.name} · {roleLabel(t.role)}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Detail" id="job-desc" hint="Anything the contractor needs to know before attending.">
            <Textarea id="job-desc" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Access notes, symptoms, parts already tried…" />
          </Field>
        </div>
      </Modal>
    </>
  )
}

/** What it cost, or what it is expected to, saying which. */
const cost = (m: MaintenanceRequest, short = false) =>
  m.actualCost !== null ? money(m.actualCost, short)
    : m.status === 'completed' ? 'No cost yet'
      : m.estimatedCost ? `est. ${money(m.estimatedCost, short)}` : '—'

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[12px] text-ink-muted">{label}</dt>
      <dd className="mt-1 text-[13px] text-ink-secondary">{value}</dd>
    </div>
  )
}
