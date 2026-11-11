import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Workspace from './Workspace'

const user = {
  id: 'user-id',
  name: 'Taylor Example',
  email: 'taylor@example.test',
  organization: { id: 'org-id', name: 'Example Studio', role: 'OWNER' },
}
const accessToken = 'test-access-token'

const dashboard = {
  metrics: {
    activeProjects: 2,
    tasks: { TODO: 2, IN_PROGRESS: 1, DONE: 3 },
    activeCustomers: 4,
  },
  projectSummary: [{ id: 'project-id', name: 'Launch', status: 'ACTIVE', taskCount: 6 }],
  recentActivity: [],
}

function jsonResponse(body: object) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function installWorkspaceApi() {
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/v1/dashboard')) return jsonResponse(dashboard)
    if (url.endsWith('/v1/projects') && init?.method === 'POST') {
      return jsonResponse({
        item: {
          id: 'created-project',
          name: 'New project from API',
          description: null,
          status: 'ACTIVE',
          archivedAt: null,
          updatedAt: new Date().toISOString(),
          assignments: [],
          _count: { tasks: 0 },
        },
      })
    }
    if (url.endsWith('/v1/organization/invitations') && init?.method === 'POST') {
      return jsonResponse({
        invitation: {
          id: 'created-invitation',
          email: 'new-member@example.test',
          role: 'MEMBER',
          status: 'PENDING',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      })
    }
    if (url.endsWith('/v1/organization/members/member-id') && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { role: string }
      return jsonResponse({
        item: {
          id: 'member-id',
          role: body.role,
          status: 'ACTIVE',
          user: { id: 'member-user-id', name: 'Jordan Member', email: 'jordan@example.test' },
        },
      })
    }
    if (url.includes('/v1/projects')) return jsonResponse({ items: [], page: 1, pageSize: 100, total: 0 })
    if (url.endsWith('/v1/organization/assignable-members')) return jsonResponse({ items: [] })
    if (url.includes('/v1/customers')) return jsonResponse({ items: [], page: 1, pageSize: 100, total: 0 })
    if (url.includes('/v1/organization/members')) return jsonResponse({
      items: [{
        id: 'member-id',
        role: 'MEMBER',
        status: 'ACTIVE',
        user: { id: 'member-user-id', name: 'Jordan Member', email: 'jordan@example.test' },
      }],
      page: 1,
      pageSize: 100,
      total: 1,
    })
    if (url.includes('/v1/organization/invitations')) return jsonResponse({ items: [], page: 1, pageSize: 100, total: 0 })
    if (url.endsWith('/v1/organization')) return jsonResponse({ item: { id: 'org-id', name: user.organization.name, createdAt: '', updatedAt: '' } })
    return jsonResponse({})
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  cleanup()
})

describe('authenticated workspace', () => {
  it('shows dashboard metrics and activity from the workspace API', async () => {
    installWorkspaceApi()
    window.history.replaceState({}, '', '/dashboard')
    render(<Workspace user={user} accessToken={accessToken} onSignOut={vi.fn()} />)

    expect(screen.getByRole('heading', { name: 'Welcome, Taylor Example.' })).toBeInTheDocument()
    expect(await screen.findByText('Active projects')).toBeInTheDocument()
    expect(screen.getByText('2', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText('No recent activity to show.')).toBeInTheDocument()
  })

  it('navigates between workspace screens and enables project creation for an Owner', async () => {
    const fetchMock = installWorkspaceApi()
    window.history.replaceState({}, '', '/dashboard')
    render(<Workspace user={user} accessToken={accessToken} onSignOut={vi.fn()} />)

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: 'Projects' }))

    expect(window.location.pathname).toBe('/projects')
    expect(screen.getByRole('heading', { name: 'Projects' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /New project/ })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: /New project/ }))
    expect(screen.getByRole('heading', { name: 'Create project' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'New project from API' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save project' }))
    expect(await screen.findByText('New project from API')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/projects',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'New project from API', description: null }) }),
    )
  })

  it('shows members and loads organization settings from their APIs', async () => {
    installWorkspaceApi()
    window.history.replaceState({}, '', '/dashboard')
    render(<Workspace user={user} accessToken={accessToken} onSignOut={vi.fn()} />)

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: 'Team & invitations' }))
    expect(screen.getByRole('heading', { name: 'Team & invitations' })).toBeInTheDocument()
    expect(await screen.findByText('Jordan Member')).toBeInTheDocument()
    expect(screen.getByText('jordan@example.test')).toBeInTheDocument()
    expect(screen.getByText('Active')).toBeInTheDocument()
    expect(await screen.findByText('No invitations yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Invite member/ })).toBeEnabled()

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: 'Settings' }))
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument()
    expect(await screen.findByDisplayValue(user.organization.name)).toBeInTheDocument()
  })

  it('confirms an Owner role change before sending it to the API', async () => {
    const fetchMock = installWorkspaceApi()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    window.history.replaceState({}, '', '/dashboard')
    render(<Workspace user={user} accessToken={accessToken} onSignOut={vi.fn()} />)

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: 'Team & invitations' }))
    const roleSelect = await screen.findByRole('combobox', { name: 'Role for Jordan Member' })
    fireEvent.change(roleSelect, { target: { value: 'ADMIN' } })

    expect(confirm).toHaveBeenCalledWith("Change Jordan Member's role from MEMBER to ADMIN?")
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/v1/organization/members/member-id',
      expect.objectContaining({ method: 'PATCH' }),
    )
    expect(roleSelect).toHaveValue('MEMBER')

    confirm.mockReturnValue(true)
    fireEvent.change(roleSelect, { target: { value: 'ADMIN' } })
    await waitFor(() => {
      expect(roleSelect).toHaveValue('ADMIN')
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/organization/members/member-id',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ role: 'ADMIN' }) }),
      )
    })
  })

  it.each([
    ['OWNER', ['ADMIN', 'MANAGER', 'MEMBER']],
    ['ADMIN', ['MANAGER', 'MEMBER']],
  ] as const)('%s sees only permitted invitation roles and submits the selection', async (role, roles) => {
    const fetchMock = installWorkspaceApi()
    window.history.replaceState({}, '', '/dashboard')
    render(
      <Workspace
        user={{ ...user, organization: { ...user.organization, role } }}
        accessToken={accessToken}
        onSignOut={vi.fn()}
      />,
    )

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: 'Team & invitations' }))
    fireEvent.click(await screen.findByRole('button', { name: /Invite member/ }))
    const roleSelect = screen.getByRole('combobox', { name: 'Invitation role' })
    expect(within(roleSelect).getAllByRole('option').map((option) => (option as HTMLOptionElement).value)).toEqual(roles)
    expect(roleSelect).toHaveValue('MEMBER')

    const selectedRole = role === 'OWNER' ? 'ADMIN' : 'MANAGER'
    fireEvent.change(roleSelect, { target: { value: selectedRole } })
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'new-member@example.test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Invitation sent')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/organization/invitations',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email: 'new-member@example.test', role: selectedRole }),
      }),
    )
  })
})
