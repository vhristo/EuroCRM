import { z } from 'zod'

export const CreateDataRequestSchema = z.object({
  type: z.enum(['export', 'erasure'], {
    error: (issue) =>
      issue.input === undefined
        ? 'Request type is required'
        : 'Type must be either "export" or "erasure"',
  }),
  contactId: z
    .string({ error: 'contactId is required' })
    .min(1, 'contactId cannot be empty'),
})

export const ConfirmErasureSchema = z.object({
  confirmation: z.literal('DELETE', {
    error: 'You must type DELETE to confirm erasure',
  }),
})

export type CreateDataRequestInput = z.infer<typeof CreateDataRequestSchema>
export type ConfirmErasureInput = z.infer<typeof ConfirmErasureSchema>
