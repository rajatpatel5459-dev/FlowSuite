import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAuthRouter } from './router.js'

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/v1/auth', createAuthRouter())
  app.use((error: Error, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    response.status(500).json({ message: error.message })
  })
  return app
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('cookie security configuration', () => {
  it('rejects insecure cookies in production even for localhost origins', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('COOKIE_SECURE', 'false')
    vi.stubEnv('JWT_SECRET', 'test-only-jwt-secret-with-more-than-32-bytes')
    vi.stubEnv('CSRF_SECRET', 'test-only-csrf-secret-with-more-than-32-bytes')
    vi.stubEnv('WEB_ORIGIN', 'http://localhost:5173')

    const response = await request(createApp()).post('/v1/auth/register').send({})

    expect(response.status).toBe(500)
    expect(response.body.message).toMatch(/COOKIE_SECURE cannot be false in production/)
  })

  it('allows insecure cookies in development for localhost origins', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('COOKIE_SECURE', 'false')
    vi.stubEnv('JWT_SECRET', 'test-only-jwt-secret-with-more-than-32-bytes')
    vi.stubEnv('CSRF_SECRET', 'test-only-csrf-secret-with-more-than-32-bytes')
    vi.stubEnv('WEB_ORIGIN', 'http://localhost:5173')

    const response = await request(createApp()).post('/v1/auth/register').send({})

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('INVALID_INPUT')
  })
})
