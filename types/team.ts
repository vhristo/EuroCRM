import type { Role } from '@/lib/permissions'

export interface ITeamMember {
  userId: string
  firstName: string
  lastName: string
  email: string
  role: Role
  joinedAt: string
}

export interface IInvitation {
  id: string
  email: string
  role: Role
  expiresAt: string
}

export interface ICreatedInvitation {
  invitation: IInvitation
  /** Shown once: only a hash of the token in it is stored. */
  link: string
  emailed: boolean
}

/** What somebody who opens an invitation link gets to see. */
export interface IInvitationPreview {
  organizationName: string
  email: string
  role: Role
  hasAccount: boolean
}
