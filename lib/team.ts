import { randomBytes } from 'crypto'
import { NextResponse } from 'next/server'
import type { Types } from 'mongoose'
import { hashToken, type AuthPayload } from '@/lib/auth'
import { escapeHtml } from '@/lib/campaignProcessor'
import { sendEmail } from '@/lib/email'
import { requirePermission } from '@/lib/rbac'
import { ROLE_LABELS, type Role } from '@/lib/permissions'
import EmailConfig from '@/models/EmailConfig'
import Invitation, { type IInvitationDocument } from '@/models/Invitation'
import Membership from '@/models/Membership'
import type { IInvitation } from '@/types/team'

export const INVITATION_DAYS = 7

/**
 * For changes to the team. The role in an access token can be 15 minutes old, which
 * would let an admin who was just removed invite themselves again.
 */
export async function requireTeamAdmin(auth: AuthPayload): Promise<NextResponse | null> {
  const denied = requirePermission(auth, 'users:write')
  if (denied) return denied

  const membership = await Membership.findOne({
    userId: auth.userId,
    organizationId: auth.organizationId,
  }).lean<{ role: Role } | null>()
  return requirePermission({ ...auth, role: membership?.role ?? '' }, 'users:write')
}

export function createInvitationToken(): string {
  return randomBytes(32).toString('base64url')
}

export function invitationUrl(token: string): string {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
  return `${appUrl}/invite/${token}`
}

type StoredInvitation = Pick<
  IInvitationDocument,
  'organizationId' | 'email' | 'role' | 'tokenHash' | 'invitedBy' | 'expiresAt'
> & { _id: Types.ObjectId }

/** The token is the only thing known about the visitor, so there is no organization to scope by. */
export async function findInvitation(token: string): Promise<StoredInvitation | null> {
  return Invitation.findOne({
    tokenHash: await hashToken(token),
    expiresAt: { $gt: new Date() },
  }).lean<StoredInvitation | null>()
}

export function serializeInvitation(
  invitation: Pick<StoredInvitation, '_id' | 'email' | 'role' | 'expiresAt'>
): IInvitation {
  return {
    id: String(invitation._id),
    email: invitation.email,
    role: invitation.role,
    expiresAt: invitation.expiresAt.toISOString(),
  }
}

/** Returns false when the organization has no mail server, or it did not take the email. */
export async function emailInvitation(
  organizationId: string,
  details: { to: string; role: Role; link: string; organizationName: string; invitedBy: string }
): Promise<boolean> {
  const config = await EmailConfig.findOne({ organizationId })
  if (!config) return false

  const { to, role, link, organizationName, invitedBy } = details
  const intro = `${invitedBy} invited you to join ${organizationName} on EuroCRM as ${ROLE_LABELS[role].toLowerCase()}.`
  const outro = `The link works for ${INVITATION_DAYS} days and only once. If you did not expect this, you can ignore this email.`
  try {
    await sendEmail(config, {
      to,
      subject: `Join ${organizationName} on EuroCRM`.replace(/\s+/g, ' '),
      htmlBody: `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(link)}">Accept the invitation</a></p><p>${outro}</p>`,
      textBody: `${intro}\n\n${link}\n\n${outro}`,
      autoSubmitted: 'auto-generated',
    })
    return true
  } catch (error: unknown) {
    console.error('Could not send an invitation:', error instanceof Error ? error.message : error)
    return false
  }
}
