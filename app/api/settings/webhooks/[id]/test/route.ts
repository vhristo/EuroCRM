import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'
import { requireAuth } from '@/lib/auth'
import { requirePermission } from '@/lib/rbac'
import { connectDB } from '@/lib/db'
import { postToWebhook } from '@/lib/webhooks'
import Webhook, { type IWebhookDocument } from '@/models/Webhook'
import WebhookDelivery from '@/models/WebhookDelivery'

type RouteContext = { params: Promise<{ id: string }> }

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = requirePermission(auth, 'webhooks:read')
  if (denied) return denied

  const { id } = await context.params

  try {
    await connectDB()

    const webhook = await Webhook.findOne({
      _id: id,
      organizationId: auth.organizationId,
    }).lean<(IWebhookDocument & { _id: Types.ObjectId }) | null>()

    if (!webhook) {
      return NextResponse.json({ error: 'Webhook not found' }, { status: 404 })
    }

    const now = new Date()
    const deliveryId = new Types.ObjectId()
    const data = {
      message: 'This is a test webhook delivery from EuroCRM',
      webhookId: id,
      timestamp: now.toISOString(),
    }
    const result = await postToWebhook(webhook, String(deliveryId), {
      event: 'test',
      organizationId: auth.organizationId,
      data,
      timestamp: now.toISOString(),
    })

    // A test is not repeated when it fails
    await WebhookDelivery.create({
      ...result,
      _id: deliveryId,
      webhookId: id,
      organizationId: auth.organizationId,
      event: 'test',
      payload: data,
      occurredAt: now,
      deliveredAt: new Date(),
    })

    return NextResponse.json(result)
  } catch (error: unknown) {
    console.error('[POST /api/settings/webhooks/[id]/test]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
