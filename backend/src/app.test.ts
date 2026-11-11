import { describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import { app } from './app.js'

describe('GET /health', () => {
  it('returns the API health status', async () => {
    const response = await request(app).get('/health')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      status: 'ok',
      service: 'flowsuite-api',
    })
  })

  it('returns normalized unauthorized API errors without exposing internal details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await request(app).get('/v1/customers')

      expect(response.status).toBe(401)
      expect(response.body).toEqual({
        error: { code: 'UNAUTHENTICATED', message: 'Authentication required' },
      })
      expect(log).toHaveBeenCalledWith('API request failed', { status: 401, code: 'UNAUTHENTICATED' })
    } finally {
      log.mockRestore()
    }
  })
})
