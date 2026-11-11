import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { apiRequest } from '../../services/api/client'
import type { AssignableMember, ListResponse, Project, Task } from '../../services/api/workspace'

interface TasksPageProps {
  accessToken: string
  role: string
}

interface TaskForm {
  projectId: string
  title: string
  description: string
  status: Task['status']
  dueAt: string
  assigneeMembershipId: string
}

const emptyForm: TaskForm = {
  projectId: '',
  title: '',
  description: '',
  status: 'TODO',
  dueAt: '',
  assigneeMembershipId: '',
}

export default function TasksPage({ accessToken, role }: TasksPageProps) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [members, setMembers] = useState<AssignableMember[]>([])
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<Task | null>(null)
  const [form, setForm] = useState<TaskForm>(emptyForm)
  const [showForm, setShowForm] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const canCreate = role === 'OWNER' || role === 'MANAGER'
  const canAssign = canCreate
  const canEdit = role === 'OWNER' || role === 'ADMIN' || role === 'MANAGER'

  async function loadTasks() {
    const result = await apiRequest<ListResponse<Task>>('/v1/tasks?pageSize=100', accessToken)
    setTasks(result.items)
  }

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const [taskResult, projectResult, memberResult] = await Promise.all([
          apiRequest<ListResponse<Task>>('/v1/tasks?pageSize=100', accessToken),
          apiRequest<ListResponse<Project>>('/v1/projects?pageSize=100', accessToken),
          canAssign
            ? apiRequest<{ items: AssignableMember[] }>('/v1/organization/assignable-members', accessToken)
            : Promise.resolve({ items: [] }),
        ])
        if (active) {
          setTasks(taskResult.items)
          setProjects(projectResult.items.filter((project) => project.status === 'ACTIVE'))
          setMembers(memberResult.items)
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load tasks.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [accessToken, canAssign])

  const filtered = useMemo(() => tasks.filter((task) => {
    const matchesText = `${task.title} ${task.project?.name ?? ''} ${task.assignee?.user?.name ?? ''}`.toLowerCase().includes(search.toLowerCase())
    return matchesText && (filter === 'all' || task.status === filter)
  }), [tasks, search, filter])

  function startCreate() {
    setEditing(null)
    setForm({ ...emptyForm, projectId: projects[0]?.id ?? '' })
    setShowForm(true)
    setError('')
  }

  function startEdit(task: Task) {
    setEditing(task)
    setForm({
      projectId: task.projectId,
      title: task.title,
      description: task.description ?? '',
      status: task.status,
      dueAt: task.dueAt ? task.dueAt.slice(0, 16) : '',
      assigneeMembershipId: task.assigneeMembershipId ?? '',
    })
    setShowForm(true)
    setError('')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      if (editing) {
        const body = role === 'MEMBER'
          ? { status: form.status }
          : {
            title: form.title,
            description: form.description || null,
            dueAt: form.dueAt ? new Date(form.dueAt).toISOString() : null,
            status: form.status,
            ...(canAssign ? { assigneeMembershipId: form.assigneeMembershipId || null } : {}),
          }
        const result = await apiRequest<{ item: Task }>(`/v1/tasks/${editing.id}`, accessToken, { method: 'PATCH', body })
        setTasks((current) => current.map((task) => task.id === result.item.id ? result.item : task))
      } else {
        const result = await apiRequest<{ item: Task }>(`/v1/projects/${form.projectId}/tasks`, accessToken, {
          method: 'POST',
          body: {
            title: form.title,
            description: form.description || null,
            dueAt: form.dueAt ? new Date(form.dueAt).toISOString() : null,
            ...(form.assigneeMembershipId ? { assigneeMembershipId: form.assigneeMembershipId } : {}),
          },
        })
        setTasks((current) => [result.item, ...current])
      }
      setShowForm(false)
      setForm(emptyForm)
      await loadTasks()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save task.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="page-stack">
      <header className="page-heading">
        <div><p className="eyebrow">Workspace</p><h1>Tasks</h1><p>Manage task status, assignment, and due dates across your projects. Priority is not part of the current data model.</p></div>
        {canCreate && <button className="primary-button" type="button" onClick={startCreate} disabled={!projects.length}><span aria-hidden="true">＋</span> New task</button>}
      </header>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      {showForm && <section className="panel"><div className="panel-heading"><div><h2>{editing ? 'Update task' : 'Create task'}</h2><p>{role === 'MEMBER' ? 'Members may update status on tasks assigned to them.' : 'Task operations are limited to your organization.'}</p></div></div>
        <form className="resource-form" onSubmit={(event) => void save(event)}>
          {!editing && <label className="form-field">Project<select required value={form.projectId} onChange={(event) => setForm({ ...form, projectId: event.target.value })}><option value="">Choose a project</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>}
          {role !== 'MEMBER' && <label className="form-field">Title<input required maxLength={240} value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} /></label>}
          {role !== 'MEMBER' && <label className="form-field">Description<textarea rows={3} maxLength={5000} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>}
          {editing && <label className="form-field">Status<select value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value as Task['status'] })}><option value="TODO">To do</option><option value="IN_PROGRESS">In progress</option><option value="DONE">Done</option></select></label>}
          {role !== 'MEMBER' && <label className="form-field">Due date<input type="datetime-local" value={form.dueAt} onChange={(event) => setForm({ ...form, dueAt: event.target.value })} /></label>}
          {canAssign && <label className="form-field">Assignee<select value={form.assigneeMembershipId} onChange={(event) => setForm({ ...form, assigneeMembershipId: event.target.value })}><option value="">Unassigned</option>{members.map((member) => <option key={member.id} value={member.id}>{member.user.name} ({member.role.toLowerCase()})</option>)}</select></label>}
          <div className="resource-actions"><button className="primary-button" disabled={saving} type="submit">{saving ? 'Saving…' : 'Save task'}</button><button className="secondary-button" type="button" onClick={() => setShowForm(false)}>Cancel</button></div>
        </form>
      </section>}
      <div className="filter-toolbar">
        <label className="search-field"><span aria-hidden="true">⌕</span><span className="visually-hidden">Search tasks</span><input placeholder="Search tasks" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <label className="filter-field"><span className="visually-hidden">Filter tasks by status</span><select value={filter} onChange={(event) => setFilter(event.target.value)}><option value="all">All statuses</option><option value="TODO">To do</option><option value="IN_PROGRESS">In progress</option><option value="DONE">Done</option></select></label>
      </div>
      <section className="panel resource-list" aria-label="Tasks">
        {loading ? <p className="subtle-note">Loading tasks…</p> : filtered.length === 0 ? <p className="subtle-note">No tasks match this view.</p> : filtered.map((task) => (
          <article className="resource-row" key={task.id}>
            <div className="resource-main"><strong>{task.title}</strong><span>{task.project?.name ?? 'Project'} · {task.assignee?.user?.name ?? 'Unassigned'}</span><small>{task.dueAt ? `Due ${new Date(task.dueAt).toLocaleDateString()}` : 'No due date'}</small></div>
            <span className="status-pill">{task.status.replace('_', ' ').toLowerCase()}</span>
            {(canEdit || (role === 'MEMBER' && task.assigneeMembershipId)) && <button className="quiet-button" type="button" onClick={() => startEdit(task)}>{role === 'MEMBER' ? 'Update status' : 'Edit'}</button>}
          </article>
        ))}
      </section>
    </div>
  )
}
