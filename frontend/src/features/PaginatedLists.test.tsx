import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectsPage from './projects/ProjectsPage'
import TasksPage from './tasks/TasksPage'
import CustomersPage from './customers/CustomersPage'
import TeamPage from './team/TeamPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function jsonResponse(body: object) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function pageFrom(url: URL, items: object[], total = 45) {
  return { items, page: Number(url.searchParams.get('page') ?? 1), pageSize: Number(url.searchParams.get('pageSize') ?? 20), total }
}

describe('server-paginated list screens', () => {
  it('requests filtered project pages and resets to page one when search changes', async () => {
    const project = { id: 'project-1', name: 'Launch Alpha', description: null, status: 'ACTIVE', archivedAt: null, updatedAt: '2026-01-01T00:00:00Z', assignments: [], _count: { tasks: 0 } }
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = new URL(String(input), 'http://localhost')
      return Promise.resolve(jsonResponse(pageFrom(url, [project])))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<ProjectsPage accessToken="access" role="MEMBER" />)
    await screen.findByText('Launch Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining('page=2'), expect.any(Object)))
    fireEvent.change(screen.getByPlaceholderText('Search projects'), { target: { value: 'alpha' } })
    await waitFor(() => {
      const requestUrl = new URL(String(fetchMock.mock.calls.at(-1)?.[0]), 'http://localhost')
      expect(requestUrl.searchParams.get('page')).toBe('1')
      expect(requestUrl.searchParams.get('q')).toBe('alpha')
    })
    fireEvent.change(screen.getByLabelText('Filter projects by status'), { target: { value: 'ARCHIVED' } })
    await waitFor(() => expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain('status=ARCHIVED'))
  })

  it('requests task pages with server-side search and status filters', async () => {
    const task = { id: 'task-1', projectId: 'project-1', title: 'Review launch', description: null, status: 'TODO', dueAt: null, updatedAt: '2026-01-01T00:00:00Z', project: { id: 'project-1', name: 'Launch', status: 'ACTIVE' }, assigneeMembershipId: null, assignee: null }
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname.endsWith('/v1/projects')) return Promise.resolve(jsonResponse(pageFrom(url, [])))
      return Promise.resolve(jsonResponse(pageFrom(url, [task])))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<TasksPage accessToken="access" role="ADMIN" />)
    await screen.findByText('Review launch')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => {
      const url = new URL(String(input), 'http://localhost')
      return url.pathname.endsWith('/v1/tasks') && url.searchParams.get('page') === '2'
    })).toBe(true))
    fireEvent.change(screen.getByPlaceholderText('Search tasks'), { target: { value: 'launch' } })
    fireEvent.change(screen.getByLabelText('Filter tasks by status'), { target: { value: 'DONE' } })
    await waitFor(() => {
      const listCall = [...fetchMock.mock.calls].reverse().find(([input]) => new URL(String(input), 'http://localhost').pathname.endsWith('/v1/tasks'))
      const query = new URL(String(listCall?.[0]), 'http://localhost').searchParams
      expect(query.get('page')).toBe('1')
      expect(query.get('q')).toBe('launch')
      expect(query.get('status')).toBe('DONE')
    })
  })

  it('sends customer search and archive filters with each page and resets pagination', async () => {
    const customer = { id: 'customer-1', name: 'Northwind', email: 'hello@example.test', phone: '555-0100', archivedAt: null, updatedAt: '2026-01-01T00:00:00Z' }
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = new URL(String(input), 'http://localhost')
      return Promise.resolve(jsonResponse(pageFrom(url, [customer])))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<CustomersPage accessToken="access" role="ADMIN" />)
    await screen.findByText('Northwind')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain('page=2'))
    fireEvent.change(screen.getByPlaceholderText('Search customers'), { target: { value: 'north' } })
    fireEvent.click(screen.getByLabelText('Include archived'))
    await waitFor(() => {
      const query = new URL(String(fetchMock.mock.calls.at(-1)?.[0]), 'http://localhost').searchParams
      expect(query.get('page')).toBe('1')
      expect(query.get('q')).toBe('north')
      expect(query.get('includeArchived')).toBe('true')
    })
  })

  it('paginates member and invitation lists independently and preserves the pending total', async () => {
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname.endsWith('/members')) return Promise.resolve(jsonResponse(pageFrom(url, [{ id: 'member-1', role: 'OWNER', status: 'ACTIVE', user: { id: 'user-1', name: 'Taylor', email: 'taylor@example.test' } }], 25)))
      return Promise.resolve(jsonResponse({ ...pageFrom(url, [{ id: 'invite-1', email: 'invite@example.test', role: 'MEMBER', status: 'PENDING', expiresAt: '2027-01-01T00:00:00Z', acceptedAt: null, createdAt: '2026-01-01T00:00:00Z' }], 25), pendingCount: 21 }))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = { id: 'user-1', name: 'Taylor', email: 'taylor@example.test', organization: { id: 'org-1', name: 'Studio', role: 'OWNER' } }
    render(<TeamPage user={user} accessToken="access" />)
    await screen.findByText('Taylor')
    expect(screen.getByText('21 pending')).toBeInTheDocument()
    const memberNav = screen.getByRole('navigation', { name: 'Members pages' })
    fireEvent.click(within(memberNav).getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => {
      const url = new URL(String(input), 'http://localhost')
      return url.pathname.endsWith('/members') && url.searchParams.get('page') === '2'
    })).toBe(true))
    const invitationNav = screen.getByRole('navigation', { name: 'Invitations pages' })
    fireEvent.click(within(invitationNav).getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => {
      const url = new URL(String(input), 'http://localhost')
      return url.pathname.endsWith('/invitations') && url.searchParams.get('page') === '2'
    })).toBe(true))
  })
})
