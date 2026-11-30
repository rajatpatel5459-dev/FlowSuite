import { createHmac } from 'node:crypto'
import express from 'express'
import { Prisma, type PrismaClient } from '@prisma/client'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRazorpayWebhookRouter } from './webhook.js'

const secret = 'razorpay-local-webhook-secret'

function signedBody(body: string) {
  return createHmac('sha256', secret).update(body).digest('hex')
}

function appFor(database: PrismaClient) {
  const app = express()
  app.use(express.raw({ type: 'application/json' }))
  app.use('/v1/billing/webhooks/razorpay', createRazorpayWebhookRouter(database))
  return app
}

afterEach(() => vi.unstubAllEnvs())

describe('Razorpay webhook verification and idempotency', () => {
  it('rejects an invalid signature before writing an event', async () => {
    vi.stubEnv('RAZORPAY_WEBHOOK_SECRET', secret)
    const create = vi.fn()
    const database = { razorpayWebhookEvent: { create } } as unknown as PrismaClient
    const payload = JSON.stringify({ event: 'payment.captured' })
    const response = await request(appFor(database)).post('/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', '0'.repeat(64))
      .set('x-razorpay-event-id', 'evt_invalid')
      .set('Content-Type', 'application/json').send(payload)
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('INVALID_RAZORPAY_SIGNATURE')
    expect(create).not.toHaveBeenCalled()
  })

  it('acknowledges a duplicate signed event', async () => {
    vi.stubEnv('RAZORPAY_WEBHOOK_SECRET', secret)
    const create = vi.fn().mockRejectedValue(new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' }))
    const database = {
      razorpayWebhookEvent: { create, findUnique: vi.fn().mockResolvedValue({ id: 'evt_duplicate' }) },
    } as unknown as PrismaClient
    const payload = JSON.stringify({ event: 'payment.captured' })
    await request(appFor(database)).post('/v1/billing/webhooks/razorpay')
      .set('x-razorpay-signature', signedBody(payload))
      .set('x-razorpay-event-id', 'evt_duplicate')
      .set('Content-Type', 'application/json').send(payload)
      .expect(200, { received: true, duplicate: true })
    expect(create).toHaveBeenCalledTimes(1)
  })
})
