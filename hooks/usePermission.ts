'use client'

import { useAppSelector } from '@/store/hooks'
import { roleHasPermission, type Permission } from '@/lib/permissions'

/** Only for hiding what a user cannot do. The API routes enforce it. */
export function usePermission(permission: Permission): boolean {
  return useAppSelector((state) => roleHasPermission(state.auth.user?.role, permission))
}
