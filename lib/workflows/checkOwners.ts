import { isValidObjectId } from 'mongoose'
import Membership from '@/models/Membership'
import type { IWorkflowAction } from '@/types/workflow'

export async function isTeamMember(userId: string, organizationId: string): Promise<boolean> {
  if (!isValidObjectId(userId)) return false
  return Boolean(await Membership.exists({ userId, organizationId }))
}

/** Whether every `assign_owner` action names somebody in the company. */
export async function areOwnersInTeam(
  actions: IWorkflowAction[],
  organizationId: string
): Promise<boolean> {
  const checks = actions
    .filter(({ type }) => type === 'assign_owner')
    .map(({ config }) => isTeamMember(String(config.ownerId), organizationId))
  return (await Promise.all(checks)).every(Boolean)
}
