import { Suspense, lazy, useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Wordmark } from './Wordmark.js'
import { Button, Toaster } from '../ui'
import { useStore } from '../../lib/store.js'
import { diagnose, type Diagnosis } from '../../lib/api.js'
import { doorFrom, useHash } from '../../lib/hash.js'

/* The public pages load only for somebody who is signed out. */
const SignIn = lazy(() => import('../../pages/SignIn.js'))
const Admin = lazy(() => import('../../pages/Admin.js'))
const Join = lazy(() => import('../../pages/Join.js'))
const Landing = lazy(() => import('../../pages/Landing.js'))
const SignUp = lazy(() => import('../../pages/SignUp.js'))

/**
 * Shown when there should be an API and there is not.
 *
 * It says what failed and, for whoever runs the site, where to look.
 */
function Unreachable() {
  const [found, setFound] = useState<Diagnosis | null>(null)
  useEffect(() => { void diagnose().then(setFound) }, [])

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-surface px-5 py-10">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
        className="w-full max-w-[440px]"
      >
        <div className="mb-7 flex justify-center">
          <span className="rounded-2xl bg-surface-rail px-5 py-4 ring-1 ring-white/10">
            <Wordmark />
          </span>
        </div>
        <div className="card card-pad" role="alert">
          <span
            className="mb-4 flex h-10 w-10 items-center justify-center rounded-full bg-status-critical-soft text-status-critical-ink"
            aria-hidden
          >
            <AlertTriangle size={19} />
          </span>
          <h1 className="font-display text-[21px] font-semibold leading-tight text-ink">
            Your records could not be loaded
          </h1>
          <p className="mt-2.5 break-words text-[13px] leading-relaxed text-ink-secondary">
            {found?.detail ?? 'Checking what went wrong…'}
          </p>
          {found?.remedy && (
            <details className="mt-3 rounded-xl border border-line bg-surface-inset/60 px-3.5 py-3 text-[12.5px] leading-relaxed text-ink-secondary">
              <summary className="cursor-pointer font-medium text-ink">For whoever runs this site</summary>
              <p className="mt-2">{found.remedy}</p>
            </details>
          )}
          <p className="mt-4 text-[12.5px] leading-relaxed text-ink-muted">
            Your records have not been changed.
          </p>
          <Button
            variant="primary"
            block
            className="mt-6"
            icon={<RefreshCw size={14} />}
            onClick={() => window.location.reload()}
          >
            Try again
          </Button>
        </div>
      </motion.div>
    </div>
  )
}

/* Held until the portfolio has arrived, so nobody reads a figure that is
   about to be replaced. With no API behind it the probe fails immediately
   and this is a single frame; against a database it is a short, calm wait. */
export function BootGate({ children }: { children: React.ReactNode }) {
  const { state } = useStore()
  const hash = useHash()

  /* A fault is reported, never papered over with sample data. */
  if (state.hydrated && state.source === 'unreachable') return <Unreachable />

  /* An API with nobody signed in is the front door, not the dashboard.
     Which door depends on the address, read here rather than from the
     router because this is what decides whether a router exists at all. */
  if (state.hydrated && state.source === 'database' && !state.member) {
    const door = doorFrom(hash)
    /* Somebody arriving on an invitation has no account yet and would
       find both the landing page and the sign-in form a dead end. */
    const page = typeof door === 'object' ? <Join token={door.join} />
      : door === 'signin' ? <SignIn />
    /* Closed while the very first account is being made: on an empty
       database the setup form is the front door, and a second one
       offering a trial would be a confusing race with it. */
      : door === 'signup' && !state.setupNeeded ? <SignUp />
    /* Everybody else gets the landing page. Pressing "Sign In" there sets
       the hash, which useHash notices, and this runs again. */
      : <Landing />
    return <Suspense fallback={<Waiting />}>{page}</Suspense>
  }

  if (state.hydrated && !state.member?.role) return <NoWorkspace />
  if (state.hydrated) return <>{children}</>

  return <Waiting />
}

/**
 * Signed in, and in no workspace: somebody an owner has removed, or one
 * of Altier's own support people, whose job is the list of workspaces.
 */
function NoWorkspace() {
  const { state, signOut, switchWorkspace, toasts, dismissToast } = useStore()
  const support = !!state.member?.isSuperAdmin
  return (
    <div className="min-h-[100dvh] bg-surface">
      <header className="border-b border-line bg-surface-card">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-5 py-4">
          <span className="rounded-2xl bg-surface-rail px-4 py-3 ring-1 ring-white/10"><Wordmark /></span>
          <Button variant="secondary" onClick={() => { void signOut() }}>Sign out</Button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-5 py-10">
        {support ? <Suspense fallback={null}><Admin /></Suspense> : (
          <div className="card card-pad mx-auto max-w-md">
            <h1 className="font-display text-[21px] font-semibold text-ink">You are not in a workspace</h1>
            <p className="mt-2 text-[13.5px] leading-relaxed text-ink-secondary">
              {state.workspaces.length
                ? 'Choose one to open.'
                : `Ask the owner to invite ${state.member?.email ?? 'you'} again.`}
            </p>
            <div className="mt-4 grid gap-2">
              {state.workspaces.map((w) => (
                <Button key={w.organizationId} variant="secondary" onClick={() => { void switchWorkspace(w.organizationId) }}>
                  {w.organizationName}
                </Button>
              ))}
            </div>
          </div>
        )}
      </main>
      <Toaster toasts={toasts} onDismiss={dismissToast} />
    </div>
  )
}

function Waiting() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-surface px-6" role="status" aria-live="polite">
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
        className="flex flex-col items-center gap-5 text-center"
      >
        <span className="rounded-2xl bg-surface-rail px-5 py-4 ring-1 ring-white/10">
          <Wordmark />
        </span>
        <p className="text-[13px] text-ink-muted">Loading your portfolio…</p>
        <span className="h-[3px] w-40 overflow-hidden rounded-full bg-line" aria-hidden>
          <motion.span
            className="block h-full w-1/3 rounded-full bg-gold"
            animate={{ x: ['-100%', '300%'] }}
            transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
          />
        </span>
      </motion.div>
    </div>
  )
}
