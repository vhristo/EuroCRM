import mongoose, { Schema, Document, Types } from 'mongoose'
import { ROLES, type Role } from '@/lib/permissions'

/**
 * An open invitation. It is deleted when it is accepted, withdrawn or expired, so
 * every document here is one that can still be used. Only a hash of the token is
 * stored: whoever has the token can join the organization.
 */
export interface IInvitationDocument extends Document {
  organizationId: Types.ObjectId
  email: string
  role: Role
  tokenHash: string
  invitedBy: Types.ObjectId
  expiresAt: Date
}

const invitationSchema = new Schema<IInvitationDocument>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    role: { type: String, enum: ROLES, required: true },
    tokenHash: { type: String, required: true, unique: true },
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
)

// Inviting an address again replaces its invitation, and with it the old link
invitationSchema.index({ organizationId: 1, email: 1 }, { unique: true })
// MongoDB deletes expired documents once a minute, so queries check the date too
invitationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

const Invitation =
  mongoose.models.Invitation ??
  mongoose.model<IInvitationDocument>('Invitation', invitationSchema)

export default Invitation
