import { NextResponse } from 'next/server'
import { Types } from 'mongoose'
import type { AuthPayload } from './auth'
import { roleHasPermission, roleSeesAllRecords, type Permission } from './permissions'

export function hasPermission(auth: AuthPayload, permission: Permission): boolean {
  return roleHasPermission(auth.role, permission)
}

function forbiddenResponse(): NextResponse {
  return NextResponse.json({ error: 'Forbidden', code: 'INSUFFICIENT_ROLE' }, { status: 403 })
}

export function requireRole(auth: AuthPayload, ...roles: string[]): NextResponse | null {
  return roles.includes(auth.role) ? null : forbiddenResponse()
}

export function requirePermission(
  auth: AuthPayload,
  permission: Permission
): NextResponse | null {
  return hasPermission(auth, permission) ? null : forbiddenResponse()
}

export function seesAllRecords(auth: AuthPayload): boolean {
  return roleSeesAllRecords(auth.role)
}

/**
 * Limits a filter to the user's own records, unless their role sees everything.
 * Apply it last: it replaces an `ownerId` that came from the request. The id is an
 * ObjectId because `aggregate()` does not convert strings.
 */
export function applyOwnerFilter(
  filter: Record<string, unknown>,
  auth: AuthPayload
): Record<string, unknown> {
  return seesAllRecords(auth) ? filter : { ...filter, ownerId: new Types.ObjectId(auth.userId) }
}
