import { MembershipRole, MembershipStatus, Prisma, ProjectStatus, TaskStatus, type PrismaClient } from '@prisma/client'
import { Router } from 'express'
import { prisma } from '../../lib/prisma.js'
import { authenticateWorkspace, requireRoles } from '../../middleware/auth.js'
import {
  audit,
  bodyRecord,
  context,
  ensureProject,
  enumValue,
  fail,
  optionalDate,
  optionalText,
  pagination,
  requiredText,
  validateKeys,
  uuid,
} from '../common.js'

const taskManagers = [MembershipRole.OWNER, MembershipRole.ADMIN, MembershipRole.MANAGER]
const taskCreators = [MembershipRole.OWNER, MembershipRole.MANAGER]

function taskScope(actor: ReturnType<typeof context>) {
  return actor.role === MembershipRole.MEMBER
    ? { organizationId: actor.organizationId, assigneeMembershipId: actor.membershipId }
    : { organizationId: actor.organizationId }
}

async function ensureProjectVisible(
  database: PrismaClient,
  actor: ReturnType<typeof context>,
  projectId: string,
): Promise<void> {
  const where: Prisma.ProjectWhereInput = actor.role === MembershipRole.MEMBER
    ? {
      id: projectId,
      organizationId: actor.organizationId,
      OR: [
        { assignments: { some: { membershipId: actor.membershipId } } },
        { tasks: { some: { assigneeMembershipId: actor.membershipId } } },
      ],
    }
    : { id: projectId, organizationId: actor.organizationId }
  const project = await database.project.findFirst({ where, select: { id: true } })
  if (!project) fail(404, 'PROJECT_NOT_FOUND', 'Project not found')
}

async function validateAssignee(
  database: PrismaClient | Prisma.TransactionClient,
  organizationId: string,
  membershipId: string | null | undefined,
): Promise<void> {
  if (!membershipId) return
  const count = await database.membership.count({
    where: { id: membershipId, organizationId, status: MembershipStatus.ACTIVE },
  })
  if (count !== 1) fail(400, 'INVALID_INPUT', 'Assignee must be an active member of this organization')
}

function taskFields(input: Record<string, unknown>, role: MembershipRole) {
  const allowed = role === MembershipRole.MEMBER
    ? ['status']
    : ['title', 'description', 'dueAt', 'status', 'assigneeMembershipId']
  validateKeys(input, allowed)

  const data: Prisma.TaskUncheckedUpdateInput = {}
  if (input.title !== undefined) data.title = requiredText(input.title, 'title', 240)
  if (input.description !== undefined) data.description = optionalText(input.description, 'description', 5_000)
  if (input.dueAt !== undefined) data.dueAt = optionalDate(input.dueAt, 'dueAt')
  if (input.status !== undefined) data.status = enumValue(input.status, Object.values(TaskStatus), 'status')
  if (input.assigneeMembershipId !== undefined) {
    if (input.assigneeMembershipId !== null) uuid(input.assigneeMembershipId, 'assigneeMembershipId')
    data.assigneeMembershipId = input.assigneeMembershipId as string | null
  }
  if (!Object.keys(data).length) fail(400, 'INVALID_INPUT', 'At least one task field is required')
  return data
}

export function createTasksRouter(database: PrismaClient = prisma): Router {
  const router = Router()
  router.use(authenticateWorkspace(database))

  router.get('/tasks', async (request, response) => {
    const actor = context(response)
    const { page, pageSize, skip } = pagination(request)
    const where: Prisma.TaskWhereInput = { ...taskScope(actor) }
    if (request.query.projectId !== undefined) where.projectId = uuid(request.query.projectId, 'projectId')
    if (request.query.status !== undefined) where.status = enumValue(request.query.status, Object.values(TaskStatus), 'status')
    const rawQuery = request.query.q
    if (rawQuery !== undefined && (typeof rawQuery !== 'string' || rawQuery.trim().length > 200)) {
      fail(400, 'INVALID_INPUT', 'q must be a string of at most 200 characters')
    }
    const query = typeof rawQuery === 'string' ? rawQuery.trim() : ''
    if (query) {
      where.AND = [{ OR: [
        { title: { contains: query, mode: Prisma.QueryMode.insensitive } },
        { project: { name: { contains: query, mode: Prisma.QueryMode.insensitive } } },
        { assignee: { user: { name: { contains: query, mode: Prisma.QueryMode.insensitive } } } },
      ] }]
    }
    const [items, total] = await Promise.all([
      database.task.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip,
        take: pageSize,
        include: {
          project: { select: { id: true, name: true, status: true } },
          assignee: { include: { user: { select: { id: true, name: true } } } },
        },
      }),
      database.task.count({ where }),
    ])
    response.json({ items, page, pageSize, total })
  })

  router.get('/tasks/:taskId', async (request, response) => {
    const actor = context(response)
    const taskId = uuid(request.params.taskId, 'taskId')
    const task = await database.task.findFirst({
      where: { id: taskId, ...taskScope(actor) },
      include: {
        project: { select: { id: true, name: true, status: true } },
        assignee: { include: { user: { select: { id: true, name: true } } } },
      },
    })
    if (!task) fail(404, 'TASK_NOT_FOUND', 'Task not found')
    response.json({ item: task })
  })

  router.get('/projects/:projectId/tasks', async (request, response) => {
    const actor = context(response)
    const projectId = uuid(request.params.projectId, 'projectId')
    const { page, pageSize, skip } = pagination(request)
    await ensureProjectVisible(database, actor, projectId)
    const where: Prisma.TaskWhereInput = { projectId, ...taskScope(actor) }
    const [items, total] = await Promise.all([
      database.task.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip, take: pageSize }),
      database.task.count({ where }),
    ])
    response.json({ items, page, pageSize, total })
  })

  router.post('/projects/:projectId/tasks', requireRoles(...taskCreators), async (request, response) => {
    const actor = context(response)
    const projectId = uuid(request.params.projectId, 'projectId')
    const input = bodyRecord(request)
    validateKeys(input, ['title', 'description', 'dueAt', 'assigneeMembershipId'])
    const title = requiredText(input.title, 'title', 240)
    const description = optionalText(input.description, 'description', 5_000)
    const dueAt = optionalDate(input.dueAt, 'dueAt')
    let assigneeMembershipId: string | null | undefined
    if (input.assigneeMembershipId !== undefined) {
      assigneeMembershipId = input.assigneeMembershipId === null
        ? null
        : uuid(input.assigneeMembershipId, 'assigneeMembershipId')
    }
    const task = await database.$transaction(async (transaction) => {
      const project = await ensureProject(transaction, actor.organizationId, projectId)
      if (project.status === ProjectStatus.ARCHIVED) fail(409, 'PROJECT_ARCHIVED', 'Tasks cannot be added to an archived project')
      if (assigneeMembershipId) {
        await validateAssignee(transaction, actor.organizationId, assigneeMembershipId)
      }
      const created = await transaction.task.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          title,
          ...(description !== undefined ? { description } : {}),
          ...(dueAt !== undefined ? { dueAt } : {}),
          ...(assigneeMembershipId !== undefined ? { assigneeMembershipId } : {}),
        },
      })
      await audit(transaction, actor, 'TASK_CREATED', 'Task', created.id)
      return created
    })
    response.status(201).json({ item: task })
  })

  router.patch('/tasks/:taskId', async (request, response) => {
    const actor = context(response)
    const taskId = uuid(request.params.taskId, 'taskId')
    if (actor.role === MembershipRole.MEMBER) {
      const input = bodyRecord(request)
      const data = taskFields(input, actor.role)
      if (input.status === undefined) fail(400, 'INVALID_INPUT', 'Members may only update task status')
      const task = await database.$transaction(async (transaction) => {
        const changed = await transaction.task.updateMany({
          where: { id: taskId, organizationId: actor.organizationId, assigneeMembershipId: actor.membershipId },
          data: { status: data.status },
        })
        if (!changed.count) fail(404, 'TASK_NOT_FOUND', 'Task not found')
        await audit(transaction, actor, 'TASK_STATUS_UPDATED', 'Task', taskId, {
          status: data.status as string,
        })
        return transaction.task.findFirst({ where: { id: taskId, organizationId: actor.organizationId } })
      })
      response.json({ item: task })
      return
    }

    if (!taskManagers.includes(actor.role)) fail(403, 'FORBIDDEN', 'Insufficient organization role')
    const input = bodyRecord(request)
    const data = taskFields(input, actor.role)
    if (input.assigneeMembershipId !== undefined) {
      if (actor.role !== MembershipRole.OWNER && actor.role !== MembershipRole.MANAGER) {
        fail(403, 'FORBIDDEN', 'Only Owners and Managers may assign tasks')
      }
    }
    const task = await database.$transaction(async (transaction) => {
      const existing = await transaction.task.findUnique({
        where: { id_organizationId: { id: taskId, organizationId: actor.organizationId } },
        select: { id: true },
      })
      if (!existing) fail(404, 'TASK_NOT_FOUND', 'Task not found')
      if (input.assigneeMembershipId !== undefined) {
        await validateAssignee(transaction, actor.organizationId, input.assigneeMembershipId as string | null)
      }
      const updated = await transaction.task.update({
        where: { id_organizationId: { id: taskId, organizationId: actor.organizationId } },
        data,
      })
      await audit(transaction, actor, 'TASK_UPDATED', 'Task', taskId)
      return updated
    })
    response.json({ item: task })
  })

  return router
}
