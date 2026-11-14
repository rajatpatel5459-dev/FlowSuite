import { MembershipRole, Prisma, type PrismaClient } from '@prisma/client'
import { Router } from 'express'
import { prisma } from '../../lib/prisma.js'
import { authenticateWorkspace, requireRoles } from '../../middleware/auth.js'
import {
  audit,
  bodyRecord,
  context,
  fail,
  optionalEmail,
  optionalText,
  pagination,
  requiredText,
  validateKeys,
  uuid,
} from '../common.js'

const customerManagers = [MembershipRole.OWNER, MembershipRole.ADMIN, MembershipRole.MANAGER]

export function createCustomersRouter(database: PrismaClient = prisma): Router {
  const router = Router()
  router.use(authenticateWorkspace(database), requireRoles(...customerManagers))

  router.get('/', async (request, response) => {
    const actor = context(response)
    const { page, pageSize, skip } = pagination(request)
    const rawQuery = request.query.q
    if (rawQuery !== undefined && (typeof rawQuery !== 'string' || rawQuery.trim().length > 200)) {
      fail(400, 'INVALID_INPUT', 'q must be a string of at most 200 characters')
    }
    const query = typeof rawQuery === 'string' ? rawQuery.trim() : ''
    const where: Prisma.CustomerWhereInput = {
      organizationId: actor.organizationId,
      archivedAt: request.query.includeArchived === 'true' ? undefined : null,
      ...(query ? { OR: [
        { name: { contains: query, mode: Prisma.QueryMode.insensitive } },
        { email: { contains: query, mode: Prisma.QueryMode.insensitive } },
        { phone: { contains: query, mode: Prisma.QueryMode.insensitive } },
      ] } : {}),
    }
    if (request.query.includeArchived !== undefined && !['true', 'false'].includes(String(request.query.includeArchived))) {
      fail(400, 'INVALID_INPUT', 'includeArchived must be true or false')
    }
    const [items, total] = await Promise.all([
      database.customer.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip,
        take: pageSize,
      }),
      database.customer.count({ where }),
    ])
    response.json({ items, page, pageSize, total })
  })

  router.post('/', async (request, response) => {
    const actor = context(response)
    const input = bodyRecord(request)
    validateKeys(input, ['name', 'email', 'phone'])
    const name = requiredText(input.name, 'name', 200)
    const email = optionalEmail(input.email)
    const phone = optionalText(input.phone, 'phone', 40)
    const customer = await database.$transaction(async (transaction) => {
      const created = await transaction.customer.create({
        data: {
          organizationId: actor.organizationId,
          name,
          ...(email !== undefined ? { email } : {}),
          ...(phone !== undefined ? { phone } : {}),
        },
      })
      await audit(transaction, actor, 'CUSTOMER_CREATED', 'Customer', created.id)
      return created
    })
    response.status(201).json({ item: customer })
  })

  router.get('/:customerId', async (request, response) => {
    const actor = context(response)
    const customerId = uuid(request.params.customerId, 'customerId')
    const customer = await database.customer.findUnique({
      where: { id_organizationId: { id: customerId, organizationId: actor.organizationId } },
    })
    if (!customer) fail(404, 'CUSTOMER_NOT_FOUND', 'Customer not found')
    response.json({ item: customer })
  })

  router.patch('/:customerId', async (request, response) => {
    const actor = context(response)
    const customerId = uuid(request.params.customerId, 'customerId')
    const input = bodyRecord(request)
    validateKeys(input, ['name', 'email', 'phone'])
    const data: Prisma.CustomerUpdateInput = {}
    if (input.name !== undefined) data.name = requiredText(input.name, 'name', 200)
    if (input.email !== undefined) data.email = optionalEmail(input.email)
    if (input.phone !== undefined) data.phone = optionalText(input.phone, 'phone', 40)
    if (!Object.keys(data).length) fail(400, 'INVALID_INPUT', 'At least one customer field is required')
    const customer = await database.$transaction(async (transaction) => {
      const existing = await transaction.customer.findUnique({
        where: { id_organizationId: { id: customerId, organizationId: actor.organizationId } },
        select: { id: true },
      })
      if (!existing) fail(404, 'CUSTOMER_NOT_FOUND', 'Customer not found')
      const updated = await transaction.customer.update({
        where: { id_organizationId: { id: customerId, organizationId: actor.organizationId } },
        data,
      })
      await audit(transaction, actor, 'CUSTOMER_UPDATED', 'Customer', customerId)
      return updated
    })
    response.json({ item: customer })
  })

  router.post('/:customerId/archive', async (request, response) => {
    const actor = context(response)
    const customerId = uuid(request.params.customerId, 'customerId')
    const customer = await database.$transaction(async (transaction) => {
      const existing = await transaction.customer.findUnique({
        where: { id_organizationId: { id: customerId, organizationId: actor.organizationId } },
        select: { id: true, archivedAt: true },
      })
      if (!existing) fail(404, 'CUSTOMER_NOT_FOUND', 'Customer not found')
      if (existing.archivedAt) return existing
      const archived = await transaction.customer.update({
        where: { id_organizationId: { id: customerId, organizationId: actor.organizationId } },
        data: { archivedAt: new Date() },
      })
      await audit(transaction, actor, 'CUSTOMER_ARCHIVED', 'Customer', customerId)
      return archived
    })
    response.json({ item: customer })
  })

  return router
}
