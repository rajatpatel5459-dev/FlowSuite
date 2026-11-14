import { MembershipRole, Prisma, type PrismaClient } from '@prisma/client'
import { Router } from 'express'
import { prisma } from '../../lib/prisma.js'
import { authenticateWorkspace, requireRoles } from '../../middleware/auth.js'
import { context, fail, pagination } from '../common.js'

const auditReaders = [MembershipRole.OWNER, MembershipRole.ADMIN]
const allowedQueryKeys = new Set(['page', 'pageSize', 'action', 'targetType', 'actor', 'from', 'to'])

function queryText(value: unknown, field: string, maximumLength = 100): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maximumLength) {
    fail(400, 'INVALID_INPUT', `${field} must be a non-empty string of at most ${maximumLength} characters`)
  }
  return value.trim()
}

function queryDate(value: unknown, field: string): Date | undefined {
  const text = queryText(value, field, 40)
  if (text === undefined) return undefined
  const parsed = new Date(text)
  if (Number.isNaN(parsed.getTime())) fail(400, 'INVALID_INPUT', `${field} must be a valid date`)
  if (field === 'to' && /^\d{4}-\d{2}-\d{2}$/.test(text)) parsed.setUTCHours(23, 59, 59, 999)
  return parsed
}

export function createAuditLogRouter(database: PrismaClient = prisma): Router {
  const router = Router()
  router.use(authenticateWorkspace(database))

  router.get('/', requireRoles(...auditReaders), async (request, response) => {
    const workspace = context(response)
    const unexpected = Object.keys(request.query).find((key) => !allowedQueryKeys.has(key))
    if (unexpected) fail(400, 'INVALID_INPUT', `Unexpected query parameter: ${unexpected}`)

    const { page, pageSize, skip } = pagination(request)
    if (page > 10_000) fail(400, 'INVALID_INPUT', 'page must not exceed 10000')
    const action = queryText(request.query.action, 'action')
    const targetType = queryText(request.query.targetType, 'targetType')
    const actorSearch = queryText(request.query.actor, 'actor')
    const from = queryDate(request.query.from, 'from')
    const to = queryDate(request.query.to, 'to')
    if (from && to && from > to) fail(400, 'INVALID_INPUT', 'from must be before or equal to to')

    const where: Prisma.AuditLogWhereInput = {
      organizationId: workspace.organizationId,
      ...(action ? { action } : {}),
      ...(targetType ? { targetType } : {}),
      ...(actorSearch ? {
        OR: [
          { actorName: { contains: actorSearch, mode: Prisma.QueryMode.insensitive } },
          { actorEmail: { contains: actorSearch, mode: Prisma.QueryMode.insensitive } },
        ],
      } : {}),
      ...((from || to) ? {
        createdAt: {
          ...(from ? { gte: from } : {}),
          ...(to ? { lte: to } : {}),
        },
      } : {}),
    }

    const [items, total] = await Promise.all([
      database.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: pageSize,
        select: {
          id: true,
          action: true,
          targetType: true,
          targetId: true,
          actorMembershipId: true,
          actorUserId: true,
          actorName: true,
          actorEmail: true,
          actorRole: true,
          metadata: true,
          createdAt: true,
        },
      }),
      database.auditLog.count({ where }),
    ])

    response.json({ items, page, pageSize, total })
  })

  return router
}
