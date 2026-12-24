import Organization from '@/models/Organization'
import { validateCustomFieldValues } from '@/lib/validators/customFieldSchema'
import type { CustomFieldEntityType, ICustomFieldDefinition } from '@/types/customField'

type CustomFieldResult =
  | { ok: true; values: Record<string, unknown> }
  | { ok: false; error: { formErrors: string[]; fieldErrors: Record<string, string[]> } }

/**
 * Checks submitted custom field values against the organization's definitions.
 *
 * Only submitted fields are validated, so clients that send none keep working.
 * Names without a definition are ignored rather than rejected: records keep
 * values for deleted fields, and the edit forms send those back.
 */
export async function resolveCustomFields(
  organizationId: string,
  entityType: CustomFieldEntityType,
  submitted: Record<string, unknown> | undefined
): Promise<CustomFieldResult> {
  if (!submitted || Object.keys(submitted).length === 0) return { ok: true, values: {} }

  const org = await Organization.findById(organizationId)
    .select('customFields')
    .lean<{ customFields?: Record<CustomFieldEntityType, ICustomFieldDefinition[]> } | null>()

  const definitions = (org?.customFields?.[entityType] ?? []).filter((d) =>
    Object.prototype.hasOwnProperty.call(submitted, d.name)
  )

  const errors = validateCustomFieldValues(definitions, submitted)
  if (Object.keys(errors).length > 0) {
    return {
      ok: false,
      error: {
        formErrors: [],
        fieldErrors: Object.fromEntries(
          Object.entries(errors).map(([name, message]) => [`customFields.${name}`, [message]])
        ),
      },
    }
  }

  return {
    ok: true,
    values: Object.fromEntries(definitions.map((d) => [d.name, submitted[d.name]])),
  }
}

/**
 * Turns values into per-field `$set` paths, so an update leaves the custom
 * fields it does not mention untouched.
 */
export function customFieldSetPaths(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [`customFields.${name}`, value])
  )
}
