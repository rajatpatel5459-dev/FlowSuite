import bcrypt from 'bcrypt'
import {
  InvitationStatus,
  MembershipRole,
  MembershipStatus,
  type PrismaClient,
} from '@prisma/client'
import { Router } from 'express'
import { sendOrganizationInvitationEmail } from '../../auth/mailer.js'
import {
  createOpaqueToken,
  hashOpaqueToken,
  isStrongPassword,
  normalizeEmail,
} from '../../auth/security.js'
import { prisma } from '../../lib/prisma.js'
import { authenticateWorkspace, requireRoles } from '../../middleware/auth.js'
import {
  audit,
  bodyRecord,
  context,
  enumValue,
  fail,
  pagination,
  requiredText,
  validateKeys,
  withOrganizationLock,
  uuid,
} from '../common.js'
import { effectivePlan, nextPlanForLimit } from '../billing/limits.js'

const inviteRoles = [MembershipRole.OWNER, MembershipRole.ADMIN]
const assignmentRoles = [...inviteRoles, MembershipRole.MANAGER]
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const BCRYPT_ROUNDS = 12

interface OrganizationRouterOptions {
  deliverInvitationEmail?: (message: {
    email: string
    organizationName: string
    invitationUrl: string
    expiresAt: Date
  }) => Promise<void>
}

function invitationUrl(token: string): string {
  const configured = process.env.WEB_ORIGIN
  if (!configured) throw new Error('WEB_ORIGIN must configure the trusted frontend origins')
  const origin = configured.split(',')[0].trim()
  const parsed = new URL(origin)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
    throw new Error('WEB_ORIGIN must contain exact origins without paths')
  }
  const url = new URL('/accept-invitation', origin)
  url.hash = new URLSearchParams({ token }).toString()
  return url.toString()
}

function auditActor(
  membership: { id: string; organizationId: string; role: MembershipRole; organization: { name: string }; user: { id: string; name: string; email: string } },
) {
  return {
    membershipId: membership.id,
    organizationId: membership.organizationId,
    organizationName: membership.organization.name,
    role: membership.role,
    userId: membership.user.id,
    userName: membership.user.name,
    userEmail: membership.user.email,
  }
}

function publicInvitationState(status: InvitationStatus, expiresAt: Date): void {
  if (status === InvitationStatus.ACCEPTED) fail(409, 'INVITATION_USED', 'Invitation has already been accepted')
  if (expiresAt <= new Date()) fail(410, 'INVITATION_EXPIRED', 'Invitation has expired')
}

function passwordMatches(hash: string, password: string): Promise<boolean> {
  return bcrypt.compare(password, hash)
}

export function createOrganizationsRouter(
  database: PrismaClient = prisma,
  options: OrganizationRouterOptions = {},
): Router {
  const deliverInvitationEmail = options.deliverInvitationEmail ?? sendOrganizationInvitationEmail
  const router = Router()
  router.use((_request, response, next) => {
    response.setHeader('Cache-Control', 'no-store')
    next()
  })

  router.post('/invitations/resolve', async (request, response) => {
    const input = bodyRecord(request)
    validateKeys(input, ['token'])
    const token = requiredText(input.token, 'token', 256)
    const invitation = await database.invitation.findUnique({
      where: { tokenHash: hashOpaqueToken(token) },
      include: { organization: { select: { name: true } } },
    })
    if (!invitation) fail(404, 'INVITATION_NOT_FOUND', 'Invitation not found')
    publicInvitationState(invitation.status, invitation.expiresAt)
    response.json({
      invitation: {
        email: invitation.email,
        organizationName: invitation.organization.name,
        role: invitation.role,
        expiresAt: invitation.expiresAt,
      },
    })
  })

  router.post('/invitations/accept', async (request, response) => {
    const input = bodyRecord(request)
    validateKeys(input, ['token', 'name', 'password'])
    const token = requiredText(input.token, 'token', 256)
    const password = typeof input.password === 'string' ? input.password : ''
    if (!password || Buffer.byteLength(password, 'utf8') > 72) {
      fail(400, 'INVALID_INPUT', 'A valid account password is required')
    }

    const invitation = await database.invitation.findUnique({
      where: { tokenHash: hashOpaqueToken(token) },
      include: { organization: { select: { name: true } } },
    })
    if (!invitation) fail(404, 'INVITATION_NOT_FOUND', 'Invitation not found')
    publicInvitationState(invitation.status, invitation.expiresAt)

    const email = normalizeEmail(invitation.email)
    const existingUser = await database.user.findUnique({
      where: { email },
      include: { membership: true },
    })
    if (existingUser?.membership) {
      fail(409, 'ALREADY_IN_ORGANIZATION', 'This account already belongs to an organization')
    }

    let name: string
    let passwordHash: string | undefined
    if (existingUser) {
      if (!await passwordMatches(existingUser.passwordHash, password)) {
        fail(401, 'INVALID_CREDENTIALS', 'Invitation acceptance failed')
      }
      name = existingUser.name
    } else {
      name = requiredText(input.name, 'name', 120)
      if (!isStrongPassword(password)) {
        fail(400, 'INVALID_INPUT', 'Password must be at least 12 characters and no more than 72 UTF-8 bytes')
      }
      passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS)
    }

    const now = new Date()
    const accepted = await database.$transaction(async (transaction) => {
      const currentInvitation = await transaction.invitation.findUnique({
        where: { id: invitation.id },
        include: { organization: { select: { name: true } } },
      })
      if (!currentInvitation) fail(404, 'INVITATION_NOT_FOUND', 'Invitation not found')
      publicInvitationState(currentInvitation.status, currentInvitation.expiresAt)

      return withOrganizationLock(transaction, currentInvitation.organizationId, async () => {
        const [activeMemberships, otherPendingInvitations, subscription] = await Promise.all([
          transaction.membership.count({
            where: { organizationId: currentInvitation.organizationId, status: MembershipStatus.ACTIVE },
          }),
          transaction.invitation.count({
            where: {
              organizationId: currentInvitation.organizationId,
              status: InvitationStatus.PENDING,
              expiresAt: { gt: now },
              id: { not: currentInvitation.id },
            },
          }),
          transaction.subscription.findUnique({
            where: { organizationId: currentInvitation.organizationId },
            include: { plan: true },
          }),
        ])
        if (!subscription) fail(503, 'SUBSCRIPTION_NOT_CONFIGURED', 'Organization plan is not configured')
        const plan = await effectivePlan(transaction, subscription)
        const seatUsage = activeMemberships + otherPendingInvitations
        if (seatUsage >= plan.seatLimit) {
          const upgradePlan = await nextPlanForLimit(transaction, 'seats', plan.seatLimit)
          const guidance = upgradePlan ? ` Upgrade to ${upgradePlan} to add more seats.` : ''
          fail(
            409,
            'SEAT_LIMIT_REACHED',
            `The ${plan.name} plan's seat limit has been reached (${seatUsage}/${plan.seatLimit}).${guidance}`,
            { currentPlan: plan.name, usage: seatUsage, limit: plan.seatLimit, ...(upgradePlan ? { upgradePlan } : {}) },
          )
        }

        const latestUser = await transaction.user.findUnique({ where: { email }, include: { membership: true } })
        if (latestUser && (!existingUser || latestUser.id !== existingUser.id)) {
          fail(409, 'EMAIL_EXISTS', 'An account with this email already exists')
        }
        const user = latestUser
          ? latestUser
          : await transaction.user.create({
            data: { name, email, passwordHash: passwordHash as string },
            include: { membership: true },
          })
        if (!user || user.membership) fail(409, 'ALREADY_IN_ORGANIZATION', 'This account already belongs to an organization')

        const membership = await transaction.membership.create({
          data: {
            organizationId: currentInvitation.organizationId,
            userId: user.id,
            role: currentInvitation.role,
            status: MembershipStatus.ACTIVE,
          },
          include: { organization: true, user: true },
        })
        await transaction.invitation.update({
          where: { id: currentInvitation.id },
          data: { status: InvitationStatus.ACCEPTED, acceptedAt: now },
        })
        await audit(transaction, auditActor(membership), 'INVITATION_ACCEPTED', 'Invitation', currentInvitation.id)
        return membership
      })
    })

    response.status(201).json({
      message: 'Invitation accepted. Sign in to continue.',
      user: { id: accepted.user.id, name: accepted.user.name, email: accepted.user.email },
      organization: { id: accepted.organization.id, name: accepted.organization.name, role: accepted.role },
    })
  })

  router.use(authenticateWorkspace(database))

  router.get('/organization', async (_request, response) => {
    const actor = context(response)
    const organization = await database.organization.findUnique({
      where: { id: actor.organizationId },
      select: { id: true, name: true, createdAt: true, updatedAt: true },
    })
    if (!organization) fail(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found')
    response.json({ item: organization })
  })

  router.patch('/organization', requireRoles(MembershipRole.OWNER), async (request, response) => {
    const actor = context(response)
    const input = bodyRecord(request)
    validateKeys(input, ['name'])
    const name = requiredText(input.name, 'name', 160)
    const organization = await database.$transaction(async (transaction) => {
      const updated = await transaction.organization.update({
        where: { id: actor.organizationId },
        data: { name },
      })
      await audit(transaction, actor, 'ORGANIZATION_UPDATED', 'Organization', updated.id)
      return updated
    })
    response.json({ item: organization })
  })

  router.get('/organization/members', requireRoles(...inviteRoles), async (request, response) => {
    const actor = context(response)
    const { page, pageSize, skip } = pagination(request)
    const [items, total] = await Promise.all([
      database.membership.findMany({
        where: { organizationId: actor.organizationId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take: pageSize,
        include: { user: { select: { id: true, name: true, email: true } } },
      }),
      database.membership.count({ where: { organizationId: actor.organizationId } }),
    ])
    response.json({ items, page, pageSize, total })
  })

  router.get('/organization/assignable-members', requireRoles(...assignmentRoles), async (_request, response) => {
    const actor = context(response)
    const items = await database.membership.findMany({
      where: { organizationId: actor.organizationId, status: MembershipStatus.ACTIVE },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        role: true,
        user: { select: { id: true, name: true } },
      },
    })
    response.json({ items })
  })

  router.patch('/organization/members/:membershipId', requireRoles(MembershipRole.OWNER), async (request, response) => {
    const actor = context(response)
    const membershipId = uuid(request.params.membershipId, 'membershipId')
    const input = bodyRecord(request)
    validateKeys(input, ['role'])
    const role = enumValue(input.role, Object.values(MembershipRole), 'role')
    const updated = await database.$transaction(async (transaction) => withOrganizationLock(
      transaction,
      actor.organizationId,
      async () => {
      const target = await transaction.membership.findUnique({
        where: { id_organizationId: { id: membershipId, organizationId: actor.organizationId } },
        select: { id: true, role: true, status: true },
      })
      if (!target) fail(404, 'MEMBERSHIP_NOT_FOUND', 'Member not found')
      if (target.role === MembershipRole.OWNER && role !== MembershipRole.OWNER && target.status === MembershipStatus.ACTIVE) {
        const owners = await transaction.membership.count({
          where: { organizationId: actor.organizationId, role: MembershipRole.OWNER, status: MembershipStatus.ACTIVE },
        })
        if (owners <= 1) fail(409, 'LAST_OWNER', 'An organization must have at least one active Owner')
      }
      const changed = await transaction.membership.update({
        where: { id_organizationId: { id: membershipId, organizationId: actor.organizationId } },
        data: { role },
        include: { user: { select: { id: true, name: true, email: true } } },
      })
      await audit(transaction, actor, 'MEMBERSHIP_ROLE_CHANGED', 'Membership', membershipId, {
        previousRole: target.role,
        role,
      })
      return changed
      },
    ))
    response.json({ item: updated })
  })

  router.delete('/organization/members/:membershipId', requireRoles(MembershipRole.OWNER), async (request, response) => {
    const actor = context(response)
    const membershipId = uuid(request.params.membershipId, 'membershipId')
    await database.$transaction(async (transaction) => withOrganizationLock(
      transaction,
      actor.organizationId,
      async () => {
      const target = await transaction.membership.findUnique({
        where: { id_organizationId: { id: membershipId, organizationId: actor.organizationId } },
        select: { id: true, userId: true, role: true, status: true },
      })
      if (!target) fail(404, 'MEMBERSHIP_NOT_FOUND', 'Member not found')
      if (target.role === MembershipRole.OWNER && target.status === MembershipStatus.ACTIVE) {
        const owners = await transaction.membership.count({
          where: { organizationId: actor.organizationId, role: MembershipRole.OWNER, status: MembershipStatus.ACTIVE },
        })
        if (owners <= 1) fail(409, 'LAST_OWNER', 'An organization must have at least one active Owner')
      }
      await transaction.task.updateMany({
        where: { organizationId: actor.organizationId, assigneeMembershipId: membershipId },
        data: { assigneeMembershipId: null },
      })
      await transaction.refreshSession.updateMany({
        where: { userId: target.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      })
      await transaction.membership.delete({
        where: { id_organizationId: { id: membershipId, organizationId: actor.organizationId } },
      })
      await audit(transaction, actor, 'MEMBERSHIP_REMOVED', 'Membership', membershipId, { role: target.role })
      },
    ))
    response.status(204).end()
  })

  router.get('/organization/invitations', requireRoles(...inviteRoles), async (request, response) => {
    const actor = context(response)
    const { page, pageSize, skip } = pagination(request)
    const now = new Date()
    const [items, total, pendingCount] = await Promise.all([
      database.invitation.findMany({
        where: { organizationId: actor.organizationId },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: pageSize,
        select: {
          id: true,
          inviterMembershipId: true,
          email: true,
          role: true,
          status: true,
          expiresAt: true,
          acceptedAt: true,
          createdAt: true,
        },
      }),
      database.invitation.count({ where: { organizationId: actor.organizationId } }),
      database.invitation.count({ where: { organizationId: actor.organizationId, status: InvitationStatus.PENDING, expiresAt: { gt: now } } }),
    ])
    response.json({ items, page, pageSize, total, pendingCount })
  })

  router.post('/organization/invitations', requireRoles(...inviteRoles), async (request, response) => {
    const actor = context(response)
    const input = bodyRecord(request)
    validateKeys(input, ['email', 'role'])
    const email = requiredText(input.email, 'email', 254).toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'INVALID_INPUT', 'email must be a valid email address')
    const role = enumValue(input.role, Object.values(MembershipRole), 'role')

    const rawToken = createOpaqueToken()
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS)
    const invitation = await database.$transaction(async (transaction) => withOrganizationLock(
      transaction,
      actor.organizationId,
      async () => {
        const inviterMembership = await transaction.membership.findUnique({
          where: {
            id_organizationId: {
              id: actor.membershipId,
              organizationId: actor.organizationId,
            },
          },
          select: { userId: true, role: true, status: true },
        })
        if (
          !inviterMembership
          || inviterMembership.userId !== actor.userId
          || inviterMembership.status !== MembershipStatus.ACTIVE
        ) {
          fail(401, 'UNAUTHENTICATED', 'Active organization membership required')
        }
        if (
          inviterMembership.role !== MembershipRole.OWNER
          && inviterMembership.role !== MembershipRole.ADMIN
        ) {
          fail(403, 'FORBIDDEN', 'Insufficient organization role')
        }
        if (
          role === MembershipRole.OWNER
          || (inviterMembership.role === MembershipRole.ADMIN && role === MembershipRole.ADMIN)
        ) {
          fail(403, 'FORBIDDEN', 'Insufficient organization role to assign this invitation role')
        }

        const existingUser = await transaction.user.findUnique({
          where: { email },
          include: { membership: { select: { id: true, organizationId: true } } },
        })
        if (existingUser?.membership?.organizationId === actor.organizationId) {
          fail(409, 'ALREADY_IN_ORGANIZATION', 'This user is already a member of this organization.')
        }
        if (existingUser?.membership) {
          fail(409, 'ALREADY_IN_ORGANIZATION', 'This account already belongs to an organization')
        }
        const pending = await transaction.invitation.findFirst({
          where: {
            organizationId: actor.organizationId,
            email,
            status: InvitationStatus.PENDING,
            expiresAt: { gt: new Date() },
          },
          select: { id: true },
        })
        if (pending) fail(409, 'INVITATION_PENDING', 'A pending invitation already exists for this email')

        const [activeMemberships, pendingInvitations, subscription] = await Promise.all([
          transaction.membership.count({
            where: { organizationId: actor.organizationId, status: MembershipStatus.ACTIVE },
          }),
          transaction.invitation.count({
            where: {
              organizationId: actor.organizationId,
              status: InvitationStatus.PENDING,
              expiresAt: { gt: new Date() },
            },
          }),
          transaction.subscription.findUnique({
            where: { organizationId: actor.organizationId },
            include: { plan: true },
          }),
        ])
        if (!subscription) fail(503, 'SUBSCRIPTION_NOT_CONFIGURED', 'Organization plan is not configured')
        const plan = await effectivePlan(transaction, subscription)
        const seatUsage = activeMemberships + pendingInvitations
        if (seatUsage >= plan.seatLimit) {
          const upgradePlan = await nextPlanForLimit(transaction, 'seats', plan.seatLimit)
          const guidance = upgradePlan ? ` Upgrade to ${upgradePlan} to add more seats.` : ''
          fail(
            409,
            'SEAT_LIMIT_REACHED',
            `The ${plan.name} plan's seat limit has been reached (${seatUsage}/${plan.seatLimit}).${guidance}`,
            { currentPlan: plan.name, usage: seatUsage, limit: plan.seatLimit, ...(upgradePlan ? { upgradePlan } : {}) },
          )
        }

        const created = await transaction.invitation.create({
          data: {
            organizationId: actor.organizationId,
            inviterMembershipId: actor.membershipId,
            email,
            role,
            tokenHash: hashOpaqueToken(rawToken),
            expiresAt,
          },
        })
        await audit(transaction, actor, 'INVITATION_CREATED', 'Invitation', created.id)
        return created
      },
    ))

    try {
      await deliverInvitationEmail({
        email,
        organizationName: actor.organizationName,
        invitationUrl: invitationUrl(rawToken),
        expiresAt,
      })
    } catch (error) {
      await database.invitation.deleteMany({ where: { id: invitation.id, status: InvitationStatus.PENDING } })
      throw error
    }

    response.status(201).json({
      invitation: {
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        status: invitation.status,
        expiresAt: invitation.expiresAt,
      },
    })
  })

  return router
}
