import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import { Copy, KeyRound, Link2, ShieldOff, UserRound } from 'lucide-react'
import { PageHeader } from '../components/layout/PageHeader.js'
import {
  Avatar, Button, Card, CardHeader, Chip, EmptyState, Field, Input, Modal,
  SearchInput, SegmentedControl, usePages,
} from '../components/ui'
import { useStore } from '../lib/store.js'
import { can } from '../lib/rbac.js'
import { mediumDate } from '../lib/format.js'
import { itemVariants, listVariants } from '../lib/motion.js'
import { portal, type PortalLogin } from '../lib/api.js'
import { dialable } from '../lib/remind.js'
import type { Client } from '../lib/types.js'

/**
 * Tenants & guests — the people who rent from this portfolio, and which
 * of them can sign in to see their own records.
 *
 * Deliberately apart from Team & Access. A tenant is not a colleague: on
 * most plans their login costs nothing, and it opens one agreement, its
 * charges and its documents rather than any part of the portfolio. Mixing
 * the two lists is how somebody ends up with more access than intended.
 */
export default function Tenants() {
  const { state, toast } = useStore()
  const mayManage = can(state.role, 'edit:clients')

  const [logins, setLogins] = useState<PortalLogin[]>([])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'with' | 'without'>('all')
  const [problem, setProblem] = useState<string | null>(null)
  const [granting, setGranting] = useState<Client | null>(null)
  const [revoking, setRevoking] = useState<Client | null>(null)

  const refresh = useCallback(() => {
    portal.list().then((res) => { setLogins(res.portal); setProblem(null) })
      .catch((error: Error) => setProblem(error.message))
  }, [])
  useEffect(() => { refresh() }, [refresh])

  const hasLogin = useMemo(
    () => new Map(logins.map((l) => [l.clientId ?? '', l])),
    [logins],
  )

  const renters = useMemo(() => {
    const q = query.trim().toLowerCase()
    return state.clients
      .filter((c) => c.kind === 'tenant' || c.kind === 'guest')
      .filter((c) => {
        if (filter === 'with' && (!hasLogin.has(c.id) || hasLogin.get(c.id)!.invited)) return false
        if (filter === 'without' && hasLogin.has(c.id) && !hasLogin.get(c.id)!.invited) return false
        if (!q) return true
        return `${c.name} ${c.email} ${c.phone}`.toLowerCase().includes(q)
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [state.clients, query, filter, hasLogin])

  const withLogin = logins.filter((l) => !l.invited).length
  const page = usePages(renters)

  const revoke = async (client: Client) => {
    try {
      const res = await portal.revoke(client.id)
      setLogins(res.portal)
      toast({
        title: hasLogin.get(client.id)?.invited ? 'Link withdrawn' : 'Login closed',
        body: `${client.name} cannot sign in. Their record is unchanged.`,
        tone: 'success',
      })
    } catch (error) {
      toast({ title: 'Not closed', body: (error as Error).message, tone: 'critical' })
    } finally {
      setRevoking(null)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Workspace"
        title="Tenants & guests"
        description="The people who rent from you. Give one a login and they see their own agreement, charges, receipts and repairs, and nobody else's."
      />

      {problem && (
        <Card className="card-pad mb-5" role="alert">
          <p className="text-[13px] text-ink">Logins could not be loaded. {problem}</p>
          <Button size="sm" variant="secondary" className="mt-3" onClick={refresh}>Try again</Button>
        </Card>
      )}

      <Card className="card-pad mb-5">
        <div className="flex flex-wrap items-center gap-3">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Search by name, email or phone"
            className="min-w-[220px] flex-1"
          />
          <SegmentedControl
            value={filter}
            onChange={setFilter}
            ariaLabel="Filter by portal access"
            options={[
              { value: 'all', label: 'All' },
              { value: 'with', label: 'With a login' },
              { value: 'without', label: 'No login' },
            ]}
          />
        </div>
        {!problem && (
          <p className="mt-3 text-[12px] leading-relaxed text-ink-muted">
            {withLogin === 0
              ? 'Nobody has a login yet.'
              : `${withLogin} ${withLogin === 1 ? 'person has' : 'people have'} a login.`}
          </p>
        )}
      </Card>

      {renters.length === 0 ? (
        <Card className="card-pad">
          <EmptyState
            icon={<UserRound size={20} />}
            title="Nobody to show"
            body={query || filter !== 'all'
              ? 'No tenant or guest matches that.'
              : 'Tenants and guests appear here as soon as they are added on the Clients page.'}
          />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <CardHeader
            title="Renters"
            subtitle={`${renters.length} ${renters.length === 1 ? 'person' : 'people'}`}
          />
          <motion.ul variants={listVariants} initial="initial" animate="animate" className="mt-3 divide-y divide-[rgb(var(--c-border))]">
            {page.rows.map((client) => {
              const login = hasLogin.get(client.id)
              return (
                <motion.li
                  key={client.id}
                  variants={itemVariants}
                  className="flex flex-wrap items-center gap-3 px-5 py-3.5 sm:px-6"
                >
                  <Avatar name={client.name} size={32} tone="soft" />
                  <span className="min-w-0 flex-1">
                    <Link
                      to={`/clients/${client.id}`}
                      className="link-underline block truncate text-[13.5px] font-medium text-ink"
                    >
                      {client.name}
                    </Link>
                    <span className="block truncate text-[11.5px] text-ink-muted">
                      {client.email || 'No email on file'}
                      {client.kind === 'guest' ? ' · guest' : ' · tenant'}
                    </span>
                  </span>

                  {login ? (
                    <Chip className={login.invited ? 'bg-accent-soft text-accent-ink' : 'bg-status-good-soft text-status-good-ink'}>
                      {login.invited ? 'Link not used yet' : login.hasPassword ? 'Can sign in' : 'No password set'}
                    </Chip>
                  ) : (
                    <Chip className="bg-surface-inset text-ink-muted">No login</Chip>
                  )}

                  <span className="hidden w-28 text-right text-[11.5px] text-ink-muted sm:block">
                    {login ? `${login.invited ? 'expires' : 'since'} ${mediumDate(login.since)}` : ''}
                  </span>

                  {mayManage && (
                    <span className="flex gap-1.5">
                      {(!login || login.invited) && (
                        <Button
                          size="sm" variant="secondary" icon={<KeyRound size={13} />}
                          onClick={() => setGranting(client)}
                          disabled={!client.email}
                          title={client.email ? undefined : 'Add an email address to their record first'}
                        >
                          {login ? 'New link' : 'Give access'}
                        </Button>
                      )}
                      {login && (
                        <Button size="sm" variant="ghost" icon={<ShieldOff size={13} />} onClick={() => setRevoking(client)}>
                          {login.invited ? 'Withdraw' : 'Close login'}
                        </Button>
                      )}
                    </span>
                  )}
                </motion.li>
              )
            })}
          </motion.ul>
          {page.more}
        </Card>
      )}

      <GrantModal
        client={granting}
        onClose={() => setGranting(null)}
        onGranted={setLogins}
      />

      <Modal
        open={!!revoking}
        onClose={() => setRevoking(null)}
        title="Close this login"
        subtitle={revoking ? `${revoking.name} will no longer be able to sign in.` : ''}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRevoking(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => { if (revoking) void revoke(revoking) }}>
              Close login
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-ink-secondary">
          Their client record, agreement and payment history stay exactly as they are.
          Only the login goes.
        </p>
      </Modal>
    </>
  )
}

/**
 * Opening a login for one renter.
 *
 * A link by default: they choose their own password and nobody here ever
 * knows it. A password can still be set for somebody sitting at the desk.
 */
function GrantModal({
  client, onClose, onGranted,
}: { client: Client | null; onClose: () => void; onGranted: (logins: PortalLogin[]) => void }) {
  const { toast } = useStore()
  const [how, setHow] = useState<'link' | 'password'>('link')
  const [password, setPassword] = useState('')
  const [link, setLink] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { setPassword(''); setProblem(null); setLink(null); setHow('link') }, [client])

  const grant = async () => {
    if (!client || busy) return
    setBusy(true)
    setProblem(null)
    try {
      if (how === 'link') {
        const res = await portal.invite(client.id)
        setLink(res.link)
        onGranted(res.portal)
      } else {
        const res = await portal.grant(client.id, password)
        onGranted(res.portal)
        toast({ title: 'Login opened', body: `${client.name} signs in with ${client.email}. Tell them the password yourself.`, tone: 'success' })
        onClose()
      }
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link)
      toast({ title: 'Link copied', tone: 'success' })
    } catch {
      toast({ title: 'Copy it by hand', body: 'This browser would not allow it.', tone: 'default' })
    }
  }

  const words = `Hello ${client?.name ?? ''}, use this link to see your agreement, payments and receipts, and to report a repair: ${link ?? ''}`
  const number = dialable(client?.phone ?? '')

  return (
    <Modal
      open={!!client}
      onClose={onClose}
      title={link ? 'Their link is ready' : 'Give them a login'}
      subtitle={link
        ? 'Altier does not send messages, so pass it on yourself.'
        : client ? `${client.name} sees their own agreement, charges, receipts and repairs.` : ''}
      footer={link ? <Button variant="primary" onClick={onClose}>Done</Button> : (
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary" icon={how === 'link' ? <Link2 size={14} /> : <KeyRound size={14} />}
            onClick={() => { void grant() }} disabled={busy || (how === 'password' && password.length < 10)}
          >
            {busy ? 'Opening…' : how === 'link' ? 'Create link' : 'Open login'}
          </Button>
        </>
      )}
    >
      {link ? (
        <div className="grid gap-4">
          <p className="text-[13px] leading-relaxed text-ink-secondary">
            It works once, for {client?.email}, and expires in seven days. It is shown only here; you can make a new one any time.
          </p>
          <div className="flex items-center gap-2 rounded-2xl border border-line bg-surface-inset/60 p-3">
            <code className="scroll-x flex-1 whitespace-nowrap text-[12px] text-ink-secondary">{link}</code>
            <Button size="sm" variant="secondary" icon={<Copy size={13} />} onClick={() => { void copy() }}>Copy</Button>
          </div>
          {number && (
            <a
              className="link-underline w-fit text-[13px] font-medium text-accent-text"
              href={`https://wa.me/${number.replace(/\D/g, '')}?text=${encodeURIComponent(words)}`}
              target="_blank" rel="noreferrer"
            >
              Open in WhatsApp
            </a>
          )}
        </div>
      ) : (
        <div className="grid gap-4">
          <SegmentedControl
            ariaLabel="How they get in" size="sm" value={how} onChange={setHow}
            options={[{ value: 'link', label: 'Send them a link' }, { value: 'password', label: 'Set a password' }]}
          />
          <p className="text-[13px] leading-relaxed text-ink-secondary">
            {how === 'link'
              ? <>They open it, choose their own password and sign in with <span className="text-ink">{client?.email}</span>.</>
              : <>They sign in with <span className="text-ink">{client?.email}</span> and the password you set. Ask them to change it.</>}
          </p>
          {how === 'password' && (
            <Field label="Password" id="pt-password" hint="At least 10 characters.">
              <Input
                id="pt-password" type="password" autoComplete="new-password"
                value={password} onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          )}
          {problem && (
            <p role="alert" className="text-[12.5px] leading-relaxed text-status-critical-ink">{problem}</p>
          )}
        </div>
      )}
    </Modal>
  )
}
