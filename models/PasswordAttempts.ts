import mongoose, { Schema } from 'mongoose'

/**
 * How many wrong passwords were tried lately, for one account or one visitor. It does
 * not belong to an organization: nobody is signed in yet, and there may be no account.
 */
export interface IPasswordAttempts {
  /** A keyed hash, so that no email or IP address is stored. */
  _id: string
  count: number
  expiresAt: Date
}

const passwordAttemptsSchema = new Schema<IPasswordAttempts>({
  _id: { type: String, required: true },
  count: { type: Number, required: true },
  expiresAt: { type: Date, required: true },
})

// MongoDB deletes expired documents once a minute, so the code checks the date too
passwordAttemptsSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

const PasswordAttempts =
  (mongoose.models.PasswordAttempts as mongoose.Model<IPasswordAttempts> | undefined) ??
  mongoose.model<IPasswordAttempts>('PasswordAttempts', passwordAttemptsSchema)

export default PasswordAttempts
