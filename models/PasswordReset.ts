import mongoose, { Schema, Document, Types } from 'mongoose'

/**
 * A link to set a new password. It belongs to a user and not to an organization, like
 * the password itself. Only a hash of the token is stored: whoever has the token can
 * take over the account.
 */
export interface IPasswordResetDocument extends Document {
  userId: Types.ObjectId
  tokenHash: string
  expiresAt: Date
}

const passwordResetSchema = new Schema<IPasswordResetDocument>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true },
})

// MongoDB deletes expired documents once a minute, so queries check the date too
passwordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

const PasswordReset =
  mongoose.models.PasswordReset ??
  mongoose.model<IPasswordResetDocument>('PasswordReset', passwordResetSchema)

export default PasswordReset
