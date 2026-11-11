import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createCsrfToken,
  createOpaqueToken,
  assertAuthSecrets,
  hashOpaqueToken,
  isStrongPassword,
  isValidCsrfToken,
  normalizeEmail,
  signAccessToken,
  verifyAccessToken,
} from './security.js'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('authentication security helpers', () => {
  it('signs short-lived access tokens and rejects tampering or expiry', () => {
    vi.stubEnv('JWT_SECRET', 'test-only-jwt-secret-with-more-than-32-bytes')
    const now = Date.UTC(2026, 0, 1)
    const token = signAccessToken('user-id', now)

    expect(verifyAccessToken(token, now)).toBe('user-id')
    expect(verifyAccessToken(token, now + 15 * 60 * 1000)).toBeNull()
    expect(verifyAccessToken(`${token.slice(0, -1)}x`, now)).toBeNull()
  })

  it('signs CSRF values and compares only valid signed tokens', () => {
    vi.stubEnv('CSRF_SECRET', 'test-only-csrf-secret-with-more-than-32-bytes')
    const token = createCsrfToken()

    expect(isValidCsrfToken(token)).toBe(true)
    expect(isValidCsrfToken(`${token}x`)).toBe(false)
    expect(isValidCsrfToken('')).toBe(false)
  })

  it('requires separate signing secrets', () => {
    vi.stubEnv('JWT_SECRET', 'same-test-only-secret-with-more-than-32-bytes')
    vi.stubEnv('CSRF_SECRET', 'same-test-only-secret-with-more-than-32-bytes')

    expect(assertAuthSecrets).toThrow(/must be different/)
  })

  it('creates high-entropy opaque tokens and stores only their digest', () => {
    const token = createOpaqueToken()
    const digest = hashOpaqueToken(token)

    expect(token).toHaveLength(43)
    expect(digest).toMatch(/^[a-f0-9]{64}$/)
    expect(digest).not.toContain(token)
  })

  it('normalizes email and enforces password length and bcrypt byte limits', () => {
    expect(normalizeEmail('  Example@Company.test ')).toBe('example@company.test')
    expect(isStrongPassword('A strong phrase 123!')).toBe(true)
    expect(isStrongPassword('short')).toBe(false)
    expect(isStrongPassword('é'.repeat(37))).toBe(false)
  })
})
