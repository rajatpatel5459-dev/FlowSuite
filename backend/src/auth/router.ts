import { randomBytes } from 'node:crypto'
import bcrypt from 'bcrypt'
import { MembershipRole, MembershipStatus, PrismaClient } from '@prisma/client'
import { Router, type Request, type Response } from 'express'
import { prisma } from '../lib/prisma.js'
import { sendPasswordResetEmail } from './mailer.js'
import {
  assertAuthSecrets,
  createCsrfToken,
  createOpaqueToken,
  hashOpaqueToken,
  isStrongPassword,
  isValidCsrfToken,
  isValidEmail,
  normalizeEmail,
  signAccessToken,
  verifyAccessToken,
} from './security.js'

const REFRESH_COOKIE = 'flowsuite_refresh'
const CSRF_COOKIE = 'flowsuite_csrf'
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000
const RESET_TTL_MS = 60 * 60 * 1000
const BCRYPT_ROUNDS = 12
const dummyPasswordHash = bcrypt.hash(randomBytes(32).toString('hex'), BCRYPT_ROUNDS)

interface ResetEmail {
  email: string
  resetUrl?: string
}

interface AuthRouterOptions {
  database?: PrismaClient
  deliverResetEmail?: (message: ResetEmail) => Promise<void>
}

interface PublicUser {
  id: string
  name: string
  email: string
  organization: { id: string; name: string; role: MembershipRole }
}

function getCookie(request: Request, name: string): string | undefined {
  const cookieHeader = request.headers.cookie
  if (!cookieHeader) return undefined

  for (const pair of cookieHeader.split(';')) {
    const separator = pair.indexOf('=')
    if (separator < 0 || pair.slice(0, separator).trim() !== name) continue
    try {
      return decodeURIComponent(pair.slice(separator + 1).trim())
    } catch {
      return undefined
    }
  }
  return undefined
}

function secureCookies(): boolean {
  const configured = process.env.COOKIE_SECURE
  if (configured !== undefined && configured !== 'true' && configured !== 'false') {
    throw new Error('COOKIE_SECURE must be either true or false')
  }
  if (process.env.NODE_ENV === 'production' && configured === 'false') {
    throw new Error('COOKIE_SECURE cannot be false in production')
  }
  const secure = configured === 'true'
    || (process.env.COOKIE_SECURE !== 'false' && process.env.NODE_ENV === 'production')
  if (secure) return true

  const localOrigins = [...allowedOrigins()].every((origin) => {
    const hostname = new URL(origin).hostname
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
  })
  if (!localOrigins) {
    throw new Error('Insecure cookies are permitted only for local HTTP origins')
  }
  return false
}

function setAuthCookies(response: Response, refreshToken: string, csrfToken: string, maxAge: number): void {
  const common = { path: '/', sameSite: 'strict' as const, secure: secureCookies(), maxAge }
  response.cookie(REFRESH_COOKIE, refreshToken, { ...common, httpOnly: true })
  response.cookie(CSRF_COOKIE, csrfToken, { ...common, httpOnly: false })
}

function clearAuthCookies(response: Response): void {
  const common = { path: '/', sameSite: 'strict' as const, secure: secureCookies() }
  response.clearCookie(REFRESH_COOKIE, { ...common, httpOnly: true })
  response.clearCookie(CSRF_COOKIE, { ...common, httpOnly: false })
}

function accessToken(request: Request): string | undefined {
  const authorization = request.headers.authorization
  if (!authorization?.startsWith('Bearer ')) return undefined
  return authorization.slice('Bearer '.length)
}

function publicUser(user: {
  id: string
  name: string
  email: string
  membership: {
    role: MembershipRole
    organization: { id: string; name: string }
  } | null
}): PublicUser | null {
  if (!user.membership) return null
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    organization: {
      id: user.membership.organization.id,
      name: user.membership.organization.name,
      role: user.membership.role,
    },
  }
}

function allowedOrigins(): Set<string> {
  const configured = process.env.WEB_ORIGIN
  if (!configured) throw new Error('WEB_ORIGIN must configure the trusted frontend origins')
  const origins = configured.split(',').map((value) => value.trim()).filter(Boolean)
  if (!origins.length || origins.some((value) => {
    try {
      const url = new URL(value)
      return !['http:', 'https:'].includes(url.protocol) || !url.hostname || url.origin !== value
    } catch {
      return true
    }
  })) {
    throw new Error('WEB_ORIGIN must contain exact origins without paths')
  }
  return new Set(origins)
}

function assertAuthConfiguration(): void {
  assertAuthSecrets()
  allowedOrigins()
  secureCookies()
}

function requireCsrf(request: Request): void {
  assertAuthConfiguration()
  const origin = request.get('origin')
  const cookieToken = getCookie(request, CSRF_COOKIE)
  const headerToken = request.get('x-csrf-token')
  const trustedOrigins = allowedOrigins()

  if (!origin || !trustedOrigins.has(origin)) {
    throw Object.assign(new Error('Untrusted or missing request origin'), { status: 403, code: 'CSRF_REJECTED' })
  }
  if (!cookieToken || !headerToken || cookieToken !== headerToken || !isValidCsrfToken(headerToken)) {
    throw Object.assign(new Error('Missing or invalid CSRF token'), { status: 403, code: 'CSRF_REJECTED' })
  }
}

function authFailure(response: Response): void {
  response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Authentication failed' } })
}

function issueAccessToken(userId: string): string {
  return signAccessToken(userId)
}

function getResetBaseUrl(): string {
  const firstOrigin = allowedOrigins().values().next().value as string | undefined
  if (!firstOrigin) throw new Error('At least one trusted web origin is required')
  return firstOrigin
}

function validateAccountInput(value: unknown): value is {
  name: string
  email: string
  password: string
  organizationName: string
} {
  if (!value || typeof value !== 'object') return false
  const input = value as Record<string, unknown>
  return typeof input.name === 'string'
    && input.name.trim().length > 0
    && input.name.trim().length <= 120
    && typeof input.email === 'string'
    && typeof input.password === 'string'
    && typeof input.organizationName === 'string'
    && input.organizationName.trim().length > 0
    && input.organizationName.trim().length <= 160
}

export function createAuthRouter(options: AuthRouterOptions = {}): Router {
  const database = options.database ?? prisma
  const deliverResetEmail = options.deliverResetEmail ?? sendPasswordResetEmail
  const router = Router()

  router.use((_request, response, next) => {
    response.setHeader('Cache-Control', 'no-store')
    next()
  })

  router.post('/register', async (request, response) => {
    assertAuthConfiguration()
    if (!validateAccountInput(request.body)) {
      response.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'Name, valid email, password and organization name are required' },
      })
      return
    }

    const name = request.body.name.trim()
    const email = normalizeEmail(request.body.email)
    const organizationName = request.body.organizationName.trim()
    if (!isValidEmail(email) || !isStrongPassword(request.body.password)) {
      response.status(400).json({
        error: {
          code: 'INVALID_INPUT',
          message: 'Enter a valid email and a password of at least 12 characters (maximum 72 UTF-8 bytes)',
        },
      })
      return
    }

    const passwordHash = await bcrypt.hash(request.body.password, BCRYPT_ROUNDS)
    const refreshToken = createOpaqueToken()
    const csrfToken = createCsrfToken()
    const expiresAt = new Date(Date.now() + REFRESH_TTL_MS)
    const familyId = randomBytes(16).toString('hex')
    try {
      const created = await database.$transaction(async (transaction) => {
        const existing = await transaction.user.findUnique({ where: { email }, select: { id: true } })
        if (existing) return null

        const freePlan = await transaction.plan.findUnique({ where: { name: 'Free' } })
        if (!freePlan) {
          throw Object.assign(new Error('Default plans are not configured; run npm run db:seed'), {
            status: 503,
            code: 'PLANS_NOT_CONFIGURED',
          })
        }

        const organization = await transaction.organization.create({ data: { name: organizationName } })
        const user = await transaction.user.create({ data: { name, email, passwordHash } })
        const membership = await transaction.membership.create({
          data: {
            organizationId: organization.id,
            userId: user.id,
            role: MembershipRole.OWNER,
            status: MembershipStatus.ACTIVE,
          },
        })
        await transaction.subscription.create({
          data: {
            organizationId: organization.id,
            planId: freePlan.id,
          },
        })
        await transaction.refreshSession.create({
          data: {
            userId: user.id,
            familyId,
            tokenHash: hashOpaqueToken(refreshToken),
            expiresAt,
          },
        })
        return {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            membership: { role: membership.role, organization },
          },
          refreshToken,
          csrfToken,
          expiresAt,
        }
      })

      if (!created) {
        response.status(409).json({ error: { code: 'EMAIL_EXISTS', message: 'An account with this email already exists' } })
        return
      }

      setAuthCookies(response, created.refreshToken, created.csrfToken, REFRESH_TTL_MS)
      response.status(201).json({
        accessToken: issueAccessToken(created.user.id),
        user: publicUser(created.user),
      })
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
        response.status(409).json({ error: { code: 'EMAIL_EXISTS', message: 'An account with this email already exists' } })
        return
      }
      throw error
    }
  })

  router.post('/login', async (request, response) => {
    assertAuthConfiguration()
    const email = typeof request.body?.email === 'string' ? normalizeEmail(request.body.email) : ''
    const password = typeof request.body?.password === 'string' ? request.body.password : ''
    if (!isValidEmail(email) || !password || Buffer.byteLength(password, 'utf8') > 72) {
      authFailure(response)
      return
    }

    const user = await database.user.findUnique({
      where: { email },
      include: { membership: { include: { organization: true } } },
    })
    const passwordMatches = await bcrypt.compare(password, user?.passwordHash ?? await dummyPasswordHash)
    const account = user && publicUser(user)
    if (!user || !account || !passwordMatches || user.membership?.status !== MembershipStatus.ACTIVE) {
      authFailure(response)
      return
    }

    const refreshToken = createOpaqueToken()
    const expiresAt = new Date(Date.now() + REFRESH_TTL_MS)
    await database.refreshSession.create({
      data: {
        userId: user.id,
        familyId: randomBytes(16).toString('hex'),
        tokenHash: hashOpaqueToken(refreshToken),
        expiresAt,
      },
    })
    const csrfToken = createCsrfToken()
    setAuthCookies(response, refreshToken, csrfToken, REFRESH_TTL_MS)
    response.status(200).json({ accessToken: issueAccessToken(user.id), user: account })
  })

  router.post('/refresh', async (request, response) => {
    requireCsrf(request)
    const refreshToken = getCookie(request, REFRESH_COOKIE)
    if (!refreshToken) {
      clearAuthCookies(response)
      authFailure(response)
      return
    }

    const tokenHash = hashOpaqueToken(refreshToken)
    const now = new Date()
    const result = await database.$transaction(async (transaction) => {
      const session = await transaction.refreshSession.findUnique({
        where: { tokenHash },
        include: { user: { include: { membership: { include: { organization: true } } } } },
      })
      if (!session) return { state: 'invalid' as const }

      if (session.rotatedAt || session.revokedAt || session.expiresAt <= now) {
        if (session.rotatedAt) {
          await transaction.refreshSession.updateMany({
            where: { familyId: session.familyId, revokedAt: null },
            data: { revokedAt: now, reuseDetectedAt: now },
          })
        }
        return { state: 'invalid' as const }
      }

      const claimed = await transaction.refreshSession.updateMany({
        where: { id: session.id, rotatedAt: null, revokedAt: null, expiresAt: { gt: now } },
        data: { rotatedAt: now },
      })
      if (claimed.count !== 1) {
        await transaction.refreshSession.updateMany({
          where: { familyId: session.familyId, revokedAt: null },
          data: { revokedAt: now, reuseDetectedAt: now },
        })
        return { state: 'invalid' as const }
      }

      const account = publicUser({
        ...session.user,
      })
      if (!account || session.user.membership?.status !== MembershipStatus.ACTIVE) {
        await transaction.refreshSession.updateMany({
          where: { familyId: session.familyId, revokedAt: null },
          data: { revokedAt: now },
        })
        return { state: 'invalid' as const }
      }

      const nextToken = createOpaqueToken()
      await transaction.refreshSession.create({
        data: {
          userId: session.userId,
          familyId: session.familyId,
          tokenHash: hashOpaqueToken(nextToken),
          expiresAt: session.expiresAt,
        },
      })
      return { state: 'rotated' as const, token: nextToken, session, user: account }
    })

    if (result.state !== 'rotated') {
      clearAuthCookies(response)
      authFailure(response)
      return
    }

    const csrfToken = createCsrfToken()
    setAuthCookies(response, result.token, csrfToken, Math.max(0, result.session.expiresAt.getTime() - now.getTime()))
    response.status(200).json({ accessToken: issueAccessToken(result.session.userId), user: result.user })
  })

  router.post('/logout', async (request, response) => {
    requireCsrf(request)
    const refreshToken = getCookie(request, REFRESH_COOKIE)
    if (refreshToken) {
      await database.refreshSession.updateMany({
        where: { tokenHash: hashOpaqueToken(refreshToken), revokedAt: null },
        data: { revokedAt: new Date() },
      })
    }
    clearAuthCookies(response)
    response.status(204).end()
  })

  const requestPasswordReset = async (request: Request, response: Response): Promise<void> => {
    assertAuthConfiguration()
    const email = typeof request.body?.email === 'string' ? normalizeEmail(request.body.email) : ''
    if (!isValidEmail(email)) {
      response.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Enter a valid email address' } })
      return
    }

    const user = await database.user.findUnique({ where: { email }, select: { id: true } })
    let resetUrl: string | undefined
    let resetTokenHash: string | undefined
    if (user) {
      const token = createOpaqueToken()
      resetTokenHash = hashOpaqueToken(token)
      const expiresAt = new Date(Date.now() + RESET_TTL_MS)
      await database.passwordResetToken.create({
        data: { userId: user.id, tokenHash: resetTokenHash, expiresAt },
      })
      resetUrl = `${getResetBaseUrl()}/reset-password?token=${encodeURIComponent(token)}`
    }

    try {
      await deliverResetEmail({ email, resetUrl })
    } catch (error) {
      if (user) {
        await database.passwordResetToken.updateMany({
          where: { userId: user.id, usedAt: null, tokenHash: resetTokenHash },
          data: { usedAt: new Date() },
        })
      }
      throw Object.assign(new Error('Password reset email delivery is unavailable'), {
        status: 503,
        code: 'EMAIL_DELIVERY_UNAVAILABLE',
        cause: error,
      })
    }

    response.status(202).json({
      message: 'If an account exists for this address, password reset instructions will be sent.',
    })
  }

  router.post('/password-reset/request', requestPasswordReset)
  router.post('/forgot-password', requestPasswordReset)

  const confirmPasswordReset = async (request: Request, response: Response): Promise<void> => {
    const token = typeof request.body?.token === 'string' ? request.body.token : ''
    const password = typeof request.body?.password === 'string' ? request.body.password : ''
    if (!token || token.length > 256 || !isStrongPassword(password)) {
      response.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'A valid reset token and a password of at least 12 characters are required' },
      })
      return
    }

    const now = new Date()
    const tokenHash = hashOpaqueToken(token)
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS)
    const updated = await database.$transaction(async (transaction) => {
      const reset = await transaction.passwordResetToken.findUnique({ where: { tokenHash } })
      if (!reset || reset.usedAt || reset.expiresAt <= now) return false

      const consumed = await transaction.passwordResetToken.updateMany({
        where: { id: reset.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      })
      if (consumed.count !== 1) return false

      await transaction.passwordResetToken.updateMany({
        where: { userId: reset.userId, usedAt: null },
        data: { usedAt: now },
      })
      await transaction.user.update({ where: { id: reset.userId }, data: { passwordHash } })
      await transaction.refreshSession.updateMany({
        where: { userId: reset.userId, revokedAt: null },
        data: { revokedAt: now },
      })
      return true
    })

    if (!updated) {
      response.status(400).json({ error: { code: 'INVALID_RESET_TOKEN', message: 'Reset link is invalid or expired' } })
      return
    }
    response.status(200).json({ message: 'Password reset successfully. Please sign in.' })
  }

  router.post('/password-reset/confirm', confirmPasswordReset)
  router.post('/reset-password', confirmPasswordReset)

  router.get('/me', async (request, response) => {
    const token = accessToken(request)
    const userId = token ? verifyAccessToken(token) : null
    if (!userId) {
      authFailure(response)
      return
    }

    const user = await database.user.findUnique({
      where: { id: userId },
      include: { membership: { include: { organization: true } } },
    })
    const account = user && publicUser(user)
    if (!user || !account || user.membership?.status !== MembershipStatus.ACTIVE) {
      authFailure(response)
      return
    }
    response.status(200).json({ user: account })
  })

  return router
}
