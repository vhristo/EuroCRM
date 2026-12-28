import { z } from 'zod'

export const LoginSchema = z.object({
  email: z.string().email('Invalid email address').toLowerCase().trim(),
  password: z.string().min(1, 'Password is required'),
})

export const RegisterSchema = z.object({
  email: z.string().email('Invalid email address').toLowerCase().trim(),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
  firstName: z.string().min(1, 'First name is required').max(100).trim(),
  lastName: z.string().min(1, 'Last name is required').max(100).trim(),
  organizationName: z.string().min(1, 'Organization name is required').max(200).trim(),
})

export const ForgotPasswordSchema = LoginSchema.pick({ email: true })

export const NewPasswordSchema = RegisterSchema.pick({ password: true })

export const ResetPasswordSchema = NewPasswordSchema.extend({
  token: z.string().min(1).max(200),
})

export type ForgotPasswordInput = z.infer<typeof ForgotPasswordSchema>
export type NewPasswordInput = z.infer<typeof NewPasswordSchema>
export type LoginInput = z.infer<typeof LoginSchema>
export type RegisterInput = z.infer<typeof RegisterSchema>
