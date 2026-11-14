import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AuditLogPage from './AuditLogPage'

function jsonResponse(body: object) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

const event = {
  id: 'audit-event-1',
  action: 'PROJECT_CREATED',
  targetType: 'Project',
  targetId: 'project-1',
  actorMembershipId: 'membership-1',
  actorUserId: 'user-1',
  actorName: 'Taylor Example',
  actorEmail: 'taylor@example.test',
  actorRole: 'OWNER',
  metadata: { projectName: 'Launch plan' },
  createdAt: '2026-11-13T10:30:00.000Z',
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('audit log page', () => {
  it('loads actor, event, timestamp, and event details from the organization API', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ items: [event], page: 1, pageSize: 20, total: 1 }))
    vi.stubGlobal('fetch', fetchMock)
    render(<AuditLogPage accessToken="access-token" />)

    expect(await screen.findByRole('heading', { name: 'project created' })).toBeInTheDocument()
    expect(screen.getByText(/Taylor Example/)).toBeInTheDocument()
    expect(screen.getByText(/project-1/)).toBeInTheDocument()
    expect(screen.getByText(/Launch plan/)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/audit-logs?page=1&pageSize=20',
      expect.objectContaining({ headers: expect.any(Headers) }),
    )
  })

  it('submits event, actor, and date filters and supports paging', async () => {
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = String(input)
      const query = new URL(url, 'http://localhost').searchParams
      return Promise.resolve(jsonResponse({
        items: query.get('page') === '1' ? [event] : [],
        page: Number(query.get('page')),
        pageSize: 20,
        total: 21,
      }))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AuditLogPage accessToken="access-token" />)
    await screen.findByRole('heading', { name: 'project created' })

    fireEvent.change(screen.getByLabelText('Event'), { target: { value: 'PROJECT_CREATED' } })
    fireEvent.change(screen.getByLabelText('Actor'), { target: { value: 'taylor@example.test' } })
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))

    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/v1/audit-logs?page=1&pageSize=20&action=PROJECT_CREATED&actor=taylor%40example.test&from=2026-11-01',
      expect.any(Object),
    ))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/v1/audit-logs?page=2&pageSize=20&action=PROJECT_CREATED&actor=taylor%40example.test&from=2026-11-01',
      expect.any(Object),
    ))
  })
})
