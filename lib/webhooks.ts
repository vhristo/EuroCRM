import crypto from 'crypto'
import type { Types } from 'mongoose'
import { connectDB } from '@/lib/db'
import Webhook, { type IWebhookDocument } from '@/models/Webhook'
import WebhookDelivery, { type IWebhookDeliveryDocument } from '@/models/WebhookDelivery'
import type { WebhookEvent } from '@/types/webhook'

type LeanWebhook = IWebhookDocument & { _id: Types.ObjectId }
type LeanDelivery = IWebhookDeliveryDocument & { _id: Types.ObjectId }

/** Events in a row that could not be delivered, even after all retries. */
const MAX_UNDELIVERED = 10
const DELIVERY_TIMEOUT_MS = 10_000
/** How long an attempt can take at most. After that, another process may repeat it. */
const LEASE_MS = 60_000

const MINUTE_MS = 60_000
/** Waiting times after the first, second… failed attempt. */
const RETRY_DELAYS_MS = [1, 5, 30, 2 * 60, 8 * 60].map((minutes) => minutes * MINUTE_MS)

/**
 * Sign a webhook payload using HMAC-SHA256.
 * Returns the hex digest prefixed with "sha256=" for easy header inclusion.
 */
export function signWebhookPayload(payload: string, secret: string): string {
  const hmac = crypto.createHmac('sha256', secret)
  hmac.update(payload)
  return `sha256=${hmac.digest('hex')}`
}

/** Winning or losing a deal has its own event, which replaces `deal.updated`. */
export function dealUpdateEvent(newStatus: unknown): WebhookEvent {
  if (newStatus === 'won') return 'deal.won'
  if (newStatus === 'lost') return 'deal.lost'
  return 'deal.updated'
}

interface AttemptResult {
  success: boolean
  responseStatus: number | null
  responseBody: string | null
  error: string | null
}

/** Sends one signed request. Never throws. */
export async function postToWebhook(
  webhook: Pick<IWebhookDocument, 'url' | 'secret'> & { _id: Types.ObjectId },
  deliveryId: string,
  message: { event: string; organizationId: string; data: Record<string, unknown>; timestamp: string }
): Promise<AttemptResult> {
  const body = JSON.stringify(message)
  try {
    const response = await fetch(webhook.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': signWebhookPayload(body, webhook.secret),
        'X-EuroCRM-Event': message.event,
        'X-EuroCRM-Event-ID': deliveryId,
        'X-EuroCRM-Delivery': String(webhook._id),
      },
      body,
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    })
    return {
      success: response.ok,
      responseStatus: response.status,
      responseBody: (await response.text()).slice(0, 10000),
      error: null,
    }
  } catch (error: unknown) {
    return {
      success: false,
      responseStatus: null,
      responseBody: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Sends an event to all active subscribers in the organization. Never throws.
 *
 * Each delivery is stored before the first attempt. If that fails, or the
 * process stops, the worker in `webhookWorker.ts` tries again.
 */
export async function fireWebhooks(
  organizationId: string,
  event: string,
  data: Record<string, unknown>
): Promise<void> {
  try {
    await connectDB()

    const webhooks = await Webhook.find({
      organizationId,
      active: true,
      events: event,
    }).lean<LeanWebhook[]>()
    if (webhooks.length === 0) return

    const now = new Date()
    const deliveries = await WebhookDelivery.insertMany(
      webhooks.map((webhook) => ({
        webhookId: webhook._id,
        organizationId,
        event,
        // As the receiver gets it, so that a retry sends exactly the same
        payload: JSON.parse(JSON.stringify(data)),
        success: false,
        occurredAt: now,
        deliveredAt: now,
        attempts: 1,
        nextAttemptAt: new Date(now.getTime() + LEASE_MS),
      }))
    )

    await Promise.all(
      deliveries.map((delivery, i) => attemptDelivery(delivery.toObject(), webhooks[i]))
    )
  } catch (error: unknown) {
    console.error('[webhooks] Failed to deliver an event:', error)
  }
}

/**
 * Takes the delivery that has been due the longest, for one more attempt.
 *
 * Not scoped to an organization, on purpose: the worker serves all of them, and
 * everything done with the delivery afterwards is scoped to its organization.
 */
export function claimDueDelivery(busyWebhookIds: string[]): Promise<LeanDelivery | null> {
  const now = new Date()
  return WebhookDelivery.findOneAndUpdate(
    { nextAttemptAt: { $lte: now }, webhookId: { $nin: busyWebhookIds } },
    { $set: { nextAttemptAt: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
    { sort: { nextAttemptAt: 1 }, returnDocument: 'after' }
  ).lean<LeanDelivery | null>()
}

export async function retryDelivery(delivery: LeanDelivery): Promise<void> {
  const { webhookId, organizationId } = delivery
  // Loaded again for every attempt: a corrected address also helps waiting events
  const webhook = await Webhook.findOne({
    _id: webhookId,
    organizationId,
    active: true,
  }).lean<LeanWebhook | null>()

  if (webhook) await attemptDelivery(delivery, webhook)
  else await dropWaitingDeliveries(webhookId, organizationId)
}

async function attemptDelivery(delivery: LeanDelivery, webhook: LeanWebhook): Promise<void> {
  const { organizationId, attempts } = delivery
  const result = await postToWebhook(webhook, String(delivery._id), {
    event: delivery.event,
    organizationId: String(organizationId),
    data: delivery.payload,
    timestamp: delivery.occurredAt.toISOString(),
  })

  const now = new Date()
  const retryDelay = result.success ? undefined : RETRY_DELAYS_MS[attempts - 1]
  // Does nothing if the delivery was deleted meanwhile, for example by a GDPR erasure
  await WebhookDelivery.updateOne(
    { _id: delivery._id, organizationId },
    retryDelay === undefined
      ? { $set: { ...result, deliveredAt: now }, $unset: { nextAttemptAt: '' } }
      : {
          $set: { ...result, deliveredAt: now, nextAttemptAt: new Date(now.getTime() + retryDelay) },
        }
  )

  const filter = { _id: webhook._id, organizationId }
  if (result.success) {
    await Webhook.updateOne(filter, { $set: { failureCount: 0, lastDeliveryAt: now } })
    return
  }

  const isGivenUp = retryDelay === undefined
  const updated = await Webhook.findOneAndUpdate(
    filter,
    { $set: { lastDeliveryAt: now }, $inc: { failureCount: isGivenUp ? 1 : 0 } },
    { returnDocument: 'after' }
  ).lean<LeanWebhook | null>()

  if (isGivenUp && updated?.active && updated.failureCount >= MAX_UNDELIVERED) {
    console.warn(`[webhooks] Disabling webhook ${String(webhook._id)}: too many undelivered events`)
    await Webhook.updateOne(filter, { $set: { active: false } })
    await dropWaitingDeliveries(webhook._id, organizationId)
  }
}

/** Events must not arrive long after the fact when a webhook is switched on again. */
async function dropWaitingDeliveries(
  webhookId: Types.ObjectId,
  organizationId: Types.ObjectId
): Promise<void> {
  await WebhookDelivery.updateMany(
    { webhookId, organizationId, nextAttemptAt: { $exists: true } },
    {
      $set: { error: 'Not delivered, because the webhook was switched off' },
      $unset: { nextAttemptAt: '' },
    }
  )
}
