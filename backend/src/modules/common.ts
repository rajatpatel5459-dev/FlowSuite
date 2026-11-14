import { Prisma, type PrismaClient } from '@prisma/client'
import type { Request, Response } from 'express'
import type { WorkspaceContext } from '../middleware/auth.js'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export function fail(status: number, code: string, message: string, details?: Record<string, unknown>): never {
  throw new ApiError(status, code, message, details)
}

export function context(response: Response): WorkspaceContext {
  const value = response.locals.workspace as WorkspaceContext | undefined
  if (!value) fail(401, 'UNAUTHENTICATED', 'Authentication required')
  return value
}

export function bodyRecord(request: Request): Record<string, unknown> {
  if (typeof request.body !== 'object' || request.body === null || Array.isArray(request.body)) {
    fail(400, 'INVALID_INPUT', 'A JSON object is required')
  }
  return request.body as Record<string, unknown>
}

export function validateKeys(value: Record<string, unknown>, allowed: string[]): void {
  const unexpected = Object.keys(value).find((key) => !allowed.includes(key))
  if (unexpected) fail(400, 'INVALID_INPUT', `Unexpected field: ${unexpected}`)
}

export function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > maxLength) {
    fail(400, 'INVALID_INPUT', `${field} must be a non-empty string of at most ${maxLength} characters`)
  }
  return value.trim()
}

export function optionalText(value: unknown, field: string, maxLength: number): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string' || value.trim().length > maxLength) {
    fail(400, 'INVALID_INPUT', `${field} must be a string of at most ${maxLength} characters`)
  }
  return value.trim() || null
}

export function optionalEmail(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
    fail(400, 'INVALID_INPUT', 'email must be a valid email address')
  }
  return value.trim().toLowerCase()
}

export function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    fail(400, 'INVALID_INPUT', `${field} must be a valid UUID`)
  }
  return value
}

export function optionalDate(value: unknown, field: string): Date | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string') fail(400, 'INVALID_INPUT', `${field} must be an ISO date`)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) fail(400, 'INVALID_INPUT', `${field} must be an ISO date`)
  return date
}

export function enumValue<T extends string>(value: unknown, values: readonly T[], field: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) {
    fail(400, 'INVALID_INPUT', `${field} has an invalid value`)
  }
  return value as T
}

export function pagination(request: Request): { page: number; pageSize: number; skip: number } {
  const page = parsePositiveInteger(request.query.page, 1, 'page')
  const pageSize = parsePositiveInteger(request.query.pageSize, 20, 'pageSize')
  if (pageSize > 100) fail(400, 'INVALID_INPUT', 'pageSize must not exceed 100')
  if (page > 10_000) fail(400, 'INVALID_INPUT', 'page must not exceed 10000')
  return { page, pageSize, skip: (page - 1) * pageSize }
}

function parsePositiveInteger(value: unknown, fallback: number, field: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    fail(400, 'INVALID_INPUT', `${field} must be a positive integer`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) fail(400, 'INVALID_INPUT', `${field} is out of range`)
  return parsed
}

export async function audit(
  transaction: Prisma.TransactionClient,
  actor: WorkspaceContext,
  action: string,
  targetType: string,
  targetId: string,
  metadata: Prisma.InputJsonValue = {},
): Promise<void> {
  await transaction.auditLog.create({
    data: {
      organizationId: actor.organizationId,
      organizationName: actor.organizationName,
      actorMembershipId: actor.membershipId,
      actorUserId: actor.userId,
      actorName: actor.userName,
      actorEmail: actor.userEmail,
      actorRole: actor.role,
      action,
      targetType,
      targetId,
      metadata,
    },
  })
}

export async function ensureProject(
  database: PrismaClient | Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
) {
  const project = await database.project.findUnique({
    where: { id_organizationId: { id: projectId, organizationId } },
  })
  if (!project) fail(404, 'PROJECT_NOT_FOUND', 'Project not found')
  return project
}

export async function withOrganizationLock<T>(
  transaction: Prisma.TransactionClient,
  organizationId: string,
  operation: () => Promise<T>,
): Promise<T> {
  await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${organizationId}, 0)) IS NULL AS "locked"`
  return operation()
}
