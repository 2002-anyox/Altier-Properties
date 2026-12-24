import { useCallback, useEffect, useState } from 'react'
import { History, Monitor, RotateCw, Smartphone } from 'lucide-react'
import { Avatar, Button, Card, CardHeader, Chip, EmptyState } from './ui'
import { deviceName, isHandheld } from '../lib/device.js'
import { dateTime } from '../lib/format.js'
import { roleLabel } from '../lib/rbac.js'
import { workspace, type SignIn } from '../lib/api.js'

/** Said only when it was something other than typing a password. */
const HOW: Record<string, string> = {
  google: 'with Google',
  apple: 'with Apple',
  signup: 'created the workspace',
  invitation: 'accepted an invitation',
  switched: 'came from another workspace',
  password_changed: 'changed their password',
}

/**
 * Everybody who has signed in to this workspace, newest first.
 *
 * Shown to an owner only, and the server refuses anybody else. Tenants
 * are here too: theirs is a login like any other, and the one an owner is
 * least likely to be expecting.
 */
export function SignInHistory() {
  const [rows, setRows] = useState<SignIn[] | null>(null)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const load = useCallback((before?: string) => {
    setBusy(true)
    workspace.signIns(before)
      .then((page) => {
        setRows((held) => (before ? [...(held ?? []), ...page.signIns] : page.signIns))
        setMore(page.more)
        setProblem(null)
      })
      .catch((error: Error) => setProblem(error.message))
      .finally(() => setBusy(false))
  }, [])

  useEffect(() => { load() }, [load])

  return (
    <Card className="mt-5 overflow-hidden">
      <CardHeader
        title="Sign-in history"
        subtitle="Team members and tenants, newest first. Only owners can see this."
        action={(
          <Button size="sm" variant="ghost" icon={<RotateCw size={14} />} disabled={busy} onClick={() => load()}>
            Refresh
          </Button>
        )}
      />
      {problem && (
        <p role="alert" className="px-5 pb-5 pt-3 text-[13px] text-status-critical-ink sm:px-6">{problem}</p>
      )}
      {!problem && rows === null && (
        <p role="status" className="px-5 pb-6 pt-3 text-[13px] text-ink-muted sm:px-6">Loading sign-ins…</p>
      )}
      {rows?.length === 0 && (
        <EmptyState
          icon={<History size={20} />}
          title="No sign-ins yet"
          body="Each time somebody signs in to this workspace, it is listed here."
        />
      )}
      {!!rows?.length && (
        <ul className="mt-3 divide-y divide-[rgb(var(--c-border))] border-t border-line sm:hidden">
          {rows.map((row) => (
            <li key={row.id} className="space-y-2 px-5 py-3.5 text-[13px] text-ink-secondary">
              <div className="flex items-start justify-between gap-3">
                <Person row={row} withEmail={false} />
                <span className="shrink-0 text-right"><Standing row={row} /></span>
              </div>
              <p className="break-words text-[12px] text-ink-muted">{row.email}</p>
              <p>
                {dateTime(row.signedInAt)}
                {row.method && HOW[row.method] && <span className="text-ink-muted">, {HOW[row.method]}</span>}
              </p>
              <p className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <Device agent={row.userAgent} />
                <span className="text-[12px] text-ink-muted">Last active {dateTime(row.lastSeenAt)}</span>
              </p>
            </li>
          ))}
        </ul>
      )}
      {!!rows?.length && (
        <div className="scroll-x mt-3 hidden sm:block">
          <table className="w-full min-w-[760px] text-left text-[13px]">
            <thead className="text-ink-muted">
              <tr className="border-y border-line bg-surface-inset/50">
                <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Name</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Signed in</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Last active</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Device</th>
                <th scope="col" className="px-5 py-2.5 font-medium sm:px-6">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgb(var(--c-border))]">
              {rows.map((row) => (
                <tr key={row.id} className="transition-colors hover:bg-surface-inset/60">
                  <td className="px-5 py-3 sm:px-6">
                    <Person row={row} />
                  </td>
                  <td className="px-4 py-3 text-ink-secondary">
                    <span className="block whitespace-nowrap">{dateTime(row.signedInAt)}</span>
                    {row.method && HOW[row.method] && (
                      <span className="block text-[11.5px] text-ink-muted">{HOW[row.method]}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-ink-secondary">{dateTime(row.lastSeenAt)}</td>
                  <td className="px-4 py-3 text-ink-secondary">
                    <Device agent={row.userAgent} />
                  </td>
                  <td className="px-5 py-3 sm:px-6"><Standing row={row} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more && !problem && (
        <div className="border-t border-line px-5 py-3 sm:px-6">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => load(rows?.[rows.length - 1]?.id)}>
            Show older sign-ins
          </Button>
        </div>
      )}
    </Card>
  )
}

function Person({ row, withEmail = true }: { row: SignIn; withEmail?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <Avatar name={row.name} size={30} tone="soft" />
      <span className="min-w-0">
        <span className="block font-medium text-ink">{row.name}</span>
        <span className="block text-[11.5px] text-ink-muted">{roleLabel(row.role)}</span>
        {withEmail && <span className="block text-[11.5px] text-ink-muted">{row.email}</span>}
      </span>
    </span>
  )
}

function Device({ agent }: { agent: string | null }) {
  const Icon = isHandheld(agent) ? Smartphone : Monitor
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <Icon size={14} className="text-ink-muted" aria-hidden />
      {deviceName(agent)}
    </span>
  )
}

function Standing({ row }: { row: SignIn }) {
  if (row.current) return <Chip className="bg-gold-soft text-gold-ink">This device</Chip>
  if (row.open) return <Chip className="bg-status-good-soft text-status-good-ink">Signed in</Chip>
  return (
    <span className="text-ink-muted">
      {row.endedAt ? 'Signed out' : 'Timed out'}
      {row.endedAt && <span className="block whitespace-nowrap text-[11.5px]">{dateTime(row.endedAt)}</span>}
    </span>
  )
}
