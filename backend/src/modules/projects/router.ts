import { MembershipRole, MembershipStatus, Prisma, ProjectStatus, type PrismaClient } from '@prisma/client'
import { Router } from 'express'
import { prisma } from '../../lib/prisma.js'
import { authenticateWorkspace, requireRoles } from '../../middleware/auth.js'
import {
  audit,
  bodyRecord,
  context,
  enumValue,
  fail,
  optionalText,
  pagination,
  requiredText,
  validateKeys,
  uuid,
  withOrganizationLock,
} from '../common.js'
import { effectivePlan, nextPlanForLimit } from '../billing/limits.js'

const managers = [MembershipRole.OWNER, MembershipRole.ADMIN, MembershipRole.MANAGER]
const editable = [MembershipRole.OWNER, MembershipRole.ADMIN, MembershipRole.MANAGER]

function visibleProjectWhere(organizationId: string, membershipId: string, role: MembershipRole) {
  if (role !== MembershipRole.MEMBER) return { organizationId }
  return {
    organizationId,
    OR: [
      { assignments: { some: { membershipId } } },
      { tasks: { some: { assigneeMembershipId: membershipId } } },
    ],
  }
}

async function validateAssignees(
  database: PrismaClient | Prisma.TransactionClient,
  organizationId: string,
  membershipIds: string[],
): Promise<void> {
  if (new Set(membershipIds).size !== membershipIds.length) {
    fail(400, 'INVALID_INPUT', 'Assignment list contains duplicate members')
  }
  if (!membershipIds.length) return
  const count = await database.membership.count({
    where: {
      id: { in: membershipIds },
      organizationId,
      status: MembershipStatus.ACTIVE,
    },
  })
  if (count !== membershipIds.length) fail(400, 'INVALID_INPUT', 'All assignees must be active members of this organization')
}

async function assertProjectCapacity(
  transaction: Prisma.TransactionClient,
  organizationId: string,
): Promise<void> {
  const subscription = await transaction.subscription.findUnique({
    where: { organizationId },
    include: { plan: true },
  })
  if (!subscription) fail(503, 'SUBSCRIPTION_NOT_CONFIGURED', 'Organization plan is not configured')
  const plan = await effectivePlan(transaction, subscription)
  if (plan.projectLimit === null) return
  const activeProjects = await transaction.project.count({
    where: { organizationId, status: ProjectStatus.ACTIVE },
  })
  if (activeProjects >= plan.projectLimit) {
    const upgradePlan = await nextPlanForLimit(transaction, 'projects', plan.projectLimit)
    const guidance = upgradePlan ? ` Upgrade to ${upgradePlan} to create more projects.` : ''
    fail(
      409,
      'PROJECT_LIMIT_REACHED',
      `The ${plan.name} plan's active project limit has been reached (${activeProjects}/${plan.projectLimit}).${guidance}`,
      { currentPlan: plan.name, usage: activeProjects, limit: plan.projectLimit, ...(upgradePlan ? { upgradePlan } : {}) },
    )
  }
}

export function createProjectsRouter(database: PrismaClient = prisma): Router {
  const router = Router()
  router.use(authenticateWorkspace(database))

  router.get('/', async (request, response) => {
    const actor = context(response)
    const { page, pageSize, skip } = pagination(request)
    const visibleWhere = visibleProjectWhere(actor.organizationId, actor.membershipId, actor.role)
    const rawQuery = request.query.q
    if (rawQuery !== undefined && (typeof rawQuery !== 'string' || rawQuery.trim().length > 200)) {
      fail(400, 'INVALID_INPUT', 'q must be a string of at most 200 characters')
    }
    const query = typeof rawQuery === 'string' ? rawQuery.trim() : ''
    if (request.query.status !== undefined && !Object.values(ProjectStatus).includes(request.query.status as ProjectStatus)) {
      fail(400, 'INVALID_INPUT', 'status has an invalid value')
    }
    const where: Prisma.ProjectWhereInput = {
      ...visibleWhere,
      ...(request.query.status ? { status: request.query.status as ProjectStatus } : {}),
      ...(query ? { AND: [{ OR: [
        { name: { contains: query, mode: Prisma.QueryMode.insensitive } },
        { description: { contains: query, mode: Prisma.QueryMode.insensitive } },
      ] }] } : {}),
    }
    const [items, total] = await Promise.all([
      database.project.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip,
        take: pageSize,
        include: {
          assignments: {
            where: actor.role === MembershipRole.MEMBER ? { membershipId: actor.membershipId } : undefined,
            select: { membershipId: true },
          },
          _count: {
            select: {
              tasks: actor.role === MembershipRole.MEMBER
                ? { where: { assigneeMembershipId: actor.membershipId } }
                : true,
            },
          },
        },
      }),
      database.project.count({ where }),
    ])
    response.json({ items, page, pageSize, total })
  })

  router.post('/', requireRoles(...managers), async (request, response) => {
    const actor = context(response)
    const input = bodyRecord(request)
    validateKeys(input, ['name', 'description'])
    const name = requiredText(input.name, 'name', 160)
    const description = optionalText(input.description, 'description', 5_000)
    const project = await database.$transaction(async (transaction) => withOrganizationLock(
      transaction,
      actor.organizationId,
      async () => {
        await assertProjectCapacity(transaction, actor.organizationId)
        const created = await transaction.project.create({
          data: {
            organizationId: actor.organizationId,
            name,
            ...(description !== undefined ? { description } : {}),
          },
        })
        await audit(transaction, actor, 'PROJECT_CREATED', 'Project', created.id)
        return created
      },
    ))
    response.status(201).json({ item: project })
  })

  router.get('/:projectId', async (request, response) => {
    const actor = context(response)
    const projectId = uuid(request.params.projectId, 'projectId')
    const project = await database.project.findFirst({
      where: { id: projectId, ...visibleProjectWhere(actor.organizationId, actor.membershipId, actor.role) },
      include: {
        assignments: {
          where: actor.role === MembershipRole.MEMBER ? { membershipId: actor.membershipId } : undefined,
          include: { membership: { include: { user: { select: { id: true, name: true, email: true } } } } },
        },
        _count: {
          select: {
            tasks: actor.role === MembershipRole.MEMBER
              ? { where: { assigneeMembershipId: actor.membershipId } }
              : true,
          },
        },
      },
    })
    if (!project) fail(404, 'PROJECT_NOT_FOUND', 'Project not found')
    response.json({ item: project })
  })

  router.patch('/:projectId', requireRoles(...editable), async (request, response) => {
    const actor = context(response)
    const projectId = uuid(request.params.projectId, 'projectId')
    const input = bodyRecord(request)
    validateKeys(input, ['name', 'description', 'status', 'assignedMembershipIds'])
    const data: Prisma.ProjectUpdateInput = {}
    if (input.name !== undefined) data.name = requiredText(input.name, 'name', 160)
    if (input.description !== undefined) data.description = optionalText(input.description, 'description', 5_000)
    if (input.status !== undefined) {
      const status = enumValue(input.status, Object.values(ProjectStatus), 'status')
      data.status = status
      data.archivedAt = status === ProjectStatus.ARCHIVED ? new Date() : null
    }

    let assignedMembershipIds: string[] | undefined
    if (input.assignedMembershipIds !== undefined) {
      if (!Array.isArray(input.assignedMembershipIds)) fail(400, 'INVALID_INPUT', 'assignedMembershipIds must be an array')
      assignedMembershipIds = input.assignedMembershipIds.map((id) => uuid(id, 'assignedMembershipIds item'))
    }
    if (!Object.keys(data).length && assignedMembershipIds === undefined) {
      fail(400, 'INVALID_INPUT', 'At least one project field is required')
    }

    const project = await database.$transaction(async (transaction) => withOrganizationLock(
      transaction,
      actor.organizationId,
      async () => {
      const existing = await transaction.project.findUnique({
        where: { id_organizationId: { id: projectId, organizationId: actor.organizationId } },
        select: { id: true, status: true },
      })
      if (!existing) fail(404, 'PROJECT_NOT_FOUND', 'Project not found')
      if (data.status === ProjectStatus.ACTIVE && existing.status !== ProjectStatus.ACTIVE) {
        await assertProjectCapacity(transaction, actor.organizationId)
      }
      if (assignedMembershipIds !== undefined) {
        await validateAssignees(transaction, actor.organizationId, assignedMembershipIds)
      }
      const updated = await transaction.project.update({
        where: { id_organizationId: { id: projectId, organizationId: actor.organizationId } },
        data,
      })
      if (assignedMembershipIds !== undefined) {
        await transaction.projectAssignment.deleteMany({ where: { projectId, organizationId: actor.organizationId } })
        if (assignedMembershipIds.length) {
          await transaction.projectAssignment.createMany({
            data: assignedMembershipIds.map((membershipId) => ({
              organizationId: actor.organizationId,
              projectId,
              membershipId,
            })),
          })
        }
      }
      await audit(transaction, actor, 'PROJECT_UPDATED', 'Project', projectId, {
        assignmentListReplaced: assignedMembershipIds !== undefined,
      })
      return updated
      },
    ))
    response.json({ item: project })
  })

  router.put('/:projectId/members', requireRoles(...editable), async (request, response) => {
    const actor = context(response)
    const projectId = uuid(request.params.projectId, 'projectId')
    const input = bodyRecord(request)
    validateKeys(input, ['membershipIds'])
    if (!Array.isArray(input.membershipIds)) fail(400, 'INVALID_INPUT', 'membershipIds must be an array')
    const membershipIds = input.membershipIds.map((id) => uuid(id, 'membershipIds item'))
    await database.$transaction(async (transaction) => {
      const project = await transaction.project.findUnique({
        where: { id_organizationId: { id: projectId, organizationId: actor.organizationId } },
        select: { id: true },
      })
      if (!project) fail(404, 'PROJECT_NOT_FOUND', 'Project not found')
      await validateAssignees(transaction, actor.organizationId, membershipIds)
      await transaction.projectAssignment.deleteMany({ where: { projectId, organizationId: actor.organizationId } })
      if (membershipIds.length) {
        await transaction.projectAssignment.createMany({
          data: membershipIds.map((membershipId) => ({
            organizationId: actor.organizationId,
            projectId,
            membershipId,
          })),
        })
      }
      await audit(transaction, actor, 'PROJECT_ASSIGNMENTS_REPLACED', 'Project', projectId, {
        assignmentCount: membershipIds.length,
      })
    })
    response.status(204).end()
  })

  router.post('/:projectId/archive', requireRoles(...editable), async (request, response) => {
    const actor = context(response)
    const projectId = uuid(request.params.projectId, 'projectId')
    const project = await database.$transaction(async (transaction) => {
      const existing = await transaction.project.findUnique({
        where: { id_organizationId: { id: projectId, organizationId: actor.organizationId } },
        select: { id: true, status: true },
      })
      if (!existing) fail(404, 'PROJECT_NOT_FOUND', 'Project not found')
      if (existing.status === ProjectStatus.ARCHIVED) return existing
      const archived = await transaction.project.update({
        where: { id_organizationId: { id: projectId, organizationId: actor.organizationId } },
        data: { status: ProjectStatus.ARCHIVED, archivedAt: new Date() },
      })
      await audit(transaction, actor, 'PROJECT_ARCHIVED', 'Project', projectId)
      return archived
    })
    response.json({ item: project })
  })

  return router
}
