/** What each role may do. Free of server code, so the interface can use it too. */

export const ROLES = ['admin', 'manager', 'sales_rep'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  manager: 'Manager',
  sales_rep: 'Sales rep',
}

export type Permission =
  | 'contacts:read'
  | 'contacts:write'
  | 'contacts:delete'
  | 'deals:read'
  | 'deals:write'
  | 'deals:delete'
  | 'leads:read'
  | 'leads:write'
  | 'leads:delete'
  | 'activities:read'
  | 'activities:write'
  | 'activities:delete'
  | 'records:assign'
  | 'reports:read'
  | 'pipeline:read'
  | 'pipeline:write'
  | 'settings:read'
  | 'settings:write'
  | 'users:read'
  | 'users:write'
  | 'campaigns:read'
  | 'campaigns:write'
  | 'web_forms:read'
  | 'web_forms:write'
  | 'workflows:read'
  | 'workflows:write'
  | 'gdpr:export'
  | 'gdpr:erasure'
  | 'api_keys:read'
  | 'api_keys:write'
  | 'webhooks:read'
  | 'webhooks:write'

const rolePermissions: Record<string, Permission[]> = {
  admin: [
    'contacts:read', 'contacts:write', 'contacts:delete',
    'deals:read', 'deals:write', 'deals:delete',
    'leads:read', 'leads:write', 'leads:delete',
    'activities:read', 'activities:write', 'activities:delete',
    'records:assign',
    'reports:read',
    'pipeline:read', 'pipeline:write',
    'settings:read', 'settings:write',
    'users:read', 'users:write',
    'campaigns:read', 'campaigns:write',
    'web_forms:read', 'web_forms:write',
    'workflows:read', 'workflows:write',
    'gdpr:export', 'gdpr:erasure',
    'api_keys:read', 'api_keys:write',
    'webhooks:read', 'webhooks:write',
  ],
  manager: [
    'contacts:read', 'contacts:write', 'contacts:delete',
    'deals:read', 'deals:write', 'deals:delete',
    'leads:read', 'leads:write', 'leads:delete',
    'activities:read', 'activities:write', 'activities:delete',
    'records:assign',
    'reports:read',
    'pipeline:read', 'pipeline:write',
    'settings:read',
    'users:read',
    'campaigns:read', 'campaigns:write',
    'web_forms:read', 'web_forms:write',
    'workflows:read', 'workflows:write',
    'gdpr:export',
    'api_keys:read',
    'webhooks:read',
  ],
  sales_rep: [
    'contacts:read', 'contacts:write',
    'deals:read', 'deals:write',
    'leads:read', 'leads:write',
    'activities:read', 'activities:write',
    'reports:read',
    'pipeline:read',
    'campaigns:read',
    'web_forms:read',
    'workflows:read',
  ],
}

export function roleHasPermission(role: string | undefined, permission: Permission): boolean {
  return (role && rolePermissions[role]?.includes(permission)) || false
}

/** Everyone else, including a role this version does not know, sees only their own records. */
export function roleSeesAllRecords(role: string | undefined): boolean {
  return role === 'admin' || role === 'manager'
}
