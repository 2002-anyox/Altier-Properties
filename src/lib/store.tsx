import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { TODAY, dayOffset, iso } from './dates.js'
import { buildNotifications } from './notify.js'
import {
  api, auth, emptyPortfolio, isSignedOut, loadPortfolio,
  permissions as permissionsApi, probeSession, workspace,
  type DataSource, type Identity, type Membership, type SessionMember,
} from './api.js'
import { DEFAULT_PERMISSIONS, setPermissions, type Permission } from './rbac.js'
import { REGIONS, currencyDef, setPresentation } from './money.js'
import { setLanguage, type Language } from './strings.js'
import { takeSsoError } from './sso.js'
import type { AppNotification, Portfolio, Role, TeamMember } from './types.js'

/**
 * What the viewer asked for, which is not the same as what is on screen.
 *
 * 'system' is the default and the thing most people want: the operating
 * system already knows whether it is night, and an app that ignores it is
 * an app that is wrong twice a day. The two explicit values are for the
 * people who want to override it.
 *
 * This used to be two values with no way back. The first load read
 * prefers-color-scheme, correctly — and then the first tap on the toggle
 * pinned a choice to localStorage permanently, with no listener for a
 * system change and nothing in the interface to undo it.
 */
type ThemeChoice = 'system' | 'light' | 'dark'
/** What is actually painted. */
type Theme = 'light' | 'dark'

interface State extends Omit<Portfolio, 'permissions'> {
  /** Worked out from the records on every render, never stored. */
  notifications: AppNotification[]
  role: Role
  currentUserId: string
  /** How figures and dates are presented. Amounts stay in shillings underneath. */
  locale: string
  currency: string
  language: Language
  /** Where the portfolio came from, and whether it has arrived yet. */
  source: DataSource
  hydrated: boolean
  /**
   * Who is signed in, when a server is enforcing it. Null with a live API
   * means the login screen.
   */
  member: SessionMember | null
  /** True only before any account has a password — the first-run window. */
  setupNeeded: boolean
  /** The ways the signed-in account can be opened. */
  hasPassword: boolean
  identities: Identity[]
  /**
   * Which workspace this session is looking at, and the others this
   * account could switch to. Usually one; an agency bookkeeper keeping
   * two landlords' books has two, and they are separate portfolios that
   * happen to share a login.
   */
  workspace: Membership | null
  workspaces: Membership[]
  /** What each role reaches here, as the server last reported it. */
  permissions: Partial<Record<Role, Permission[]>> | null
}

/**
 * What changes in the tab without asking the server.
 *
 * Everything that changes a record goes through `save` instead, and the
 * screen moves when the server has answered. The two exceptions here are
 * drawn at once because nothing is lost if they are refused: a tick in
 * the permission table, and whether a notification has been read.
 */
type Action =
  | { type: 'set-reads'; ids: string[]; state: ReadState }
  | { type: 'set-permission'; role: Role; permission: Permission; allowed: boolean }
  | { type: 'reset-permissions'; role?: Role }
  | { type: 'set-region'; locale: string }
  | { type: 'set-currency'; currency: string }
  | { type: 'set-language'; language: Language }
  /** Replaces the portfolio with the server's authoritative copy. */
  | { type: 'sync'; portfolio: Portfolio; source?: DataSource }
  | { type: 'signed-in'; member: SessionMember }
  | { type: 'signed-out' }
  | { type: 'setup-needed'; needed: boolean }
  | { type: 'account'; hasPassword: boolean; identities: Identity[] }
  | { type: 'profile-saved'; member: SessionMember }
  | { type: 'workspaces'; workspace: Membership | null; workspaces: Membership[] }

export type ReadState = 'read' | 'unread' | 'dismissed'

const stateFrom = (p: Portfolio, source: DataSource, hydrated: boolean): State => {
  /* The workspace's own matrix, before anything reads a permission off
     it. can() is called during the render this state feeds, so applying
     it any later would draw one frame against the wrong rules. */
  setPermissions(p.permissions)
  return {
  ...p,
  notifications: [],
  role: 'owner',
  currentUserId: '',
  locale: 'en-UG',
  currency: 'UGX',
  language: 'en',
  source,
  hydrated,
  member: null,
  setupNeeded: false,
  hasPassword: false,
  identities: [],
  workspace: null,
  workspaces: [],
  permissions: p.permissions ?? null,
  }
}

/**
 * Whoever is signed in, as a team record.
 *
 * Always returns somebody. The signed-in account is a row in the team, so
 * the lookup normally succeeds; the fallback covers the frame between
 * signing in and the portfolio arriving, when the session knows who you
 * are and the team list does not yet.
 */
export function currentMember(state: State): TeamMember {
  const found = state.team.find((t) => t.id === state.currentUserId) ?? state.team[0]
  if (found) return found
  return {
    id: state.member?.id ?? '',
    name: state.member?.name ?? 'You',
    role: state.role,
    title: state.member?.title ?? '',
    email: state.member?.email ?? '',
    phone: state.member?.phone ?? '',
    since: state.member?.since ?? '',
  }
}

/* Nothing until the server answers. There is no bundled portfolio to
   start from, so the first frame is empty and the boot gate holds the app
   behind it until the real one arrives. */
/** What a new session opens on. Somebody in no workspace has nothing to load. */
const portfolioFor = async (member: SessionMember): ReturnType<typeof loadPortfolio> =>
  member.role ? loadPortfolio() : { portfolio: emptyPortfolio(), source: 'database' }

const seed = (): State => stateFrom(emptyPortfolio(), 'database', false)

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'set-reads': {
      const ids = new Set(action.ids)
      const kept = state.reads.filter((x) => !ids.has(x.id))
      const reads = action.state === 'unread' ? kept
        : [...kept, ...action.ids.map((id) => ({ id, dismissed: action.state === 'dismissed' }))]
      return { ...state, reads }
    }
    /* Applied here as well as on the server, so a tick moves under the
       press rather than after the round trip. The server's answer
       replaces this a moment later either way. */
    case 'set-permission': {
      const current = state.permissions ?? {}
      const list = new Set(current[action.role] ?? DEFAULT_PERMISSIONS[action.role] ?? [])
      if (action.allowed) list.add(action.permission)
      else list.delete(action.permission)
      const next = { ...current, [action.role]: [...list] }
      setPermissions(next)
      return { ...state, permissions: next }
    }
    case 'reset-permissions': {
      const next = action.role
        ? { ...(state.permissions ?? {}), [action.role]: [...(DEFAULT_PERMISSIONS[action.role] ?? [])] }
        : null
      setPermissions(next)
      return { ...state, permissions: next }
    }
    /* Choosing a region moves the currency with it — nobody wants Uganda
       priced in euros — but an explicit currency choice afterwards sticks. */
    case 'set-region': {
      const region = REGIONS.find((r) => r.locale === action.locale)
      return { ...state, locale: action.locale, currency: region?.currency ?? state.currency }
    }
    case 'set-currency':
      return { ...state, currency: currencyDef(action.currency).code }
    case 'set-language':
      return { ...state, language: action.language }
    case 'sync': {
      const fresh = stateFrom(action.portfolio, action.source ?? state.source, true)
      const me = fresh.team.find((m) => m.id === state.currentUserId)
      return {
        ...fresh,
        /* Who is asking and how they like things shown belong to the
           person. Their role is the server's to say, and it may have
           changed since they signed in. */
        role: me?.role ?? state.role,
        currentUserId: state.currentUserId,
        member: state.member,
        setupNeeded: state.setupNeeded,
        hasPassword: state.hasPassword,
        identities: state.identities,
        workspaces: state.workspaces,
        workspace: state.workspace && fresh.business.name
          ? { ...state.workspace, organizationName: fresh.business.name }
          : state.workspace,
        locale: state.locale,
        currency: state.currency,
        language: state.language,
      }
    }
    /* Signing in decides the role: it is the account's, not a preference,
       and the server enforces the same matrix regardless of what is set
       here. The switcher that used to change it is gone. */
    case 'signed-in':
      return {
        ...state,
        member: action.member,
        /* Null while somebody is signed in and belongs to no workspace —
           an account whose membership an owner has just removed. Staff is
           the narrowest role there is, so the interface offers least
           until the server says otherwise, and the server is the one
           refusing anyway. */
        role: action.member.role ?? 'staff',
        currentUserId: action.member.id,
        setupNeeded: false,
      }
    case 'signed-out':
      return {
        ...state, member: null, identities: [], hasPassword: false,
        workspace: null, workspaces: [],
      }
    case 'setup-needed':
      return { ...state, setupNeeded: action.needed }
    /* How this account can be opened: a password, a linked Google or
       Apple account, or both. Settings needs it to know whether removing
       one would leave nobody able to get in. */
    case 'account':
      return { ...state, hasPassword: action.hasPassword, identities: action.identities }
    /* The server's answer to saving your own details, carried into both
       places they are drawn from: the signed-in member and the team list. */
    case 'profile-saved':
      return {
        ...state,
        member: { ...state.member, ...action.member },
        team: state.team.map((t) => (t.id === action.member.id
          ? { ...t, name: action.member.name, title: action.member.title, phone: action.member.phone }
          : t)),
      }
    case 'workspaces':
      return { ...state, workspace: action.workspace, workspaces: action.workspaces }
    default:
      return state
  }
}

export interface Toast {
  id: number
  title: string
  body?: string
  tone?: 'default' | 'success' | 'warning' | 'critical'
}

interface Ctx {
  state: State
  dispatch: React.Dispatch<Action>
  theme: Theme
  /** What the viewer asked for: 'system' unless they overrode it. */
  themeChoice: ThemeChoice
  setThemeChoice: (choice: ThemeChoice) => void
  toggleTheme: () => void
  toasts: Toast[]
  toast: (t: Omit<Toast, 'id'>) => void
  dismissToast: (id: number) => void
  paletteOpen: boolean
  setPaletteOpen: (v: boolean) => void
  /** Throws with the server's reason on failure, for the form to show. */
  signIn: (email: string, password: string) => Promise<void>
  signOut: () => Promise<void>
  switchWorkspace: (organizationId: string) => Promise<void>
  /** First run only: creates the owner account on an empty portfolio. */
  createOwner: (owner: { name: string; email: string; password: string; token?: string }) => Promise<void>
  /** The public front door: a new account, its own workspace, and a trial. */
  signUp: (input: { name: string; email: string; password: string; organizationName: string }) => Promise<void>
  /** Re-reads which ways in the account has, after linking or unlinking. */
  refreshAccount: () => Promise<void>
  /**
   * Why a Google or Apple sign-in did not work. It arrives as a page load
   * rather than a reply, so it is read once here and held for whichever
   * screen ends up drawn.
   */
  ssoError: string | null
  clearSsoError: () => void
  /**
   * Sends a change and waits for the answer.
   *
   * Resolves true once the server has it and the screen shows it, and
   * only then says so. A refusal is shown with the server's own reason
   * and resolves false, so a form stays open with what was typed. A
   * second press while the first is still going is ignored.
   */
  save: <P extends Portfolio>(
    call: () => Promise<P>,
    done?: Omit<Toast, 'id'> | ((result: P) => Omit<Toast, 'id'>),
    key?: string,
  ) => Promise<boolean>
  setPermission: (role: Role, permission: Permission, allowed: boolean) => void
  resetPermissions: (role?: Role) => Promise<boolean>
  markNotifications: (ids: string[], state: ReadState) => void
  /** Whether a change is being written, and when the last one landed. */
  saving: boolean
  savedAt: number | null
}

const StoreContext = createContext<Ctx | null>(null)

const THEME_KEY = 'altier.theme'
const PREFS_KEY = 'altier.prefs'

function readThemeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch {
    /* storage unavailable — fall through */
  }
  return 'system'
}

const systemTheme = (): Theme => {
  try {
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}


export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, () => {
    const base = seed()
    try {
      const raw = localStorage.getItem(PREFS_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as { locale?: string; currency?: string; language?: Language }
        if (parsed.locale) base.locale = parsed.locale
        if (parsed.currency) base.currency = parsed.currency
        if (parsed.language) base.language = parsed.language
      }
    } catch {
      /* storage unavailable — a preference is not worth failing over */
    }
    return base
  })

  const [themeChoice, setThemeChoice] = useState<ThemeChoice>(readThemeChoice)
  const [systemIs, setSystemIs] = useState<Theme>(systemTheme)
  const theme: Theme = themeChoice === 'system' ? systemIs : themeChoice

  /* Follow the system while it is the one being followed. Without this a
     workspace left open across sunset stays in whichever theme it booted
     into, however the laptop feels about it. */
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!mq) return
    const onChange = (e: MediaQueryListEvent) => setSystemIs(e.matches ? 'dark' : 'light')
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])
  const [toasts, setToasts] = useState<Toast[]>([])
  const [paletteOpen, setPaletteOpen] = useState(false)
  /* How many writes are in the air, and when the last one landed. */
  const [inFlight, setInFlight] = useState(0)
  const [savedAt, setSavedAt] = useState<number | null>(null)

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0A0F17' : '#F3EFE7')
    try {
      /* The choice is stored, not the result — otherwise 'system' would
         collapse into whatever it happened to resolve to on this load and
         could never be got back. */
      localStorage.setItem(THEME_KEY, themeChoice)
    } catch { /* ignore */ }
  }, [theme, themeChoice])

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        locale: state.locale,
        currency: state.currency,
        language: state.language,
      }))
    } catch { /* ignore */ }
  }, [state.locale, state.currency, state.language])

  /* Applied during render, not in an effect: the format helpers are read
     synchronously by children, so an effect would leave one stale frame. */
  setPresentation(state.locale, state.currency)
  setLanguage(state.language)

  /* Read off the records and worded in whatever currency is showing, so
     neither can go stale. */
  const {
    properties, invoices, bookings, maintenance, clients, reminders, reads, locale, currency,
  } = state
  const notifications = useMemo(() => {
    const seen = new Map(reads.map((x) => [x.id, x.dismissed]))
    return buildNotifications(properties, invoices, bookings, maintenance, clients, reminders)
      .filter((n) => seen.get(n.id) !== true)
      .map((n) => (seen.has(n.id) ? { ...n, read: true } : n))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [properties, invoices, bookings, maintenance, clients, reminders, reads, locale, currency])

  const toast = useCallback((t: Omit<Toast, 'id'>) => {
    const id = Date.now() + Math.random()
    setToasts((prev) => [...prev.slice(-3), { tone: 'default', ...t, id }])
    window.setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== id)),
      // A refusal has a reason in it, and reasons take longer to read.
      t.tone === 'critical' ? 9000 : 4200)
  }, [])

  const dismissToast = useCallback((id: number) => setToasts((prev) => prev.filter((x) => x.id !== id)), [])

  /* Taken from the URL on the first render, before anything can navigate
     and lose it. Read once: a refresh should not re-raise it. */
  const [ssoError, setSsoError] = useState<string | null>(() => takeSsoError())
  const clearSsoError = useCallback(() => setSsoError(null), [])

  /* Boot in two steps, because the answers are different. First: is there
     a server, and does it know us? Only then load the portfolio — asking
     for it while signed out would answer with nothing and look like an
     empty portfolio rather than a login screen. */
  useEffect(() => {
    let cancelled = false
    probeSession().then((session) => {
      if (cancelled) return
      if (session) {
        if (session.member) dispatch({ type: 'signed-in', member: session.member })
        dispatch({ type: 'setup-needed', needed: session.setupNeeded })
        dispatch({
          type: 'account',
          hasPassword: !!session.hasPassword,
          identities: session.identities ?? [],
        })
        dispatch({
          type: 'workspaces',
          workspace: session.workspace ?? null,
          workspaces: session.workspaces ?? [],
        })
        if (!session.member?.role) {
          // Signed out, or in no workspace: nothing to load, and the gate says which.
          dispatch({ type: 'sync', portfolio: emptyPortfolio(), source: 'database' })
          return
        }
      }
      loadPortfolio().then(({ portfolio, source }) => {
        if (!cancelled) dispatch({ type: 'sync', portfolio, source })
      })
    })
    return () => { cancelled = true }
  }, [])

  /* A link attempted from Settings fails back to the app, not to the
     sign-in screen — so somebody already signed in needs to be told in
     the way the rest of the app tells them things. */
  useEffect(() => {
    if (!ssoError || !state.member) return
    toast({ title: 'That account was not linked', body: ssoError, tone: 'critical' })
    setSsoError(null)
  }, [ssoError, state.member, toast])

  /* Signing in and out. Both reload the portfolio, because what a role may
     see differs and the previous answer is not theirs. */
  /* Which ways in this account has. Re-read rather than guessed, because
     linking one happens through a full page navigation and comes back as
     a fresh boot, not as a reply we could have merged. */
  const refreshAccount = useCallback(async () => {
    const session = await auth.me()
    dispatch({
      type: 'account',
      hasPassword: !!session.hasPassword,
      identities: session.identities ?? [],
    })
    dispatch({
      type: 'workspaces',
      workspace: session.workspace ?? null,
      workspaces: session.workspaces ?? [],
    })
  }, [])

  const signIn = useCallback(async (email: string, password: string) => {
    const { member } = await auth.login(email, password)
    dispatch({ type: 'signed-in', member })
    dispatch({ type: 'sync', ...await portfolioFor(member) })
    await refreshAccount().catch(() => { /* cosmetic; the session is real */ })
  }, [refreshAccount])

  /* Same shape as createOwner: the account exists, so adopt the session
     and read the (empty) portfolio it opens on. */
  const signUp = useCallback(async (input: {
    name: string; email: string; password: string; organizationName: string
  }) => {
    const { member } = await auth.signUp(input)
    dispatch({ type: 'signed-in', member })
    dispatch({ type: 'sync', ...await portfolioFor(member) })
    await refreshAccount().catch(() => { /* cosmetic; the session is real */ })
  }, [refreshAccount])

  const createOwner = useCallback(async (owner: { name: string; email: string; password: string; token?: string }) => {
    const { member } = await auth.setup(owner)
    dispatch({ type: 'signed-in', member })
    dispatch({ type: 'sync', ...await portfolioFor(member) })
    await refreshAccount().catch(() => { /* cosmetic; the session is real */ })
  }, [refreshAccount])

  /**
   * Moving to another workspace this account belongs to.
   *
   * A whole reload rather than a re-render: the session now names a
   * different organization, and every figure the app is holding belongs
   * to the last one. Merging the two would show one workspace's numbers
   * under the other's name for as long as it took to notice.
   */
  const switchWorkspace = useCallback(async (organizationId: string) => {
    try {
      const { member } = await workspace.switchTo(organizationId)
      dispatch({ type: 'signed-in', member })
      dispatch({ type: 'sync', ...await portfolioFor(member) })
      await refreshAccount().catch(() => { /* cosmetic; the session is real */ })
    } catch (error) {
      toast({ title: 'Could not switch', body: (error as Error).message, tone: 'critical' })
    }
  }, [refreshAccount, toast])

  const signOut = useCallback(async () => {
    await auth.logout().catch(() => { /* the cookie is going either way */ })
    dispatch({ type: 'signed-out' })
    // Whoever signs in next must not inherit a frame of the last person's data.
    dispatch({ type: 'sync', portfolio: emptyPortfolio(), source: 'database' })
  }, [])

  const pending = useRef(new Set<string>())
  /* Answers can overtake each other. Each one is the whole portfolio, so
     an older one must not be drawn over a newer. */
  const asked = useRef(0)
  const shown = useRef(0)
  const adopt = useCallback((order: number, portfolio: Portfolio) => {
    if (order < shown.current) return
    shown.current = order
    dispatch({ type: 'sync', portfolio })
  }, [])

  const refresh = useCallback(async () => {
    const order = ++asked.current
    try {
      adopt(order, await api.reload())
    } catch (error) {
      if (isSignedOut(error)) dispatch({ type: 'signed-out' })
    }
  }, [adopt])

  const save = useCallback<Ctx['save']>(async (call, done, given) => {
    /* Unnamed, a write is known by the button that makes it: its source. */
    const key = given ?? String(call)
    if (pending.current.has(key)) return false
    pending.current.add(key)
    setInFlight((n) => n + 1)
    const order = ++asked.current
    try {
      const portfolio = await call()
      adopt(order, portfolio)
      setSavedAt(Date.now())
      if (done) toast({ tone: 'success', ...(typeof done === 'function' ? done(portfolio) : done) })
      return true
    } catch (error) {
      /* A session that ended mid-edit is a sign-in to ask for, not a
         failed save to apologise for. */
      if (isSignedOut(error)) dispatch({ type: 'signed-out' })
      else {
        toast({ title: 'Not saved', body: (error as Error).message, tone: 'critical' })
        void refresh()
      }
      return false
    } finally {
      pending.current.delete(key)
      setInFlight((n) => n - 1)
    }
  }, [adopt, refresh, toast])

  const setPermission = useCallback((role: Role, permission: Permission, allowed: boolean) => {
    dispatch({ type: 'set-permission', role, permission, allowed })
    void save(() => permissionsApi.set(role, permission, allowed), undefined, `permission ${role} ${permission}`)
  }, [save])

  const resetPermissions = useCallback((role?: Role) =>
    save(() => permissionsApi.reset(role), { title: 'Roles are back to their defaults' }), [save])

  const markNotifications = useCallback((ids: string[], to: ReadState) => {
    if (!ids.length) return
    dispatch({ type: 'set-reads', ids, state: to })
    void save(() => api.markNotifications(ids, to), undefined, `reads ${ids.join()}`)
  }, [save])

  /* Coming back to a tab that has been away. Other people are working in
     the same portfolio, so it is read again; and if the day has changed,
     "today" is wrong everywhere and only a reload corrects it. An open
     dialog is left alone, because somebody is typing in it. */
  const readAt = useRef(Date.now())
  useEffect(() => { readAt.current = Date.now() }, [savedAt])
  useEffect(() => {
    if (!state.member) return
    const back = () => {
      if (document.visibilityState !== 'visible' || document.querySelector('[role="dialog"]')) return
      if (iso(new Date()) !== iso(TODAY)) { window.location.reload(); return }
      if (Date.now() - readAt.current < 120_000) return
      readAt.current = Date.now()
      void refresh()
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [state.member, refresh])

  const value = useMemo<Ctx>(
    () => ({
      state: { ...state, notifications },
      dispatch,
      save,
      setPermission,
      resetPermissions,
      markNotifications,
      theme,
      themeChoice,
      setThemeChoice,
      /* The toolbar button and ⌘K still just flip it. Flipping away from
         'system' lands on the opposite of whatever it is showing, which is
         what somebody pressing it is asking for. */
      toggleTheme: () => setThemeChoice(theme === 'dark' ? 'light' : 'dark'),
      toasts,
      toast,
      dismissToast,
      paletteOpen,
      setPaletteOpen,
      signIn,
      signOut,
      switchWorkspace,
      createOwner,
      signUp,
      refreshAccount,
      ssoError,
      clearSsoError,
      saving: inFlight > 0,
      savedAt,
    }),
    [state, notifications, save, setPermission, resetPermissions, markNotifications,
     theme, themeChoice, toasts, toast, dismissToast, paletteOpen, signIn, signOut,
     switchWorkspace, createOwner, signUp, refreshAccount, ssoError, clearSsoError,
     inFlight, savedAt],
  )

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>
}

export function useStore() {
  const ctx = useContext(StoreContext)
  if (!ctx) throw new Error('useStore must be used inside StoreProvider')
  return ctx
}

/* ------------------------- convenience hooks ------------------------ */
export function useLookups() {
  const { properties, clients, bookings, invoices, maintenance, team } = useStore().state
  return useMemo(
    () => {
      const by = <T extends { id: string }>(rows: T[]) => {
        const map = new Map(rows.map((row) => [row.id, row]))
        return (id: string) => map.get(id)
      }
      return {
        propertyById: by(properties), clientById: by(clients), bookingById: by(bookings),
        invoiceById: by(invoices), maintenanceById: by(maintenance), memberById: by(team),
      }
    },
    [properties, clients, bookings, invoices, maintenance, team],
  )
}

export const TODAY_ISO = iso(TODAY)
export { dayOffset }
