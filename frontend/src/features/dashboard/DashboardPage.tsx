import { useEffect, useState } from 'react'
import type { User } from '../../types/auth'
import { apiRequest } from '../../services/api/client'
import type { DashboardData } from '../../services/api/workspace'

interface DashboardPageProps {
  user: User
  accessToken: string
  onNavigate: (path: string) => void
}

export default function DashboardPage({ user, accessToken, onNavigate }: DashboardPageProps) {
  const [data, setData] = useState<DashboardData | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    apiRequest<DashboardData>('/v1/dashboard', accessToken)
      .then((result) => { if (active) setData(result) })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to load dashboard.') })
    return () => { active = false }
  }, [accessToken])

  const tasksTotal = data
    ? data.metrics.tasks.TODO + data.metrics.tasks.IN_PROGRESS + data.metrics.tasks.DONE
    : null
  const metrics = [
    { title: 'Active projects', value: data?.metrics.activeProjects },
    { title: 'Open tasks', value: data ? data.metrics.tasks.TODO + data.metrics.tasks.IN_PROGRESS : undefined },
    { title: 'Customers', value: data?.metrics.activeCustomers },
    { title: 'Tasks completed', value: data?.metrics.tasks.DONE },
  ]

  return (
    <div className="page-stack dashboard-page">
      <header className="page-heading dashboard-heading">
        <div><p className="eyebrow">Workspace overview</p><h1>Welcome, {user.name}.</h1><p>Here’s what’s happening across <strong>{user.organization.name}</strong>.</p></div>
        <span className="role-pill">{user.organization.role}</span>
      </header>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      <section className="metric-grid" aria-label="Workspace metrics">
        {metrics.map((metric) => <article className="metric-card" key={metric.title}>
          <div className="metric-card-top"><span className="metric-icon" aria-hidden="true">◈</span><span className="metric-state">{data ? 'Live data' : 'Loading'}</span></div>
          <p>{metric.title}</p><strong>{metric.value ?? '—'}</strong><span className="metric-footnote">Organization workspace</span>
        </article>)}
      </section>
      <div className="dashboard-panels">
        <section className="panel project-summary">
          <div className="panel-heading"><div><h2>Project summary</h2><p>Active projects and task counts.</p></div><button type="button" className="quiet-button" onClick={() => onNavigate('/projects')}>View projects <span aria-hidden="true">→</span></button></div>
          {data?.projectSummary.length
            ? <div className="activity-list">{data.projectSummary.map((project) => <article className="activity-row" key={project.id}><strong>{project.name}</strong><span>{project.taskCount} tasks</span></article>)}</div>
            : <div className="chart-placeholder"><span className="chart-empty-icon" aria-hidden="true">⌁</span><strong>{data ? 'No active projects yet' : 'Loading project summary…'}</strong><p>Projects you can access appear here.</p></div>}
        </section>
        <section className="panel activity-summary">
          <div className="panel-heading"><div><h2>Recent activity</h2><p>Recent recorded workspace changes.</p></div></div>
          {data?.recentActivity.length
            ? <div className="activity-list">{data.recentActivity.map((item) => <article className="activity-row" key={item.id}><strong>{item.action.replaceAll('_', ' ').toLowerCase()}</strong><span>{item.actorName} · {new Date(item.createdAt).toLocaleString()}</span></article>)}</div>
            : <div className="activity-empty"><span className="empty-icon" aria-hidden="true">◷</span><p>{data ? 'No recent activity to show.' : 'Loading activity…'}</p><span>Activity visibility follows your organization role.</span></div>}
        </section>
      </div>
      {data && <p className="subtle-note">Task total: {tasksTotal}. Billing and analytics remain in Phase 3.</p>}
      <section className="quick-links">
        <div><p className="eyebrow">Get around</p><h2>Your workspace</h2></div>
        <button type="button" className="quick-link" onClick={() => onNavigate('/projects')}><span className="quick-link-icon">▦</span><span><strong>Projects</strong><small>Explore project workspace</small></span><b>→</b></button>
        <button type="button" className="quick-link" onClick={() => onNavigate('/tasks')}><span className="quick-link-icon">✓</span><span><strong>Tasks</strong><small>Review team tasks</small></span><b>→</b></button>
        <button type="button" className="quick-link" onClick={() => onNavigate('/customers')}><span className="quick-link-icon">◎</span><span><strong>Customers</strong><small>Open customer records</small></span><b>→</b></button>
      </section>
    </div>
  )
}
