/**
 * Fields the `update_field` workflow action may write, per entity.
 *
 * An allowlist, not a blocklist: the field name comes from user input and goes
 * straight into a `$set`, so anything missing here must stay unwritable.
 * Identity and reference fields (organizationId, ownerId, pipelineId, contactId…)
 * are deliberately absent — writing organizationId would move a record into
 * another tenant. Use the `assign_owner` action to change an owner.
 */
const UPDATABLE_FIELDS = {
  Deal: [
    'title', 'value', 'currency', 'stage', 'status', 'probability',
    'expectedCloseDate', 'lostReason', 'notes',
  ],
  Contact: [
    'firstName', 'lastName', 'email', 'phone', 'company', 'jobTitle',
    'country', 'city', 'address', 'currency', 'tags', 'notes',
  ],
  Lead: ['name', 'email', 'phone', 'company', 'source', 'status', 'tags', 'notes'],
  Activity: ['type', 'subject', 'description', 'dueDate'],
} as const satisfies Record<string, readonly string[]>

export type WorkflowEntityName = keyof typeof UPDATABLE_FIELDS

// Same shape the custom field builder enforces on names, so no nested paths.
const CUSTOM_FIELD_PATH = /^customFields\.[a-z][a-z0-9_]*$/

export function isUpdatableField(entityName: WorkflowEntityName, field: string): boolean {
  if (CUSTOM_FIELD_PATH.test(field)) return entityName !== 'Activity'
  return (UPDATABLE_FIELDS[entityName] as readonly string[]).includes(field)
}

/** True if at least one entity allows the field — for validating before the entity is known. */
export function isUpdatableOnAnyEntity(field: string): boolean {
  return (Object.keys(UPDATABLE_FIELDS) as WorkflowEntityName[]).some((name) =>
    isUpdatableField(name, field)
  )
}
