import { useEffect, useState, type FormEvent } from 'react'
import { apiRequest } from '../../services/api/client'
import type { Customer, ListResponse } from '../../services/api/workspace'
import PaginationControls from '../../components/PaginationControls'

interface CustomersPageProps {
  accessToken: string
  role: string
}

interface CustomerForm {
  name: string
  email: string
  phone: string
}

const emptyForm: CustomerForm = { name: '', email: '', phone: '' }

export default function CustomersPage({ accessToken, role }: CustomersPageProps) {
  const [customers, setCustomers] = useState<Customer[]>([])
  const [search, setSearch] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [total, setTotal] = useState(0)
  const [editing, setEditing] = useState<Customer | null>(null)
  const [selected, setSelected] = useState<Customer | null>(null)
  const [form, setForm] = useState<CustomerForm>(emptyForm)
  const [showForm, setShowForm] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const canManage = ['OWNER', 'ADMIN', 'MANAGER'].includes(role)

  useEffect(() => {
    let active = true
    async function fetchCustomers() {
      setLoading(true)
      setError('')
      try {
        const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize), includeArchived: String(showArchived) })
        if (search.trim()) query.set('q', search.trim())
        const result = await apiRequest<ListResponse<Customer>>(`/v1/customers?${query}`, accessToken)
        if (active) {
          setCustomers(result.items)
          setTotal(result.total)
          const lastPage = Math.max(1, Math.ceil(result.total / pageSize))
          if (page > lastPage) setPage(lastPage)
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load customers.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void fetchCustomers()
    return () => { active = false }
  }, [accessToken, page, pageSize, search, showArchived])

  async function reload() {
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize), includeArchived: String(showArchived) })
    if (search.trim()) query.set('q', search.trim())
    try {
      const result = await apiRequest<ListResponse<Customer>>(`/v1/customers?${query}`, accessToken)
      setCustomers(result.items)
      setTotal(result.total)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load customers.')
    }
  }

  function startCreate() {
    setEditing(null)
    setForm(emptyForm)
    setShowForm(true)
    setError('')
  }

  function startEdit(customer: Customer) {
    setEditing(customer)
    setForm({ name: customer.name, email: customer.email ?? '', phone: customer.phone ?? '' })
    setShowForm(true)
    setError('')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      if (editing) {
        await apiRequest<{ item: Customer }>(`/v1/customers/${editing.id}`, accessToken, {
          method: 'PATCH',
          body: { name: form.name, email: form.email || null, phone: form.phone || null },
        })
      } else {
        await apiRequest<{ item: Customer }>('/v1/customers', accessToken, {
          method: 'POST',
          body: { name: form.name, email: form.email || null, phone: form.phone || null },
        })
      }
      setShowForm(false)
      setForm(emptyForm)
      if (page !== 1) setPage(1)
      else void reload()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save customer.')
    } finally {
      setSaving(false)
    }
  }

  async function archive(customer: Customer) {
    setError('')
    try {
      await apiRequest(`/v1/customers/${customer.id}/archive`, accessToken, { method: 'POST' })
      await reload()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to archive customer.')
    }
  }

  async function viewDetails(customer: Customer) {
    try {
      const result = await apiRequest<{ item: Customer }>(`/v1/customers/${customer.id}`, accessToken)
      setSelected(result.item)
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load customer details.')
    }
  }

  return (
    <div className="page-stack">
      <header className="page-heading">
        <div><p className="eyebrow">Relationships</p><h1>Customers</h1><p>Keep customer information organized alongside your team’s work.</p></div>
        {canManage && <button className="primary-button" type="button" onClick={startCreate}><span aria-hidden="true">＋</span> Add customer</button>}
      </header>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      {showForm && <section className="panel"><div className="panel-heading"><div><h2>{editing ? 'Edit customer' : 'Add customer'}</h2><p>Customer details stay within your organization.</p></div></div>
        <form className="resource-form" onSubmit={(event) => void save(event)}>
          <label className="form-field">Name<input required maxLength={200} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
          <label className="form-field">Email<input type="email" maxLength={254} value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></label>
          <label className="form-field">Phone<input maxLength={40} value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></label>
          <div className="resource-actions"><button className="primary-button" disabled={saving} type="submit">{saving ? 'Saving…' : 'Save customer'}</button><button className="secondary-button" type="button" onClick={() => setShowForm(false)}>Cancel</button></div>
        </form>
      </section>}
      <div className="filter-toolbar">
        <label className="search-field customer-search"><span aria-hidden="true">⌕</span><span className="visually-hidden">Search customers</span><input maxLength={200} placeholder="Search customers" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} /></label>
        <label className="filter-field"><input type="checkbox" checked={showArchived} onChange={(event) => { setShowArchived(event.target.checked); setPage(1) }} /> Include archived</label>
      </div>
      <section className="panel resource-list" aria-label="Customers">
        {loading ? <p className="subtle-note">Loading customers…</p> : customers.length === 0 ? <p className="subtle-note">No customers match this view.</p> : customers.map((customer) => (
          <article className="resource-row" key={customer.id}>
            <div className="resource-main"><strong>{customer.name}</strong><span>{customer.email || 'No email'}{customer.phone ? ` · ${customer.phone}` : ''}</span><small>{customer.archivedAt ? 'Archived' : 'Active'}</small></div>
            <div className="resource-actions"><button className="quiet-button" type="button" onClick={() => void viewDetails(customer)}>Details</button>{canManage && <button className="quiet-button" type="button" onClick={() => startEdit(customer)}>Edit</button>}{canManage && !customer.archivedAt && <button className="quiet-button" type="button" onClick={() => void archive(customer)}>Archive</button>}</div>
          </article>
        ))}
      </section>
      <PaginationControls label="Customers" page={page} pageSize={pageSize} total={total} loading={loading} onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1) }} />
      {selected && <section className="panel detail-panel"><div className="panel-heading"><div><h2>{selected.name}</h2><p>{selected.email || 'No email'} · {selected.phone || 'No phone'}</p></div><button className="quiet-button" type="button" onClick={() => setSelected(null)}>Close</button></div><p className="subtle-note">{selected.archivedAt ? 'Archived' : 'Active customer'}</p></section>}
    </div>
  )
}
