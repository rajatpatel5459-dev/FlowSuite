import type { Prisma } from '@prisma/client'
import type { Request, Response } from 'express'
import { describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  audit,
  bodyRecord,
  context,
  ensureProject,
  enumValue,
  fail,
  optionalDate,
  optionalEmail,
  optionalText,
  pagination,
  requiredText,
  uuid,
  validateKeys,
  withOrganizationLock,
} from './common.js'

function expectApiError(operation: () => unknown, status: number, code: string) {
  try {
    operation()
    throw new Error('Expected operation to throw')
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status, code })
  }
}

describe('shared API validation helpers', () => {
  it('rejects invalid object bodies and unexpected fields', () => {
    expectApiError(() => bodyRecord({ body: [] } as unknown as Request), 400, 'INVALID_INPUT')
    expect(bodyRecord({ body: { name: 'Valid' } } as unknown as Request)).toEqual({ name: 'Valid' })
    expectApiError(() => validateKeys({ name: 'Valid', organizationId: 'forged' }, ['name']), 400, 'INVALID_INPUT')
    expect(() => validateKeys({ name: 'Valid' }, ['name'])).not.toThrow()
  })

  it('validates required and optional text, email, UUID, date, and enum values', () => {
    expect(requiredText('  Customer  ', 'name', 20)).toBe('Customer')
    expectApiError(() => requiredText(' ', 'name', 20), 400, 'INVALID_INPUT')
    expectApiError(() => requiredText('long', 'name', 3), 400, 'INVALID_INPUT')
    expect(optionalText(undefined, 'phone', 40)).toBeUndefined()
    expect(optionalText('', 'phone', 40)).toBeNull()
    expect(optionalText('  123  ', 'phone', 40)).toBe('123')
    expectApiError(() => optionalText(12, 'phone', 40), 400, 'INVALID_INPUT')
    expectApiError(() => optionalText('x'.repeat(41), 'phone', 40), 400, 'INVALID_INPUT')
    expect(optionalEmail(' USER@Example.test ')).toBe('user@example.test')
    expect(optionalEmail(null)).toBeNull()
    expect(optionalEmail(undefined)).toBeUndefined()
    expectApiError(() => optionalEmail('bad email'), 400, 'INVALID_INPUT')
    expect(uuid('00000000-0000-4000-8000-000000000001', 'id')).toBe('00000000-0000-4000-8000-000000000001')
    expectApiError(() => uuid('not-a-uuid', 'id'), 400, 'INVALID_INPUT')
    expect(optionalDate('2026-01-02T03:04:05.000Z', 'dueAt')).toBeInstanceOf(Date)
    expect(optionalDate('', 'dueAt')).toBeNull()
    expectApiError(() => optionalDate('not-a-date', 'dueAt'), 400, 'INVALID_INPUT')
    expect(enumValue('ACTIVE', ['ACTIVE', 'INACTIVE'] as const, 'status')).toBe('ACTIVE')
    expectApiError(() => enumValue('UNKNOWN', ['ACTIVE'] as const, 'status'), 400, 'INVALID_INPUT')
  })

  it('validates pagination defaults, bounds, and safe integer limits', () => {
    expect(pagination({ query: {} } as unknown as Request)).toEqual({ page: 1, pageSize: 20, skip: 0 })
    expect(pagination({ query: { page: '3', pageSize: '10' } } as unknown as Request))
      .toEqual({ page: 3, pageSize: 10, skip: 20 })
    for (const query of [
      { page: '0' },
      { page: '10001' },
      { pageSize: '1.5' },
      { page: '9007199254740992' },
      { pageSize: '101' },
    ]) {
      expectApiError(() => pagination({ query } as unknown as Request), 400, 'INVALID_INPUT')
    }
  })

  it('requires workspace context and throws typed API errors', () => {
    expectApiError(() => context({ locals: {} } as unknown as Response), 401, 'UNAUTHENTICATED')
    expect(context({ locals: { workspace: { organizationId: 'org-1' } } } as unknown as Response))
      .toMatchObject({ organizationId: 'org-1' })
    expectApiError(() => fail(409, 'CONFLICT', 'Conflict'), 409, 'CONFLICT')
  })
})

describe('shared database helpers', () => {
  it('looks up projects within the organization and reports missing projects', async () => {
    const project = { id: 'project-1', organizationId: 'org-1' }
    const findUnique = vi.fn().mockResolvedValue(project)
    const database = { project: { findUnique } } as unknown as Prisma.TransactionClient
    await expect(ensureProject(database, 'org-1', 'project-1')).resolves.toBe(project)
    expect(findUnique).toHaveBeenCalledWith({
      where: { id_organizationId: { id: 'project-1', organizationId: 'org-1' } },
    })
    findUnique.mockResolvedValue(null)
    await expect(ensureProject(database, 'org-1', 'missing')).rejects.toMatchObject({
      status: 404,
      code: 'PROJECT_NOT_FOUND',
    })
  })

  it('writes audit snapshots and runs operations under an organization lock', async () => {
    const create = vi.fn().mockResolvedValue({})
    const transaction = { auditLog: { create } } as unknown as Prisma.TransactionClient
    const actor = {
      organizationId: 'org-1',
      organizationName: 'Example',
      membershipId: 'membership-1',
      userId: 'user-1',
      userName: 'Owner',
      userEmail: 'owner@example.test',
      role: 'OWNER',
    } as const
    await audit(transaction, actor, 'CUSTOMER_CREATED', 'Customer', 'customer-1')
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-1',
        organizationName: 'Example',
        actorMembershipId: 'membership-1',
        actorUserId: 'user-1',
        actorEmail: 'owner@example.test',
        action: 'CUSTOMER_CREATED',
        targetId: 'customer-1',
        metadata: {},
      }),
    })

    const queryRaw = vi.fn().mockResolvedValue([])
    const lockedTransaction = { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient
    const operation = vi.fn().mockResolvedValue('completed')
    await expect(withOrganizationLock(lockedTransaction, 'org-1', operation)).resolves.toBe('completed')
    expect(queryRaw).toHaveBeenCalledOnce()
    expect(operation).toHaveBeenCalledOnce()
  })
})
