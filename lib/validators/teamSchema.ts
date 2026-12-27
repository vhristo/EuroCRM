import { z } from 'zod'
import { ROLES } from '@/lib/permissions'
import { RegisterSchema } from './authSchema'

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id')

export const InviteSchema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address').max(254),
  role: z.enum(ROLES),
})

export const UpdateMemberSchema = z.object({ role: z.enum(ROLES) })

/** `transferTo` receives the contacts, deals, leads and activities of the removed member. */
export const RemoveMemberSchema = z.object({ transferTo: objectId })

export const AssignOwnerSchema = z.object({ ownerId: objectId })

export const NewAccountSchema = RegisterSchema.pick({
  firstName: true,
  lastName: true,
  password: true,
})

/** For somebody who already has an account: they confirm it is theirs. */
export const ExistingAccountSchema = z.object({
  password: z.string().min(1, 'Password is required').max(128),
})

export type InviteInput = z.infer<typeof InviteSchema>
export type NewAccountInput = z.infer<typeof NewAccountSchema>
