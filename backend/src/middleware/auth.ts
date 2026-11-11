import { MembershipStatus, type MembershipRole, type PrismaClient } from '@prisma/client'
import type { NextFunction, Request, Response } from 'express'
import { prisma } from '../lib/prisma.js'
import { verifyAccessToken } from '../auth/security.js'

export interface WorkspaceContext {
  userId: string
  userName: string
  userEmail: string
  membershipId: string
  organizationId: string
  organizationName: string
  role: MembershipRole
}

export function authenticateWorkspace(database: PrismaClient = prisma) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const authorization = request.get('authorization')
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : ''
    const userId = token ? verifyAccessToken(token) : null
    if (!userId) {
      next(Object.assign(new Error('Authentication required'), { status: 401, code: 'UNAUTHENTICATED' }))
      return
    }

    const membership = await database.membership.findUnique({
      where: { userId },
      include: { user: true, organization: true },
    })
    if (!membership || membership.status !== MembershipStatus.ACTIVE) {
      next(Object.assign(new Error('Active organization membership required'), { status: 401, code: 'UNAUTHENTICATED' }))
      return
    }

    response.locals.workspace = {
      userId,
      userName: membership.user.name,
      userEmail: membership.user.email,
      membershipId: membership.id,
      organizationId: membership.organizationId,
      organizationName: membership.organization.name,
      role: membership.role,
    } satisfies WorkspaceContext
    next()
  }
}

export function requireRoles(...roles: MembershipRole[]) {
  return (_request: Request, response: Response, next: NextFunction): void => {
    const workspace = response.locals.workspace as WorkspaceContext | undefined
    if (!workspace) {
      next(Object.assign(new Error('Authentication required'), { status: 401, code: 'UNAUTHENTICATED' }))
      return
    }
    if (!roles.includes(workspace.role)) {
      next(Object.assign(new Error('Insufficient organization role'), { status: 403, code: 'FORBIDDEN' }))
      return
    }
    next()
  }
}
