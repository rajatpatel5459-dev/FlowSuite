import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { User } from '../../types/auth'
import { apiRequest } from '../../services/api/client'
import type { Invitation, ListResponse, Membership } from '../../services/api/workspace'
import PaginationControls from '../../components/PaginationControls'

interface TeamPageProps {
  user: User
  accessToken: string
}

type InvitationRole = 'ADMIN' | 'MANAGER' | 'MEMBER'

export default function TeamPage({ user, accessToken }: TeamPageProps) {
  const canView = user.organization.role === 'OWNER' || user.organization.role === 'ADMIN'
  const canManageRoles = user.organization.role === 'OWNER'
  const assignableInvitationRoles: InvitationRole[] = user.organization.role === 'OWNER'
    ? ['ADMIN', 'MANAGER', 'MEMBER']
    : ['MANAGER', 'MEMBER']
  const [members, setMembers] = useState<Membership[]>([])
  const [invitations, setInvitations] = useState<Invitation[]>([])
  const [pendingCount, setPendingCount] = useState(0)
  const [memberPage, setMemberPage] = useState(1)
  const [memberPageSize, setMemberPageSize] = useState(20)
  const [memberTotal, setMemberTotal] = useState(0)
  const [invitationPage, setInvitationPage] = useState(1)
  const [invitationPageSize, setInvitationPageSize] = useState(20)
  const [invitationTotal, setInvitationTotal] = useState(0)
  const [email, setEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<InvitationRole>('MEMBER')
  const [showInvite, setShowInvite] = useState(false)
  const [loading, setLoading] = useState(canView)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    const [memberResult, invitationResult] = await Promise.all([
      apiRequest<ListResponse<Membership>>(`/v1/organization/members?page=${memberPage}&pageSize=${memberPageSize}`, accessToken),
      apiRequest<ListResponse<Invitation> & { pendingCount: number }>(`/v1/organization/invitations?page=${invitationPage}&pageSize=${invitationPageSize}`, accessToken),
    ])
    setMembers(memberResult.items)
    setInvitations(invitationResult.items)
    setMemberTotal(memberResult.total)
    setInvitationTotal(invitationResult.total)
    setPendingCount(invitationResult.pendingCount)
    setMemberPage((current) => Math.min(current, Math.max(1, Math.ceil(memberResult.total / memberPageSize))))
    setInvitationPage((current) => Math.min(current, Math.max(1, Math.ceil(invitationResult.total / invitationPageSize))))
  }, [accessToken, invitationPage, invitationPageSize, memberPage, memberPageSize])

  useEffect(() => {
    if (!canView) return
    let active = true
    async function fetchTeam() {
      try {
        setLoading(true)
        await load()
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load team.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void fetchTeam()
    return () => { active = false }
  }, [accessToken, canView, load])

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await apiRequest('/v1/organization/invitations', accessToken, {
        method: 'POST',
        body: { email, role: inviteRole },
      })
      setEmail('')
      setInviteRole('MEMBER')
      setShowInvite(false)
      setNotice('Invitation sent to the local Mailpit service.')
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to send invitation.')
    } finally {
      setSaving(false)
    }
  }

  async function changeRole(member: Membership, role: string) {
    if (role === member.role) return
    const memberName = member.user?.name ?? 'this member'
    if (!window.confirm(`Change ${memberName}'s role from ${member.role} to ${role}?`)) return

    setError('')
    try {
      const result = await apiRequest<{ item: Membership }>(`/v1/organization/members/${member.id}`, accessToken, {
        method: 'PATCH',
        body: { role },
      })
      setMembers((current) => current.map((item) => item.id === member.id ? result.item : item))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to change member role.')
    }
  }

  async function removeMember(member: Membership) {
    if (!window.confirm(`Remove ${member.user?.name ?? 'this member'} from the organization?`)) return
    setError('')
    try {
      await apiRequest(`/v1/organization/members/${member.id}`, accessToken, { method: 'DELETE' })
      await load()
      setNotice('Member removed. Their task assignments were cleared.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to remove member.')
    }
  }

  return (
    <div className="page-stack">
      <header className="page-heading">
        <div><p className="eyebrow">Organization</p><h1>Team & invitations</h1><p>Manage organization membership and invitations.</p></div>
        {canView && <button className="primary-button" type="button" onClick={() => setShowInvite((shown) => !shown)}><span aria-hidden="true">＋</span> Invite member</button>}
      </header>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      {notice && <p className="form-message success-message" role="status">{notice}</p>}
      {!canView ? <section className="panel"><h2>Member directory unavailable</h2><p className="subtle-note">Only Owners and Admins can view the organization member directory. Managers can assign work using the names shown in assignment controls.</p></section> : <>
        {showInvite && <section className="panel"><div className="panel-heading"><div><h2>Invite a member</h2><p>Invitations expire after seven days and reserve a seat.</p></div></div>
          <form className="resource-form invite-form" onSubmit={(event) => void invite(event)}>
            <label className="form-field">Email address<input required type="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
            <label className="form-field">Role<select aria-label="Invitation role" required value={inviteRole} onChange={(event) => setInviteRole(event.target.value as InvitationRole)}>
              {assignableInvitationRoles.map((role) => <option key={role} value={role}>{role[0]}{role.slice(1).toLowerCase()}</option>)}
            </select></label>
            <div className="resource-actions"><button className="primary-button" type="submit" disabled={saving}>{saving ? 'Sending…' : 'Send invitation'}</button><button className="secondary-button" type="button" onClick={() => setShowInvite(false)}>Cancel</button></div>
          </form>
        </section>}
        <section className="panel resource-list">
          <div className="panel-heading"><div><h2>Members</h2><p>Organization memberships.</p></div><span className="count-pill">{memberTotal} members</span></div>
          {loading ? <p className="subtle-note">Loading members…</p> : members.length === 0 ? <p className="subtle-note">No members found.</p> : members.map((member) => <article className="resource-row member-row" key={member.id}>
            <div className="resource-main member-details">
              <strong>{member.user?.name ?? 'Unknown member'}</strong>
              <span>{member.user?.email ?? 'Email unavailable'}</span>
              <small>{member.status === 'INACTIVE' ? 'Inactive' : 'Active'}</small>
            </div>
            {canManageRoles ? <select className="member-role-select" aria-label={`Role for ${member.user?.name ?? 'member'}`} value={member.role} onChange={(event) => void changeRole(member, event.target.value)}><option value="OWNER">Owner</option><option value="ADMIN">Admin</option><option value="MANAGER">Manager</option><option value="MEMBER">Member</option></select> : <span className="role-pill">{member.role}</span>}
            {canManageRoles && <button className="quiet-button danger-link" type="button" onClick={() => void removeMember(member)}>Remove</button>}
          </article>)}
          <PaginationControls label="Members" page={memberPage} pageSize={memberPageSize} total={memberTotal} loading={loading} onPageChange={setMemberPage} onPageSizeChange={(size) => { setMemberPageSize(size); setMemberPage(1) }} />
        </section>
        <section className="panel resource-list">
          <div className="panel-heading"><div><h2>Invitations</h2><p>Invitation links are delivered through local Mailpit.</p></div><span className="count-pill">{pendingCount} pending</span></div>
          {loading ? <p className="subtle-note">Loading invitations…</p> : invitations.length === 0 ? <p className="subtle-note">No invitations yet.</p> : invitations.map((invitation) => <article className="resource-row" key={invitation.id}>
            <div className="resource-main"><strong>{invitation.email}</strong><span>{invitation.role} · {invitation.status.toLowerCase()}</span><small>Expires {new Date(invitation.expiresAt).toLocaleString()}</small></div>
            <span className={`status-pill${invitation.status === 'ACCEPTED' ? '' : ' status-readonly'}`}>{invitation.status.toLowerCase()}</span>
          </article>)}
          <PaginationControls label="Invitations" page={invitationPage} pageSize={invitationPageSize} total={invitationTotal} loading={loading} onPageChange={setInvitationPage} onPageSizeChange={(size) => { setInvitationPageSize(size); setInvitationPage(1) }} />
        </section>
      </>}
    </div>
  )
}
