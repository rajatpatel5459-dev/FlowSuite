import nodemailer from 'nodemailer'

interface ResetEmail {
  email: string
  resetUrl?: string
}

interface OrganizationInvitationEmail {
  email: string
  organizationName: string
  invitationUrl: string
  expiresAt: Date
}

function localMailer(): ReturnType<typeof nodemailer.createTransport> {
  const host = process.env.SMTP_HOST
  const port = Number(process.env.SMTP_PORT ?? 1025)
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Email delivery is not configured')
  }
  if (!['mailpit', 'localhost', '127.0.0.1'].includes(host)) {
    throw new Error('Email delivery is restricted to the local Mailpit service')
  }
  return nodemailer.createTransport({ host, port, secure: false })
}

export async function sendPasswordResetEmail({ email, resetUrl }: ResetEmail): Promise<void> {
  const from = process.env.SMTP_FROM ?? 'FlowSuite <no-reply@flowsuite.local>'
  const transporter = localMailer()
  await transporter.sendMail({
    from,
    to: email,
    subject: 'Reset your FlowSuite password',
    text: resetUrl
      ? `If this address is associated with a FlowSuite account, reset your password using this one-time link: ${resetUrl}\n\nThe link expires in one hour. Ignore this message if you did not request a reset.`
      : 'If this address is associated with a FlowSuite account, a password reset link is available. Ignore this message if you did not request a reset.',
  })
}

export async function sendOrganizationInvitationEmail({
  email,
  organizationName,
  invitationUrl,
  expiresAt,
}: OrganizationInvitationEmail): Promise<void> {
  const from = process.env.SMTP_FROM ?? 'FlowSuite <no-reply@flowsuite.local>'
  const transporter = localMailer()
  await transporter.sendMail({
    from,
    to: email,
    subject: `Invitation to join ${organizationName} on FlowSuite`,
    text: `You have been invited to join ${organizationName} on FlowSuite. Accept the invitation using this link: ${invitationUrl}\n\nThe invitation expires at ${expiresAt.toISOString()}.`,
  })
}
