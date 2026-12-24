import mongoose, { Schema, Document, Types } from 'mongoose'

/**
 * An address that must not receive campaigns from an organization.
 *
 * Kept apart from Contact so that it survives deleting, re-importing, merging
 * or erasing the contact. Only a hash of the address is stored, which is enough
 * to recognise it and lets the entry outlive a GDPR erasure.
 */
export interface IEmailSuppressionDocument extends Document {
  organizationId: Types.ObjectId
  emailHash: string
  /** `link`: the recipient unsubscribed. `staff`: a user recorded the request. */
  source: 'link' | 'staff'
  createdBy?: Types.ObjectId
  createdAt: Date
}

const emailSuppressionSchema = new Schema<IEmailSuppressionDocument>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    emailHash: { type: String, required: true },
    source: { type: String, enum: ['link', 'staff'], required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
)

emailSuppressionSchema.index({ organizationId: 1, emailHash: 1 }, { unique: true })

const EmailSuppression =
  mongoose.models.EmailSuppression ??
  mongoose.model<IEmailSuppressionDocument>('EmailSuppression', emailSuppressionSchema)

export default EmailSuppression
