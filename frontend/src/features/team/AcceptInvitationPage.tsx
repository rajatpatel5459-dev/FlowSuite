import { useEffect, useState, type FormEvent } from 'react'
import { apiRequest } from '../../services/api/client'

interface AcceptInvitationPageProps {
  token: string
  onNavigate: (path: string) => void
}

interface InvitationDetails {
  email: string
  organizationName: string
  role: 'OWNER' | 'ADMIN' | 'MANAGER' | 'MEMBER'
  expiresAt: string
}

function formatRole(role: InvitationDetails['role']): string {
  return role[0] + role.slice(1).toLowerCase()
}

export default function AcceptInvitationPage({ token, onNavigate }: AcceptInvitationPageProps) {
  const [invitation, setInvitation] = useState<InvitationDetails | null>(null)
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(Boolean(token))
  const [saving, setSaving] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    if (!token) return () => { active = false }
    apiRequest<{ invitation: InvitationDetails }>('/v1/invitations/resolve', undefined, {
      method: 'POST',
      body: { token },
    })
      .then(({ invitation: details }) => { if (active) setInvitation(details) })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to verify invitation.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [token])

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      await apiRequest('/v1/invitations/accept', undefined, {
        method: 'POST',
        body: { token, name, password },
      })
      setAccepted(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to accept invitation.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="invitation-acceptance">
      {loading ? <p className="subtle-note">Verifying invitation…</p> : accepted ? <>
        <p className="form-message success-message" role="status">Invitation accepted. Sign in with {invitation?.email} to continue.</p>
        <button className="primary-button" type="button" onClick={() => onNavigate('/login')}>Go to sign in</button>
      </> : invitation ? <>
        <p className="subtle-note">You were invited to join <strong>{invitation.organizationName}</strong> as a {formatRole(invitation.role)}.</p>
        <p className="subtle-note">Invitation for {invitation.email}; expires {new Date(invitation.expiresAt).toLocaleString()}.</p>
        {error && <p className="form-message error-message" role="alert">{error}</p>}
        <form className="auth-form" onSubmit={(event) => void accept(event)}>
          <label className="form-field">Your name<input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label className="form-field">Password<input required type="password" minLength={12} maxLength={72} value={password} onChange={(event) => setPassword(event.target.value)} /><small>For an existing account, enter its current password. If this account already belongs to an organization, acceptance is not allowed.</small></label>
          <button className="primary-button" type="submit" disabled={saving}>{saving ? 'Accepting…' : 'Accept invitation'}</button>
        </form>
      </> : <>
        <p className="form-message error-message" role="alert">{error || 'This invitation link is missing its token.'}</p>
        <button className="back-button" type="button" onClick={() => onNavigate('/login')}>Back to sign in</button>
      </>}
    </div>
  )
}
