import {
  serializeActivity,
  serializeContact,
  serializeDeal,
  serializeLead,
} from '@/lib/v1/handlers'
import { dealUpdateEvent, fireWebhooks } from '@/lib/webhooks'
import type { IWorkflowAction, WorkflowTrigger } from '@/types/workflow'
import { replaceTemplateVars } from './templateReplacer'
import { isUpdatableField, type WorkflowEntityName } from './updatableFields'

export interface ActionContext {
  organizationId: string
  trigger: WorkflowTrigger
  workflowId: string
  /** Position of the action in the workflow */
  actionIndex: number
  /** The user who created the workflow */
  createdBy: string
}

export interface ActionResult {
  success: boolean
  error?: string
  /** Why there was nothing to do. Not a failure. */
  skipped?: string
}

export async function executeAction(
  action: IWorkflowAction,
  entity: Record<string, unknown>,
  context: ActionContext
): Promise<ActionResult> {
  try {
    switch (action.type) {
      case 'create_activity':
        return await executeCreateActivity(action.config, entity, context)

      case 'send_email': {
        const { executeSendEmail } = await import('./sendEmailAction')
        return await executeSendEmail(action.config, entity, resolveEntityName(entity), context)
      }

      case 'update_field':
        return await executeUpdateField(action.config, entity, context)

      case 'assign_owner':
        return await executeAssignOwner(action.config, entity, context)

      case 'add_tag':
        return await executeAddTag(action.config, entity, context)

      case 'send_webhook':
        return await executeSendWebhook(action.config, entity, context)

      default:
        return { success: false, error: `Unknown action type: ${action.type}` }
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return { success: false, error: message }
  }
}

async function executeCreateActivity(
  config: Record<string, unknown>,
  entity: Record<string, unknown>,
  context: ActionContext
): Promise<ActionResult> {
  // Lazy import to avoid circular deps in non-server environments
  const { connectDB } = await import('@/lib/db')
  const { default: Activity } = await import('@/models/Activity')
  const { default: mongoose } = await import('mongoose')

  await connectDB()

  const activityType = config.type as string | undefined
  const subject = config.subject as string | undefined
  const description = config.description as string | undefined
  const ownerId = config.ownerId as string | undefined

  if (!activityType || !subject) {
    return { success: false, error: 'create_activity requires config.type and config.subject' }
  }

  const validTypes = ['call', 'email', 'meeting', 'task', 'note']
  if (!validTypes.includes(activityType)) {
    return { success: false, error: `Invalid activity type: ${activityType}` }
  }

  // Determine entity links based on what fields the entity has
  const dealId = entity.id && entity.stage ? String(entity.id) : undefined
  const contactId = entity.id && entity.firstName ? String(entity.id) : undefined

  const resolvedOwnerId = ownerId ?? (entity.ownerId ? String(entity.ownerId) : undefined)
  if (!resolvedOwnerId) {
    return { success: false, error: 'create_activity: could not resolve ownerId' }
  }

  const activity = await Activity.create({
    organizationId: new mongoose.Types.ObjectId(context.organizationId),
    type: activityType,
    subject: replaceTemplateVars(subject, entity),
    description: description ? replaceTemplateVars(description, entity) : undefined,
    done: false,
    dealId: dealId ? new mongoose.Types.ObjectId(dealId) : undefined,
    contactId: contactId ? new mongoose.Types.ObjectId(contactId) : undefined,
    ownerId: new mongoose.Types.ObjectId(resolvedOwnerId),
  })
  void fireWebhooks(context.organizationId, 'activity.created', serializeActivity(activity.toObject()))

  return { success: true }
}

async function executeUpdateField(
  config: Record<string, unknown>,
  entity: Record<string, unknown>,
  context: ActionContext
): Promise<ActionResult> {
  const { connectDB } = await import('@/lib/db')

  await connectDB()

  const field = config.field as string | undefined
  const value = config.value

  if (!field) {
    return { success: false, error: 'update_field requires config.field' }
  }

  const entityId = entity.id ? String(entity.id) : undefined
  if (!entityId) {
    return { success: false, error: 'update_field: entity has no id' }
  }

  const entityName = resolveEntityName(entity)
  if (!entityName) {
    return { success: false, error: 'update_field: could not determine entity model' }
  }

  // The field name is user input going into a $set. Never skip this check.
  if (!isUpdatableField(entityName, field)) {
    return {
      success: false,
      error: `update_field: "${field}" cannot be updated on ${entityName}`,
    }
  }

  const resolvedValue =
    typeof value === 'string' ? replaceTemplateVars(value, entity) : value

  await updateRecord(entityName, entityId, context.organizationId, {
    $set: { [field]: resolvedValue },
  })

  return { success: true }
}

async function executeAssignOwner(
  config: Record<string, unknown>,
  entity: Record<string, unknown>,
  context: ActionContext
): Promise<ActionResult> {
  const { connectDB } = await import('@/lib/db')
  const { default: mongoose } = await import('mongoose')

  await connectDB()

  const ownerId = config.ownerId as string | undefined
  if (!ownerId) {
    return { success: false, error: 'assign_owner requires config.ownerId' }
  }

  const entityId = entity.id ? String(entity.id) : undefined
  if (!entityId) {
    return { success: false, error: 'assign_owner: entity has no id' }
  }

  const entityName = resolveEntityName(entity)
  if (!entityName) {
    return { success: false, error: 'assign_owner: could not determine entity model' }
  }

  // Checked here too: they may have left the company since the workflow was saved.
  const { isTeamMember } = await import('./checkOwners')
  if (!(await isTeamMember(ownerId, context.organizationId))) {
    return { success: false, error: 'The new owner is not in this company' }
  }

  const newOwner = new mongoose.Types.ObjectId(ownerId)
  const record = await updateRecord(
    entityName,
    entityId,
    context.organizationId,
    { $set: { ownerId: newOwner } },
    { ownerId: { $ne: newOwner } }
  )
  if (!record) return { success: true, skipped: 'The record already belongs to this person' }

  const { emailNewOwner } = await import('@/lib/assignmentEmail')
  void emailNewOwner({ organizationId: context.organizationId, ownerId }, entityName, record)
  return { success: true }
}

async function executeAddTag(
  config: Record<string, unknown>,
  entity: Record<string, unknown>,
  context: ActionContext
): Promise<ActionResult> {
  const { connectDB } = await import('@/lib/db')

  await connectDB()

  const tag = config.tag as string | undefined
  if (!tag) {
    return { success: false, error: 'add_tag requires config.tag' }
  }

  const entityId = entity.id ? String(entity.id) : undefined
  if (!entityId) {
    return { success: false, error: 'add_tag: entity has no id' }
  }

  const resolvedTag = replaceTemplateVars(tag, entity)

  // Only contacts and leads have a tags field
  const entityName = resolveEntityName(entity)
  if (entityName !== 'Contact' && entityName !== 'Lead') {
    return { success: false, error: 'add_tag: entity type does not support tags' }
  }

  await updateRecord(entityName, entityId, context.organizationId, { $addToSet: { tags: resolvedTag } })

  return { success: true }
}

async function executeSendWebhook(
  config: Record<string, unknown>,
  entity: Record<string, unknown>,
  context: ActionContext
): Promise<ActionResult> {
  const url = config.url as string | undefined
  if (!url) {
    return { success: false, error: 'send_webhook requires config.url' }
  }

  const payload = {
    trigger: context.trigger,
    organizationId: context.organizationId,
    entity,
    sentAt: new Date().toISOString(),
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  })

  if (!response.ok) {
    return {
      success: false,
      error: `Webhook returned status ${response.status}`,
    }
  }

  return { success: true }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type MongooseModel = {
  findOneAndUpdate: (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: { returnDocument: 'after' }
  ) => { lean: () => Promise<Record<string, unknown> | null> }
}

/**
 * Changes the record of an automation and tells the webhooks about it. Returns null if
 * there is no such record, or it does not match `condition`.
 */
async function updateRecord(
  entityName: WorkflowEntityName,
  id: string,
  organizationId: string,
  update: { $set?: Record<string, unknown>; $addToSet?: Record<string, unknown> },
  condition: Record<string, unknown> = {}
): Promise<Record<string, unknown> | null> {
  const model = (await getModelMap())[entityName]
  const record = await model
    .findOneAndUpdate({ ...condition, _id: id, organizationId }, update, { returnDocument: 'after' })
    .lean()
  if (!record) return null

  if (entityName === 'Deal') {
    void fireWebhooks(organizationId, dealUpdateEvent(update.$set?.status), serializeDeal(record))
  } else if (entityName === 'Contact') {
    void fireWebhooks(organizationId, 'contact.updated', serializeContact(record))
  } else if (entityName === 'Lead') {
    void fireWebhooks(organizationId, 'lead.updated', serializeLead(record))
  }
  return record
}

async function getModelMap(): Promise<Record<WorkflowEntityName, MongooseModel>> {
  const [
    { default: Deal },
    { default: Contact },
    { default: Lead },
    { default: Activity },
  ] = await Promise.all([
    import('@/models/Deal'),
    import('@/models/Contact'),
    import('@/models/Lead'),
    import('@/models/Activity'),
  ])

  return { Deal, Contact, Lead, Activity }
}

/**
 * Heuristically identify the entity model by its shape.
 * Deal:    has `stage` and `value`
 * Contact: has `firstName` and `lastName`
 * Lead:    has `name` and `source`
 * Activity: has `done` and `subject`
 */
function resolveEntityName(entity: Record<string, unknown>): WorkflowEntityName | null {
  if ('stage' in entity && 'value' in entity) return 'Deal'
  if ('firstName' in entity && 'lastName' in entity) return 'Contact'
  if ('source' in entity && 'name' in entity) return 'Lead'
  if ('done' in entity && 'subject' in entity) return 'Activity'
  return null
}
