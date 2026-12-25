import mongoose, { Schema, Document, Types } from 'mongoose'

export interface IWebhookDelivery {
  id: string
  webhookId: string
  organizationId: string
  event: string
  payload: Record<string, unknown>
  responseStatus?: number
  responseBody?: string
  success: boolean
  error?: string
  /** When the event happened */
  occurredAt?: string
  /** The last attempt */
  deliveredAt: string
  attempts?: number
  /** Only set while another attempt is due */
  nextAttemptAt?: string
}

export interface IWebhookDeliveryDocument
  extends Omit<
      IWebhookDelivery,
      | 'id'
      | 'webhookId'
      | 'organizationId'
      | 'occurredAt'
      | 'deliveredAt'
      | 'attempts'
      | 'nextAttemptAt'
    >,
    Document {
  webhookId: Types.ObjectId
  organizationId: Types.ObjectId
  occurredAt: Date
  deliveredAt: Date
  attempts: number
  nextAttemptAt?: Date
}

const webhookDeliverySchema = new Schema<IWebhookDeliveryDocument>(
  {
    webhookId: {
      type: Schema.Types.ObjectId,
      ref: 'Webhook',
      required: true,
    },
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
    },
    event: {
      type: String,
      required: true,
    },
    payload: {
      type: Schema.Types.Mixed,
      required: true,
    },
    responseStatus: {
      type: Number,
    },
    responseBody: {
      type: String,
      maxlength: 10000,
    },
    success: {
      type: Boolean,
      required: true,
    },
    error: {
      type: String,
    },
    occurredAt: { type: Date, default: Date.now },
    attempts: { type: Number, default: 1 },
    nextAttemptAt: { type: Date },
    deliveredAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    // No timestamps: true — we use deliveredAt as the single timestamp
    timestamps: false,
  }
)

// TTL index: automatically delete delivery logs after 30 days
webhookDeliverySchema.index({ deliveredAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 })
// The queue of the retry worker
webhookDeliverySchema.index({ nextAttemptAt: 1 }, { sparse: true })
webhookDeliverySchema.index({ webhookId: 1, organizationId: 1 })
webhookDeliverySchema.index({ organizationId: 1, deliveredAt: -1 })

const WebhookDelivery =
  mongoose.models.WebhookDelivery ??
  mongoose.model<IWebhookDeliveryDocument>('WebhookDelivery', webhookDeliverySchema)

export default WebhookDelivery
