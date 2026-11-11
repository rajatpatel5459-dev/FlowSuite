import { afterEach, describe, expect, it, vi } from 'vitest'

const { createTransport, sendMail } = vi.hoisted(() => ({
  createTransport: vi.fn(),
  sendMail: vi.fn(),
}))

vi.mock('nodemailer', () => ({
  default: { createTransport },
}))

import { sendOrganizationInvitationEmail, sendPasswordResetEmail } from './mailer.js'

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})

describe('password reset email delivery', () => {
  it('sends reset instructions through the configured local mail service', async () => {
    createTransport.mockReturnValue({ sendMail })
    vi.stubEnv('SMTP_HOST', 'mailpit')
    vi.stubEnv('SMTP_PORT', '1025')

    await sendPasswordResetEmail({
      email: 'person@example.test',
      resetUrl: 'http://localhost:5173/reset-password?token=opaque',
    })

    expect(createTransport).toHaveBeenCalledWith({ host: 'mailpit', port: 1025, secure: false })
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'person@example.test',
      subject: 'Reset your FlowSuite password',
      text: expect.stringContaining('expires in one hour'),
    }))
  })

  it('refuses non-local SMTP hosts before attempting delivery', async () => {
    vi.stubEnv('SMTP_HOST', 'smtp.external.example')
    vi.stubEnv('SMTP_PORT', '1025')
    vi.stubEnv('NODE_ENV', 'development')

    await expect(sendPasswordResetEmail({
      email: 'person@example.test',
      resetUrl: 'http://localhost:5173/reset-password?token=opaque',
    })).rejects.toThrow(/restricted to the local Mailpit service/)
    expect(createTransport).not.toHaveBeenCalled()
  })

  it('rejects invalid SMTP configuration and propagates transport failures', async () => {
    vi.stubEnv('SMTP_HOST', 'localhost')
    vi.stubEnv('SMTP_PORT', '70000')
    await expect(sendPasswordResetEmail({ email: 'person@example.test' }))
      .rejects.toThrow(/not configured/)

    vi.stubEnv('SMTP_PORT', '1025')
    const deliveryError = new Error('SMTP unavailable')
    sendMail.mockRejectedValue(deliveryError)
    createTransport.mockReturnValue({ sendMail })
    await expect(sendPasswordResetEmail({ email: 'person@example.test' })).rejects.toBe(deliveryError)
  })

  it('sends an invitation with its organization and expiry details', async () => {
    createTransport.mockReturnValue({ sendMail })
    vi.stubEnv('SMTP_HOST', '127.0.0.1')
    vi.stubEnv('SMTP_PORT', '1025')
    const expiresAt = new Date('2026-11-18T12:00:00.000Z')

    await sendOrganizationInvitationEmail({
      email: 'invitee@example.test',
      organizationName: 'Example Org',
      invitationUrl: 'http://localhost:5173/accept-invitation#token=opaque',
      expiresAt,
    })

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'invitee@example.test',
      subject: 'Invitation to join Example Org on FlowSuite',
      text: expect.stringContaining(expiresAt.toISOString()),
    }))
  })
})
