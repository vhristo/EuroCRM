import { z } from 'zod'
import { toUpdateSchema } from './updateSchema'
import { AssignOwnerSchema } from './teamSchema'
import { isUpdatableOnAnyEntity } from '@/lib/workflows/updatableFields'

const WorkflowConditionOperatorEnum = z.enum([
  'equals',
  'not_equals',
  'contains',
  'greater_than',
  'less_than',
  'is_set',
  'is_not_set',
])

const WorkflowTriggerEnum = z.enum([
  'deal_created',
  'deal_stage_changed',
  'deal_won',
  'deal_lost',
  'contact_created',
  'lead_created',
  'lead_converted',
  'activity_completed',
  'form_submitted',
])

const WorkflowActionTypeEnum = z.enum([
  'create_activity',
  'send_email',
  'update_field',
  'assign_owner',
  'add_tag',
  'send_webhook',
])

const WorkflowConditionSchema = z
  .object({
    field: z.string().min(1, 'Field is required'),
    operator: WorkflowConditionOperatorEnum,
    value: z.union([z.string(), z.number(), z.boolean()]).optional(),
  })
  .refine(
    ({ field, operator, value }) =>
      field !== 'ownerId' ||
      !['equals', 'not_equals'].includes(operator) ||
      AssignOwnerSchema.safeParse({ ownerId: value }).success,
    { path: ['value'], message: 'Choose the owner to compare with' }
  )

const WorkflowActionSchema = z
  .object({
    type: WorkflowActionTypeEnum,
    config: z.record(z.string(), z.unknown()),
  })
  .superRefine((action, ctx) => {
    // Early feedback only — the actions check again when they run, which also
    // covers workflows saved before these checks existed.
    const problems =
      action.type === 'update_field'
        ? checkUpdateField(action.config)
        : action.type === 'send_email'
          ? checkSendEmail(action.config)
          : action.type === 'assign_owner'
            ? checkAssignOwner(action.config)
            : {}
    for (const [key, message] of Object.entries(problems)) {
      ctx.addIssue({ code: 'custom', path: ['config', key], message })
    }
  })

type ConfigProblems = Record<string, string>

function checkUpdateField({ field }: Record<string, unknown>): ConfigProblems {
  if (typeof field === 'string' && isUpdatableOnAnyEntity(field)) return {}
  return {
    field: field
      ? `Field "${String(field)}" cannot be updated by a workflow`
      : 'Field name is required',
  }
}

function checkAssignOwner(config: Record<string, unknown>): ConfigProblems {
  return AssignOwnerSchema.safeParse(config).success ? {} : { ownerId: 'Choose the new owner' }
}

function checkSendEmail({ to, subject, body }: Record<string, unknown>): ConfigProblems {
  const problems: ConfigProblems = {}
  const isFilled = (value: unknown): value is string =>
    typeof value === 'string' && value.trim() !== ''

  if (!isFilled(to)) {
    problems.to = 'Recipient is required'
  } else if (!to.includes('{{') && !z.string().email().safeParse(to.trim()).success) {
    problems.to = 'The recipient must be one email address or a placeholder such as {{email}}'
  }
  if (!isFilled(subject)) problems.subject = 'Subject is required'
  if (!isFilled(body)) problems.body = 'Email body is required'
  return problems
}

export const CreateWorkflowSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  description: z.string().max(500).optional(),
  trigger: WorkflowTriggerEnum,
  conditions: z.array(WorkflowConditionSchema).default([]),
  actions: z
    .array(WorkflowActionSchema)
    .min(1, 'At least one action is required'),
  active: z.boolean().default(true),
})

export const UpdateWorkflowSchema = toUpdateSchema(CreateWorkflowSchema)

export type CreateWorkflowInput = z.infer<typeof CreateWorkflowSchema>
export type UpdateWorkflowInput = z.infer<typeof UpdateWorkflowSchema>
