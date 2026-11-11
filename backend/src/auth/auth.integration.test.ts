import { randomUUID } from 'node:crypto'
import bcrypt from 'bcrypt'
import express from 'express'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'
import { seedDefaultPlans } from '../../prisma/seed-plans.js'
import { createAuthRouter } from './router.js'
import { createOpaqueToken, hashOpaqueToken } from './security.js'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (process.env.CI === 'true' && !testDatabaseUrl) {
  throw new Error('Refusing to skip auth integration tests in CI without TEST_DATABASE_URL')
}
if (testDatabaseUrl) {
  const parsedUrl = new URL(testDatabaseUrl)
  const testDatabaseName = decodeURIComponent(parsedUrl.pathname.slice(1))
  if (!testDatabaseName.endsWith('_test')) {
    throw new Error('Refusing auth integration tests unless TEST_DATABASE_URL database name ends in _test')
  }
  if (process.env.DATABASE_URL === testDatabaseUrl) {
    throw new Error('Refusing auth integration tests when TEST_DATABASE_URL matches DATABASE_URL')
  }
}

const integration = testDatabaseUrl ? describe : describe.skip
const database = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl ?? 'postgresql://test:test@localhost:5432/flowsuite_test' } },
})
const emails: string[] = []
const organizationNames: string[] = []
let capturedResetUrl: string | undefined

const app = express()
app.use(express.json({ limit: '16kb' }))
app.use('/v1/auth', createAuthRouter({
  database,
  deliverResetEmail: async ({ resetUrl }) => { capturedResetUrl = resetUrl },
}))
app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  const status = typeof error === 'object' && error !== null && 'status' in error
    && typeof error.status === 'number' ? error.status : 500
  const code = typeof error === 'object' && error !== null && 'code' in error
    && typeof error.code === 'string' ? error.code : 'INTERNAL_ERROR'
  response.status(status).json({ error: { code, message: error instanceof Error ? error.message : 'Request failed' } })
})

function createAccount() {
  const suffix = randomUUID()
  const email = `auth-${suffix}@example.test`
  const organizationName = `Auth Test ${suffix}`
  emails.push(email)
  organizationNames.push(organizationName)
  return {
    name: 'Auth Test User',
    email,
    password: 'StrongPassphrase#2026',
    organizationName,
  }
}

function cookiePair(cookies: string[], name: string): string {
  const cookie = cookies.find((value) => value.startsWith(`${name}=`))
  if (!cookie) throw new Error(`Missing ${name} cookie`)
  return cookie.split(';', 1)[0]
}

function responseCookies(response: { headers: Record<string, string | string[] | undefined> }): string[] {
  const cookies = response.headers['set-cookie']
  if (!cookies) throw new Error('Response did not set authentication cookies')
  return Array.isArray(cookies) ? cookies : [cookies]
}

function csrfValue(cookie: string): string {
  return decodeURIComponent(cookie.slice('flowsuite_csrf='.length))
}

integration('authentication integration', () => {
  beforeAll(async () => {
    vi.stubEnv('JWT_SECRET', 'integration-only-jwt-secret-at-least-thirty-two-bytes')
    vi.stubEnv('CSRF_SECRET', 'integration-only-csrf-secret-at-least-thirty-two-bytes')
    vi.stubEnv('WEB_ORIGIN', 'http://localhost:5173')
    await database.$connect()
    await seedDefaultPlans(database)
  })

  afterEach(async () => {
    capturedResetUrl = undefined
    await database.user.deleteMany({ where: { email: { in: emails.splice(0) } } })
    await database.organization.deleteMany({ where: { name: { in: organizationNames.splice(0) } } })
  })

  afterAll(async () => {
    await database.$disconnect()
    vi.unstubAllEnvs()
  })

  it('registers a normalized account, Owner organization, Free subscription and hashed refresh session', async () => {
    const input = createAccount()
    input.email = `  ${input.email.toUpperCase()}  `
    const response = await request(app).post('/v1/auth/register').send(input)

    expect(response.status).toBe(201)
    expect(response.body.user.email).toBe(input.email.trim().toLowerCase())
    expect(response.body.accessToken).toBeTruthy()
    const cookies = responseCookies(response)
    const refresh = cookiePair(cookies, 'flowsuite_refresh')
    const csrf = cookiePair(cookies, 'flowsuite_csrf')
    expect(response.body).not.toHaveProperty('refreshToken')
    expect(cookies.find((cookie) => cookie.startsWith('flowsuite_refresh='))).toMatch(/HttpOnly/i)
    expect(cookies.every((cookie) => /SameSite=Strict/i.test(cookie))).toBe(true)
    expect(cookies.find((cookie) => cookie.startsWith('flowsuite_csrf='))).not.toMatch(/HttpOnly/i)

    const user = await database.user.findUnique({
      where: { email: input.email.trim().toLowerCase() },
      include: {
        membership: {
          include: {
            organization: { include: { subscription: { include: { plan: true } } } },
          },
        },
        refreshSessions: true,
      },
    })
    expect(user?.passwordHash).not.toBe(input.password)
    expect(user?.membership?.role).toBe('OWNER')
    expect(user?.membership?.organization.name).toBe(input.organizationName)
    expect(user?.membership?.organization.subscription?.plan.name).toBe('Free')
    expect(user?.refreshSessions).toHaveLength(1)
    expect(user?.refreshSessions[0]?.tokenHash).not.toBe(refresh.split('=')[1])
    expect(csrfValue(csrf)).toContain('.')

    const duplicate = await request(app).post('/v1/auth/register').send({
      ...input,
      email: input.email.trim().toLowerCase(),
    })
    expect(duplicate.status).toBe(409)
  })

  it('rotates refresh credentials, revokes a reused family, and rejects an untrusted Origin', async () => {
    const input = createAccount()
    const registered = await request(app).post('/v1/auth/register').send(input)
    const originalCookies = responseCookies(registered)
    const oldRefresh = cookiePair(originalCookies, 'flowsuite_refresh')
    const oldCsrf = cookiePair(originalCookies, 'flowsuite_csrf')
    const combinedOldCookies = `${oldRefresh}; ${oldCsrf}`

    const untrusted = await request(app)
      .post('/v1/auth/refresh')
      .set('Origin', 'https://attacker.example')
      .set('Cookie', combinedOldCookies)
      .set('X-CSRF-Token', csrfValue(oldCsrf))
    expect(untrusted.status).toBe(403)
    const invalidCsrf = await request(app)
      .post('/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', combinedOldCookies)
      .set('X-CSRF-Token', 'invalid')
    expect(invalidCsrf.status).toBe(403)

    const rotated = await request(app)
      .post('/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', combinedOldCookies)
      .set('X-CSRF-Token', csrfValue(oldCsrf))
    expect(rotated.status).toBe(200)
    expect(rotated.body.accessToken).toBeTruthy()
    const replay = await request(app)
      .post('/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', combinedOldCookies)
      .set('X-CSRF-Token', csrfValue(oldCsrf))
    expect(replay.status).toBe(401)

    const sessions = await database.refreshSession.findMany({
      where: { user: { email: input.email } },
    })
    expect(sessions.length).toBeGreaterThanOrEqual(2)
    expect(sessions.every((session) => session.revokedAt !== null)).toBe(true)
    expect(sessions.some((session) => session.reuseDetectedAt !== null)).toBe(true)
  })

  it('requires an exact Origin and valid CSRF token for logout, then revokes the refresh session', async () => {
    const input = createAccount()
    const registered = await request(app).post('/v1/auth/register').send(input)
    const cookies = responseCookies(registered)
    const refresh = cookiePair(cookies, 'flowsuite_refresh')
    const csrf = cookiePair(cookies, 'flowsuite_csrf')
    const cookieHeader = `${refresh}; ${csrf}`

    const loggedOut = await request(app)
      .post('/v1/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfValue(csrf))
    expect(loggedOut.status).toBe(204)

    const session = await database.refreshSession.findUnique({
      where: { tokenHash: hashOpaqueToken(refresh.slice(refresh.indexOf('=') + 1)) },
    })
    expect(session?.revokedAt).not.toBeNull()
    const clearedCookies = responseCookies(loggedOut)
    for (const name of ['flowsuite_refresh', 'flowsuite_csrf']) {
      const cookie = clearedCookies.find((value) => value.startsWith(`${name}=`))
      expect(cookie).toBeDefined()
      expect(cookie?.split(';', 1)[0]).toBe(`${name}=`)
      const expires = cookie?.match(/;\s*Expires=([^;]+)/i)?.[1]
      expect(expires).toBeDefined()
      expect(Date.parse(expires ?? '')).toBeLessThan(Date.now())
    }
  })

  it('resets the password once and revokes existing refresh sessions', async () => {
    const input = createAccount()
    const registered = await request(app).post('/v1/auth/register').send(input)
    const resetRequest = await request(app)
      .post('/v1/auth/password-reset/request')
      .send({ email: input.email })
    expect(resetRequest.status).toBe(202)
    expect(capturedResetUrl).toContain('/reset-password?token=')
    const firstToken = new URL(capturedResetUrl as string).searchParams.get('token')
    expect(firstToken).toBeTruthy()
    await request(app).post('/v1/auth/password-reset/request').send({ email: input.email })
    const secondToken = new URL(capturedResetUrl as string).searchParams.get('token')
    expect(secondToken).toBeTruthy()

    const confirmed = await request(app)
      .post('/v1/auth/password-reset/confirm')
      .send({ token: firstToken, password: 'AnotherStrongPassphrase#2026' })
    expect(confirmed.status).toBe(200)
    const reused = await request(app)
      .post('/v1/auth/password-reset/confirm')
      .send({ token: firstToken, password: 'ThirdStrongPassphrase#2026' })
    expect(reused.status).toBe(400)
    const invalidated = await request(app)
      .post('/v1/auth/password-reset/confirm')
      .send({ token: secondToken, password: 'ThirdStrongPassphrase#2026' })
    expect(invalidated.status).toBe(400)

    const user = await database.user.findUnique({ where: { email: input.email } })
    expect(await bcrypt.compare('AnotherStrongPassphrase#2026', user?.passwordHash ?? '')).toBe(true)
    const sessionCookie = cookiePair(responseCookies(registered), 'flowsuite_refresh')
    const session = await database.refreshSession.findUnique({
      where: { tokenHash: hashOpaqueToken(sessionCookie.split('=')[1] ?? '') },
    })
    expect(session?.revokedAt).not.toBeNull()
  })

  it('rejects expired password-reset credentials', async () => {
    const input = createAccount()
    await request(app).post('/v1/auth/register').send(input)
    const user = await database.user.findUniqueOrThrow({ where: { email: input.email } })
    const token = createOpaqueToken()
    await database.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashOpaqueToken(token),
        expiresAt: new Date(Date.now() - 1_000),
      },
    })

    const response = await request(app)
      .post('/v1/auth/password-reset/confirm')
      .send({ token, password: 'AnotherStrongPassphrase#2026' })
    expect(response.status).toBe(400)
  })
})
