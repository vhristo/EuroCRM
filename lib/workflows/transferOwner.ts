import Workflow from '@/models/Workflow'

/**
 * Puts another member in the place of somebody who leaves the company. Otherwise
 * `assign_owner` would fail from then on, and conditions on the person would never match.
 */
export async function transferWorkflowOwner(
  organizationId: string,
  from: string,
  to: string
): Promise<void> {
  await Workflow.updateMany(
    { organizationId, conditions: { $elemMatch: { field: 'ownerId', value: from } } },
    { $set: { 'conditions.$[condition].value': to } },
    { arrayFilters: [{ 'condition.field': 'ownerId', 'condition.value': from }] }
  )
  // Not only `assign_owner`: through the API, `create_activity` can have an owner too
  await Workflow.updateMany(
    { organizationId, 'actions.config.ownerId': from },
    { $set: { 'actions.$[action].config.ownerId': to } },
    { arrayFilters: [{ 'action.config.ownerId': from }] }
  )
}
