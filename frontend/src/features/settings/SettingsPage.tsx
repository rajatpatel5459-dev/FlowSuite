import { useEffect, useState, type FormEvent } from 'react'
import type { User } from '../../types/auth'
import { apiRequest } from '../../services/api/client'
import type { Organization } from '../../services/api/workspace'

interface SettingsPageProps {
  user: User
  accessToken: string
  onOrganizationNameChange: (name: string) => void
}

export default function SettingsPage({ user, accessToken, onOrganizationNameChange }: SettingsPageProps) {
  const [organization, setOrganization] = useState<Organization | null>(null)
  const [name, setName] = useState(user.organization.name)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const canEdit = user.organization.role === 'OWNER'

  useEffect(() => {
    let active = true
    apiRequest<{ item: Organization }>('/v1/organization', accessToken)
      .then(({ item }) => {
        if (active) {
          setOrganization(item)
          setName(item.name)
        }
      })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to load organization settings.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [accessToken])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const result = await apiRequest<{ item: Organization }>('/v1/organization', accessToken, {
        method: 'PATCH',
        body: { name },
      })
      setOrganization(result.item)
      setName(result.item.name)
      onOrganizationNameChange(result.item.name)
      setNotice('Organization name updated.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to update organization settings.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="page-stack">
      <header className="page-heading"><div><p className="eyebrow">Preferences</p><h1>Settings</h1><p>Organization profile and signed-in account details.</p></div></header>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      {notice && <p className="form-message success-message" role="status">{notice}</p>}
      <section className="panel settings-panel">
        <div className="panel-heading"><div><h2>Organization profile</h2><p>{loading ? 'Loading organization details…' : 'Update the organization name.'}</p></div><span className={`status-pill${canEdit ? '' : ' status-readonly'}`}>{canEdit ? 'Owner access' : 'Read only'}</span></div>
        {canEdit && organization
          ? <form className="resource-form" onSubmit={(event) => void save(event)}><label className="form-field">Organization name<input required maxLength={160} value={name} onChange={(event) => setName(event.target.value)} /></label><button className="primary-button" disabled={saving || name.trim() === organization.name} type="submit">{saving ? 'Saving…' : 'Save changes'}</button></form>
          : <dl className="settings-grid"><div><dt>Organization name</dt><dd>{organization?.name ?? user.organization.name}</dd></div><div><dt>Your role</dt><dd>{user.organization.role}</dd></div></dl>}
        <dl className="settings-grid"><div><dt>Account name</dt><dd>{user.name}</dd></div><div><dt>Email address</dt><dd>{user.email}</dd></div></dl>
        <p className="subtle-note">Only the organization name is currently editable. Organization deletion and other settings are not implemented.</p>
      </section>
    </div>
  )
}
