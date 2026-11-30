import express from 'express'
import { createAuthRouter } from './auth/router.js'
import { createCustomersRouter } from './modules/customers/router.js'
import { createAuditLogRouter } from './modules/audit/router.js'
import { createDashboardRouter } from './modules/dashboard/router.js'
import { createBillingRouter, createEntitlementRouter } from './modules/billing/router.js'
import { createRazorpayWebhookRouter } from './modules/billing/webhook.js'
import { createOrganizationsRouter } from './modules/organizations/router.js'
import { createProjectsRouter } from './modules/projects/router.js'
import { createTasksRouter } from './modules/tasks/router.js'
import { createApiUsageMiddleware } from './middleware/api-usage.js'

export const app = express()

app.use('/v1/billing/webhooks/razorpay', express.raw({ type: 'application/json', limit: '1mb' }), createRazorpayWebhookRouter())
app.use(express.json({ limit: '16kb' }))
app.use('/v1/auth', createAuthRouter())
app.use('/v1', createApiUsageMiddleware())
app.use('/v1/billing', createBillingRouter())
app.use('/v1/audit-logs', createAuditLogRouter())
app.use('/v1/analytics', createEntitlementRouter())
app.use('/v1', createOrganizationsRouter())
app.use('/v1', createTasksRouter())
app.use('/v1/dashboard', createDashboardRouter())
app.use('/v1/projects', createProjectsRouter())
app.use('/v1/customers', createCustomersRouter())

app.get('/health', (_request, response) => {
  response.status(200).json({ status: 'ok', service: 'flowsuite-api' })
})

function stringValues(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(stringValues)
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(stringValues)
  return []
}

function sanitizedErrorMessage(error: unknown, request: express.Request): string {
  let message = error instanceof Error ? error.message : 'Unknown error'
  const sensitiveValues = [
    process.env.DATABASE_URL,
    process.env.JWT_SECRET,
    process.env.CSRF_SECRET,
    request.get('authorization'),
    request.get('cookie'),
    request.get('x-csrf-token'),
    ...stringValues(request.body),
  ].filter((value): value is string => Boolean(value))

  for (const value of [...new Set(sensitiveValues)].sort((left, right) => right.length - left.length)) {
    message = message.replaceAll(value, '[REDACTED]')
  }

  return message
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]')
    .replace(/\b(?:postgres(?:ql)?|https?):\/\/[^\s"'<>]+/gi, '[REDACTED_URL]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_TOKEN]')
    .replace(/\b[A-Fa-f0-9]{40,}\b/g, '[REDACTED_TOKEN]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[REDACTED_TOKEN]')
    .replace(/\b(password|token|secret|cookie|authorization)\s*[:=]\s*['"]?[^,\s'"]+/gi, '$1=[REDACTED]')
    .slice(0, 500)
}

app.use((error: unknown, request: express.Request, response: express.Response, next: express.NextFunction) => {
  if (response.headersSent) {
    next(error)
    return
  }

  const status = typeof error === 'object' && error !== null && 'status' in error
    && typeof error.status === 'number' && error.status >= 400 && error.status < 600
    ? error.status
    : 500
  const errorCode = typeof error === 'object' && error !== null && 'code' in error
    && typeof error.code === 'string'
    ? error.code
    : 'INTERNAL_ERROR'
  const code = status >= 500 ? 'INTERNAL_ERROR' : errorCode
  const message = status < 500 && error instanceof Error ? error.message : 'An unexpected error occurred'
  const details = status < 500 && typeof error === 'object' && error !== null && 'details' in error
    && typeof error.details === 'object' && error.details !== null && !Array.isArray(error.details)
    ? error.details
    : undefined

  console.error('API request failed', { status, code })
  if (process.env.NODE_ENV === 'development') {
    const name = error instanceof Error ? error.name.slice(0, 80) : 'UnknownError'
    const prismaCode = typeof error === 'object' && error !== null && 'code' in error
      && typeof error.code === 'string' && /^P\d{4}$/.test(error.code)
      ? error.code
      : undefined
    console.error('Development error details', {
      name,
      ...(prismaCode ? { prismaCode } : {}),
      message: sanitizedErrorMessage(error, request),
    })
  }
  response.status(status).json({ error: { code, message, ...(details ? { details } : {}) } })
})
