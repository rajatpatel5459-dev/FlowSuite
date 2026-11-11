import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60
const ACCESS_TOKEN_ISSUER = 'flowsuite-api'

interface AccessTokenPayload {
  sub: string
  iat: number
  exp: number
  iss: string
}

function getSecret(name: 'JWT_SECRET' | 'CSRF_SECRET'): string {
  const secret = process.env[name]
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error(`${name} must be configured with at least 32 bytes`)
  }
  return secret
}

export function assertAuthSecrets(): void {
  const jwtSecret = getSecret('JWT_SECRET')
  const csrfSecret = getSecret('CSRF_SECRET')
  if (jwtSecret === csrfSecret) {
    throw new Error('JWT_SECRET and CSRF_SECRET must be different values')
  }
}

function encodeJson(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

function signHmac(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('base64url')
}

export function signAccessToken(userId: string, now = Date.now()): string {
  const secret = getSecret('JWT_SECRET')
  const issuedAt = Math.floor(now / 1000)
  const header = encodeJson({ alg: 'HS256', typ: 'JWT' })
  const payload = encodeJson({
    sub: userId,
    iat: issuedAt,
    exp: issuedAt + ACCESS_TOKEN_TTL_SECONDS,
    iss: ACCESS_TOKEN_ISSUER,
  } satisfies AccessTokenPayload)
  const signingInput = `${header}.${payload}`
  return `${signingInput}.${signHmac(signingInput, secret)}`
}

export function verifyAccessToken(token: string, now = Date.now()): string | null {
  if (token.length > 4096) return null
  const segments = token.split('.')
  if (segments.length !== 3) return null

  const secret = getSecret('JWT_SECRET')
  try {
    const [encodedHeader, encodedPayload, signature] = segments
    const signingInput = `${encodedHeader}.${encodedPayload}`
    const expected = Buffer.from(signHmac(signingInput, secret))
    const actual = Buffer.from(signature)
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null

    const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as {
      alg?: string
      typ?: string
    }
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as Partial<AccessTokenPayload>
    const nowSeconds = Math.floor(now / 1000)
    if (
      header.alg !== 'HS256' ||
      header.typ !== 'JWT' ||
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      payload.iss !== ACCESS_TOKEN_ISSUER ||
      typeof payload.exp !== 'number' ||
      typeof payload.iat !== 'number' ||
      payload.exp <= nowSeconds ||
      payload.iat > nowSeconds + 60
    ) {
      return null
    }
    return payload.sub
  } catch {
    return null
  }
}

export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function createOpaqueToken(): string {
  return randomBytes(32).toString('base64url')
}

export function createCsrfToken(): string {
  const secret = getSecret('CSRF_SECRET')
  const nonce = randomBytes(32).toString('base64url')
  return `${nonce}.${signHmac(nonce, secret)}`
}

export function isValidCsrfToken(token: string): boolean {
  if (token.length > 256) return false
  const [nonce, signature, ...rest] = token.split('.')
  if (!nonce || !signature || rest.length > 0) return false
  const secret = getSecret('CSRF_SECRET')
  try {
    const expected = Buffer.from(signHmac(nonce, secret))
    const actual = Buffer.from(signature)
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function isValidEmail(email: string): boolean {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

export function isStrongPassword(password: string): boolean {
  return password.length >= 12 && Buffer.byteLength(password, 'utf8') <= 72
}
