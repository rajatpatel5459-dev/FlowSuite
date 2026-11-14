import { useEffect, useState, type FormEvent } from 'react'
import { apiRequest } from '../../services/api/client'
import type { AssignableMember, ListResponse, Project } from '../../services/api/workspace'
import PaginationControls from '../../components/PaginationControls'

interface ProjectsPageProps {
  accessToken: string
  role: string
}

interface ProjectForm {
  name: string
  description: string
  assignedMembershipIds: string[]
}

const emptyForm: ProjectForm = { name: '', description: '', assignedMembershipIds: [] }

export default function ProjectsPage({ accessToken, role }: ProjectsPageProps) {
  const [projects, setProjects] = useState<Project[]>([])
  const [members, setMembers] = useState<AssignableMember[]>([])
  const [selectedProject, setSelectedProject] = useState<Project | null>(null)
  const [editing, setEditing] = useState<Project | null>(null)
  const [form, setForm] = useState<ProjectForm>(emptyForm)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [total, setTotal] = useState(0)
  const [showForm, setShowForm] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const canManage = ['OWNER', 'ADMIN', 'MANAGER'].includes(role)

  useEffect(() => {
    let active = true
    async function loadProjects() {
      setLoading(true)
      try {
        const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
        if (search.trim()) query.set('q', search.trim())
        if (status !== 'all') query.set('status', status)
        const projectResult = await apiRequest<ListResponse<Project>>(`/v1/projects?${query}`, accessToken)
        if (active) {
          setProjects(projectResult.items)
          setTotal(projectResult.total)
          setError('')
          const lastPage = Math.max(1, Math.ceil(projectResult.total / pageSize))
          if (page > lastPage) setPage(lastPage)
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load projects.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void loadProjects()
    return () => { active = false }
  }, [accessToken, page, pageSize, search, status])

  useEffect(() => {
    if (!canManage) return
    let active = true
    apiRequest<{ items: AssignableMember[] }>('/v1/organization/assignable-members', accessToken)
      .then((result) => { if (active) setMembers(result.items) })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to load members.') })
    return () => { active = false }
  }, [accessToken, canManage])

  function startCreate() {
    setEditing(null)
    setForm(emptyForm)
    setShowForm(true)
    setError('')
  }

  async function startEdit(project: Project) {
    setEditing(project)
    setForm({ name: project.name, description: project.description ?? '', assignedMembershipIds: [] })
    setShowForm(true)
    setError('')
    try {
      const result = await apiRequest<{ item: Project }>(`/v1/projects/${project.id}`, accessToken)
      setForm({
        name: result.item.name,
        description: result.item.description ?? '',
        assignedMembershipIds: result.item.assignments?.map((item) => item.membershipId) ?? [],
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load project details.')
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      if (editing) {
        await apiRequest<{ item: Project }>(`/v1/projects/${editing.id}`, accessToken, {
          method: 'PATCH',
          body: {
            name: form.name,
            description: form.description || null,
            assignedMembershipIds: form.assignedMembershipIds,
          },
        })
      } else {
        const result = await apiRequest<{ item: Project }>('/v1/projects', accessToken, {
          method: 'POST',
          body: { name: form.name, description: form.description || null },
        })
        const matchesSearch = `${result.item.name} ${result.item.description ?? ''}`.toLowerCase().includes(search.trim().toLowerCase())
        if (page === 1 && matchesSearch && (status === 'all' || status === result.item.status)) {
          setProjects((current) => [result.item, ...current.filter((item) => item.id !== result.item.id)].slice(0, pageSize))
          setTotal((current) => current + 1)
        }
      }
      setShowForm(false)
      setForm(emptyForm)
      if (page !== 1) setPage(1)
      else if (editing) void reloadProjects()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save project.')
    } finally {
      setSaving(false)
    }
  }

  async function reloadProjects() {
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
    if (search.trim()) query.set('q', search.trim())
    if (status !== 'all') query.set('status', status)
    try {
      const result = await apiRequest<ListResponse<Project>>(`/v1/projects?${query}`, accessToken)
      setProjects(result.items)
      setTotal(result.total)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load projects.')
    }
  }

  async function toggleArchive(project: Project) {
    setError('')
    try {
      if (project.status === 'ACTIVE') {
        await apiRequest(`/v1/projects/${project.id}/archive`, accessToken, { method: 'POST' })
      } else {
        await apiRequest(`/v1/projects/${project.id}`, accessToken, {
          method: 'PATCH',
          body: { status: 'ACTIVE' },
        })
      }
      await reloadProjects()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to update project.')
    }
  }

  async function viewDetails(project: Project) {
    setError('')
    try {
      const result = await apiRequest<{ item: Project }>(`/v1/projects/${project.id}`, accessToken)
      setSelectedProject(result.item)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load project details.')
    }
  }

  return (
    <div className="page-stack">
      <header className="page-heading">
        <div><p className="eyebrow">Workspace</p><h1>Projects</h1><p>Plan work, track progress, and keep your organization moving forward.</p></div>
        {canManage && <button className="primary-button" type="button" onClick={startCreate}><span aria-hidden="true">＋</span> New project</button>}
      </header>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      {showForm && (
        <section className="panel">
          <div className="panel-heading"><div><h2>{editing ? 'Edit project' : 'Create project'}</h2><p>Changes apply only to this organization.</p></div></div>
          <form className="resource-form" onSubmit={(event) => void save(event)}>
            <label className="form-field">Project name<input required maxLength={160} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
            <label className="form-field">Description<textarea maxLength={5000} rows={3} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
            {editing && <fieldset className="member-picker"><legend>Directly assigned members</legend>{members.map((member) => (
              <label key={member.id}><input type="checkbox" checked={form.assignedMembershipIds.includes(member.id)} onChange={(event) => setForm({
                ...form,
                assignedMembershipIds: event.target.checked
                  ? [...form.assignedMembershipIds, member.id]
                  : form.assignedMembershipIds.filter((id) => id !== member.id),
              })} />{member.user.name} <span>{member.role}</span></label>
            ))}</fieldset>}
            <div className="resource-actions"><button className="primary-button" disabled={saving} type="submit">{saving ? 'Saving…' : 'Save project'}</button><button className="secondary-button" type="button" onClick={() => setShowForm(false)}>Cancel</button></div>
          </form>
        </section>
      )}
      <div className="filter-toolbar">
        <label className="search-field"><span aria-hidden="true">⌕</span><span className="visually-hidden">Search projects</span><input maxLength={200} placeholder="Search projects" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} /></label>
        <label className="filter-field"><span className="visually-hidden">Filter projects by status</span><select aria-label="Filter projects by status" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1) }}><option value="all">All statuses</option><option value="ACTIVE">Active</option><option value="ARCHIVED">Archived</option></select></label>
      </div>
      <section className="panel resource-list" aria-label="Projects">
        {loading ? <p className="subtle-note">Loading projects…</p> : projects.length === 0 ? <p className="subtle-note">No projects match this view.</p> : projects.map((project) => (
          <article className="resource-row" key={project.id}>
            <div className="resource-main"><strong>{project.name}</strong><span>{project.description || 'No description'}</span><small>{project._count?.tasks ?? 0} tasks · {project.assignments?.length ?? 0} direct members</small></div>
            <span className={`status-pill${project.status === 'ARCHIVED' ? ' status-readonly' : ''}`}>{project.status.toLowerCase()}</span>
            <div className="resource-actions">
              <button className="quiet-button" type="button" onClick={() => void viewDetails(project)}>Details</button>
              {canManage && <button className="quiet-button" type="button" onClick={() => void startEdit(project)}>Edit</button>}
              {canManage && <button className="quiet-button" type="button" onClick={() => void toggleArchive(project)}>{project.status === 'ACTIVE' ? 'Archive' : 'Restore'}</button>}
            </div>
          </article>
        ))}
      </section>
      <PaginationControls label="Projects" page={page} pageSize={pageSize} total={total} loading={loading} onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1) }} />
      {selectedProject && <section className="panel detail-panel"><div className="panel-heading"><div><h2>{selectedProject.name}</h2><p>{selectedProject.description || 'No description provided.'}</p></div><button className="quiet-button" type="button" onClick={() => setSelectedProject(null)}>Close</button></div><p className="subtle-note">Status: {selectedProject.status.toLowerCase()} · Direct member assignments: {selectedProject.assignments?.length ?? 0} · Tasks: {selectedProject._count?.tasks ?? 0}</p></section>}
    </div>
  )
}
