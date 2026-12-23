import { lazy, Suspense } from 'react'
import { MotionConfig } from 'framer-motion'
import { HashRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { ShieldAlert } from 'lucide-react'
import { StoreProvider, useStore } from './lib/store.js'
import { AppShell } from './components/layout/AppShell.js'
import { BootGate } from './components/layout/BootGate.js'
import { can, roleLabel, type Permission } from './lib/rbac.js'
import { Button, EmptyState } from './components/ui'
const Dashboard = lazy(() => import('./pages/Dashboard.js'))
const Properties = lazy(() => import('./pages/Properties.js'))
const PropertyDetail = lazy(() => import('./pages/PropertyDetail.js'))
const Availability = lazy(() => import('./pages/Availability.js'))
const Clients = lazy(() => import('./pages/Clients.js'))
const ClientDetail = lazy(() => import('./pages/ClientDetail.js'))
const Bookings = lazy(() => import('./pages/Bookings.js'))
const Payments = lazy(() => import('./pages/Payments.js'))
const Maintenance = lazy(() => import('./pages/Maintenance.js'))
const Notifications = lazy(() => import('./pages/Notifications.js'))
const Reports = lazy(() => import('./pages/Reports.js'))
const Settings = lazy(() => import('./pages/Settings.js'))
const Team = lazy(() => import('./pages/Team.js'))
const Tenants = lazy(() => import('./pages/Tenants.js'))
const Admin = lazy(() => import('./pages/Admin.js'))
const Portal = lazy(() => import('./pages/Portal.js'))

/** What a page needs before it can be opened. */
function Guard({ permission, children }: { permission: Permission; children: React.ReactNode }) {
  const { state } = useStore()
  const navigate = useNavigate()
  if (can(state.role, permission)) return <>{children}</>
  return (
    <div className="card mx-auto max-w-xl">
      <EmptyState
        icon={<ShieldAlert size={22} />}
        title="Not available for this role"
        body={`A ${roleLabel(state.role).toLowerCase()} cannot open this page here. An owner can change that under Settings.`}
        action={<Button variant="secondary" onClick={() => navigate(-1)}>Go back</Button>}
      />
    </div>
  )
}

/**
 * The app, or the portal.
 *
 * A tenant login is not a member of staff with fewer buttons: they open
 * this a few times a year to see what they owe and when their stay ends,
 * and everything the operator app is built around — the portfolio, the
 * calendar, the maintenance board — is somebody else's business. So they
 * get their own page rather than a narrowed version of this one, which
 * is also why there is no router around it: there is nowhere to go.
 */
function Surface() {
  const { state } = useStore()
  if (state.member?.role === 'tenant') return <Suspense fallback={null}><Portal /></Suspense>
  return (
    /* Hash routing, which survives a refresh and supports deep links
       without the host having to rewrite unknown paths. */
    <HashRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Guard permission="view:dashboard"><Dashboard /></Guard>} />
          <Route path="availability" element={<Guard permission="view:calendar"><Availability /></Guard>} />
          <Route path="properties" element={<Guard permission="view:properties"><Properties /></Guard>} />
          <Route path="properties/:id" element={<Guard permission="view:properties"><PropertyDetail /></Guard>} />
          <Route path="bookings" element={<Guard permission="view:bookings"><Bookings /></Guard>} />
          <Route path="clients" element={<Guard permission="view:clients"><Clients /></Guard>} />
          <Route path="clients/:id" element={<Guard permission="view:clients"><ClientDetail /></Guard>} />
          <Route path="payments" element={<Guard permission="view:payments"><Payments /></Guard>} />
          <Route path="maintenance" element={<Guard permission="view:maintenance"><Maintenance /></Guard>} />
          <Route path="notifications" element={<Notifications />} />
          <Route path="reports" element={<Guard permission="view:reports"><Reports /></Guard>} />
          <Route path="team" element={<Guard permission="manage:team"><Team /></Guard>} />
          <Route path="tenants" element={<Guard permission="view:clients"><Tenants /></Guard>} />
          <Route path="admin" element={<Admin />} />
          <Route path="settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  )
}

export default function App() {
  return (
    <StoreProvider>
      <MotionConfig reducedMotion="user">
        <BootGate>
          <Surface />
        </BootGate>
      </MotionConfig>
    </StoreProvider>
  )
}
