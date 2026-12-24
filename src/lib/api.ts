/* ------------------------------------------------------------------ *
 * API client
 *
 * Two states, and the app says which one it is in rather than papering
 * over the difference:
 *
 *   database    — an API answered, so the portfolio is real and every
 *                 change is written back
 *   unreachable — there should be an API and there is not, which is a
 *                 fault to report, not a reason to invent records
 *
 * There is no third. This build carries no sample records of any kind, so
 * there is nothing to fall back to even by accident: showing somebody
 * twenty-four properties they do not own, because a connection string was
 * wrong, is worse than showing nothing. What ships is the app; the
 * records are whatever their own database holds.
 * ------------------------------------------------------------------ */

import { DEFAULT_REMINDERS, EMPTY_BUSINESS } from './defaults.js'
import type {
  Booking, Business, Client, Expense, ManualCharge, Portfolio, Property, Role, TeamMember,
} from './types.js'

export type DataSource = 'database' | 'unreachable'

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '/api'
/* Long enough for a serverless function and its database to wake up. At
   four seconds a cold start read as an outage. */
const PROBE_TIMEOUT_MS = 20_000

/**
 * Nothing at all, which is what a new deployment holds and what the app
 * shows anybody who is not signed in. Reminder settings are the exception:
 * they are a settings row rather than a record, and every screen that
 * reads them would otherwise have to guard against their absence.
 */
export const emptyPortfolio = (): Portfolio => ({
  properties: [],
  clients: [],
  bookings: [],
  invoices: [],
  maintenance: [],
  team: [],
  expenses: [],
  reads: [],
  business: EMPTY_BUSINESS,
  reminders: DEFAULT_REMINDERS,
})

/** A 404 page can be perfectly valid HTML; only a real payload counts. */
function isPortfolio(value: unknown): value is Portfolio {
  const p = value as Portfolio | null
  return !!p && Array.isArray(p.properties) && Array.isArray(p.invoices)
    && Array.isArray(p.clients) && !!p.reminders
}

/** A failure the caller may want to distinguish, not just report. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Seat figures, when the refusal was the subscription's doing. */
    readonly seats?: SeatUsage,
  ) { super(message) }
}

/**
 * The plan is full, or lapsed. Worth its own question because the answer
 * is an upgrade prompt rather than an error: nothing went wrong, the
 * workspace simply has no room for another person.
 */
export const needsUpgrade = (error: unknown) =>
  error instanceof ApiError && error.status === 402

/** Signed out mid-session. The store listens for this and shows the door. */
export const isSignedOut = (error: unknown) =>
  error instanceof ApiError && error.status === 401

async function send(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    signal: init?.signal ?? AbortSignal.timeout(60_000),
    // The session cookie is httpOnly; the browser attaches it, not us.
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...init?.headers },
  }).catch((error: Error) => {
    /* "Failed to fetch" is the browser talking to a developer. */
    throw new Error(error.name === 'TimeoutError'
      ? 'The server took too long to answer. Check whether the change was saved before trying again.'
      : 'Could not reach the server. Check your connection and try again.')
  })
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    if (res.status === 413) throw new ApiError('That file is too large. The most is 4 MB.', 413)
    const failure = body as { error?: string; seats?: SeatUsage } | null
    throw new ApiError(
      failure?.error ?? `Request failed (${res.status})`,
      res.status,
      failure?.seats,
    )
  }
  return body
}

async function request(path: string, init?: RequestInit): Promise<Portfolio> {
  const body = await send(path, init)
  if (!isPortfolio(body)) throw new Error('The server returned an unexpected response.')
  return body
}

/**
 * Is there an API here at all, and if so who are we.
 *
 * Kept separate from loading the portfolio because the answers differ: no
 * API at all is a deployment fault, while an API that refuses us is
 * simply somebody who needs to sign in, and the two need different
 * screens.
 */
export async function probeSession(): Promise<Session | null> {
  try {
    const res = await fetch(`${BASE}/auth/me`, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    if (!res.ok) return null
    const body = await res.json()
    return (body && typeof body === 'object' && 'setupNeeded' in body) ? body as Session : null
  } catch {
    return null
  }
}

export async function loadPortfolio(): Promise<{ portfolio: Portfolio; source: DataSource }> {
  try {
    const res = await fetch(`${BASE}/portfolio`, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    if (!res.ok) throw new ApiError(String(res.status), res.status)
    const body = await res.json()
    if (!isPortfolio(body)) throw new Error('The server returned an unexpected response.')
    return { portfolio: body, source: 'database' }
  } catch {
    /* Deliberately not a fallback. The caller shows the fault; inventing a
       portfolio here would hide a broken deployment behind plausible
       figures, which is the one failure nobody would think to check. */
    return { portfolio: emptyPortfolio(), source: 'unreachable' }
  }
}

/** What went wrong, and what to do about it. */
export interface Diagnosis {
  /** The headline: what failed. */
  detail: string
  /** The next action, when the failure names one. */
  remedy?: string
}

/** Reads whatever came back, JSON or not, without throwing. */
async function readBody(res: Response): Promise<{
  error?: string; schema?: string; missing?: string[]; remedy?: string
  detail?: string; code?: string; text: string
}> {
  const text = await res.text().catch(() => '')
  try {
    const parsed = JSON.parse(text) as {
      error?: string; schema?: string; missing?: string[]
      remedy?: string; detail?: string; code?: string
    }
    return { ...parsed, text }
  } catch {
    /* Not JSON: a platform error page rather than ours. The first line is
       usually the only useful part, and the rest is markup. */
    return { text: text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) }
  }
}

/**
 * Why the portfolio could not be loaded, for the screen that has to
 * explain it.
 *
 * Two probes, because the interesting failures show up in different
 * places. /api/health answers even when the schema is missing, which
 * separates "no server" from "a server pointed at the wrong database";
 * and a database that is merely *behind* passes health and fails on the
 * first query naming a column it does not have yet.
 */
export async function diagnose(): Promise<Diagnosis> {
  let health: Response
  try {
    health = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
  } catch {
    return {
      detail: 'Nothing answered at /api.',
      remedy: 'The API is not running, or the deployment has no serverless function. On Vercel, check the project\u2019s Functions log.',
    }
  }

  const body = await readBody(health)

  if (!health.ok) {
    if (body.schema === 'behind') {
      return {
        detail: body.error ?? 'This database is behind the code.',
        remedy: 'Paste docs/upgrade.sql into the database\u2019s SQL editor and run it. Your records are left alone.',
      }
    }
    /* The server classifies the fault and says what to do; repeating that
       judgement here would only let the two drift apart. */
    if (body.error && body.remedy) {
      return {
        detail: body.detail ? `${body.error} (${body.detail})` : body.error,
        remedy: body.remedy,
      }
    }
    return {
      detail: body.error || body.text || `The API answered ${health.status}.`,
      remedy: health.status >= 500 && !body.error
        ? 'That is the platform\u2019s own error page rather than the app\u2019s, so the function crashed or timed out. The Functions log on the host has the stack trace.'
        : undefined,
    }
  }

  /* Health passes, so the server and the database are both there. The
     failure is in a query, and the likeliest reason is a database a
     version or two behind the code. */
  const session = await fetch(`${BASE}/auth/me`, { credentials: 'same-origin' })
    .then(readBody, () => null)
  const reason = session?.error ?? session?.text ?? ''
  if (/does not exist|column|relation/i.test(reason)) {
    return {
      detail: reason.split('\n')[0]!.slice(0, 220),
      remedy: 'The database is behind the code. Run docs/upgrade.sql against it, then reload.',
    }
  }
  if (reason) return { detail: reason.split('\n')[0]!.slice(0, 220) }
  return { detail: 'The API answered, but the portfolio did not load.' }
}

export interface Session {
  member: SessionMember | null
  /** The workspace this session is looking at, and the others available. */
  workspace?: Membership | null
  workspaces?: Membership[]
  /** True only before anybody has a password: the first-run window. */
  setupNeeded: boolean
  /** False for an account that only ever signs in with Google or Apple. */
  hasPassword?: boolean
  identities?: Identity[]
}

/** A Google or Apple account linked to a team member. */
export interface Identity {
  provider: 'google' | 'apple'
  email: string | null
  linkedAt: string
  lastUsedAt: string | null
}

export interface SsoProvider {
  id: 'google' | 'apple'
  label: string
  /** Exactly what has to be registered in the provider's console. */
  redirectUri: string
}

export interface SessionMember {
  /** The membership's identifier — what a property's managerId names. */
  id: string
  name: string
  /** Null while somebody is signed in but belongs to no workspace. */
  role: Role | null
  title: string
  email: string
  phone: string
  since: string
  /** Altier's own support staff. Never true for a customer. */
  isSuperAdmin?: boolean
}

/** What one workspace's subscription is paying for, and how much is spent. */
export interface SeatUsage {
  plan: 'starter' | 'professional' | 'enterprise'
  planLabel: string
  status: 'trialing' | 'active' | 'past_due' | 'cancelled'
  /** Null means unlimited. */
  limit: number | null
  used: number
  remaining: number | null
  pending: number
  tenants: number
  tenantsCountAsSeats: boolean
  open: boolean
  /** The day the trial runs out, or null when there is no trial. */
  trialEndsAt: string | null
  /** Days remaining on a trial; null when not trialing. */
  trialDaysLeft: number | null
}

export interface OpenInvitation {
  id: string
  email: string
  role: Role
  title: string
  status: string
  expiresAt: string
  createdAt: string
}

/** One sign-in, as an owner sees it. */
export interface SignIn {
  id: string
  name: string
  email: string
  role: Role
  method: string | null
  userAgent: string | null
  signedInAt: string
  lastSeenAt: string
  endedAt: string | null
  /** Still usable: neither signed out nor run out. */
  open: boolean
  /** The one asking. */
  current: boolean
}

export interface WorkspaceView {
  organization: { id: string; name: string; slug: string } | null
  seats: SeatUsage
  invitations: OpenInvitation[]
}

/** A workspace this account can open. */
export interface Membership {
  id: string
  organizationId: string
  organizationName: string
  role: Role
  title: string
  status: string
}

export interface PortalLogin {
  clientId: string | null
  memberId: string | null
  email: string
  hasPassword: boolean
  /** A link has been made and not used yet. `since` is then when it expires. */
  invited: boolean
  since: string
}

export const permissions = {
  /** Changing one cell. Answers with the refreshed portfolio, matrix and all. */
  set: (role: Role, permission: string, allowed: boolean) =>
    request('/permissions', {
      method: 'PUT', body: JSON.stringify({ role, permission, allowed }),
    }),
  /** Back to the product's defaults, for one role or for all of them. */
  reset: (role?: Role) =>
    request(`/permissions${role ? `?role=${encodeURIComponent(role)}` : ''}`, { method: 'DELETE' }),
}

export const workspace = {
  read: () => send('/workspace') as Promise<WorkspaceView>,
  invite: (input: { email: string; role: Role; title?: string; propertyIds?: string[] }) =>
    send('/workspace/invitations', { method: 'POST', body: JSON.stringify(input) }) as Promise<{
      invitation: { id: string; email: string; role: Role }
      /** Handed over rather than emailed: Altier has no mail server. */
      link: string
      seats: SeatUsage
      invitations: OpenInvitation[]
    }>,
  revoke: (id: string) =>
    send(`/workspace/invitations/${id}`, { method: 'DELETE' }) as Promise<{
      seats: SeatUsage; invitations: OpenInvitation[]
    }>,
  /** Newest first. `before` is the last one already held. */
  signIns: (before?: string) =>
    send(`/workspace/sign-ins${before ? `?before=${encodeURIComponent(before)}` : ''}`) as Promise<{
      signIns: SignIn[]; more: boolean
    }>,
  switchTo: (organizationId: string) =>
    send('/auth/workspace', {
      method: 'POST', body: JSON.stringify({ organizationId }),
    }) as Promise<{ member: SessionMember }>,
}

export const portal = {
  list: () => send('/clients/portal') as Promise<{ portal: PortalLogin[] }>,
  grant: (clientId: string, password?: string) =>
    send(`/clients/${clientId}/portal`, {
      method: 'POST', body: JSON.stringify({ password }),
    }) as Promise<{ portal: PortalLogin[] }>,
  /** A link for them to open themselves, choosing their own password. */
  invite: (clientId: string) =>
    send(`/clients/${clientId}/portal-invitation`, { method: 'POST' }) as Promise<{ link: string; portal: PortalLogin[] }>,
  /** Closes a login, or withdraws a link nobody has used. */
  revoke: (clientId: string) =>
    send(`/clients/${clientId}/portal`, { method: 'DELETE' }) as Promise<{ portal: PortalLogin[] }>,
}

/** One workspace as Altier's own support desk sees it: counts, not records. */
export interface AdminOrganization {
  id: string
  name: string
  slug: string
  createdAt: string
  plan: string | null
  status: string | null
  seatLimit: number | null
  trialEndsAt: string | null
  members: number
  tenants: number
  properties: number
}

export const admin = {
  organizations: () => send('/admin/organizations') as Promise<{ organizations: AdminOrganization[] }>,
  setSubscription: (id: string, input: { plan: string; status: string; trialEndsAt: string | null }) =>
    send(`/admin/organizations/${id}/subscription`, { method: 'PUT', body: JSON.stringify(input) }) as
      Promise<{ organizations: AdminOrganization[] }>,
}

export const auth = {
  me: () => send('/auth/me') as Promise<Session>,
  updateProfile: (input: { name: string; title: string; phone: string }) =>
    send('/auth/profile', { method: 'PUT', body: JSON.stringify(input) }) as Promise<{ member: SessionMember }>,
  providers: () => send('/auth/providers') as Promise<{ providers: SsoProvider[] }>,
  /* A full navigation, not a fetch: the provider answers with its own
     page, and the session cookie has to be set on a top-level request. */
  startSso: (provider: string) => { window.location.assign(`${BASE}/auth/oauth/${provider}/start`) },
  unlink: (provider: string) =>
    send(`/auth/identities/${provider}`, { method: 'DELETE' }) as Promise<{ identities: Identity[] }>,
  /** First run only: creates the owner account on an empty portfolio. */
  setup: (owner: { name: string; email: string; password: string; token?: string }) =>
    send('/auth/setup', { method: 'POST', body: JSON.stringify(owner) }) as Promise<{ member: SessionMember }>,
  /** The front door: a new account, a new workspace and a trial. */
  signUp: (input: { name: string; email: string; password: string; organizationName: string }) =>
    send('/auth/signup', { method: 'POST', body: JSON.stringify(input) }) as Promise<{ member: SessionMember }>,
  login: (email: string, password: string) =>
    send('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }) as Promise<{ member: SessionMember }>,
  logout: () => send('/auth/logout', { method: 'POST' }),
  changePassword: (current: string, next: string) =>
    send('/auth/password', { method: 'PUT', body: JSON.stringify({ current, next }) }),
  /** Reading an invitation before accepting it — open to a stranger. */
  invitation: (token: string) =>
    send(`/auth/invitation/${token}`) as Promise<{
      invitation: { organization: string; email: string; role: Role; title: string; expiresAt: string }
      hasAccount: boolean
    }>,
  join: (token: string, input: { name?: string; password?: string }) =>
    send(`/auth/invitation/${token}`, {
      method: 'POST', body: JSON.stringify(input),
    }) as Promise<{ member: SessionMember }>,
}

const post = (path: string, body: unknown) =>
  request(path, { method: 'POST', body: JSON.stringify(body) })

/** Money received or returned. Everything but the amount has a default. */
export interface PaymentInput {
  amount: number
  method: string
  paidOn: string
  provider?: string
  reference?: string
  note?: string
}

export type ExpenseInput = Pick<Expense,
  'propertyId' | 'category' | 'description' | 'vendor' | 'reference' | 'amount' | 'spentOn'>

export const api = {
  setMemberPassword: (id: string, password: string) =>
    request(`/team/${id}/password`, { method: 'PUT', body: JSON.stringify({ password }) }),
  /* Creates send the whole record, identifier included, so the row the server
     stores is the row the screen already drew — no flash of a changed id. */
  addProperty: (property: Property) =>
    request('/properties', { method: 'POST', body: JSON.stringify(property) }),
  updateProperty: (property: Property) =>
    request(`/properties/${property.id}`, { method: 'PUT', body: JSON.stringify(property) }),
  addClient: (client: Client) =>
    request('/clients', { method: 'POST', body: JSON.stringify(client) }),
  /* Arrival and departure. Check-out answers with what is still owed
     alongside the portfolio, because that is the question somebody asks
     at exactly that moment. */
  checkIn: (id: string, on?: string) =>
    request(`/bookings/${id}/check-in`, { method: 'POST', body: JSON.stringify({ on }) }),
  checkOut: (id: string, on?: string, settle = true) =>
    send(`/bookings/${id}/check-out`, {
      method: 'POST', body: JSON.stringify({ on, settle }),
    }) as Promise<Portfolio & {
      settled: {
        outstanding: number; deposit: number
        credit: number; due: number; daysStayed: number; adjusted: number
      }
    }>,
  addBooking: (booking: Booking) => post('/bookings', { booking }),
  cancelBooking: (id: string, input: { reason: string; refund: boolean }) => post(`/bookings/${id}/cancel`, input),
  giveNotice: (id: string, input: { givenOn: string; leavingOn: string }) => post(`/bookings/${id}/notice`, input),
  withdrawNotice: (id: string) => request(`/bookings/${id}/notice`, { method: 'DELETE' }),
  refundDeposit: (id: string, input: PaymentInput) => post(`/bookings/${id}/deposit/refund`, input),
  deductDeposit: (id: string, input: { amount: number; reason?: string; invoiceId?: string }) =>
    post(`/bookings/${id}/deposit/deduct`, input),
  updateClient: (client: Client) =>
    request(`/clients/${client.id}`, { method: 'PUT', body: JSON.stringify(client) }),
  updateBooking: (booking: Booking) =>
    request(`/bookings/${booking.id}`, { method: 'PUT', body: JSON.stringify(booking) }),
  deleteProperty: (id: string) => request(`/properties/${id}`, { method: 'DELETE' }),
  deleteClient: (id: string) => request(`/clients/${id}`, { method: 'DELETE' }),
  deleteBooking: (id: string) => request(`/bookings/${id}`, { method: 'DELETE' }),
  addMember: (member: TeamMember, password?: string) =>
    request('/team', { method: 'POST', body: JSON.stringify({ ...member, password }) }),
  updateMember: (member: TeamMember) =>
    request(`/team/${member.id}`, { method: 'PUT', body: JSON.stringify(member) }),
  deleteMember: (id: string) => request(`/team/${id}`, { method: 'DELETE' }),
  recordPayment: (invoiceId: string, input: PaymentInput) => post(`/invoices/${invoiceId}/payment`, input),
  voidPayment: (paymentId: string, reason: string) => post(`/payments/${paymentId}/void`, { reason }),
  addCharge: (input: { bookingId: string; type: ManualCharge; amount: number; dueOn: string; memo: string }) =>
    post('/invoices', input),
  waiveCharge: (invoiceId: string, reason: string) => post(`/invoices/${invoiceId}/waive`, { reason }),
  logReminder: (invoiceId: string, channel: string) => post(`/invoices/${invoiceId}/reminder`, { channel }),
  addExpense: (input: ExpenseInput) => post('/expenses', input),
  updateExpense: (id: string, input: ExpenseInput) =>
    request(`/expenses/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  deleteExpense: (id: string) => request(`/expenses/${id}`, { method: 'DELETE' }),
  /** The file itself is the body, so it goes up at the size it is on disk. */
  addDocument: (owner: 'properties' | 'clients', id: string, file: Blob, name: string, category: string) =>
    request(`/${owner}/${id}/documents?${new URLSearchParams({ name, category })}`, {
      method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' },
    }),
  deleteDocument: (id: string) => request(`/documents/${id}`, { method: 'DELETE' }),
  documentUrl: (id: string) => `${BASE}/documents/${id}/file`,
  updateBusiness: (business: Business) =>
    request('/settings/business', { method: 'PUT', body: JSON.stringify(business) }),
  markNotifications: (ids: string[], state: 'read' | 'unread' | 'dismissed') =>
    post('/notifications/read', { ids, state }),
  reportRepair: (input: { propertyId: string; title: string; description: string; category: string; urgent: boolean }) =>
    post('/portal/maintenance', input),
  setPropertyStatus: (id: string, status: string) =>
    request(`/properties/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  setMaintenanceStatus: (id: string, status: string, actualCost?: number | null) =>
    request(`/maintenance/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify(actualCost === undefined ? { status } : { status, actualCost }),
    }),
  reassignMaintenance: (id: string, assigneeId: string) =>
    request(`/maintenance/${id}/assignee`, {
      method: 'PATCH', body: JSON.stringify({ assigneeId }),
    }),
  addMaintenance: (input: Record<string, unknown>) =>
    request('/maintenance', { method: 'POST', body: JSON.stringify(input) }),
  addNote: (clientId: string, text: string) =>
    request(`/clients/${clientId}/notes`, { method: 'POST', body: JSON.stringify({ text }) }),
  updateReminders: (patch: Record<string, unknown>) =>
    request('/settings/reminders', { method: 'PUT', body: JSON.stringify(patch) }),
  reload: () => request('/portfolio'),
}
