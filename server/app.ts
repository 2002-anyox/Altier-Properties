/* ------------------------------------------------------------------ *
 * HTTP API
 *
 * One bootstrap endpoint returns the whole portfolio — at this size the
 * dataset is kilobytes, so the client holds it and every selector keeps
 * working over plain arrays. Each mutation returns the refreshed
 * portfolio, so the client and the database cannot drift.
 *
 * The app is built by a factory rather than at module scope so it can be
 * mounted two ways: a long-running process locally (server/serve.ts,
 * `npm run api`) and a serverless function in production (api/index.ts).
 * ------------------------------------------------------------------ */

import { randomUUID } from 'node:crypto'
import cookieParser from 'cookie-parser'
import cors from 'cors'
import express, { type NextFunction, type Request, type Response } from 'express'
import { and, desc, eq, sql } from 'drizzle-orm'
import { connect, type Db } from './db/client.js'
import { clients, identities, invitations, organizationMembers, organizations, profiles, properties, signIns, subscriptions } from './db/schema.js'
import { readPortfolio } from './db/read.js'
import { missingMigrations } from './db/applied.js'
import { classify, explain, rootCause } from './db/fault.js'
import {
  BadInput, Conflict, NotFound, addBooking, addCharge, addClient, addDocument, addExpense,
  addMaintenance, addMember, addNote, addProperty, cancelBooking, checkIn, checkOut, deductDeposit,
  deleteBooking, deleteClient, deleteDocument, deleteExpense, deleteMember, deleteProperty,
  documentKind, giveNotice, grantPortalAccess, markNotifications, raiseDueRent, readDocument,
  reassignMaintenance, recordPayment, refundDeposit, reportRepair, revokePortalAccess, sendReminder,
  setMaintenanceStatus, setPropertyStatus, updateBooking, updateBusiness, updateClient, updateExpense,
  updateMember, updateProperty, updateReminders, voidPayment, waiveCharge, withdrawNotice,
  type Workspace,
} from './mutations.js'
import { asBody, day, dayOrNull, oneOf } from './validate.js'
import { PLANS } from '../src/lib/plans.js'
import type { Client, Property, TeamMember } from '../src/lib/types.js'
import { MAX_FILE_BYTES } from '../src/lib/types.js'
import { ALL_PERMISSIONS, type Permission } from '../src/lib/rbac.js'
import {
  Forbidden, LastWayIn, NotLinked, OAUTH_COOKIE, MIN_PASSWORD,
  SESSION_COOKIE, Unauthorized,
  attachViewer, beginOauth, clearFailures, clearOauthCookie, clearSessionCookie,
  completeOauth, createSession, destroyAllSessions, destroySession, equaliseTiming, findByEmail,
  hashPassword, identitiesFor, lockedFor, noAccountsYet, profileForIdentity, recordFailure,
  rejectPassword, requireMembership, requirePermission, requireViewer, setOauthCookie,
  setPassword, setSessionCookie, unlinkIdentity, verifyPassword, type Authed, type Viewer,
} from './auth.js'
import { DEFAULT_TIMEZONE } from '../src/lib/defaults.js'
import { dayIn } from '../src/lib/dates.js'
import { scoped } from './scope.js'
import {
  BadInvitation, NoSubscription, SeatLimit, SignupRefused, TooManySignups,
  assertSignupAllowed, createWorkspace, defaultOrganization, signUp,
  BadPermission, acceptInvitation, invitationByToken, inviteMember, membershipsFor,
  openInvitations, permissionMatrix, resetPermissions, revokeInvitation, seatUsage,
  inviteTenant, setRolePermission, subscriptionOpen, withdrawTenantInvitation,
} from './workspace.js'
import { SsoError, configuredProviders, providerFor } from './oidc.js'

/**
 * What the client is allowed to know about the person signed in. Never the
 * hash, and never anything about a workspace they are not looking at.
 *
 * The identifier is the membership's, not the profile's, because that is
 * what the rest of the portfolio refers to — a property names the
 * membership that manages it.
 */
const publicMember = (viewer: Viewer) => {
  const { profile, membership } = viewer
  return {
    id: membership?.id ?? profile.id,
    name: profile.name,
    role: membership?.role ?? null,
    title: membership?.title ?? '',
    email: profile.email,
    phone: profile.phone,
    since: membership?.since ?? profile.createdAt.toISOString().slice(0, 10),
    isSuperAdmin: profile.isSuperAdmin,
  }
}

export function createApp(db: Db, driver: string) {
  const app = express()
  app.use(cors())
  app.use(express.json({ limit: '256kb' }))
  /* Apple answers the sign-in flow with a form POST rather than a query
     string, because it also returns the person's name. Nothing else here
     is form-encoded, hence the small limit. */
  app.use(express.urlencoded({ extended: false, limit: '16kb' }))

  app.use(cookieParser())

  /* Routes are registered under /api because that is what the browser asks
     for. A serverless platform may strip the prefix before handing the
     request over, so put it back rather than depend on which one does. */
  app.use((req, _res, next) => {
    if (!req.url.startsWith('/api/') && req.url !== '/api') req.url = `/api${req.url}`
    next()
  })

  /** Wraps a handler so a rejected promise reaches the error middleware. */
  const route = (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next) }

  /** Express types a route param as string | string[]; ours are always single. */
  const param = (req: Request, name: string) => String((req.params as Record<string, string>)[name])

  // Who is asking, on every request. Requiring anybody is per route.
  app.use(attachViewer(db))

  /**
   * Runs a handler inside the workspace the caller is signed into.
   *
   * Two things happen here that make the rest of the file simpler to
   * trust. The request gets one transaction, so a mutation and the
   * portfolio it answers with are one consistent picture rather than two
   * reads either side of somebody else's write. And inside that
   * transaction the connection drops to an unprivileged role, so the
   * database applies its own policies to every query the handler makes —
   * including the ones that forget to mention the workspace.
   */
  const inWorkspace = (
    fn: (tx: Db, w: Workspace, req: Authed, res: Response) => Promise<unknown>,
  ) => route(async (req: Authed, res: Response) => {
    const viewer = requireViewer(req)
    const membership = requireMembership(req)
    const w: Workspace = {
      organizationId: membership.organizationId,
      memberId: membership.id,
      name: viewer.profile.name,
      timezone: viewer.timezone,
    }
    /* A lapsed subscription leaves the workspace readable and stops it
       changing. The trial banner always promised exactly that —
       "everything you have is still here and still readable" — but
       nothing enforced it: twenty days past the end of a trial, every
       read and every write still went through. Reading stays open on
       purpose: somebody's records are never held back from them. */
    if (req.method !== 'GET') {
      const sub = viewer.subscription
      if (!sub || !subscriptionOpen(sub, dayIn(viewer.timezone))) {
        throw new NoSubscription(sub?.status === 'trialing'
          ? 'Your free trial has ended. Everything is still here to read. Contact Altier to choose a plan and make changes again.'
          : sub?.status === 'past_due'
            ? 'This workspace has an unpaid invoice, so it is read-only until that is settled.'
            : 'This workspace has no active subscription, so it is read-only.')
      }
    }
    /* The answer waits for the commit. A handler answers from inside its
       transaction, and sent straight away that says "saved" before it is:
       the next request can miss the change, a commit that fails has
       already been called a success, and a serverless host may stop this
       process the moment the answer has gone. */
    const send = res.send
    let answer: [unknown] | undefined
    res.send = (body?: unknown) => { answer = [body]; return res }
    try {
      await scoped(
        db,
        { profileId: viewer.profile.id, organizationId: membership.organizationId },
        (tx) => fn(tx, w, req, res),
      )
    } finally {
      res.send = send
    }
    if (answer) res.send(answer[0])
  })

  /**
   * Every mutation answers with the authoritative portfolio — filtered to
   * what the asker may see, so a role that cannot view payments does not
   * receive them and then merely have them hidden.
   */
  const withPortfolio = (tx: Db, w: Workspace, res: Response, req: Authed) =>
    readPortfolio(tx, w.organizationId, dayIn(w.timezone), w.memberId).then((portfolio) => res.json(visibleTo(portfolio, req)))

  /* Channels that carry correspondence with the client. Everything else
     is the staff's own workflow log — 'note' covers internal notes, the
     payment-reminder flags and the arrival and departure lines. */
  const TENANT_CHANNELS = new Set(['email', 'call', 'sms', 'portal'])

  /**
   * One person's own record, as that person may see it.
   *
   * Row isolation already narrows a tenant to their own client row, and
   * that part is right: the row really is theirs. The columns are not.
   * `notes` and the 'note' thread are what staff write *about* somebody,
   * and the interface promises staff those stay internal — so they are
   * withheld here, where the promise can be kept, rather than left to
   * whatever the browser chooses to render.
   */
  const asTenantSees = (portfolio: Awaited<ReturnType<typeof readPortfolio>>) => ({
    ...portfolio,
    clients: portfolio.clients.map((client: Client) => ({
      ...client,
      notes: '',
      communications: client.communications
        .filter((entry) => TENANT_CHANNELS.has(entry.channel)),
    })),
    /* What the landlord pays, who owns the building and what the manager
       charges for it are between those two. */
    expenses: [],
    properties: portfolio.properties.map((property: Property) => ({
      ...property, notes: '', landlordId: null, managementFeePct: 0, price: 0,
      documents: [], occupancyHistory: [], maintenanceNotes: [],
    })),
    bookings: portfolio.bookings.map((booking) => ({ ...booking, notes: '' })),
    maintenance: portfolio.maintenance.map((job) => ({
      ...job, vendor: '', estimatedCost: 0, actualCost: null,
      timeline: job.timeline.map((e) => ({ ...e, label: e.label.replace(/ · .*$/, '') })),
    })),
  })

  const visibleTo = (portfolio: Awaited<ReturnType<typeof readPortfolio>>, req: Authed) => {
    /* This workspace's matrix, carried on the request — not the defaults
       compiled into the app. One process answers for every customer, so
       a module-level can() here would give an owner who granted their
       staff the books the same answer as one who did not. */
    const viewer = req.viewer
    let out = portfolio
    if (viewer?.membership?.role === 'tenant') out = asTenantSees(out)
    if (viewer?.membership && !viewer.permissions.has('view:payments')) {
      /* The charges are withheld, and so is the total made from them —
         otherwise the figure says what the hidden ledger adds up to. */
      out = {
        ...out,
        invoices: [],
        expenses: [],
        clients: out.clients.map((client: Client) => ({ ...client, lifetimeValue: 0 })),
      }
    }
    if (viewer?.membership && viewer.membership.role !== 'tenant' && !viewer.permissions.has('view:clients')) {
      /* The name stays, because an agreement has to say whose it is. How
         to reach them, their papers and what was written about them go. */
      out = {
        ...out,
        clients: out.clients.map((client: Client) => ({
          ...client, email: '', phone: '', nationality: '', notes: '', emergencyContact: '',
          idDocuments: [], communications: [], lifetimeValue: 0,
        })),
      }
    }
    return out
  }

  /* Reports whether the schema is actually there, not just whether the
     process is up: a deployment pointed at an unmigrated database is the
     failure most worth being able to see from outside. */
  app.get('/api/health', route(async (_req, res) => {
    /* Which sign-in methods this deployment actually has keys for —
       answerable from outside, without opening a browser. */
    const sso = configuredProviders().map((p) => p.id)
    try {
      const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(properties)

      /* A schema that exists is not necessarily the schema this build
         wants. Without this the mismatch surfaces later as a query naming
         a column that is not there, wrapped by the ORM so the reason
         never reaches the browser — the hardest kind of fault to place. */
      const missing = await missingMigrations(db)
      if (missing.length) {
        res.status(503).json({
          ok: false,
          driver,
          schema: 'behind',
          missing,
          error: `This database is ${missing.length} migration${missing.length === 1 ? '' : 's'} behind the code (${missing.join(', ')}).`
            + ' Run docs/upgrade.sql against it.',
          properties: count,
          sso,
        })
        return
      }

      res.json({ ok: true, driver, schema: 'ready', properties: count, sso })
    } catch (error) {
      /* "Failed query: …" is Drizzle talking about itself. What the
         database said is underneath it, and it is the only part worth
         reading: a wrong password, an unreachable host and an absent
         table all look identical until you go and get it. */
      const root = rootCause(error)
      const fault = classify(root.code, root.message)
      const { error: message, remedy } = explain(fault)
      res.status(503).json({
        ok: false,
        driver,
        schema: fault,
        error: message,
        remedy,
        detail: root.message,
        code: root.code,
        sso,
      })
    }
  }))

  /* ---------------------------- signing in --------------------------- *
   * Health and the auth routes are the only ones a stranger may reach.
   * Everything below them requires a session and the right role.
   * ------------------------------------------------------------------- */

  /** Who am I, and is anyone able to sign in at all yet. */
  app.get('/api/auth/me', route(async (req: Authed, res) => {
    const viewer = req.viewer
    if (!viewer) {
      res.json({
        member: null,
        // Only meaningful before the first password exists; false forever after.
        setupNeeded: await noAccountsYet(db),
        hasPassword: false,
        identities: [],
        workspace: null,
        workspaces: [],
      })
      return
    }

    const workspaces = await membershipsFor(db, viewer.profile.id)
    const current = viewer.membership
    res.json({
      member: publicMember(viewer),
      setupNeeded: false,
      hasPassword: !!viewer.profile.passwordHash,
      identities: await identitiesFor(db, viewer.profile.id),
      /* Which workspace this session is looking at, and which others this
         person could switch to — an agency bookkeeper working for two
         landlords has one login and two of these. */
      workspace: current
        ? workspaces.find((m) => m.organizationId === current.organizationId) ?? null
        : null,
      workspaces,
    })
  }))

  /**
   * First run only: creates the owner account.
   *
   * A production database arrives with no people in it at all, so this is
   * the one route that can add one without already being signed in. The
   * window closes the instant any account has a password, which makes it
   * a bootstrap rather than a registration form — there is no second way
   * to reach it and nothing to reopen it.
   */
  app.post('/api/auth/setup', route(async (req, res) => {
    if (!await noAccountsYet(db)) throw new Forbidden('This portfolio is already set up.')

    /* An operator who wants the window closed even before first use can set
       SETUP_TOKEN; without it the only protection is doing this promptly. */
    const expected = process.env.SETUP_TOKEN
    if (expected && String(req.body?.token ?? '') !== expected) {
      throw new Forbidden('That setup token is not right.')
    }

    const name = String(req.body?.name ?? '').trim()
    const email = String(req.body?.email ?? '').trim().toLowerCase()
    const password = String(req.body?.password ?? '')
    const workspaceName = String(req.body?.workspace ?? '').trim() || `${name}'s portfolio`
    if (name.length < 2) throw new BadRequest('Give the account a name.')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequest('That does not look like an email address.')

    const problem = rejectPassword(password, { name, email })
    if (problem) throw new BadRequest(problem)

    /* Unscoped on purpose, and the only route that is. Creating a
       workspace means writing an organization nobody is a member of yet,
       which is precisely what the policies exist to refuse — so this runs
       as the owning role, before any session exists, and closes the moment
       one account has a password. */
    const existing = await findByEmail(db, email)
    const profileId = existing?.id ?? `pr-${randomUUID().slice(0, 12)}`
    if (existing) {
      await db.update(profiles).set({ name }).where(eq(profiles.id, profileId))
    } else {
      await db.insert(profiles).values({ id: profileId, name, email })
    }
    await setPassword(db, profileId, password)

    /* A development database loaded with the sample portfolio already has
       people in it, none of them with passwords. Taking over one of those
       rows means adopting the workspace they are in — creating a second,
       empty one and leaving the portfolio invisible would look exactly
       like the seeder having failed. */
    const adopted = await defaultOrganization(db, profileId)
    const organizationId = adopted ?? (await createWorkspace(db, {
      organizationName: workspaceName,
      profileId,
      name,
    })).organizationId

    const { token, expiresAt } = await createSession(db, profileId, organizationId, 'signup', req.get('user-agent'))
    setSessionCookie(res, token, expiresAt)
    const viewer = await readViewer(profileId, organizationId)
    res.json({ member: publicMember(viewer) })
  }))

  /** The signed-in shape, for the routes that have just created a session. */
  const readViewer = async (profileId: string, organizationId: string | null): Promise<Viewer> => {
    const [profile] = await db.select().from(profiles).where(eq(profiles.id, profileId))
    if (!profile) throw new NotFound('That account has gone.')
    const membership = organizationId
      ? (await db.select().from(organizationMembers).where(and(
          eq(organizationMembers.profileId, profileId),
          eq(organizationMembers.organizationId, organizationId),
          eq(organizationMembers.status, 'active'),
        )))[0] ?? null
      : null
    const permissions = membership
      ? new Set((await permissionMatrix(db, membership.organizationId))[membership.role] ?? [])
      : new Set<Permission>()
    const timezone = membership
      ? (await db.select({ zone: organizations.timezone }).from(organizations)
          .where(eq(organizations.id, membership.organizationId)))[0]?.zone ?? DEFAULT_TIMEZONE
      : DEFAULT_TIMEZONE
    return { profile, membership, permissions, timezone }
  }

  /* ------------------------------ sign-up ---------------------------- *
   * A stranger arriving at the front door, which until now did not
   * exist: the only ways in were an invitation, or being the very first
   * account on an empty database.
   *
   * Nothing about isolation changes. This creates a NEW organization and
   * can never join one that exists; the caller owns it and nothing else;
   * and every read they go on to make is still decided by the database.
   * ------------------------------------------------------------------- */
  app.post('/api/auth/signup', route(async (req, res) => {
    const name = String(req.body?.name ?? '').trim()
    const email = String(req.body?.email ?? '').trim().toLowerCase()
    const password = String(req.body?.password ?? '')
    const organizationName = String(req.body?.organizationName ?? '').trim()

    if (name.length < 2) throw new BadRequest('Tell us your name.')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequest('That does not look like an email address.')
    }
    const problem = rejectPassword(password, { name, email })
    if (problem) throw new BadRequest(problem)

    /* A public endpoint that writes rows needs a ceiling, or it is a free
       way to fill the database. Counted against the caller's address. */
    const ip = String(req.ip ?? req.socket?.remoteAddress ?? 'unknown')
    await assertSignupAllowed(db, ip)

    const { profileId, organizationId } = await signUp(
      db,
      { name, email, password, organizationName },
      async (conn, profile) => {
        const id = `pr-${randomUUID().slice(0, 12)}`
        await conn.insert(profiles).values({ id, name: profile.name, email: profile.email })
        await setPassword(conn, id, profile.password)
        return id
      },
    )

    const { token, expiresAt } = await createSession(db, profileId, organizationId, 'signup', req.get('user-agent'))
    setSessionCookie(res, token, expiresAt)
    res.json({ member: publicMember(await readViewer(profileId, organizationId)) })
  }))

  app.post('/api/auth/login', route(async (req, res) => {
    const email = String(req.body?.email ?? '')
    const password = String(req.body?.password ?? '')
    const profile = await findByEmail(db, email)

    /* One message for every failure, the lockout included. Saying "no such
       account" tells an attacker which addresses are worth attacking — and
       so did "too many attempts", which only an address with an account
       could ever earn: eight wrong guesses were enough to find out. The
       lockout still holds; it just does not announce itself. The sentence
       says it might be in force, so somebody locked out is not left
       retyping a password that is right. */
    const refuse = () => {
      throw new Unauthorized(
        'That email and password do not match an account. After several wrong attempts an '
        + 'account is locked for a few minutes.',
      )
    }

    if (!profile || !profile.passwordHash) {
      // Spend comparable time either way so absence is not timeable.
      await equaliseTiming(password)
      refuse()
      return
    }
    if (lockedFor(profile) > 0) {
      // And a locked account costs the same as a wrong password.
      await equaliseTiming(password)
      refuse()
      return
    }
    if (!await verifyPassword(password, profile.passwordHash)) {
      await recordFailure(db, profile.id, profile.failedAttempts)
      refuse()
      return
    }

    await clearFailures(db, profile.id)
    const organizationId = await defaultOrganization(db, profile.id)
    const { token, expiresAt } = await createSession(db, profile.id, organizationId, 'password', req.get('user-agent'))
    setSessionCookie(res, token, expiresAt)
    res.json({ member: publicMember(await readViewer(profile.id, organizationId)) })
  }))

  /**
   * Switching workspaces.
   *
   * Nothing is trusted here beyond the identifier: the session is rewritten
   * to name the requested organization, and every policy then re-checks the
   * membership itself. Naming one this person does not belong to produces
   * an empty portfolio, not somebody else's.
   */
  app.post('/api/auth/workspace', route(async (req: Authed, res) => {
    const viewer = requireViewer(req)
    const wanted = String(req.body?.organizationId ?? '')
    const mine = await membershipsFor(db, viewer.profile.id)
    if (!mine.some((m) => m.organizationId === wanted)) {
      throw new Forbidden('You are not a member of that workspace.')
    }
    await destroySession(db, req.cookies?.[SESSION_COOKIE] as string | undefined)
    const { token, expiresAt } = await createSession(db, viewer.profile.id, wanted, 'switched', req.get('user-agent'))
    setSessionCookie(res, token, expiresAt)
    res.json({ member: publicMember(await readViewer(viewer.profile.id, wanted)) })
  }))

  /* ------------------------- joining a workspace --------------------- *
   * Both of these are open to a stranger holding a link, because that is
   * what an invitation is: the token is the credential, it is stored only
   * as a hash, and it works once. Everything the new membership will be —
   * which workspace, which role, which properties — comes from the row
   * the inviter wrote, never from the request.
   * ------------------------------------------------------------------- */

  app.get('/api/auth/invitation/:token', route(async (req, res) => {
    const invitation = await invitationByToken(db, param(req, 'token'))
    res.json({
      invitation: {
        organization: invitation.organizationName,
        email: invitation.email,
        role: invitation.role,
        title: invitation.title,
        expiresAt: invitation.expiresAt,
      },
      // Whether they will be asked for a password or just to confirm.
      hasAccount: !!await findByEmail(db, invitation.email),
    })
  }))

  app.post('/api/auth/invitation/:token', route(async (req: Authed, res) => {
    const token = param(req, 'token')
    const name = String(req.body?.name ?? '').trim()
    const password = String(req.body?.password ?? '')

    const invitation = await invitationByToken(db, token)
    const existing = await findByEmail(db, invitation.email)
    const viewer = req.viewer

    /* Signed in as somebody else, accepting would sign them out of their
       own account and into a different one without saying so. */
    if (viewer && viewer.profile.email.toLowerCase() !== invitation.email.toLowerCase()) {
      throw new BadInvitation(
        `This invitation is for ${invitation.email}, and you are signed in as `
        + `${viewer.profile.email}. Sign out, then open the link again.`,
      )
    }

    /* Altier has no mail server, so the link is handed to whoever sent the
       invitation to pass on. Holding it proves somebody gave it to you —
       not that the address is yours. It may create a new account; it may
       never stand in for proof of an existing one. It used to: for an
       address with a password, accepting asked for none and signed the
       holder in as that person; for one without, it let the holder choose
       the password, and with it every workspace that account belonged to. */
    let hash: string | undefined
    let claimShell = false
    if (!existing) {
      if (!password) throw new BadRequest('Choose a password to finish setting up your account.')
      const problem = rejectPassword(password, { name, email: invitation.email })
      if (problem) throw new BadRequest(problem)
      hash = await hashPassword(password)
    } else if (viewer?.profile.id !== existing.id) {
      if (existing.passwordHash) {
        const minutes = lockedFor(existing)
        if (minutes > 0) {
          throw new Unauthorized(`Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`)
        }
        if (!password || !await verifyPassword(password, existing.passwordHash)) {
          if (password) await recordFailure(db, existing.id, existing.failedAttempts)
          throw new Unauthorized(
            `${invitation.email} already has an Altier account. Sign in to it, or enter its `
            + 'password here, to accept.',
          )
        }
        await clearFailures(db, existing.id)
      } else {
        /* An account with no password is still somebody's if it can be
           reached another way — a Google sign-in, or a seat elsewhere that
           an owner will give a password to. Only one that is truly empty
           can be finished off from a link. */
        const [linked] = await db.select({ n: sql<number>`count(*)::int` }).from(identities)
          .where(eq(identities.profileId, existing.id))
        const [seated] = await db.select({ n: sql<number>`count(*)::int` }).from(organizationMembers)
          .where(eq(organizationMembers.profileId, existing.id))
        if ((linked?.n ?? 0) > 0 || (seated?.n ?? 0) > 0) {
          throw new Unauthorized(
            `${invitation.email} already has an Altier account. Sign in to it to accept.`,
          )
        }
        if (!password) throw new BadRequest('Choose a password to finish setting up your account.')
        const problem = rejectPassword(password, { name, email: invitation.email })
        if (problem) throw new BadRequest(problem)
        hash = await hashPassword(password)
        claimShell = true
      }
    }

    const { profileId, organizationId } = await acceptInvitation(db, token, {
      name,
      passwordHash: hash ?? null,
      profileId: viewer?.profile.id,
      claimShell,
    })

    const { token: session, expiresAt } = await createSession(db, profileId, organizationId, 'invitation', req.get('user-agent'))
    setSessionCookie(res, session, expiresAt)
    res.json({ member: publicMember(await readViewer(profileId, organizationId)) })
  }))

  app.post('/api/auth/logout', route(async (req, res) => {
    await destroySession(db, req.cookies?.[SESSION_COOKIE] as string | undefined)
    clearSessionCookie(res)
    res.json({ ok: true })
  }))

  /* ------------------- Google and Apple sign-in --------------------- *
   * Three routes: what is on offer, the leg that sends the browser to
   * the provider, and the leg it comes back to. The policy that decides
   * whether a verified identity may sign in lives in auth.ts.
   * ------------------------------------------------------------------ */

  /**
   * The origin this deployment is reached at, used for one thing: the
   * redirect URI, which has to match what is registered in the provider's
   * console exactly or the exchange is refused. PUBLIC_URL settles it;
   * otherwise it is read off the proxy headers. Nothing else derives a
   * destination from it, so a spoofed Host costs a failed sign-in rather
   * than a redirect somewhere it should not go.
   */
  const originOf = (req: Request) => {
    const explicit = process.env.PUBLIC_URL?.trim()
    if (explicit) return explicit.replace(/\/+$/, '')
    const first = (value: string | undefined, fallback: string) =>
      (value ?? fallback).split(',')[0]!.trim()
    const proto = first(req.get('x-forwarded-proto'), req.protocol || 'http')
    const host = first(req.get('x-forwarded-host'), req.get('host') ?? 'localhost:5173')
    return `${proto}://${host}`
  }

  const callbackUri = (req: Request, provider: string) =>
    `${originOf(req)}/api/auth/oauth/${provider}/callback`

  const escapeHtml = (value: string) =>
    value.replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))

  /**
   * Hands the browser back to the app.
   *
   * A plain 302 would be simpler, but Apple's callback is a cross-site
   * POST and browsers withhold a SameSite=Lax cookie on the redirect that
   * follows one — the session would be set and then not sent, which looks
   * exactly like a failed sign-in. Navigating from a document on our own
   * origin is unambiguously same-site, so the cookie travels.
   */
  const handBackToApp = (res: Response, target: string) => {
    const safe = escapeHtml(target)
    const forScript = JSON.stringify(target).replace(/</g, '\\u003c')
    res.status(200).type('html').send(
      '<!doctype html><html lang="en"><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>Signing in…</title>'
      + `<meta http-equiv="refresh" content="0;url=${safe}">`
      + '<style>body{font:15px/1.6 system-ui,sans-serif;background:#12161c;color:#e9e4d9;'
      + 'display:grid;place-items:center;min-height:100vh;margin:0}a{color:#c9a227}</style>'
      + `</head><body><p>Signing you in… <a href="${safe}">continue</a></p>`
      + `<script>location.replace(${forScript})</script></body></html>`,
    )
  }

  /**
   * Failures come back to the sign-in screen with something readable.
   *
   * Relative, deliberately: an absolute target built from request headers
   * would be an open redirect wherever a proxy passes an attacker's Host
   * through. The provider's redirect URI has to be absolute — and it is
   * checked against a registered list — but this one does not.
   */
  const handBackWithError = (_req: Request, res: Response, message: string) =>
    handBackToApp(res, `/?sso_error=${encodeURIComponent(message)}`)

  /** Which buttons the sign-in screen should draw, and where to register
   *  each redirect URI — the value a console rejects for one character. */
  app.get('/api/auth/providers', route(async (req, res) => {
    res.json({
      providers: configuredProviders().map((p) => ({ ...p, redirectUri: callbackUri(req, p.id) })),
    })
  }))

  app.get('/api/auth/oauth/:provider/start', route(async (req, res) => {
    const id = param(req, 'provider')
    try {
      /* Closed during first run. The seeded addresses are placeholders
         nobody owns yet, and letting a public identity provider claim one
         would be a way in that no owner ever granted. */
      if (await noAccountsYet(db)) {
        throw new SsoError('Set up the first account with a password before using single sign-on.')
      }
      const { url, browserSecret, crossSite } = await beginOauth(db, id, callbackUri(req, id))
      setOauthCookie(res, browserSecret, crossSite)
      res.redirect(302, url)
    } catch (error) {
      if (error instanceof SsoError) { handBackWithError(req, res, error.message); return }
      throw error
    }
  }))

  /* Google comes back as a redirect, Apple as a form POST. Same handler. */
  const callback = route(async (req, res) => {
    const id = param(req, 'provider')
    const crossSite = req.method === 'POST'
    const field = (name: string) => {
      const source = (req.method === 'POST' ? req.body : req.query) as Record<string, unknown>
      const value = source?.[name]
      return typeof value === 'string' ? value : ''
    }
    try {
      /* The person pressed cancel on the provider's screen; that is not
         an error worth a scary message. */
      const refusal = field('error')
      if (refusal) {
        throw new SsoError(refusal === 'access_denied'
          ? 'That sign-in was cancelled.'
          : `The provider refused the sign-in (${refusal}).`)
      }

      const claims = await completeOauth(
        db, id, field('state'), field('code'),
        req.cookies?.[OAUTH_COOKIE] as string | undefined,
      )
      const profile = await profileForIdentity(db, id, claims)

      clearOauthCookie(res, crossSite)
      const organizationId = await defaultOrganization(db, profile.id)
      const { token, expiresAt } = await createSession(db, profile.id, organizationId, providerFor(id).id, req.get('user-agent'))
      setSessionCookie(res, token, expiresAt)
      handBackToApp(res, '/')
    } catch (error) {
      clearOauthCookie(res, crossSite)
      if (error instanceof SsoError) { handBackWithError(req, res, error.message); return }
      throw error
    }
  })
  app.get('/api/auth/oauth/:provider/callback', callback)
  app.post('/api/auth/oauth/:provider/callback', callback)

  /** Unlinking your own. Refused when it is the last way into the
   *  account — locking yourself out should take more than one button. */
  app.delete('/api/auth/identities/:provider', route(async (req: Authed, res) => {
    const { profile } = requireViewer(req)
    try {
      await unlinkIdentity(db, profile, param(req, 'provider'))
    } catch (error) {
      if (error instanceof NotLinked) throw new NotFound(error.message)
      if (error instanceof LastWayIn) throw new Conflict(error.message)
      throw error
    }
    res.json({ identities: await identitiesFor(db, profile.id) })
  }))

  /**
   * Your own details: name and phone on the account, and the job title
   * you hold in this workspace. The Settings form used to collect these and
   * then only show "Profile saved" — no request was ever made.
   *
   * Email is not here on purpose. It is the sign-in, and with no mail
   * server there is no way to check a new address belongs to whoever typed
   * it; changing it unverified would be a way to move an account.
   */
  app.put('/api/auth/profile', route(async (req: Authed, res) => {
    const viewer = requireViewer(req)
    const name = String(req.body?.name ?? '').trim()
    const phone = String(req.body?.phone ?? '').trim()
    const title = String(req.body?.title ?? '').trim()
    if (name.length < 2 || name.length > 120) throw new BadRequest('A name is between 2 and 120 characters.')
    if (phone.length > 40) throw new BadRequest('A phone number is at most 40 characters.')
    if (title.length > 80) throw new BadRequest('A job title is at most 80 characters.')

    await db.update(profiles).set({ name, phone }).where(eq(profiles.id, viewer.profile.id))
    if (viewer.membership && viewer.membership.role !== 'tenant') {
      await db.update(organizationMembers).set({ title })
        .where(eq(organizationMembers.id, viewer.membership.id))
    }
    res.json({
      member: publicMember(await readViewer(viewer.profile.id, viewer.membership?.organizationId ?? null)),
    })
  }))

  /** Changing your own password. Requires the current one, and signs out
   *  every other session — a change is usually a response to a worry. */
  app.put('/api/auth/password', route(async (req: Authed, res) => {
    const viewer = requireViewer(req)
    const { profile } = viewer
    const current = String(req.body?.current ?? '')
    const next = String(req.body?.next ?? '')
    /* An account that only ever signed in with Google has no current
       password to prove. The session is the proof, and refusing here
       would leave that person unable to add a second way in at all. */
    if (profile.passwordHash && !await verifyPassword(current, profile.passwordHash)) {
      throw new Unauthorized('That is not your current password.')
    }
    const problem = rejectPassword(next, profile)
    if (problem) throw new BadRequest(problem)

    await setPassword(db, profile.id, next)
    await destroyAllSessions(db, profile.id)
    const organizationId = viewer.membership?.organizationId ?? null
    const { token, expiresAt } = await createSession(db, profile.id, organizationId, 'password_changed', req.get('user-agent'))
    setSessionCookie(res, token, expiresAt)
    res.json({ ok: true })
  }))

  /** An owner giving somebody a password, or replacing a forgotten one. */
  /**
   * An owner giving somebody a password, or replacing a forgotten one.
   *
   * The membership is looked up inside the workspace scope, so an owner
   * can only ever reach their own colleagues; the password itself is then
   * written to the profile, which is not workspace-scoped — one person,
   * one login, however many workspaces they work in.
   */
  app.put('/api/team/:id/password', requirePermission('manage:team'),
    inWorkspace(async (tx, w, req, res) => {
      /* Setting somebody's password is signing in as them. Its own
         comment always said this was an owner's to do. */
      ownerOnly(req, "set a colleague's password")
      const id = param(req, 'id')
      const password = String(req.body?.password ?? '')
      const [member] = await tx.select({
        profileId: organizationMembers.profileId,
        name: profiles.name,
        email: profiles.email,
      })
        .from(organizationMembers)
        .innerJoin(profiles, eq(profiles.id, organizationMembers.profileId))
        .where(and(
          eq(organizationMembers.id, id),
          eq(organizationMembers.organizationId, w.organizationId),
        ))
      if (!member) throw new NotFound(`team member ${id} not found`)
      const problem = rejectPassword(password, member)
      if (problem) throw new BadRequest(problem)

      /* Only for somebody whose account exists solely to work here. The
         same login can be a seat in another workspace — an agency
         bookkeeper keeping two landlords' books — and setting its password
         would hand this workspace the keys to the other one. Read
         unscoped, deliberately: the whole point is to see the memberships
         this workspace cannot. */
      const [elsewhere] = await db.select({ n: sql<number>`count(*)::int` })
        .from(organizationMembers)
        .where(and(
          eq(organizationMembers.profileId, member.profileId),
          sql`${organizationMembers.organizationId} <> ${w.organizationId}`,
        ))
      if ((elsewhere?.n ?? 0) > 0) {
        throw new Conflict(
          'That account also works in another workspace, so only they can change '
          + 'its password. Ask them to reset it from their own sign-in.',
        )
      }

      await setPassword(db, member.profileId, password)
      // Whatever they were doing with the old one, they are not any more.
      await destroyAllSessions(db, member.profileId)
      return withPortfolio(tx, w, res, req)
    }))

  /* Rent that has come due is raised before the portfolio is read, so
     what the page shows is what is owed today. */
  const catchUpRent = (req: Request, _res: Response, next: NextFunction) => {
    const viewer = (req as Authed).viewer
    if (!viewer?.membership) { next(); return }
    raiseDueRent(db, viewer.membership.organizationId, dayIn(viewer.timezone))
      .then(() => next(), next)
  }

  app.get('/api/portfolio', requirePermission('view:dashboard'), catchUpRent,
    inWorkspace((tx, w, req, res) => withPortfolio(tx, w, res, req)))

  /** A write that answers with the portfolio it leaves behind. */
  const change = (fn: (tx: Db, w: Workspace, req: Authed) => Promise<unknown>) =>
    inWorkspace(async (tx, w, req, res) => {
      await fn(tx, w, req)
      return withPortfolio(tx, w, res, req)
    })

  /* ------------------------------ money ------------------------------ */

  const books = requirePermission('edit:payments')

  app.post('/api/invoices', books, change((tx, w, req) => addCharge(tx, w, req.body)))
  app.post('/api/invoices/:id/payment', books,
    change((tx, w, req) => recordPayment(tx, w, param(req, 'id'), req.body)))
  app.post('/api/invoices/:id/waive', books,
    change((tx, w, req) => waiveCharge(tx, w, param(req, 'id'), req.body)))
  app.post('/api/invoices/:id/reminder', books,
    change((tx, w, req) => sendReminder(tx, w, param(req, 'id'), req.body?.channel)))
  app.post('/api/payments/:id/void', books,
    change((tx, w, req) => voidPayment(tx, w, param(req, 'id'), req.body)))
  app.post('/api/bookings/:id/deposit/refund', books,
    change((tx, w, req) => refundDeposit(tx, w, param(req, 'id'), req.body)))
  app.post('/api/bookings/:id/deposit/deduct', books,
    change((tx, w, req) => deductDeposit(tx, w, param(req, 'id'), req.body)))
  app.post('/api/expenses', books, change((tx, w, req) => addExpense(tx, w, req.body)))
  app.put('/api/expenses/:id', books, change((tx, w, req) => updateExpense(tx, w, param(req, 'id'), req.body)))
  app.delete('/api/expenses/:id', books, change((tx, w, req) => deleteExpense(tx, w, param(req, 'id'))))

  /* ---------------------------- documents ---------------------------- *
   * The file is the body of the request, as it is on disk, so four
   * megabytes stay four megabytes. The name and kind ride in the query.
   * ------------------------------------------------------------------- */

  const upload = (kind: 'property' | 'client') => [
    requirePermission(kind === 'property' ? 'edit:properties' : 'edit:clients'),
    express.raw({ type: () => true, limit: MAX_FILE_BYTES }),
    change((tx, w, req) => addDocument(
      tx, w, { kind, id: param(req, 'id') },
      { name: req.query.name, category: req.query.category }, req.body,
    )),
  ] as const
  app.post('/api/properties/:id/documents', ...upload('property'))
  app.post('/api/clients/:id/documents', ...upload('client'))

  const mayTouch = (req: Authed, permission: Permission) => {
    if (!requireViewer(req).permissions.has(permission)) throw new Forbidden('Your role does not allow this.')
  }

  app.get('/api/documents/:id/file', inWorkspace(async (tx, w, req, res) => {
    const id = param(req, 'id')
    const kind = await documentKind(tx, w, id)
    /* A tenant reaches the papers on their own record, and the database
       has already hidden every other one from this lookup. */
    if (requireViewer(req).membership?.role === 'tenant') {
      if (kind !== 'client') throw new NotFound('That document was not found.')
    } else mayTouch(req, kind === 'property' ? 'view:properties' : 'view:clients')
    const file = await readDocument(tx, w, id, kind)
    res.attachment(file.filename)
    res.type(file.mime)
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' })
    res.send(file.content)
  }))

  app.delete('/api/documents/:id', change(async (tx, w, req) => {
    const id = param(req, 'id')
    const kind = await documentKind(tx, w, id)
    mayTouch(req, kind === 'property' ? 'edit:properties' : 'edit:clients')
    await deleteDocument(tx, id, kind)
  }))

  /* Anybody signed in keeps their own place in their notifications. */
  app.post('/api/notifications/read', change((tx, w, req) => markNotifications(tx, w, req.body)))

  app.post('/api/portal/maintenance', change(async (tx, w, req) => {
    const membership = requireMembership(req)
    if (membership.role !== 'tenant' || !membership.clientId) {
      throw new Forbidden('Your role does not allow this.')
    }
    await reportRepair(tx, w, membership.clientId, req.body)
  }))

  app.patch('/api/properties/:id/status', requirePermission('edit:properties'),
    change((tx, w, req) => setPropertyStatus(tx, w, param(req, 'id'), req.body?.status)))

  app.patch('/api/maintenance/:id/status', requirePermission('edit:maintenance'),
    inWorkspace(async (tx, w, req, res) => {
      /* undefined leaves the cost as it was; null clears it; a number
         records it. The three are different answers and the route keeps
         them apart rather than collapsing them into a falsy check. */
      const raw = req.body?.actualCost
      const actualCost = raw === undefined ? undefined
        : raw === null || raw === '' ? null
        : Number(raw)
      if (typeof actualCost === 'number' && !Number.isFinite(actualCost)) {
        throw new BadRequest('That is not an amount.')
      }
      await setMaintenanceStatus(tx, w, param(req, 'id'), req.body?.status, actualCost)
      return withPortfolio(tx, w, res, req)
    }))

  app.patch('/api/maintenance/:id/assignee', requirePermission('edit:maintenance'),
    inWorkspace(async (tx, w, req, res) => {
      const assigneeId = String(req.body?.assigneeId ?? '').trim()
      if (!assigneeId) throw new BadRequest('Say who is taking it on.')
      await reassignMaintenance(tx, w, param(req, 'id'), assigneeId)
      return withPortfolio(tx, w, res, req)
    }))

  app.post('/api/maintenance', requirePermission('edit:maintenance'),
    inWorkspace(async (tx, w, req, res) => {
      await addMaintenance(tx, w, req.body)
      return withPortfolio(tx, w, res, req)
    }))

  app.post('/api/clients/:id/notes', requirePermission('edit:clients'),
    change((tx, w, req) => addNote(tx, w, param(req, 'id'), req.body?.text)))

  /* ------------------------- creating records ------------------------ *
   * The writers in records.ts read each field by name and check it, so
   * these routes only say who may call them.
   * ------------------------------------------------------------------- */

  class BadRequest extends Error {}

  /** Throws unless `value` is an object carrying every named string field. */
  function requireShape(value: unknown, fields: string[], what: string) {
    const record = value as Record<string, unknown> | null
    if (!record || typeof record !== 'object') throw new BadRequest(`A ${what} is required.`)
    for (const field of fields) {
      const v = record[field]
      if (typeof v !== 'string' || !v.trim()) {
        throw new BadRequest(`A ${what} needs ${field}.`)
      }
    }
    return record
  }

  app.post('/api/properties', requirePermission('edit:properties'),
    change((tx, w, req) => addProperty(tx, w, req.body)))
  app.put('/api/properties/:id', requirePermission('edit:properties'),
    change((tx, w, req) => updateProperty(tx, w, param(req, 'id'), req.body)))
  app.post('/api/clients', requirePermission('edit:clients'),
    change((tx, w, req) => addClient(tx, w, req.body)))
  app.put('/api/clients/:id', requirePermission('edit:clients'),
    change((tx, w, req) => updateClient(tx, w, param(req, 'id'), req.body)))
  app.post('/api/bookings', requirePermission('edit:bookings'),
    change((tx, w, req) => addBooking(tx, w, req.body?.booking)))

  const lettings = requirePermission('edit:bookings')
  app.post('/api/bookings/:id/cancel', lettings,
    change((tx, w, req) => cancelBooking(tx, w, param(req, 'id'), req.body)))
  app.post('/api/bookings/:id/notice', lettings,
    change((tx, w, req) => giveNotice(tx, w, param(req, 'id'), req.body)))
  app.delete('/api/bookings/:id/notice', lettings,
    change((tx, w, req) => withdrawNotice(tx, w, param(req, 'id'))))

  /* Arriving and leaving. Separate from editing the agreement, because
     they are things that happen rather than terms that change — and the
     date is accepted rather than assumed, so a departure noticed on
     Monday can still be recorded as the Friday it actually was. */
  app.post('/api/bookings/:id/check-in', requirePermission('edit:bookings'),
    inWorkspace(async (tx, w, req, res) => {
      const on = dayOrNull(req.body?.on, 'the date') ?? undefined
      await checkIn(tx, w, param(req, 'id'), on)
      return withPortfolio(tx, w, res, req)
    }))

  app.post('/api/bookings/:id/check-out', requirePermission('edit:bookings'),
    inWorkspace(async (tx, w, req, res) => {
      const on = dayOrNull(req.body?.on, 'the date') ?? undefined
      /* Whether to reconcile the bill against the days actually spent.
         The request may turn it off — a manager waiving a refund on a
         late cancellation is a real decision — but it may never say what
         the adjustment is worth. That is worked out from the ledger. */
      const settle = req.body?.settle !== false
      const settled = await checkOut(tx, w, param(req, 'id'), on, settle)
      const portfolio = await readPortfolio(tx, w.organizationId, dayIn(w.timezone), w.memberId)
      res.json({ ...visibleTo(portfolio, req), settled })
      return undefined
    }))

  app.put('/api/bookings/:id', lettings,
    change((tx, w, req) => updateBooking(tx, w, param(req, 'id'), req.body)))

  app.delete('/api/properties/:id', requirePermission('edit:properties'),
    inWorkspace(async (tx, w, req, res) => {
      await deleteProperty(tx, w, param(req, 'id'))
      return withPortfolio(tx, w, res, req)
    }))

  app.delete('/api/clients/:id', requirePermission('edit:clients'),
    inWorkspace(async (tx, w, req, res) => {
      await deleteClient(tx, w, param(req, 'id'))
      return withPortfolio(tx, w, res, req)
    }))

  app.delete('/api/bookings/:id', requirePermission('edit:bookings'),
    inWorkspace(async (tx, w, req, res) => {
      await deleteBooking(tx, w, param(req, 'id'))
      return withPortfolio(tx, w, res, req)
    }))

  /* -------------------------- the owner's ceiling -------------------- *
   * "Manage team" can be ticked for a manager, so a manager can add and
   * edit staff. It used to hand over everything else with it: a manager
   * holding it could reset the owner's password and lock them out, create
   * a new owner, promote themselves to one, and grant their own role any
   * permission. Delegating team management is not the same as delegating
   * ownership, so these stay with owners whatever the matrix says.
   * ------------------------------------------------------------------- */
  const ownerOnly = (req: Authed, what: string) => {
    if (requireViewer(req).membership?.role !== 'owner') {
      throw new Forbidden(`Only an owner can ${what}.`)
    }
  }

  const roleOf = async (tx: Db, w: Workspace, id: string) => {
    const [row] = await tx.select({ role: organizationMembers.role })
      .from(organizationMembers)
      .where(and(eq(organizationMembers.id, id), eq(organizationMembers.organizationId, w.organizationId)))
    return row?.role ?? null
  }

  app.post('/api/team', requirePermission('manage:team'),
    inWorkspace(async (tx, w, req, res) => {
      const body = req.body as TeamMember & { password?: string }
      requireShape(body, ['id', 'name', 'role', 'title', 'email'], 'team member')
      if (body.role === 'owner') ownerOnly(req, 'add an owner')

      let hash: string | undefined
      if (body.password) {
        const problem = rejectPassword(body.password, body)
        if (problem) throw new BadRequest(problem)
        hash = await hashPassword(body.password)
      }
      await addMember(tx, w, body, hash)
      return withPortfolio(tx, w, res, req)
    }))

  app.put('/api/team/:id', requirePermission('manage:team'),
    inWorkspace(async (tx, w, req, res) => {
      const body = req.body as TeamMember
      requireShape(body, ['name', 'role', 'title'], 'team member')
      const id = param(req, 'id')
      const current = await roleOf(tx, w, id)
      if (current === 'owner' || body.role === 'owner') ownerOnly(req, 'change an owner')
      if (id === requireViewer(req).membership?.id && current !== body.role) {
        ownerOnly(req, 'change their own role')
      }
      await updateMember(tx, w, id, body)
      return withPortfolio(tx, w, res, req)
    }))

  app.delete('/api/team/:id', requirePermission('manage:team'),
    inWorkspace(async (tx, w, req, res) => {
      if (await roleOf(tx, w, param(req, 'id')) === 'owner') ownerOnly(req, 'remove an owner')
      await deleteMember(tx, w, param(req, 'id'))
      return withPortfolio(tx, w, res, req)
    }))

  /* ---------------------- team and access ---------------------------- *
   * What a subscription is paying for, who is using it, and who has been
   * asked and not yet answered. The seat arithmetic is the server's, not
   * the interface's: a browser can be told anything, and the number that
   * decides whether an invitation goes out has to be counted where the
   * rows are.
   * ------------------------------------------------------------------- */

  app.get('/api/workspace', requirePermission('manage:team'),
    inWorkspace(async (tx, w, _req, res) => {
      const [organization] = await tx.select().from(organizations)
        .where(eq(organizations.id, w.organizationId))
      res.json({
        organization: organization
          ? { id: organization.id, name: organization.name, slug: organization.slug }
          : null,
        seats: await seatUsage(tx, w.organizationId),
        invitations: await openInvitations(tx, w.organizationId),
      })
    }))

  /**
   * Who signed in, newest first, a page at a time.
   *
   * An owner's alone. It says when colleagues are at their desks and what
   * phone they carry, which managing the team does not call for. The
   * database refuses everybody else as well.
   */
  const SIGN_INS_PAGE = 20
  app.get('/api/workspace/sign-ins', requirePermission('manage:team'),
    inWorkspace(async (tx, w, req, res) => {
      ownerOnly(req, 'see who has signed in')
      const before = String(req.query.before ?? '')
      const rows = await tx.select({
        id: signIns.id,
        name: signIns.name,
        email: signIns.email,
        role: signIns.role,
        method: signIns.method,
        userAgent: signIns.userAgent,
        signedInAt: signIns.signedInAt,
        lastSeenAt: signIns.lastSeenAt,
        expiresAt: signIns.expiresAt,
        endedAt: signIns.endedAt,
      }).from(signIns)
        .where(and(
          eq(signIns.organizationId, w.organizationId),
          before
            ? sql`(${signIns.signedInAt}, ${signIns.id}) < (SELECT signed_in_at, id FROM sign_ins WHERE id = ${before})`
            : undefined,
        ))
        .orderBy(desc(signIns.signedInAt), desc(signIns.id))
        .limit(SIGN_INS_PAGE + 1)
      const mine = requireViewer(req).signInId
      const now = Date.now()
      res.json({
        signIns: rows.slice(0, SIGN_INS_PAGE).map(({ expiresAt, ...row }) => ({
          ...row,
          open: !row.endedAt && expiresAt.getTime() > now,
          current: row.id === mine,
        })),
        more: rows.length > SIGN_INS_PAGE,
      })
    }))

  /**
   * Inviting somebody.
   *
   * The refusal an owner hits when the plan is full is a 402, not a 403:
   * they are allowed to do this, and the thing in the way is the
   * subscription. The body carries the seat figures so the upgrade prompt
   * can say what is full and by how much rather than "something went
   * wrong".
   */
  app.post('/api/workspace/invitations', requirePermission('manage:team'),
    inWorkspace(async (tx, w, req, res) => {
      const viewer = requireViewer(req)
      const body = req.body as { email?: string; role?: string; title?: string; propertyIds?: string[] }
      requireShape(body, ['email', 'role'], 'invitation')
      if (body.role === 'owner') ownerOnly(req, 'invite an owner')

      const invitation = await inviteMember(tx, w.organizationId, viewer.profile.id, {
        email: String(body.email),
        role: body.role as TeamMember['role'],
        title: body.title,
        propertyIds: Array.isArray(body.propertyIds) ? body.propertyIds : [],
      })

      /* Altier has no mail server, so the link is handed back to the
         person doing the inviting to pass on however they like. Saying it
         had been emailed would be a lie the recipient discovers by
         waiting. */
      res.json({
        invitation: { id: invitation.id, email: invitation.email, role: invitation.role },
        link: `${originOf(req)}/#/join/${invitation.token}`,
        seats: await seatUsage(tx, w.organizationId),
        invitations: await openInvitations(tx, w.organizationId),
      })
    }))

  app.delete('/api/workspace/invitations/:id', requirePermission('manage:team'),
    inWorkspace(async (tx, w, req, res) => {
      await revokeInvitation(tx, w.organizationId, param(req, 'id'))
      res.json({
        seats: await seatUsage(tx, w.organizationId),
        invitations: await openInvitations(tx, w.organizationId),
      })
    }))

  /* --------------------------- permissions --------------------------- *
   * What each role reaches, which used to be a constant compiled into the
   * app and drawn in Settings as ticks nobody could press. It is the
   * customer's question — whether their accountant may edit a tenancy,
   * whether a manager sees the books — so they answer it.
   * ------------------------------------------------------------------- */

  app.get('/api/permissions', requirePermission('manage:settings'),
    inWorkspace(async (tx, w, _req, res) => {
      res.json({ permissions: await permissionMatrix(tx, w.organizationId), all: ALL_PERMISSIONS })
    }))

  app.put('/api/permissions', requirePermission('manage:team'),
    inWorkspace(async (tx, w, req, res) => {
      ownerOnly(req, 'change what each role reaches')
      const role = String(req.body?.role ?? '') as TeamMember['role']
      const permission = String(req.body?.permission ?? '') as Permission
      const allowed = req.body?.allowed === true
      if (!role || !permission) throw new BadRequest('A role and a permission are required.')
      await setRolePermission(tx, w.organizationId, role, permission, allowed)
      return withPortfolio(tx, w, res, req)
    }))

  app.delete('/api/permissions', requirePermission('manage:team'),
    inWorkspace(async (tx, w, req, res) => {
      ownerOnly(req, 'change what each role reaches')
      const role = String(req.query?.role ?? '') as TeamMember['role']
      await resetPermissions(tx, w.organizationId, role || undefined)
      return withPortfolio(tx, w, res, req)
    }))

  /* ------------------------ tenants and guests ----------------------- *
   * Portal access is granted from the tenant's own record rather than
   * from the staff list, because it is a different kind of thing: it
   * reads one person's own agreement and charges, and on most plans it
   * costs nothing.
   * ------------------------------------------------------------------- */

  app.post('/api/clients/:id/portal', requirePermission('edit:clients'),
    inWorkspace(async (tx, w, req, res) => {
      const password = String(req.body?.password ?? '')
      let hash: string | undefined
      if (password) {
        const problem = rejectPassword(password, { name: '', email: '' })
        if (problem) throw new BadRequest(problem)
        hash = await hashPassword(password)
      }
      await grantPortalAccess(tx, w, param(req, 'id'), hash)
      res.json({ portal: await portalLogins(tx, w) })
    }))

  /* The way most tenants come in: a link that opens their own record and
     lets them choose the password. */
  app.post('/api/clients/:id/portal-invitation', requirePermission('edit:clients'),
    inWorkspace(async (tx, w, req, res) => {
      const [client] = await tx.select({ id: clients.id, email: clients.email }).from(clients)
        .where(and(eq(clients.id, param(req, 'id')), eq(clients.organizationId, w.organizationId)))
      if (!client) throw new NotFound('That client was not found.')
      const { token } = await inviteTenant(tx, w.organizationId, requireViewer(req).profile.id, client)
      res.json({ link: `${originOf(req)}/#/join/${token}`, portal: await portalLogins(tx, w) })
    }))

  /** Closes a login, or withdraws the link that would have opened one. */
  app.delete('/api/clients/:id/portal', requirePermission('edit:clients'),
    inWorkspace(async (tx, w, req, res) => {
      const [client] = await tx.select({ id: clients.id }).from(clients)
        .where(and(eq(clients.id, param(req, 'id')), eq(clients.organizationId, w.organizationId)))
      if (!client) throw new NotFound('That client was not found.')
      const withdrawn = await withdrawTenantInvitation(tx, w.organizationId, client.id)
      if (!withdrawn) await revokePortalAccess(tx, w, client.id)
      res.json({ portal: await portalLogins(tx, w) })
    }))

  app.get('/api/clients/portal', requirePermission('view:clients'),
    inWorkspace(async (tx, w, _req, res) => {
      res.json({ portal: await portalLogins(tx, w) })
    }))

  /** Which client records have a login, and whether it can be used yet. */
  const portalLogins = async (tx: Db, w: Workspace) => {
    const logins = await tx.select({
      clientId: organizationMembers.clientId,
      memberId: organizationMembers.id,
      email: profiles.email,
      hasPassword: sql<boolean>`${profiles.passwordHash} is not null`,
      since: organizationMembers.since,
    })
      .from(organizationMembers)
      .innerJoin(profiles, eq(profiles.id, organizationMembers.profileId))
      /* Through the client record, which the row policies narrow to the
         clients this person may see. Without it a manager with one unit
         received the portal email of every tenant in the workspace. */
      .innerJoin(clients, eq(clients.id, organizationMembers.clientId))
      .where(and(
        eq(organizationMembers.organizationId, w.organizationId),
        eq(organizationMembers.role, 'tenant'),
      ))
    const waiting = await tx.select({
      clientId: invitations.clientId, email: invitations.email, expiresAt: invitations.expiresAt,
    })
      .from(invitations)
      .innerJoin(clients, eq(clients.id, invitations.clientId))
      .where(and(
        eq(invitations.organizationId, w.organizationId),
        eq(invitations.status, 'pending'),
        sql`${invitations.expiresAt} > now()`,
      ))
    return [
      ...logins.map((l) => ({ ...l, invited: false })),
      ...waiting.map((i) => ({
        clientId: i.clientId, memberId: null, email: i.email, hasPassword: false, invited: true,
        since: i.expiresAt.toISOString().slice(0, 10),
      })),
    ]
  }

  /* --------------------------- super admin --------------------------- *
   * Altier's own support desk. One flag on one profile, set by hand in
   * the database and reachable through nothing a customer can press.
   * Deliberately thin: it lists workspaces and their size, sets the plan
   * each is on, and does not open anybody's records.
   * ------------------------------------------------------------------- */

  const requireSuperAdmin = (req: Authed) => {
    const viewer = requireViewer(req)
    if (!viewer.profile.isSuperAdmin) {
      /* The same answer a signed-in customer gets for any route they may
         not have. Confirming the area exists would tell them what to
         attack. */
      throw new Forbidden('Your role does not allow this.')
    }
    return viewer
  }

  const listOrganizations = () => db.select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      createdAt: organizations.createdAt,
      plan: subscriptions.plan,
      status: subscriptions.status,
      seatLimit: subscriptions.seatLimit,
      trialEndsAt: subscriptions.trialEndsAt,
      members: sql<number>`(
        select count(*)::int from organization_members om
        where om.organization_id = ${organizations.id} and om.role <> 'tenant'
      )`,
      tenants: sql<number>`(
        select count(*)::int from organization_members om
        where om.organization_id = ${organizations.id} and om.role = 'tenant'
      )`,
      properties: sql<number>`(
        select count(*)::int from properties p where p.organization_id = ${organizations.id}
      )`,
    })
      .from(organizations)
      .leftJoin(subscriptions, eq(subscriptions.organizationId, organizations.id))
      .orderBy(organizations.createdAt)

  app.get('/api/admin/organizations', route(async (req: Authed, res) => {
    requireSuperAdmin(req)
    res.json({ organizations: await listOrganizations() })
  }))

  /* Putting a customer on the plan they have paid for. There is no card
     payment in the product, so this is the only way a trial becomes a
     subscription; without it every workspace ends its first week
     read-only for good. */
  app.put('/api/admin/organizations/:id/subscription', route(async (req: Authed, res) => {
    requireSuperAdmin(req)
    const body = asBody(req.body, 'a subscription')
    const plan = oneOf(body.plan, 'a plan', ['starter', 'professional', 'enterprise'] as const)
    const status = oneOf(body.status, 'a status', ['trialing', 'active', 'past_due', 'cancelled'] as const)
    const trialEndsAt = status === 'trialing' ? day(body.trialEndsAt, 'the day the trial ends') : null
    const [org] = await db.select({ id: organizations.id }).from(organizations)
      .where(eq(organizations.id, String(req.params.id)))
    if (!org) throw new NotFound('That workspace was not found.')
    const next = { plan, status, trialEndsAt, seatLimit: PLANS[plan].seats, updatedAt: new Date() }
    await db.insert(subscriptions).values({ organizationId: org.id, ...next })
      .onConflictDoUpdate({ target: subscriptions.organizationId, set: next })
    res.json({ organizations: await listOrganizations() })
  }))

  app.put('/api/settings/business', requirePermission('manage:settings'),
    change((tx, w, req) => {
      ownerOnly(req, 'change the business details')
      return updateBusiness(tx, w, req.body)
    }))

  app.put('/api/settings/reminders', requirePermission('manage:settings'),
    inWorkspace(async (tx, w, req, res) => {
      await updateReminders(tx, w, req.body ?? {})
      return withPortfolio(tx, w, res, req)
    }))

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    /* 401 means "sign in"; the client turns it into the login screen. 403
       means signed in and still not allowed, which is a different message
       and must never be answered by asking them to sign in again. */
    if (err instanceof Unauthorized) {
      res.status(401).json({ error: err.message })
      return
    }
    if (err instanceof Forbidden) {
      res.status(403).json({ error: err.message })
      return
    }
    if (err instanceof NotFound) {
      res.status(404).json({ error: err.message })
      return
    }
    if (err instanceof BadRequest) {
      res.status(400).json({ error: err.message })
      return
    }
    // A refusal the caller can act on: the request was well formed, the
    // state of the portfolio is what stands in the way.
    if (err instanceof BadInput || err instanceof BadPermission) {
      res.status(400).json({ error: err.message })
      return
    }
    if (err instanceof Conflict || err instanceof BadInvitation
        || err instanceof SignupRefused) {
      res.status(409).json({ error: err.message })
      return
    }
    if (err instanceof TooManySignups) {
      res.status(429).json({ error: err.message })
      return
    }
    /* 402 Payment Required, for once literally. The request was allowed
       and correct; the subscription is what is in the way, so the client
       shows an upgrade prompt rather than an error. The seat figures ride
       along so that prompt can be specific. */
    if (err instanceof SeatLimit) {
      res.status(402).json({ error: err.message, seats: err.usage, upgrade: true })
      return
    }
    if (err instanceof NoSubscription) {
      res.status(402).json({ error: err.message, upgrade: true })
      return
    }
    /* Drizzle wraps a driver error, putting its own "failed query" text on
       message and the database's on cause — so the constraint name is only
       found by walking the chain. A rejected constraint is a client error. */
    const chain: string[] = []
    for (let e: unknown = err, depth = 0; e instanceof Error && depth < 5; depth++) {
      chain.push(e.message)
      e = e.cause
    }
    const violation = chain.find((m) => /violates .*constraint/i.test(m))
    // A request the parser turned away is not a fault worth a stack trace.
    if (!((err as { status?: number }).status && (err as unknown as { status: number }).status < 500)) console.error(err)
    /* A row-level policy saying no is a refusal, not a fault. It used to
       fall through to the 500 below and arrive with the statement and its
       parameters attached. The database's own words name tables and
       policies a customer has no business seeing, so the message is ours. */
    const refused = chain.some((m) => /row-level security|insufficient_privilege|permission denied/i.test(m))
      || (err as { cause?: { code?: string } }).cause?.code === '42501'
    if (refused) {
      res.status(403).json({ error: 'Your role does not allow this.' })
      return
    }
    /* Everything below used to answer with the database's own words —
       "duplicate key value violates unique constraint clients_pkey", or,
       for anything unforeseen, the full statement with its parameters,
       which on one route included a password hash. Those are for the log,
       which still gets every one of them above. A person gets a sentence. */
    const pg = driverError(err)
    if (violation || pg?.code?.startsWith('23')) {
      res.status(422).json({ error: constraintMessage(pg) })
      return
    }
    const malformed = pg?.code ? MALFORMED[pg.code] : undefined
    if (malformed) {
      res.status(400).json({ error: malformed })
      return
    }
    /* The body parser marks its own failures with a status — a body that
       is not JSON, or one too large to read — and they are the caller's
       doing, not ours. They used to be answered as 500s. */
    const status = (err as { status?: number; statusCode?: number }).status
      ?? (err as { statusCode?: number }).statusCode
    if (status && status >= 400 && status < 500) {
      res.status(status).json({
        error: status === 413 ? 'That request is too large.'
          : (err as { type?: string }).type === 'entity.parse.failed'
            ? 'That request body is not valid JSON.'
            : 'That request could not be read.',
      })
      return
    }
    res.status(500).json({ error: 'Something went wrong on our side. It has been logged.' })
  })

  return app
}


/* -------------------------- database refusals ----------------------- */

interface DriverError { code?: string; constraint?: string; column?: string; table?: string }

/** The driver's own error, wherever Drizzle has wrapped it. */
function driverError(err: unknown): DriverError | undefined {
  let node = err as (DriverError & { cause?: unknown }) | undefined
  for (let depth = 0; node && depth < 6; depth += 1) {
    if (typeof node.code === 'string' && /^[0-9A-Z]{5}$/.test(node.code)) return node
    node = node.cause as (DriverError & { cause?: unknown }) | undefined
  }
  return undefined
}

/** Values the database could not take at all, by SQLSTATE. */
const MALFORMED: Record<string, string> = {
  '22P02': 'A value is not one this field accepts.',
  '22007': 'A date is not a real calendar date.',
  '22008': 'A date is not a real calendar date.',
  '22003': 'A number is too large for this field.',
  '22021': 'Some text contains a character that cannot be stored.',
  '22P05': 'Some text contains a character that cannot be stored.',
  '22001': 'Some text is too long for this field.',
}

/** A field name a person would recognise, from a column name. */
const fieldName = (column?: string) => (column ?? 'a field').replace(/_/g, ' ')

/** What a refused constraint means, without naming tables or constraints. */
function constraintMessage(pg?: DriverError): string {
  switch (pg?.code) {
    case '23505': return 'That already exists — something else is using the same identifier or number.'
    case '23502': return `Something required is missing: ${fieldName(pg.column)}.`
    case '23503': return 'That refers to something that does not exist, or that other records still depend on.'
    case '23514': return 'A value is outside what is allowed for it.'
    case '23P01': return 'That overlaps with something already recorded.'
    default: return 'That change was refused because it would leave the records inconsistent.'
  }
}

/** Opens the database and builds the app around it. */
export async function buildApp() {
  const { db, driver, migrate, close } = await connect()
  return { app: createApp(db, driver), driver, migrate, close }
}
