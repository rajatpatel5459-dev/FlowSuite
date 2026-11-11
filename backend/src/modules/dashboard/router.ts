import { MembershipRole, Prisma, TaskStatus, type PrismaClient } from '@prisma/client'
import { Router } from 'express'
import { prisma } from '../../lib/prisma.js'
import { authenticateWorkspace } from '../../middleware/auth.js'
import { context } from '../common.js'

function projectScope(actor: ReturnType<typeof context>): Prisma.ProjectWhereInput {
  if (actor.role !== MembershipRole.MEMBER) return { organizationId: actor.organizationId }
  return {
    organizationId: actor.organizationId,
    OR: [
      { assignments: { some: { membershipId: actor.membershipId } } },
      { tasks: { some: { assigneeMembershipId: actor.membershipId } } },
    ],
  }
}

export function createDashboardRouter(database: PrismaClient = prisma): Router {
  const router = Router()
  router.use(authenticateWorkspace(database))

  router.get('/', async (_request, response) => {
    const actor = context(response)
    const taskWhere: Prisma.TaskWhereInput = actor.role === MembershipRole.MEMBER
      ? { organizationId: actor.organizationId, assigneeMembershipId: actor.membershipId }
      : { organizationId: actor.organizationId }
    const activityWhere = actor.role === MembershipRole.OWNER || actor.role === MembershipRole.ADMIN
      ? { organizationId: actor.organizationId }
      : { organizationId: actor.organizationId, actorMembershipId: actor.membershipId }

    const [activeProjects, tasksByStatus, projects, customers, recentActivity] = await Promise.all([
      database.project.count({ where: { ...projectScope(actor), status: 'ACTIVE' } }),
      database.task.groupBy({ by: ['status'], where: taskWhere, _count: { _all: true } }),
      database.project.findMany({
        where: { ...projectScope(actor), status: 'ACTIVE' },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        take: 5,
        include: { _count: { select: { tasks: true } } },
      }),
      actor.role === MembershipRole.MEMBER
        ? Promise.resolve(null)
        : database.customer.count({ where: { organizationId: actor.organizationId, archivedAt: null } }),
      database.auditLog.findMany({
        where: activityWhere,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 5,
        select: {
          id: true,
          action: true,
          targetType: true,
          targetId: true,
          actorName: true,
          createdAt: true,
        },
      }),
    ])

    const taskCounts = Object.fromEntries(Object.values(TaskStatus).map((status) => [status, 0])) as Record<TaskStatus, number>
    for (const row of tasksByStatus) taskCounts[row.status] = row._count._all
    let projectTaskCounts = new Map<string, number>()
    if (actor.role === MembershipRole.MEMBER && projects.length) {
      const assignedTaskCounts = await database.task.groupBy({
        by: ['projectId'],
        where: {
          organizationId: actor.organizationId,
          assigneeMembershipId: actor.membershipId,
          projectId: { in: projects.map((project) => project.id) },
        },
        _count: { _all: true },
      })
      projectTaskCounts = new Map(assignedTaskCounts.map((row) => [row.projectId, row._count._all]))
    }

    response.json({
      metrics: {
        activeProjects,
        tasks: taskCounts,
        activeCustomers: customers,
      },
      projectSummary: projects.map((project) => ({
        id: project.id,
        name: project.name,
        status: project.status,
        taskCount: actor.role === MembershipRole.MEMBER
          ? projectTaskCounts.get(project.id) ?? 0
          : project._count.tasks,
      })),
      recentActivity,
    })
  })

  return router
}
