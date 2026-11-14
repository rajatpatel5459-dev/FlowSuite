import { randomUUID } from 'node:crypto'
import bcrypt from 'bcrypt'
import express from 'express'
import { MembershipRole, MembershipStatus, PrismaClient, TaskStatus, UsageMetric } from '@prisma/client'
import request from 'supertest'
import Stripe from 'stripe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { seedDefaultPlans } from '../../prisma/seed-plans.js'
import { createOpaqueToken, hashOpaqueToken, signAccessToken } from '../auth/security.js'
import { createCustomersRouter } from './customers/router.js'
import { createAuditLogRouter } from './audit/router.js'
import { createDashboardRouter } from './dashboard/router.js'
import { createBillingRouter, createEntitlementRouter } from './billing/router.js'
import { createOrganizationsRouter } from './organizations/router.js'
import { createProjectsRouter } from './projects/router.js'
import { createTasksRouter } from './tasks/router.js'
import { currentBillingPeriod } from './billing/limits.js'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (process.env.CI === 'true' && !testDatabaseUrl) {
  throw new Error('Refusing to skip module integration tests in CI without TEST_DATABASE_URL')
}
if (testDatabaseUrl) {
  const databaseName = decodeURIComponent(new URL(testDatabaseUrl).pathname.slice(1))
  if (!databaseName.endsWith('_test')) {
    throw new Error('Refusing feature integration tests unless TEST_DATABASE_URL database name ends in _test')
  }
  if (process.env.DATABASE_URL === testDatabaseUrl) {
    throw new Error('Refusing feature integration tests when TEST_DATABASE_URL matches DATABASE_URL')
  }
}

const integration = testDatabaseUrl ? describe : describe.skip
const database = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl ?? 'postgresql://test:test@localhost:5432/flowsuite_test' } },
})
const previousJwtSecret = process.env.JWT_SECRET
const previousWebOrigin = process.env.WEB_ORIGIN
const testJwtSecret = 'phase2-integration-test-jwt-secret-at-least-32-bytes'
let capturedInvitationUrl = ''
const testStripe = new Stripe('sk_test_modules_integration')

function createTestApp() {
  const app = express()
  app.use(express.json())
  app.use('/v1', createOrganizationsRouter(database, {
    deliverInvitationEmail: async ({ invitationUrl }) => { capturedInvitationUrl = invitationUrl },
  }))
  app.use('/v1/billing', createBillingRouter(database, () => testStripe))
  app.use('/v1/analytics', createEntitlementRouter(database))
  app.use('/v1/audit-logs', createAuditLogRouter(database))
  app.use('/v1', createTasksRouter(database))
  app.use('/v1/dashboard', createDashboardRouter(database))
  app.use('/v1/projects', createProjectsRouter(database))
  app.use('/v1/customers', createCustomersRouter(database))
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    const status = typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
      ? error.status
      : 500
    const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'INTERNAL_ERROR'
    response.status(status).json({ error: { code, message: error instanceof Error ? error.message : 'Unexpected error' } })
  })
  return app
}

async function createActor(role = MembershipRole.OWNER) {
  const suffix = randomUUID()
  const organization = await database.organization.create({ data: { name: `Integration ${suffix}` } })
  const user = await database.user.create({
    data: {
      name: `Actor ${suffix}`,
      email: `${suffix}@example.test`,
      passwordHash: 'not-used-by-bearer-tests',
    },
  })
  const membership = await database.membership.create({
    data: { organizationId: organization.id, userId: user.id, role, status: MembershipStatus.ACTIVE },
    include: { organization: true, user: true },
  })
  const plan = await database.plan.findUniqueOrThrow({ where: { name: 'Free' } })
  await database.subscription.create({
    data: { organizationId: organization.id, planId: plan.id },
  })
  return {
    organization,
    user,
    membership,
    authorization: `Bearer ${signAccessToken(user.id)}`,
  }
}

async function createMember(organizationId: string, role = MembershipRole.MEMBER) {
  const suffix = randomUUID()
  const user = await database.user.create({
    data: { name: `Member ${suffix}`, email: `${suffix}@example.test`, passwordHash: 'not-used-by-bearer-tests' },
  })
  const membership = await database.membership.create({
    data: { organizationId, userId: user.id, role, status: MembershipStatus.ACTIVE },
  })
  return { user, membership, authorization: `Bearer ${signAccessToken(user.id)}` }
}

async function createProject(organizationId: string) {
  return database.project.create({ data: { organizationId, name: `Project ${randomUUID()}` } })
}

integration('Phase 2 tenant APIs', () => {
  let app: express.Express

  beforeAll(async () => {
    process.env.JWT_SECRET = testJwtSecret
    process.env.WEB_ORIGIN = 'http://localhost:5173'
    await database.$connect()
    await seedDefaultPlans(database)
    app = createTestApp()
  })

  afterAll(async () => {
    await database.$disconnect()
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET
    else process.env.JWT_SECRET = previousJwtSecret
    if (previousWebOrigin === undefined) delete process.env.WEB_ORIGIN
    else process.env.WEB_ORIGIN = previousWebOrigin
  })

  it('restricts audit history to Owner/Admin and filters paginated results within the active organization', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const admin = await createMember(owner.organization.id, MembershipRole.ADMIN)
    const manager = await createMember(owner.organization.id, MembershipRole.MANAGER)
    const member = await createMember(owner.organization.id, MembershipRole.MEMBER)
    const now = Date.now()
    const records = [
      { action: 'PROJECT_CREATED', targetType: 'Project', targetId: 'project-first', createdAt: new Date(now - 2_000) },
      { action: 'PROJECT_CREATED', targetType: 'Project', targetId: 'project-second', createdAt: new Date(now - 1_000) },
      { action: 'CUSTOMER_CREATED', targetType: 'Customer', targetId: 'customer-first', createdAt: new Date(now) },
    ]
    for (const record of records) {
      await database.auditLog.create({
        data: {
          organizationId: owner.organization.id,
          organizationName: owner.organization.name,
          actorMembershipId: owner.membership.id,
          actorUserId: owner.user.id,
          actorName: owner.user.name,
          actorEmail: owner.user.email,
          actorRole: MembershipRole.OWNER,
          ...record,
          metadata: { source: 'integration-test' },
        },
      })
    }
    await database.auditLog.create({
      data: {
        organizationId: otherOwner.organization.id,
        organizationName: otherOwner.organization.name,
        actorMembershipId: otherOwner.membership.id,
        actorUserId: otherOwner.user.id,
        actorName: otherOwner.user.name,
        actorEmail: otherOwner.user.email,
        actorRole: MembershipRole.OWNER,
        action: 'PROJECT_CREATED',
        targetType: 'Project',
        targetId: 'foreign-project',
      },
    })

    const page = await request(app).get('/v1/audit-logs?action=PROJECT_CREATED&targetType=Project&pageSize=1')
      .set('Authorization', admin.authorization).expect(200)
    expect(page.body).toMatchObject({ page: 1, pageSize: 1, total: 2 })
    expect(page.body.items).toHaveLength(1)
    expect(page.body.items[0]).toMatchObject({
      action: 'PROJECT_CREATED',
      targetId: 'project-second',
      actorName: owner.user.name,
      actorRole: MembershipRole.OWNER,
      metadata: { source: 'integration-test' },
    })

    const secondPage = await request(app).get('/v1/audit-logs?action=PROJECT_CREATED&targetType=Project&page=2&pageSize=1')
      .set('Authorization', owner.authorization).expect(200)
    expect(secondPage.body.items[0].targetId).toBe('project-first')

    await request(app).get('/v1/audit-logs').set('Authorization', manager.authorization).expect(403)
    await request(app).get('/v1/audit-logs').set('Authorization', member.authorization).expect(403)
    await request(app).get('/v1/audit-logs').expect(401)
    const foreignActorFilter = await request(app).get(`/v1/audit-logs?actor=${encodeURIComponent(otherOwner.user.email)}`)
      .set('Authorization', owner.authorization).expect(200)
    expect(foreignActorFilter.body).toMatchObject({ total: 0, items: [] })
    await request(app).get('/v1/audit-logs?from=not-a-date').set('Authorization', owner.authorization).expect(400)
    await request(app).get('/v1/audit-logs?to=2026-01-01&from=2026-02-01')
      .set('Authorization', owner.authorization).expect(400)
  })

  it('scopes project reads and writes to the authenticated organization and enforces project roles', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const foreignProject = await createProject(otherOwner.organization.id)

    await request(app).get(`/v1/projects/${foreignProject.id}`).set('Authorization', owner.authorization).expect(404)
    await request(app).patch(`/v1/projects/${foreignProject.id}`)
      .set('Authorization', owner.authorization).send({ name: 'Cross tenant' }).expect(404)
    await request(app).post(`/v1/projects/${foreignProject.id}/archive`)
      .set('Authorization', owner.authorization).expect(404)

    const member = await createMember(owner.organization.id)
    await request(app).post('/v1/projects').set('Authorization', member.authorization)
      .send({ name: 'Forbidden project' }).expect(403)
    await request(app).post('/v1/projects').set('Authorization', owner.authorization)
      .send({ name: 'Owner project' }).expect(201)
  })


  it('enforces Admin, Manager, and Member project access across organization boundaries', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const admin = await createMember(owner.organization.id, MembershipRole.ADMIN)
    const manager = await createMember(owner.organization.id, MembershipRole.MANAGER)
    const member = await createMember(owner.organization.id, MembershipRole.MEMBER)
    const ownProject = await createProject(owner.organization.id)
    const adminForeignProject = await createProject(otherOwner.organization.id)
    const managerForeignProject = await createProject(otherOwner.organization.id)
    const memberForeignProject = await createProject(otherOwner.organization.id)

    await request(app).get('/v1/projects/' + ownProject.id).set('Authorization', admin.authorization).expect(200)
    await request(app).patch('/v1/projects/' + ownProject.id).set('Authorization', admin.authorization).send({ name: 'Updated by Admin' }).expect(200)
    await request(app).post('/v1/projects/' + ownProject.id + '/archive').set('Authorization', admin.authorization).expect(200)

    const managerProject = await createProject(owner.organization.id)
    await request(app).get('/v1/projects/' + managerProject.id).set('Authorization', manager.authorization).expect(200)
    await request(app).patch('/v1/projects/' + managerProject.id).set('Authorization', manager.authorization).send({ name: 'Updated by Manager' }).expect(200)
    await request(app).post('/v1/projects/' + managerProject.id + '/archive').set('Authorization', manager.authorization).expect(200)

    for (const [actor, foreignProject] of [[admin, adminForeignProject], [manager, managerForeignProject]] as const) {
      await request(app).get('/v1/projects/' + foreignProject.id).set('Authorization', actor.authorization).expect(404)
      await request(app).patch('/v1/projects/' + foreignProject.id).set('Authorization', actor.authorization).send({ name: 'Cross-tenant update' }).expect(404)
      await request(app).post('/v1/projects/' + foreignProject.id + '/archive').set('Authorization', actor.authorization).expect(404)
      await request(app).put('/v1/projects/' + foreignProject.id + '/members').set('Authorization', actor.authorization).send({ membershipIds: [] }).expect(404)
    }

    await request(app).post('/v1/projects/' + managerProject.id + '/archive').set('Authorization', member.authorization).expect(403)
    await request(app).patch('/v1/projects/' + ownProject.id).set('Authorization', member.authorization).send({ name: 'Member update attempt' }).expect(403)
    await request(app).put('/v1/projects/' + ownProject.id + '/members').set('Authorization', member.authorization).send({ membershipIds: [] }).expect(403)
    await request(app).get('/v1/projects/' + memberForeignProject.id).set('Authorization', member.authorization).expect(404)
  })

  it('scopes project, task, and customer collection lists to the active organization and Member visibility', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const admin = await createMember(owner.organization.id, MembershipRole.ADMIN)
    const manager = await createMember(owner.organization.id, MembershipRole.MANAGER)
    const member = await createMember(owner.organization.id, MembershipRole.MEMBER)
    const assignedProject = await createProject(owner.organization.id)
    const taskProject = await createProject(owner.organization.id)
    const hiddenProject = await createProject(owner.organization.id)
    const foreignProject = await createProject(otherOwner.organization.id)
    await database.projectAssignment.create({
      data: { organizationId: owner.organization.id, projectId: assignedProject.id, membershipId: member.membership.id },
    })
    const assignedTask = await database.task.create({
      data: {
        organizationId: owner.organization.id,
        projectId: taskProject.id,
        assigneeMembershipId: member.membership.id,
        title: 'Organization A assigned task',
      },
    })
    const unassignedTask = await database.task.create({
      data: { organizationId: owner.organization.id, projectId: hiddenProject.id, title: 'Organization A unassigned task' },
    })
    const foreignTask = await database.task.create({
      data: { organizationId: otherOwner.organization.id, projectId: foreignProject.id, title: 'Organization B task' },
    })
    const customer = await database.customer.create({ data: { organizationId: owner.organization.id, name: 'Organization A customer' } })
    const foreignCustomer = await database.customer.create({
      data: { organizationId: otherOwner.organization.id, name: 'Organization B customer' },
    })

    const managers = [owner, admin, manager]
    for (const actor of managers) {
      const projects = await request(app).get('/v1/projects').set('Authorization', actor.authorization).expect(200)
      expect(projects.body.items.map((item: { id: string }) => item.id).sort()).toEqual(
        [assignedProject.id, taskProject.id, hiddenProject.id].sort(),
      )
      const tasks = await request(app).get('/v1/tasks').set('Authorization', actor.authorization).expect(200)
      expect(tasks.body.items.map((item: { id: string }) => item.id).sort()).toEqual(
        [assignedTask.id, unassignedTask.id].sort(),
      )
      expect(projects.body.items.map((item: { id: string }) => item.id)).not.toContain(foreignProject.id)
      expect(tasks.body.items.map((item: { id: string }) => item.id)).not.toContain(foreignTask.id)
    }

    const memberProjects = await request(app).get('/v1/projects').set('Authorization', member.authorization).expect(200)
    expect(memberProjects.body.items.map((item: { id: string }) => item.id).sort())
      .toEqual([assignedProject.id, taskProject.id].sort())
    const memberTasks = await request(app).get('/v1/tasks').set('Authorization', member.authorization).expect(200)
    expect(memberTasks.body.items.map((item: { id: string }) => item.id)).toEqual([assignedTask.id])
    expect(memberTasks.body.items.map((item: { id: string }) => item.id)).not.toContain(foreignTask.id)

    const customers = await request(app).get('/v1/customers').set('Authorization', owner.authorization).expect(200)
    expect(customers.body.items.map((item: { id: string }) => item.id)).toEqual([customer.id])
    expect(customers.body.items.map((item: { id: string }) => item.id)).not.toContain(foreignCustomer.id)
    await request(app).get('/v1/customers').set('Authorization', member.authorization).expect(403)
  })

  it('filters and paginates project, task, and customer lists within tenant scope and stable ordering', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const olderProject = await createProject(owner.organization.id)
    const newerProject = await createProject(owner.organization.id)
    const foreignProject = await createProject(otherOwner.organization.id)
    const oldDate = new Date('2025-01-01T00:00:00.000Z')
    const newDate = new Date('2025-02-01T00:00:00.000Z')
    await database.project.update({ where: { id_organizationId: { id: olderProject.id, organizationId: owner.organization.id } }, data: { name: 'Pagination Launch Alpha', updatedAt: oldDate } })
    await database.project.update({ where: { id_organizationId: { id: newerProject.id, organizationId: owner.organization.id } }, data: { name: 'Pagination Launch Beta', updatedAt: newDate } })
    await database.project.update({ where: { id_organizationId: { id: foreignProject.id, organizationId: otherOwner.organization.id } }, data: { name: 'Pagination Launch Foreign' } })
    const projectPage = await request(app).get('/v1/projects?q=Pagination%20Launch&status=ACTIVE&page=1&pageSize=1')
      .set('Authorization', owner.authorization).expect(200)
    expect(projectPage.body).toMatchObject({ page: 1, pageSize: 1, total: 2 })
    expect(projectPage.body.items.map((item: { id: string }) => item.id)).toEqual([newerProject.id])
    const lastProjectPage = await request(app).get('/v1/projects?q=Pagination%20Launch&status=ACTIVE&page=2&pageSize=1')
      .set('Authorization', owner.authorization).expect(200)
    expect(lastProjectPage.body.items.map((item: { id: string }) => item.id)).toEqual([olderProject.id])
    await request(app).get('/v1/projects?page=10001').set('Authorization', owner.authorization).expect(400)

    const oldTask = await database.task.create({ data: { organizationId: owner.organization.id, projectId: olderProject.id, title: 'Needle task older', status: TaskStatus.TODO, updatedAt: oldDate } })
    const newTask = await database.task.create({ data: { organizationId: owner.organization.id, projectId: newerProject.id, title: 'Needle task newer', status: TaskStatus.TODO, updatedAt: newDate } })
    await database.task.create({ data: { organizationId: otherOwner.organization.id, projectId: foreignProject.id, title: 'Needle task foreign', status: TaskStatus.TODO } })
    const taskPage = await request(app).get('/v1/tasks?q=Needle&status=TODO&page=1&pageSize=1')
      .set('Authorization', owner.authorization).expect(200)
    expect(taskPage.body).toMatchObject({ page: 1, pageSize: 1, total: 2 })
    expect(taskPage.body.items.map((item: { id: string }) => item.id)).toEqual([newTask.id])
    const lastTaskPage = await request(app).get('/v1/tasks?q=Needle&status=TODO&page=2&pageSize=1')
      .set('Authorization', owner.authorization).expect(200)
    expect(lastTaskPage.body.items.map((item: { id: string }) => item.id)).toEqual([oldTask.id])
    const projectNameSearch = await request(app).get('/v1/tasks?q=Launch%20Alpha')
      .set('Authorization', owner.authorization).expect(200)
    expect(projectNameSearch.body.items.map((item: { id: string }) => item.id)).toContain(oldTask.id)
    const assignedActor = await createMember(owner.organization.id)
    const assignedTask = await database.task.create({
      data: { organizationId: owner.organization.id, projectId: newerProject.id, assigneeMembershipId: assignedActor.membership.id, title: 'Different task title' },
    })
    const assigneeSearch = await request(app).get(`/v1/tasks?q=${encodeURIComponent(assignedActor.user.name)}`)
      .set('Authorization', owner.authorization).expect(200)
    expect(assigneeSearch.body.items.map((item: { id: string }) => item.id)).toContain(assignedTask.id)

    const phoneMatch = await database.customer.create({ data: { organizationId: owner.organization.id, name: 'Phone lookup', phone: '555-0199' } })
    await database.customer.create({ data: { organizationId: otherOwner.organization.id, name: 'Foreign phone lookup', phone: '555-0199' } })
    const customerPage = await request(app).get('/v1/customers?q=555-0199&includeArchived=true&page=1&pageSize=1')
      .set('Authorization', owner.authorization).expect(200)
    expect(customerPage.body).toMatchObject({ page: 1, pageSize: 1, total: 1 })
    expect(customerPage.body.items.map((item: { id: string }) => item.id)).toEqual([phoneMatch.id])
  })

  it('hides a foreign organization project from the nested task-list route', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const foreignProject = await createProject(otherOwner.organization.id)

    await request(app).get(`/v1/projects/${foreignProject.id}/tasks`)
      .set('Authorization', owner.authorization)
      .expect(404)
  })

  it('allows Admin and Manager to create organization projects', async () => {
    const admin = await createActor(MembershipRole.ADMIN)
    const manager = await createActor(MembershipRole.MANAGER)
    await request(app).post('/v1/projects').set('Authorization', admin.authorization).send({ name: 'Admin-created project' }).expect(201)
    await request(app).post('/v1/projects').set('Authorization', manager.authorization).send({ name: 'Manager-created project' }).expect(201)
  })

  it('enforces the project limit, frees capacity on archive, and atomically replaces direct assignments', async () => {
    const owner = await createActor()
    const member = await createMember(owner.organization.id)
    const first = await request(app).post('/v1/projects').set('Authorization', owner.authorization)
      .send({ name: 'First project' }).expect(201)
    const second = await request(app).post('/v1/projects').set('Authorization', owner.authorization)
      .send({ name: 'Second project' }).expect(201)
    await request(app).post('/v1/projects').set('Authorization', owner.authorization)
      .send({ name: 'Over the plan limit' }).expect(409)

    await request(app).put(`/v1/projects/${first.body.item.id}/members`)
      .set('Authorization', owner.authorization).send({ membershipIds: [member.membership.id] }).expect(204)
    await request(app).get(`/v1/projects/${first.body.item.id}`).set('Authorization', member.authorization).expect(200)
    await request(app).get(`/v1/projects/${second.body.item.id}`).set('Authorization', member.authorization).expect(404)

    await request(app).post(`/v1/projects/${second.body.item.id}/archive`)
      .set('Authorization', owner.authorization).expect(200)
    await request(app).post('/v1/projects').set('Authorization', owner.authorization)
      .send({ name: 'Replacement project' }).expect(201)
  })

  it('limits Member project and task visibility and permits status-only updates on assigned tasks', async () => {
    const owner = await createActor()
    const member = await createMember(owner.organization.id)
    const project = await createProject(owner.organization.id)
    const assigned = await database.task.create({
      data: {
        organizationId: owner.organization.id,
        projectId: project.id,
        assigneeMembershipId: member.membership.id,
        title: 'Assigned task',
      },
    })
    const unassigned = await database.task.create({
      data: { organizationId: owner.organization.id, projectId: project.id, title: 'Other task' },
    })

    const projectList = await request(app).get('/v1/projects')
      .set('Authorization', member.authorization).expect(200)
    expect(projectList.body.items.map((item: { id: string }) => item.id)).toContain(project.id)
    const taskList = await request(app).get('/v1/tasks')
      .set('Authorization', member.authorization).expect(200)
    expect(taskList.body.items.map((item: { id: string }) => item.id)).toEqual([assigned.id])

    await request(app).patch(`/v1/tasks/${assigned.id}`)
      .set('Authorization', member.authorization).send({ status: TaskStatus.DONE }).expect(200)
    await request(app).patch(`/v1/tasks/${assigned.id}`)
      .set('Authorization', member.authorization).send({ title: 'Not allowed' }).expect(400)
    await request(app).patch(`/v1/tasks/${unassigned.id}`)
      .set('Authorization', member.authorization).send({ status: TaskStatus.DONE }).expect(404)
  })

  it('scopes dashboard task counts and project summaries to Member visibility', async () => {
    const owner = await createActor()
    const member = await createMember(owner.organization.id)
    const project = await createProject(owner.organization.id)
    await database.task.create({
      data: {
        organizationId: owner.organization.id,
        projectId: project.id,
        assigneeMembershipId: member.membership.id,
        title: 'Visible task',
      },
    })
    await database.task.create({
      data: { organizationId: owner.organization.id, projectId: project.id, title: 'Hidden task' },
    })

    const memberDashboard = await request(app).get('/v1/dashboard')
      .set('Authorization', member.authorization).expect(200)
    expect(memberDashboard.body.metrics.tasks.TODO).toBe(1)
    expect(memberDashboard.body.projectSummary).toMatchObject([{ id: project.id, taskCount: 1 }])
    expect(memberDashboard.body).not.toHaveProperty('usage')

    const ownerDashboard = await request(app).get('/v1/dashboard')
      .set('Authorization', owner.authorization).expect(200)
    expect(ownerDashboard.body.metrics.tasks.TODO).toBe(2)
    expect(ownerDashboard.body.projectSummary).toMatchObject([{ id: project.id, taskCount: 2 }])
  })

  it('scopes dashboard metrics, projects, and activity to the authenticated organization', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const project = await createProject(owner.organization.id)
    const foreignProject = await createProject(otherOwner.organization.id)
    await database.task.create({
      data: { organizationId: owner.organization.id, projectId: project.id, title: 'Organization A task', status: TaskStatus.TODO },
    })
    await database.task.create({
      data: {
        organizationId: otherOwner.organization.id,
        projectId: foreignProject.id,
        title: 'Organization B task',
        status: TaskStatus.DONE,
      },
    })
    await database.customer.create({ data: { organizationId: owner.organization.id, name: 'Organization A customer' } })
    await database.customer.create({ data: { organizationId: otherOwner.organization.id, name: 'Organization B customer' } })
    await database.auditLog.create({
      data: {
        organizationId: owner.organization.id,
        organizationName: owner.organization.name,
        actorMembershipId: owner.membership.id,
        actorUserId: owner.user.id,
        actorName: owner.user.name,
        actorEmail: owner.user.email,
        actorRole: MembershipRole.OWNER,
        action: 'ORG_A_DASHBOARD_ACTIVITY',
        targetType: 'Project',
        targetId: project.id,
      },
    })
    await database.auditLog.create({
      data: {
        organizationId: otherOwner.organization.id,
        organizationName: otherOwner.organization.name,
        actorMembershipId: otherOwner.membership.id,
        actorUserId: otherOwner.user.id,
        actorName: otherOwner.user.name,
        actorEmail: otherOwner.user.email,
        actorRole: MembershipRole.OWNER,
        action: 'ORG_B_DASHBOARD_ACTIVITY',
        targetType: 'Project',
        targetId: foreignProject.id,
      },
    })

    const dashboard = await request(app).get('/v1/dashboard').set('Authorization', owner.authorization).expect(200)
    expect(dashboard.body.metrics).toMatchObject({ activeProjects: 1, activeCustomers: 1 })
    expect(dashboard.body.metrics.tasks).toMatchObject({ TODO: 1, DONE: 0 })
    expect(dashboard.body.projectSummary.map((item: { id: string }) => item.id)).toEqual([project.id])
    expect(dashboard.body.projectSummary.map((item: { id: string }) => item.id)).not.toContain(foreignProject.id)
    expect(dashboard.body.recentActivity.map((item: { action: string }) => item.action))
      .toEqual(['ORG_A_DASHBOARD_ACTIVITY'])
  })

  it('enforces Owner/Manager task creation and prevents Admin assignment', async () => {
    const owner = await createActor()
    const manager = await createMember(owner.organization.id, MembershipRole.MANAGER)
    const admin = await createMember(owner.organization.id, MembershipRole.ADMIN)
    const project = await createProject(owner.organization.id)

    await request(app).post(`/v1/projects/${project.id}/tasks`)
      .set('Authorization', admin.authorization).send({ title: 'Admin task' }).expect(403)
    await request(app).post(`/v1/projects/${project.id}/tasks`)
      .set('Authorization', manager.authorization).send({ title: 'Manager task' }).expect(201)

    const task = await database.task.create({
      data: { organizationId: owner.organization.id, projectId: project.id, title: 'Existing task' },
    })
    await request(app).patch(`/v1/tasks/${task.id}`)
      .set('Authorization', admin.authorization)
      .send({ assigneeMembershipId: manager.membership.id }).expect(403)
  })

  it('prevents cross-organization customer access and denies Member customer management', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const admin = await createMember(owner.organization.id, MembershipRole.ADMIN)
    const manager = await createMember(owner.organization.id, MembershipRole.MANAGER)
    const member = await createMember(owner.organization.id)
    const customer = await database.customer.create({
      data: { organizationId: otherOwner.organization.id, name: 'Foreign customer' },
    })

    for (const actor of [owner, admin, manager]) {
      await request(app).get(`/v1/customers/${customer.id}`).set('Authorization', actor.authorization).expect(404)
      await request(app).patch(`/v1/customers/${customer.id}`)
        .set('Authorization', actor.authorization).send({ name: 'Changed' }).expect(404)
      await request(app).post(`/v1/customers/${customer.id}/archive`)
        .set('Authorization', actor.authorization).expect(404)
    }

    await request(app).get('/v1/customers').set('Authorization', member.authorization).expect(403)
    await request(app).get(`/v1/customers/${customer.id}`).set('Authorization', member.authorization).expect(403)
    await request(app).patch(`/v1/customers/${customer.id}`)
      .set('Authorization', member.authorization).send({ name: 'Changed' }).expect(403)
    await request(app).post(`/v1/customers/${customer.id}/archive`)
      .set('Authorization', member.authorization).expect(403)
  })

  it('validates customer requests and returns not-found for malformed or foreign resource identifiers', async () => {
    const owner = await createActor()
    const customer = await request(app).post('/v1/customers')
      .set('Authorization', owner.authorization)
      .send({ name: '  Valid Customer  ', email: ' CUSTOMER@EXAMPLE.TEST ', phone: '' })
      .expect(201)
    expect(customer.body.item).toMatchObject({
      name: 'Valid Customer',
      email: 'customer@example.test',
      phone: null,
      organizationId: owner.organization.id,
    })

    await request(app).post('/v1/customers').set('Authorization', owner.authorization)
      .send({ name: '   ' }).expect(400)
    await request(app).post('/v1/customers').set('Authorization', owner.authorization)
      .send({ name: 'Bad email', email: 'invalid' }).expect(400)
    await request(app).post('/v1/customers').set('Authorization', owner.authorization)
      .send({ name: 'Unexpected field', organizationId: owner.organization.id }).expect(400)
    await request(app).get('/v1/customers?includeArchived=maybe')
      .set('Authorization', owner.authorization).expect(400)
    await request(app).get('/v1/customers/not-a-uuid')
      .set('Authorization', owner.authorization).expect(400)
    await request(app).get('/v1/customers/00000000-0000-4000-8000-000000000001')
      .set('Authorization', owner.authorization).expect(404)
    await request(app).patch(`/v1/customers/${customer.body.item.id}`)
      .set('Authorization', owner.authorization).send({}).expect(400)
    await request(app).patch('/v1/customers/00000000-0000-4000-8000-000000000001')
      .set('Authorization', owner.authorization).send({ name: 'Missing' }).expect(404)
  })

  it('updates, filters, and archives customers idempotently', async () => {
    const owner = await createActor()
    const member = await createMember(owner.organization.id)
    await request(app).post('/v1/customers').set('Authorization', member.authorization)
      .send({ name: 'Forbidden customer' }).expect(403)

    const created = await request(app).post('/v1/customers').set('Authorization', owner.authorization)
      .send({ name: 'Current customer' }).expect(201)
    const customerId = created.body.item.id as string
    await request(app).patch(`/v1/customers/${customerId}`).set('Authorization', owner.authorization)
      .send({ email: 'UPDATED@EXAMPLE.TEST', phone: ' 555-0100 ' }).expect(200)
    const archived = await request(app).post(`/v1/customers/${customerId}/archive`)
      .set('Authorization', owner.authorization).expect(200)
    expect(archived.body.item.archivedAt).toBeTruthy()
    const repeatedArchive = await request(app).post(`/v1/customers/${customerId}/archive`)
      .set('Authorization', owner.authorization).expect(200)
    expect(repeatedArchive.body.item.archivedAt).toBe(archived.body.item.archivedAt)

    const activeList = await request(app).get('/v1/customers?includeArchived=false')
      .set('Authorization', owner.authorization).expect(200)
    expect(activeList.body.items.some((item: { id: string }) => item.id === customerId)).toBe(false)
    const allList = await request(app).get('/v1/customers?includeArchived=true&q=updated&page=1&pageSize=1')
      .set('Authorization', owner.authorization).expect(200)
    expect(allList.body).toMatchObject({ page: 1, pageSize: 1, total: 1 })
    expect(allList.body.items[0]).toMatchObject({
      id: customerId,
      email: 'updated@example.test',
      phone: '555-0100',
    })
    await request(app).post('/v1/customers/00000000-0000-4000-8000-000000000001/archive')
      .set('Authorization', owner.authorization).expect(404)
  })

  it('rejects invalid task input, archived projects, and inactive or foreign assignees', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const inactiveMember = await createMember(owner.organization.id)
    const project = await createProject(owner.organization.id)
    const archivedProject = await createProject(owner.organization.id)
    await database.project.update({
      where: { id_organizationId: { id: archivedProject.id, organizationId: owner.organization.id } },
      data: { status: 'ARCHIVED' },
    })

    await request(app).post('/v1/projects/not-a-uuid/tasks')
      .set('Authorization', owner.authorization).send({ title: 'Bad project id' }).expect(400)
    await request(app).post(`/v1/projects/${project.id}/tasks`)
      .set('Authorization', owner.authorization).send({ title: '   ' }).expect(400)
    await request(app).post(`/v1/projects/${project.id}/tasks`)
      .set('Authorization', owner.authorization).send({ title: 'Bad date', dueAt: 'not-a-date' }).expect(400)
    await request(app).post(`/v1/projects/${archivedProject.id}/tasks`)
      .set('Authorization', owner.authorization).send({ title: 'Archived project task' }).expect(409)

    await database.membership.update({
      where: { id_organizationId: { id: inactiveMember.membership.id, organizationId: owner.organization.id } },
      data: { status: MembershipStatus.INACTIVE },
    })
    await request(app).post(`/v1/projects/${project.id}/tasks`)
      .set('Authorization', owner.authorization)
      .send({ title: 'Inactive assignee', assigneeMembershipId: inactiveMember.membership.id }).expect(400)
    const foreignMember = await createMember(otherOwner.organization.id)
    await request(app).post(`/v1/projects/${project.id}/tasks`)
      .set('Authorization', owner.authorization)
      .send({ title: 'Foreign assignee', assigneeMembershipId: foreignMember.membership.id }).expect(400)

    const task = await database.task.create({
      data: { organizationId: owner.organization.id, projectId: project.id, title: 'Existing task' },
    })
    await request(app).patch(`/v1/tasks/${task.id}`).set('Authorization', owner.authorization)
      .send({ status: 'UNKNOWN' }).expect(400)
    await request(app).patch(`/v1/tasks/${task.id}`).set('Authorization', owner.authorization)
      .send({}).expect(400)
    await request(app).patch('/v1/tasks/00000000-0000-4000-8000-000000000001')
      .set('Authorization', owner.authorization).send({ title: 'Missing task' }).expect(404)
  })

  it('prevents cross-organization task access and updates', async () => {
    const owner = await createActor()
    const admin = await createMember(owner.organization.id, MembershipRole.ADMIN)
    const manager = await createMember(owner.organization.id, MembershipRole.MANAGER)
    const member = await createMember(owner.organization.id)
    const otherOwner = await createActor()
    const foreignAssignee = await createMember(otherOwner.organization.id)
    const foreignProject = await createProject(otherOwner.organization.id)
    const foreignTask = await database.task.create({
      data: {
        organizationId: otherOwner.organization.id,
        projectId: foreignProject.id,
        assigneeMembershipId: foreignAssignee.membership.id,
        title: 'Foreign task',
      },
    })
    expect(foreignTask.assigneeMembershipId).not.toBe(member.membership.id)

    for (const actor of [owner, admin, manager, member]) {
      await request(app).get('/v1/tasks/' + foreignTask.id)
        .set('Authorization', actor.authorization).expect(404)
      await request(app).patch('/v1/tasks/' + foreignTask.id)
        .set('Authorization', actor.authorization)
        .send({ status: TaskStatus.DONE }).expect(404)
    }
  })

  it('counts pending invitations toward seats and atomically accepts a new account with its invited role', async () => {
    const owner = await createActor()
    const manager = await createMember(owner.organization.id, MembershipRole.MANAGER)
    await request(app).post('/v1/organization/invitations')
      .set('Authorization', manager.authorization).send({ email: `manager-${randomUUID()}@example.test`, role: MembershipRole.MEMBER }).expect(403)
    capturedInvitationUrl = ''
    const first = await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization).send({ email: `invite-${randomUUID()}@example.test`, role: MembershipRole.MEMBER }).expect(201)
    await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization).send({ email: `invite-${randomUUID()}@example.test`, role: MembershipRole.MEMBER }).expect(409)

    const token = new URLSearchParams(new URL(capturedInvitationUrl).hash.slice(1)).get('token')
    expect(token).toBeTruthy()
    const resolve = await request(app).post('/v1/invitations/resolve').send({ token }).expect(200)
    expect(resolve.body.invitation.email).toBe(first.body.invitation.email)
    expect(resolve.body.invitation.role).toBe(first.body.invitation.role)
    const accepted = await request(app).post('/v1/invitations/accept').send({
      token,
      name: 'Invited Member',
      password: 'VeryStrongPassphrase#2026',
    }).expect(201)
    expect(accepted.body.organization.role).toBe(first.body.invitation.role)
    expect(accepted.body.organization.role).toBe(MembershipRole.MEMBER)
    expect(await database.invitation.findUnique({ where: { id: first.body.invitation.id } }))
      .toMatchObject({ status: 'ACCEPTED' })
    expect(first.body.invitation.status).toBe('PENDING')
  })

  it('rejects acceptance of an expired invitation without creating an organization membership', async () => {
    const owner = await createActor()
    const invitedEmail = `expired-invite-${randomUUID()}@example.test`
    const token = createOpaqueToken()
    await database.invitation.create({
      data: {
        organizationId: owner.organization.id,
        inviterMembershipId: owner.membership.id,
        email: invitedEmail,
        role: MembershipRole.MEMBER,
        tokenHash: hashOpaqueToken(token),
        expiresAt: new Date(Date.now() - 1_000),
      },
    })
    const membershipsBefore = await database.membership.count({
      where: { organizationId: owner.organization.id },
    })

    const response = await request(app).post('/v1/invitations/accept').send({
      token,
      name: 'Expired Invitee',
      password: 'VeryStrongPassphrase#2026',
    }).expect(410)

    expect(response.body.error).toMatchObject({
      code: 'INVITATION_EXPIRED',
      message: 'Invitation has expired',
    })
    await expect(database.membership.count({
      where: { organizationId: owner.organization.id },
    })).resolves.toBe(membershipsBefore)
  })

  it('rejects inviting an existing organization member without creating another invitation or membership', async () => {
    const owner = await createActor()
    const member = await createMember(owner.organization.id)
    const response = await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization)
      .send({ email: ` ${member.user.email.toUpperCase()} `, role: MembershipRole.MEMBER })
      .expect(409)

    expect(response.body.error.message).toBe('This user is already a member of this organization.')
    await expect(database.invitation.count({
      where: { organizationId: owner.organization.id, email: member.user.email },
    })).resolves.toBe(0)
    await expect(database.membership.count({
      where: { organizationId: owner.organization.id, userId: member.user.id },
    })).resolves.toBe(1)
  })

  it('rejects case- and whitespace-normalized duplicates of an active pending invitation without changing it', async () => {
    const owner = await createActor()
    const email = `Pending-Dupe-${randomUUID()}@Example.test`
    const created = await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization)
      .send({ email, role: MembershipRole.ADMIN })
      .expect(201)
    const invitationId = created.body.invitation.id as string
    const original = await database.invitation.findUniqueOrThrow({ where: { id: invitationId } })

    for (const duplicateEmail of [email.toLowerCase(), `  ${email.toUpperCase()}  `]) {
      const response = await request(app).post('/v1/organization/invitations')
        .set('Authorization', owner.authorization)
        .send({ email: duplicateEmail, role: MembershipRole.MEMBER })
        .expect(409)
      expect(response.body.error.message).toBe('A pending invitation already exists for this email')
    }

    await expect(database.invitation.count({
      where: { organizationId: owner.organization.id, email: email.toLowerCase(), status: 'PENDING' },
    })).resolves.toBe(1)
    await expect(database.invitation.findUnique({ where: { id: invitationId } }))
      .resolves.toMatchObject({ role: MembershipRole.ADMIN, tokenHash: original.tokenHash })
  })

  it('serializes concurrent normalized duplicate invitation requests', async () => {
    const owner = await createActor()
    const email = `concurrent-${randomUUID()}@example.test`
    const responses = await Promise.all([
      request(app).post('/v1/organization/invitations')
        .set('Authorization', owner.authorization)
        .send({ email, role: MembershipRole.MEMBER }),
      request(app).post('/v1/organization/invitations')
        .set('Authorization', owner.authorization)
        .send({ email: ` ${email.toUpperCase()} `, role: MembershipRole.MANAGER }),
    ])

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409])
    await expect(database.invitation.count({
      where: { organizationId: owner.organization.id, email, status: 'PENDING' },
    })).resolves.toBe(1)
  })

  it('serializes concurrent invitations competing for the final organization seat', async () => {
    const owner = await createActor()
    await createMember(owner.organization.id)
    const plan = await database.plan.findUniqueOrThrow({ where: { name: 'Free' } })
    const activeMembershipsBefore = await database.membership.count({
      where: { organizationId: owner.organization.id, status: MembershipStatus.ACTIVE },
    })
    const pendingInvitationsBefore = await database.invitation.count({
      where: {
        organizationId: owner.organization.id,
        status: 'PENDING',
        expiresAt: { gt: new Date() },
      },
    })
    expect(plan.seatLimit - activeMembershipsBefore - pendingInvitationsBefore).toBe(1)

    const emails = [
      `last-seat-a-${randomUUID()}@example.test`,
      `last-seat-b-${randomUUID()}@example.test`,
    ]
    const responses = await Promise.all(emails.map((email) =>
      request(app).post('/v1/organization/invitations')
        .set('Authorization', owner.authorization)
        .send({ email, role: MembershipRole.MEMBER }),
    ))

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409])
    const rejected = responses.find((response) => response.status === 409)
    expect(rejected?.body.error).toMatchObject({ code: 'SEAT_LIMIT_REACHED' })
    expect(rejected?.body.error.message).toContain(`${plan.seatLimit}/${plan.seatLimit}`)

    const pendingInvitations = await database.invitation.findMany({
      where: {
        organizationId: owner.organization.id,
        status: 'PENDING',
        expiresAt: { gt: new Date() },
      },
      select: { email: true },
    })
    expect(pendingInvitations).toHaveLength(1)
    expect(emails).toContain(pendingInvitations[0]?.email)

    const activeMembershipsAfter = await database.membership.count({
      where: { organizationId: owner.organization.id, status: MembershipStatus.ACTIVE },
    })
    expect(activeMembershipsAfter).toBe(activeMembershipsBefore)
    expect(activeMembershipsAfter + pendingInvitations.length).toBe(plan.seatLimit)
  })

  it('allows another organization to invite the same normalized email independently', async () => {
    const firstOwner = await createActor()
    const secondOwner = await createActor()
    const email = `shared-pending-${randomUUID()}@example.test`

    const first = await request(app).post('/v1/organization/invitations')
      .set('Authorization', firstOwner.authorization)
      .send({ email: ` ${email.toUpperCase()} `, role: MembershipRole.MEMBER })
      .expect(201)
    const second = await request(app).post('/v1/organization/invitations')
      .set('Authorization', secondOwner.authorization)
      .send({ email, role: MembershipRole.MANAGER })
      .expect(201)

    expect(first.body.invitation.email).toBe(email)
    expect(second.body.invitation.email).toBe(email)
    expect(first.body.invitation.id).not.toBe(second.body.invitation.id)
    await expect(database.invitation.count({
      where: { email, status: 'PENDING', organizationId: firstOwner.organization.id },
    })).resolves.toBe(1)
    await expect(database.invitation.count({
      where: { email, status: 'PENDING', organizationId: secondOwner.organization.id },
    })).resolves.toBe(1)
    await expect(database.user.findUnique({ where: { email } })).resolves.toBeNull()
  })

  it.each([
    ['Owner', MembershipRole.OWNER, MembershipRole.ADMIN],
    ['Owner', MembershipRole.OWNER, MembershipRole.MANAGER],
    ['Owner', MembershipRole.OWNER, MembershipRole.MEMBER],
    ['Admin', MembershipRole.ADMIN, MembershipRole.MANAGER],
    ['Admin', MembershipRole.ADMIN, MembershipRole.MEMBER],
  ] as const)('%s can invite a user as %s', async (_inviterName, inviterRole, invitedRole) => {
    const owner = await createActor()
    const inviter = inviterRole === MembershipRole.OWNER
      ? owner
      : await createMember(owner.organization.id, MembershipRole.ADMIN)
    const response = await request(app).post('/v1/organization/invitations')
      .set('Authorization', inviter.authorization)
      .send({ email: `role-${randomUUID()}@example.test`, role: invitedRole })
      .expect(201)

    expect(response.body.invitation.role).toBe(invitedRole)
    await expect(database.invitation.findUnique({ where: { id: response.body.invitation.id } }))
      .resolves.toMatchObject({ organizationId: owner.organization.id, role: invitedRole })
  })

  it.each([
    ['Admin', MembershipRole.ADMIN, MembershipRole.ADMIN],
    ['Admin', MembershipRole.ADMIN, MembershipRole.OWNER],
    ['Owner', MembershipRole.OWNER, MembershipRole.OWNER],
  ] as const)('%s cannot invite a user as %s', async (_inviterName, inviterRole, invitedRole) => {
    const owner = await createActor()
    const inviter = inviterRole === MembershipRole.OWNER
      ? owner
      : await createMember(owner.organization.id, MembershipRole.ADMIN)

    await request(app).post('/v1/organization/invitations')
      .set('Authorization', inviter.authorization)
      .send({ email: `forbidden-role-${randomUUID()}@example.test`, role: invitedRole })
      .expect(403)
  })

  it.each([MembershipRole.MANAGER, MembershipRole.MEMBER] as const)(
    '%s cannot create invitations',
    async (role) => {
      const owner = await createActor()
      const inviter = await createMember(owner.organization.id, role)
      await request(app).post('/v1/organization/invitations')
        .set('Authorization', inviter.authorization)
        .send({ email: `forbidden-inviter-${randomUUID()}@example.test`, role: MembershipRole.MEMBER })
        .expect(403)
    },
  )

  it('accepts an invitation with the exact role selected by the inviter', async () => {
    const owner = await createActor()
    const invitedEmail = `admin-invite-${randomUUID()}@example.test`
    const invitation = await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization)
      .send({ email: invitedEmail, role: MembershipRole.ADMIN })
      .expect(201)
    const token = new URLSearchParams(new URL(capturedInvitationUrl).hash.slice(1)).get('token')
    expect(token).toBeTruthy()

    const accepted = await request(app).post('/v1/invitations/accept').send({
      token,
      name: 'Invited Admin',
      password: 'VeryStrongPassphrase#2026',
    }).expect(201)

    expect(accepted.body.organization.role).toBe(MembershipRole.ADMIN)
    await expect(database.membership.findUnique({ where: { userId: accepted.body.user.id } }))
      .resolves.toMatchObject({ organizationId: owner.organization.id, role: MembershipRole.ADMIN })
    await expect(database.invitation.findUnique({ where: { id: invitation.body.invitation.id } }))
      .resolves.toMatchObject({ status: 'ACCEPTED', role: MembershipRole.ADMIN })
  })

  it('defaults legacy invitations without a stored role to Member', async () => {
    const owner = await createActor()
    const token = createOpaqueToken()
    const invitation = await database.invitation.create({
      data: {
        organizationId: owner.organization.id,
        inviterMembershipId: owner.membership.id,
        email: `legacy-${randomUUID()}@example.test`,
        tokenHash: hashOpaqueToken(token),
        expiresAt: new Date(Date.now() + 60_000),
      },
    })

    expect(invitation.role).toBe(MembershipRole.MEMBER)
  })

  it('uses only the authenticated active same-organization inviter for invitation creation', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const forgedEmail = `forged-${randomUUID()}@example.test`

    await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization)
      .send({
        email: forgedEmail,
        role: MembershipRole.MEMBER,
        inviterMembershipId: otherOwner.membership.id,
        organizationId: otherOwner.organization.id,
      })
      .expect(400)

    await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization)
      .send({ email: forgedEmail, role: MembershipRole.MEMBER, inviterMembershipId: 'not-a-uuid' })
      .expect(400)
    await expect(database.invitation.count({ where: { email: forgedEmail } })).resolves.toBe(0)

    const email = `valid-${randomUUID()}@example.test`
    const created = await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization)
      .send({ email, role: MembershipRole.MEMBER })
      .expect(201)
    await expect(database.invitation.findUnique({ where: { id: created.body.invitation.id } }))
      .resolves.toMatchObject({
        organizationId: owner.organization.id,
        inviterMembershipId: owner.membership.id,
      })

    await database.membership.update({
      where: { id_organizationId: { id: owner.membership.id, organizationId: owner.organization.id } },
      data: { status: MembershipStatus.INACTIVE },
    })
    const inactiveEmail = `inactive-${randomUUID()}@example.test`
    await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization)
      .send({ email: inactiveEmail, role: MembershipRole.MEMBER })
      .expect(401)
    await expect(database.invitation.count({ where: { email: inactiveEmail } })).resolves.toBe(0)
  })

  it('keeps audit and invitation history while removing membership and task assignment', async () => {
    const owner = await createActor()
    const removed = await createMember(owner.organization.id, MembershipRole.OWNER)
    const project = await createProject(owner.organization.id)
    const task = await database.task.create({
      data: {
        organizationId: owner.organization.id,
        projectId: project.id,
        assigneeMembershipId: removed.membership.id,
        title: 'Assigned before removal',
      },
    })
    await database.refreshSession.create({
      data: {
        userId: removed.user.id,
        familyId: randomUUID(),
        tokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    })
    const inviteResponse = await request(app).post('/v1/organization/invitations')
      .set('Authorization', removed.authorization)
      .send({ email: `history-${randomUUID()}@example.test`, role: MembershipRole.MEMBER }).expect(201)
    const invitation = await database.invitation.findUniqueOrThrow({ where: { id: inviteResponse.body.invitation.id } })
    const historicalAudit = await database.auditLog.create({
      data: {
        organizationId: owner.organization.id,
        organizationName: owner.organization.name,
        actorMembershipId: removed.membership.id,
        actorUserId: removed.user.id,
        actorName: removed.user.name,
        actorEmail: removed.user.email,
        actorRole: MembershipRole.OWNER,
        action: 'TEST_HISTORICAL_EVENT',
      },
    })

    await request(app).delete(`/v1/organization/members/${removed.membership.id}`)
      .set('Authorization', owner.authorization).expect(204)

    await expect(database.membership.findUnique({ where: { id: removed.membership.id } })).resolves.toBeNull()
    await expect(database.task.findUnique({ where: { id: task.id } })).resolves.toMatchObject({ assigneeMembershipId: null })
    await expect(database.invitation.findUnique({ where: { id: invitation.id } }))
      .resolves.toMatchObject({ inviterMembershipId: removed.membership.id })
    await expect(database.auditLog.findUnique({ where: { id: historicalAudit.id } }))
      .resolves.toMatchObject({ actorMembershipId: removed.membership.id, actorName: removed.user.name })
    await expect(database.refreshSession.findFirst({ where: { userId: removed.user.id } }))
      .resolves.toMatchObject({ revokedAt: expect.any(Date) })
  })

  it('rejects invited accounts that already have a different organization membership', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const existing = await createMember(otherOwner.organization.id)
    await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization).send({ email: existing.user.email, role: MembershipRole.MEMBER }).expect(409)

    const rawToken = createOpaqueToken()
    await database.invitation.create({
      data: {
        organizationId: owner.organization.id,
        inviterMembershipId: owner.membership.id,
        email: existing.user.email,
        tokenHash: hashOpaqueToken(rawToken),
        expiresAt: new Date(Date.now() + 60_000),
      },
    })
    await request(app).post('/v1/invitations/accept').send({
      token: rawToken,
      name: existing.user.name,
      password: 'VeryStrongPassphrase#2026',
    }).expect(409)
  })

  it('lets an existing unassigned account accept with its existing password', async () => {
    const owner = await createActor()
    const existingPassword = 'ExistingAccountPassphrase#2026'
    const existing = await database.user.create({
      data: {
        name: 'Existing Account',
        email: `existing-${randomUUID()}@example.test`,
        passwordHash: await bcrypt.hash(existingPassword, 4),
      },
    })
    const invite = await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization).send({ email: existing.email, role: MembershipRole.MEMBER }).expect(201)
    const token = new URLSearchParams(new URL(capturedInvitationUrl).hash.slice(1)).get('token')
    const accepted = await request(app).post('/v1/invitations/accept').send({
      token,
      password: existingPassword,
    }).expect(201)

    expect(accepted.body.user).toMatchObject({ id: existing.id, name: existing.name })
    expect(accepted.body.organization.role).toBe(MembershipRole.MEMBER)
    await expect(database.membership.findUnique({ where: { userId: existing.id } }))
      .resolves.toMatchObject({ organizationId: owner.organization.id, role: MembershipRole.MEMBER })
    expect(invite.body.invitation.status).toBe('PENDING')
  })

  it('allows only the Owner to update organization settings and change member roles', async () => {
    const owner = await createActor()
    const admin = await createMember(owner.organization.id, MembershipRole.ADMIN)
    const manager = await createMember(owner.organization.id, MembershipRole.MANAGER)
    const member = await createMember(owner.organization.id)

    await request(app).patch('/v1/organization').set('Authorization', admin.authorization)
      .send({ name: 'Not allowed' }).expect(403)
    await request(app).patch(`/v1/organization/members/${member.membership.id}`)
      .set('Authorization', admin.authorization).send({ role: MembershipRole.MANAGER }).expect(403)
    await request(app).patch(`/v1/organization/members/${member.membership.id}`)
      .set('Authorization', admin.authorization).send({ role: MembershipRole.OWNER }).expect(403)
    await request(app).patch(`/v1/organization/members/${member.membership.id}`)
      .set('Authorization', manager.authorization).send({ role: MembershipRole.OWNER }).expect(403)
    await request(app).patch(`/v1/organization/members/${member.membership.id}`)
      .set('Authorization', member.authorization).send({ role: MembershipRole.OWNER }).expect(403)
    await request(app).patch('/v1/organization').set('Authorization', owner.authorization)
      .send({ name: 'Updated organization' }).expect(200)
    await request(app).patch(`/v1/organization/members/${member.membership.id}`)
      .set('Authorization', owner.authorization).send({ role: MembershipRole.MANAGER }).expect(200)
  })

  it.each([MembershipRole.ADMIN, MembershipRole.MANAGER, MembershipRole.MEMBER] as const)(
    'allows an Owner to promote an existing %s to Owner and retain multiple Owners',
    async (role) => {
      const owner = await createActor()
      const target = await createMember(owner.organization.id, role)

      const promoted = await request(app).patch(`/v1/organization/members/${target.membership.id}`)
        .set('Authorization', owner.authorization)
        .send({ role: MembershipRole.OWNER })
        .expect(200)

      expect(promoted.body.item.role).toBe(MembershipRole.OWNER)
      await expect(database.membership.count({
        where: { organizationId: owner.organization.id, role: MembershipRole.OWNER, status: MembershipStatus.ACTIVE },
      })).resolves.toBe(2)
    },
  )

  it('rejects cross-organization role changes', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const foreignMember = await createMember(otherOwner.organization.id)

    await request(app).patch(`/v1/organization/members/${foreignMember.membership.id}`)
      .set('Authorization', owner.authorization)
      .send({ role: MembershipRole.OWNER })
      .expect(404)
    await expect(database.membership.findUnique({ where: { id: foreignMember.membership.id } }))
      .resolves.toMatchObject({ organizationId: otherOwner.organization.id, role: MembershipRole.MEMBER })
  })

  it('scopes member, assignable-member, and invitation directories to the active organization', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const admin = await createMember(owner.organization.id, MembershipRole.ADMIN)
    const manager = await createMember(owner.organization.id, MembershipRole.MANAGER)
    const member = await createMember(owner.organization.id, MembershipRole.MEMBER)
    const foreignMember = await createMember(otherOwner.organization.id)
    const starter = await database.plan.findUniqueOrThrow({ where: { name: 'Starter' } })
    await database.subscription.update({
      where: { organizationId: owner.organization.id },
      data: { planId: starter.id },
    })
    const ownInviteEmail = `directory-a-${randomUUID()}@example.test`
    const foreignInviteEmail = `directory-b-${randomUUID()}@example.test`

    await request(app).post('/v1/organization/invitations')
      .set('Authorization', owner.authorization).send({ email: ownInviteEmail, role: MembershipRole.MEMBER }).expect(201)
    await request(app).post('/v1/organization/invitations')
      .set('Authorization', otherOwner.authorization).send({ email: foreignInviteEmail, role: MembershipRole.MEMBER }).expect(201)

    const expectedMembershipIds = [owner.membership.id, admin.membership.id, manager.membership.id, member.membership.id].sort()
    for (const actor of [owner, admin]) {
      const response = await request(app).get('/v1/organization/members?page=2&pageSize=1')
        .set('Authorization', actor.authorization).expect(200)
      expect(response.body).toMatchObject({ page: 2, pageSize: 1, total: expectedMembershipIds.length })
      expect(response.body.items).toHaveLength(1)
      expect(response.body.items.map((item: { id: string }) => item.id)).not.toContain(foreignMember.membership.id)

      const invitations = await request(app).get('/v1/organization/invitations?page=1&pageSize=1')
        .set('Authorization', actor.authorization).expect(200)
      expect(invitations.body).toMatchObject({ page: 1, pageSize: 1, total: 1, pendingCount: 1 })
      expect(invitations.body.items.map((item: { email: string }) => item.email)).toEqual([ownInviteEmail])
      expect(invitations.body.items.map((item: { email: string }) => item.email)).not.toContain(foreignInviteEmail)
    }

    const expectedAssignableIds = expectedMembershipIds
    for (const actor of [owner, admin, manager]) {
      const assignable = await request(app).get('/v1/organization/assignable-members')
        .set('Authorization', actor.authorization).expect(200)
      expect(assignable.body.items.map((item: { id: string }) => item.id).sort()).toEqual(expectedAssignableIds)
      expect(assignable.body.items.map((item: { id: string }) => item.id)).not.toContain(foreignMember.membership.id)
    }
  })

  it('does not allow an Owner to remove a foreign organization membership', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const foreignMember = await createMember(otherOwner.organization.id)

    await request(app).delete(`/v1/organization/members/${foreignMember.membership.id}`)
      .set('Authorization', owner.authorization)
      .expect(404)
    await expect(database.membership.findUnique({ where: { id: foreignMember.membership.id } }))
      .resolves.toMatchObject({ organizationId: otherOwner.organization.id, role: MembershipRole.MEMBER })
  })

  it('rejects assigning a foreign organization member to a local project', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    const localProject = await createProject(owner.organization.id)
    const foreignMember = await createMember(otherOwner.organization.id)

    const response = await request(app).put(`/v1/projects/${localProject.id}/members`)
      .set('Authorization', owner.authorization)
      .send({ membershipIds: [foreignMember.membership.id] })
      .expect(400)
    expect(response.body.error).toMatchObject({ code: 'INVALID_INPUT' })
    await expect(database.projectAssignment.count({
      where: {
        organizationId: owner.organization.id,
        projectId: localProject.id,
        membershipId: foreignMember.membership.id,
      },
    })).resolves.toBe(0)
  })

  it('scopes billing, invoices, usage, and entitled analytics to the authenticated organization', async () => {
    const owner = await createActor()
    const otherOwner = await createActor()
    await createMember(otherOwner.organization.id)
    const professional = await database.plan.findUniqueOrThrow({ where: { name: 'Professional' } })
    const starter = await database.plan.findUniqueOrThrow({ where: { name: 'Starter' } })
    const stripeCustomerA = `cus_org_a_${randomUUID()}`
    const stripeCustomerB = `cus_org_b_${randomUUID()}`
    await database.subscription.update({
      where: { organizationId: owner.organization.id },
      data: { planId: professional.id, stripeCustomerId: stripeCustomerA },
    })
    await database.subscription.update({
      where: { organizationId: otherOwner.organization.id },
      data: { planId: starter.id, stripeCustomerId: stripeCustomerB },
    })

    const project = await createProject(owner.organization.id)
    await database.task.create({
      data: { organizationId: owner.organization.id, projectId: project.id, title: 'Organization A billing task' },
    })
    await database.customer.create({ data: { organizationId: owner.organization.id, name: 'Organization A billing customer' } })
    const foreignProjects = [
      await createProject(otherOwner.organization.id),
      await createProject(otherOwner.organization.id),
    ]
    for (const foreignProject of foreignProjects) {
      await database.task.create({
        data: { organizationId: otherOwner.organization.id, projectId: foreignProject.id, title: 'Organization B billing task' },
      })
      await database.customer.create({
        data: { organizationId: otherOwner.organization.id, name: `Organization B billing customer ${foreignProject.id}` },
      })
    }
    const { start, end } = currentBillingPeriod()
    await database.usageCounter.create({
      data: {
        organizationId: owner.organization.id,
        metric: UsageMetric.API_REQUESTS,
        periodStart: start,
        periodEnd: end,
        value: 41,
      },
    })
    await database.usageCounter.create({
      data: {
        organizationId: otherOwner.organization.id,
        metric: UsageMetric.API_REQUESTS,
        periodStart: start,
        periodEnd: end,
        value: 917,
      },
    })

    const subscription = await request(app).get('/v1/billing/subscription')
      .set('Authorization', owner.authorization).expect(200)
    expect(subscription.body.item.plan).toMatchObject({ name: 'Professional', seatLimit: 50 })
    expect(subscription.body.item.effectivePlan).toMatchObject({ name: 'Professional' })

    const usage = await request(app).get('/v1/billing/usage').set('Authorization', owner.authorization).expect(200)
    expect(usage.body).toMatchObject({
      plan: { name: 'Professional' },
      seats: { used: 1, limit: 50 },
      projects: { used: 1, limit: null },
      apiRequests: { used: 41, limit: professional.apiRequestsPerMonth },
    })

    const invoiceList = vi.spyOn(testStripe.invoices, 'list').mockImplementation(async (params) => ({
      data: [{
        id: params.customer === stripeCustomerA ? 'in_org_a' : 'in_org_b',
        number: null,
        status: 'paid',
        currency: 'inr',
        amount_paid: 4_990,
        amount_due: 0,
        created: 1_796_000_000,
        hosted_invoice_url: null,
        invoice_pdf: null,
      } as Stripe.Invoice],
      has_more: false,
      object: 'list',
      url: '/v1/invoices',
    } as Stripe.ApiList<Stripe.Invoice>))
    try {
      const invoices = await request(app).get('/v1/billing/invoices')
        .set('Authorization', owner.authorization).expect(200)
      expect(invoices.body.items.map((item: { id: string }) => item.id)).toEqual(['in_org_a'])
      expect(invoiceList).toHaveBeenCalledWith(expect.objectContaining({ customer: stripeCustomerA }))
    } finally {
      invoiceList.mockRestore()
    }

    const analytics = await request(app).get('/v1/analytics/summary')
      .set('Authorization', owner.authorization).expect(200)
    expect(analytics.body).toMatchObject({
      plan: 'Professional',
      activeProjects: 1,
      activeCustomers: 1,
      tasksByStatus: { TODO: 1 },
    })
  })

  it('preserves current Owner demotion behavior and prevents removing or demoting the last Owner', async () => {
    const owner = await createActor()
    await request(app).patch(`/v1/organization/members/${owner.membership.id}`)
      .set('Authorization', owner.authorization)
      .send({ role: MembershipRole.MEMBER })
      .expect(409)
    await request(app).delete(`/v1/organization/members/${owner.membership.id}`)
      .set('Authorization', owner.authorization)
      .expect(409)

    const secondOwner = await createMember(owner.organization.id, MembershipRole.OWNER)
    await request(app).patch(`/v1/organization/members/${secondOwner.membership.id}`)
      .set('Authorization', owner.authorization)
      .send({ role: MembershipRole.MANAGER })
      .expect(200)
    await expect(database.membership.count({
      where: { organizationId: owner.organization.id, role: MembershipRole.OWNER, status: MembershipStatus.ACTIVE },
    })).resolves.toBe(1)
  })
})
