import { useEffect, useState } from 'react'
import type { User } from '../types/auth'
import CustomersPage from '../features/customers/CustomersPage'
import BillingPage from '../features/billing/BillingPage'
import DashboardPage from '../features/dashboard/DashboardPage'
import ProjectsPage from '../features/projects/ProjectsPage'
import SettingsPage from '../features/settings/SettingsPage'
import TasksPage from '../features/tasks/TasksPage'
import TeamPage from '../features/team/TeamPage'
import AuditLogPage from '../features/audit/AuditLogPage'

interface WorkspaceProps {
  user: User
  accessToken: string
  onSignOut: () => Promise<void>
}

const navigation = [
  { path: '/dashboard', label: 'Dashboard', icon: '⌂' },
  { path: '/projects', label: 'Projects', icon: '▦' },
  { path: '/tasks', label: 'Tasks', icon: '✓' },
  { path: '/customers', label: 'Customers', icon: '◎' },
  { path: '/team', label: 'Team & invitations', icon: '♧' },
  { path: '/billing', label: 'Billing & usage', icon: '$' },
  { path: '/audit-logs', label: 'Audit log', icon: '≡', roles: ['OWNER', 'ADMIN'] },
  { path: '/settings', label: 'Settings', icon: '⚙' },
]

function currentPage(path: string): string {
  return navigation.some((item) => item.path === path) ? path : '/dashboard'
}

export default function Workspace({ user, accessToken, onSignOut }: WorkspaceProps) {
  const [organizationName, setOrganizationName] = useState(user.organization.name)
  const workspaceUser = { ...user, organization: { ...user.organization, name: organizationName } }
  const [path, setPath] = useState(() => currentPage(window.location.pathname))
  const [menuOpen, setMenuOpen] = useState(false)
  const [signOutError, setSignOutError] = useState('')

  useEffect(() => {
    const handlePopState = () => setPath(currentPage(window.location.pathname))
    window.addEventListener('popstate', handlePopState)
    if (window.location.pathname === '/') {
      window.history.replaceState({}, '', '/dashboard')
    }
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  function navigate(nextPath: string) {
    window.history.pushState({}, '', nextPath)
    setPath(nextPath)
    setMenuOpen(false)
  }

  async function signOut() {
    setSignOutError('')
    try {
      await onSignOut()
    } catch (reason) {
      setSignOutError(reason instanceof Error ? reason.message : 'Unable to sign out. Please try again.')
    }
  }

  const page = path === '/projects'
    ? <ProjectsPage accessToken={accessToken} role={workspaceUser.organization.role} />
    : path === '/tasks'
      ? <TasksPage accessToken={accessToken} role={workspaceUser.organization.role} />
      : path === '/customers'
        ? <CustomersPage accessToken={accessToken} role={workspaceUser.organization.role} />
        : path === '/team'
          ? <TeamPage user={workspaceUser} accessToken={accessToken} />
          : path === '/billing'
            ? <BillingPage accessToken={accessToken} role={workspaceUser.organization.role} />
          : path === '/audit-logs'
            ? <AuditLogPage accessToken={accessToken} />
          : path === '/settings'
            ? <SettingsPage
              user={workspaceUser}
              accessToken={accessToken}
              onOrganizationNameChange={setOrganizationName}
            />
            : <DashboardPage user={workspaceUser} accessToken={accessToken} onNavigate={navigate} />

  return (
    <div className="workspace-layout">
      <aside className={`workspace-sidebar${menuOpen ? ' sidebar-open' : ''}`}>
        <a className="workspace-brand" href="/dashboard" onClick={(event) => { event.preventDefault(); navigate('/dashboard') }}>
          <span className="brand-mark" aria-hidden="true">F</span><span>FlowSuite</span>
        </a>
        <p className="sidebar-label">Workspace</p>
        <nav className="workspace-nav" aria-label="Main navigation">
          {navigation.filter((item) => !('roles' in item) || item.roles?.includes(workspaceUser.organization.role)).map((item) => (
            <button
              aria-current={path === item.path ? 'page' : undefined}
              className={`nav-item${path === item.path ? ' nav-item-active' : ''}`}
              key={item.path}
              onClick={() => navigate(item.path)}
              type="button"
            >
              <span className="nav-icon" aria-hidden="true">{item.icon}</span>{item.label}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="workspace-context">
            <span className="context-mark">{workspaceUser.organization.name.trim().charAt(0).toUpperCase()}</span>
            <div><strong>{workspaceUser.organization.name}</strong><span>{workspaceUser.organization.role.toLowerCase()} workspace</span></div>
          </div>
          <p>Plans and usage for {workspaceUser.organization.name}</p>
        </div>
      </aside>
      <div className="workspace-main">
        <header className="workspace-topbar">
          <button
            aria-expanded={menuOpen}
            aria-label={menuOpen ? 'Close navigation' : 'Open navigation'}
            className="mobile-menu-button"
            onClick={() => setMenuOpen((open) => !open)}
            type="button"
          >
            {menuOpen ? '×' : '☰'}
          </button>
          <div className="topbar-breadcrumb"><span>Workspace</span><span aria-hidden="true">/</span><strong>{navigation.find((item) => item.path === path)?.label ?? 'Dashboard'}</strong></div>
          <div className="topbar-account">
            <div className="topbar-avatar">{workspaceUser.name.trim().charAt(0).toUpperCase()}</div>
            <div className="topbar-user"><strong>{workspaceUser.name}</strong><span>{workspaceUser.email}</span></div>
            <button className="signout-button" onClick={() => void signOut()} type="button">Sign out</button>
          </div>
        </header>
        {signOutError && <p className="workspace-error" role="alert">{signOutError}</p>}
        <main className="workspace-content">{page}</main>
      </div>
      {menuOpen && <button className="mobile-nav-backdrop" aria-label="Close navigation" onClick={() => setMenuOpen(false)} type="button" />}
    </div>
  )
}
