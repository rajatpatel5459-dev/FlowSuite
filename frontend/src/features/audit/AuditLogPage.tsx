import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { apiRequest } from '../../services/api/client'

interface AuditEvent {
  id: string
  action: string
  targetType: string | null
  targetId: string | null
  actorMembershipId: string | null
  actorUserId: string | null
  actorName: string
  actorEmail: string | null
  actorRole: string | null
  metadata: Record<string, unknown>
  createdAt: string
}

interface AuditPage {
  items: AuditEvent[]
  page: number
  pageSize: number
  total: number
}

interface AuditFilters {
  action: string
  targetType: string
  actor: string
  from: string
  to: string
}

const emptyFilters: AuditFilters = { action: '', targetType: '', actor: '', from: '', to: '' }
const pageSize = 20

function queryFor(filters: AuditFilters, page: number): string {
  const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
  for (const [key, value] of Object.entries(filters)) {
    if (value) query.set(key, value)
  }
  return query.toString()
}

function eventLabel(action: string): string {
  return action.toLowerCase().replaceAll('_', ' ')
}

function fetchAuditPage(accessToken: string, filters: AuditFilters, page: number): Promise<AuditPage> {
  return apiRequest<AuditPage>(`/v1/audit-logs?${queryFor(filters, page)}`, accessToken)
}

export default function AuditLogPage({ accessToken }: { accessToken: string }) {
  const [filters, setFilters] = useState(emptyFilters)
  const [appliedFilters, setAppliedFilters] = useState(emptyFilters)
  const [page, setPage] = useState(1)
  const [data, setData] = useState<AuditPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      setData(await fetchAuditPage(accessToken, appliedFilters, page))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load the audit log.')
    } finally {
      setLoading(false)
    }
  }, [accessToken, appliedFilters, page])

  useEffect(() => {
    let current = true
    fetchAuditPage(accessToken, appliedFilters, page)
      .then((result) => {
        if (!current) return
        setError('')
        setData(result)
      })
      .catch((reason: unknown) => {
        if (current) setError(reason instanceof Error ? reason.message : 'Unable to load the audit log.')
      })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [accessToken, appliedFilters, page])

  function updateFilter(key: keyof AuditFilters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }))
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setLoading(true)
    setPage(1)
    setAppliedFilters({ ...filters })
  }

  function goToPage(nextPage: number) {
    setError('')
    setLoading(true)
    setPage(nextPage)
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1

  return (
    <div className="page-stack audit-page">
      <header className="page-heading">
        <div><p className="eyebrow">Organization history</p><h1>Audit log</h1><p>Review sensitive changes made by members of this organization.</p></div>
        <button className="secondary-button" disabled={loading} onClick={() => { setError(''); setLoading(true); void load() }} type="button">Refresh</button>
      </header>

      <form className="panel audit-filters" onSubmit={applyFilters}>
        <label>Event
          <select value={filters.action} onChange={(event) => updateFilter('action', event.target.value)}>
            <option value="">All events</option>
            {[
              'CUSTOMER_ARCHIVED', 'CUSTOMER_CREATED', 'CUSTOMER_UPDATED',
              'INVITATION_ACCEPTED', 'INVITATION_CREATED', 'MEMBERSHIP_REMOVED', 'MEMBERSHIP_ROLE_CHANGED',
              'ORGANIZATION_UPDATED', 'PROJECT_ARCHIVED', 'PROJECT_ASSIGNMENTS_REPLACED', 'PROJECT_CREATED',
              'PROJECT_UPDATED', 'SUBSCRIPTION_PLAN_CHANGED', 'SUBSCRIPTION_STATUS_CHANGED',
              'TASK_CREATED', 'TASK_STATUS_UPDATED', 'TASK_UPDATED',
            ].map((action) => <option key={action} value={action}>{eventLabel(action)}</option>)}
          </select>
        </label>
        <label>Record type
          <select value={filters.targetType} onChange={(event) => updateFilter('targetType', event.target.value)}>
            <option value="">All record types</option>
            {['Customer', 'Invitation', 'Membership', 'Organization', 'Project', 'Subscription', 'Task'].map((type) => <option key={type}>{type}</option>)}
          </select>
        </label>
        <label>Actor
          <input maxLength={100} onChange={(event) => updateFilter('actor', event.target.value)} placeholder="Name or email" value={filters.actor} />
        </label>
        <label>From
          <input onChange={(event) => updateFilter('from', event.target.value)} type="date" value={filters.from} />
        </label>
        <label>To
          <input onChange={(event) => updateFilter('to', event.target.value)} type="date" value={filters.to} />
        </label>
        <button className="primary-button" type="submit">Apply filters</button>
      </form>

      {error && <p className="form-message error-message" role="alert">{error}</p>}
      {loading && <p role="status">Loading audit events…</p>}
      {!loading && data && (data.items.length ? (
        <section aria-label="Audit events" className="audit-event-list">
          {data.items.map((item) => (
            <article className="panel audit-event" key={item.id}>
              <div className="audit-event-heading">
                <div><h2>{eventLabel(item.action)}</h2><p>{item.actorName}{item.actorRole ? ` · ${item.actorRole.toLowerCase()}` : ''}{item.actorEmail ? ` · ${item.actorEmail}` : ''}</p></div>
                <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
              </div>
              <p className="audit-target">{item.targetType ?? 'Record'}{item.targetId ? ` · ${item.targetId}` : ''}</p>
              {Object.keys(item.metadata).length > 0 && <details>
                <summary>Event details</summary>
                <pre>{JSON.stringify(item.metadata, null, 2)}</pre>
              </details>}
            </article>
          ))}
        </section>
      ) : <div className="panel audit-empty"><h2>No audit events found</h2><p>Try changing or clearing the filters.</p></div>)}

      {data && data.total > 0 && <nav aria-label="Audit log pages" className="audit-pagination">
        <span>Showing {((page - 1) * pageSize) + 1}–{Math.min(page * pageSize, data.total)} of {data.total}</span>
        <div>
          <button className="secondary-button" disabled={loading || page <= 1} onClick={() => goToPage(page - 1)} type="button">Previous</button>
          <span>Page {page} of {totalPages}</span>
          <button className="secondary-button" disabled={loading || page >= totalPages} onClick={() => goToPage(page + 1)} type="button">Next</button>
        </div>
      </nav>}
    </div>
  )
}
