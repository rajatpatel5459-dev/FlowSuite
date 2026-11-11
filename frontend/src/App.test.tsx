import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'

const user = {
  id: 'user-id',
  name: 'Taylor Example',
  email: 'taylor@example.test',
  organization: { id: 'org-id', name: 'Example Studio', role: 'OWNER' },
}

function jsonResponse(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const dashboardResponse = {
  metrics: { activeProjects: 0, tasks: { TODO: 0, IN_PROGRESS: 0, DONE: 0 }, activeCustomers: 0 },
  projectSummary: [],
  recentActivity: [],
}

describe('authentication screens', () => {
  beforeEach(() => {
    cleanup()
    window.history.replaceState({}, '', '/')
    document.cookie = 'flowsuite_csrf=; Max-Age=0; path=/'
    vi.restoreAllMocks()
  })

  it('renders the sign-in form and opens registration', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: 'Sign in to FlowSuite' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create an account' }))

    expect(screen.getByRole('heading', { name: 'Create your account' })).toBeInTheDocument()
    expect(screen.getByLabelText('Organization name')).toBeInTheDocument()
  })

  it('signs in and keeps the returned access token in the active app session', async () => {
    const fetchMock = vi.fn((input: string | URL | Request) => String(input).endsWith('/v1/dashboard')
      ? Promise.resolve(jsonResponse(dashboardResponse))
      : Promise.resolve(jsonResponse({ accessToken: 'short-lived-token', user })))
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    fireEvent.change(await screen.findByLabelText('Email address'), { target: { value: user.email } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'StrongPassphrase#2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(await screen.findByRole('heading', { name: `Welcome, ${user.name}.` })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/login',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ email: user.email, password: 'StrongPassphrase#2026' }),
      }),
    )
    expect(document.cookie).not.toContain('flowsuite_refresh')
  })

  it('creates an account and enters the returned session', async () => {
    const fetchMock = vi.fn((input: string | URL | Request) => String(input).endsWith('/v1/dashboard')
      ? Promise.resolve(jsonResponse(dashboardResponse))
      : Promise.resolve(jsonResponse({ accessToken: 'signup-token', user }, 201)))
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: 'Create an account' }))
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: user.name } })
    fireEvent.change(screen.getByLabelText('Organization name'), { target: { value: user.organization.name } })
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: user.email } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'StrongPassphrase#2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))

    expect(await screen.findByRole('heading', { name: `Welcome, ${user.name}.` })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/register',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('submits a password-reset request and displays the neutral confirmation', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      message: 'If an account exists for this address, password reset instructions will be sent.',
    }, 202))
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: 'Forgot password?' }))
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: user.email } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/password-reset/request',
      expect.objectContaining({ method: 'POST' }),
    ))
    expect(await screen.findByRole('status')).toHaveTextContent('If an account exists')
  })

  it('shows the reset form and refuses to submit without its one-time token', async () => {
    window.history.replaceState({}, '', '/reset-password')
    render(<App />)

    expect(await screen.findByRole('heading', { name: 'Set a new password' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('reset link is incomplete')
    expect(screen.getByRole('button', { name: 'Set new password' })).toBeDisabled()
  })

  it('resolves and accepts an invitation without putting its token in an API URL', async () => {
    window.history.replaceState({}, '', '/accept-invitation#token=private-invite-token')
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/v1/invitations/resolve')) {
        return Promise.resolve(jsonResponse({ invitation: {
          email: 'invitee@example.test',
          organizationName: 'Example Studio',
          role: 'MANAGER',
          expiresAt: '2027-01-01T00:00:00.000Z',
        } }))
      }
      if (url.endsWith('/v1/invitations/accept')) return Promise.resolve(jsonResponse({ message: 'accepted' }, 201))
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    expect(await screen.findByText(/invitee@example.test/)).toBeInTheDocument()
    expect(screen.getByText((_, element) => (
      element?.tagName === 'P'
      && element.textContent?.includes('You were invited to join Example Studio as a Manager.') === true
    ))).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Invitee' } })
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: 'VeryStrongPassphrase#2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Invitation accepted')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/invitations/resolve',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ token: 'private-invite-token' }) }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/invitations/accept',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({
        token: 'private-invite-token',
        name: 'Invitee',
        password: 'VeryStrongPassphrase#2026',
      }) }),
    )
  })
})
