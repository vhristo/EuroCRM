import { NextRequest, NextResponse } from 'next/server'
import type { Types } from 'mongoose'
import { connectDB } from '@/lib/db'
import { requireAuth, unauthorizedResponse } from '@/lib/auth'
import { requirePermission } from '@/lib/rbac'
import type { Role } from '@/lib/permissions'
import Membership from '@/models/Membership'
import User from '@/models/User'
import type { ITeamMember } from '@/types/team'
import { PAGINATION } from '@/utils/constants'

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()
  const denied = requirePermission(auth, 'users:read')
  if (denied) return denied

  const { searchParams } = req.nextUrl
  const page = Math.max(1, Math.floor(Number(searchParams.get('page'))) || 1)
  const limit = Math.min(
    PAGINATION.MAX_LIMIT,
    Math.max(1, Math.floor(Number(searchParams.get('limit'))) || PAGINATION.DEFAULT_LIMIT)
  )

  await connectDB()

  const filter = { organizationId: auth.organizationId }
  const [memberships, total] = await Promise.all([
    Membership.find(filter)
      .sort({ createdAt: 1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<{ userId: Types.ObjectId; role: Role; createdAt: Date }[]>(),
    Membership.countDocuments(filter),
  ])
  const users = await User.find({ _id: { $in: memberships.map((m) => m.userId) } })
    .select('firstName lastName email')
    .lean<{ _id: Types.ObjectId; firstName: string; lastName: string; email: string }[]>()
  const usersById = new Map(users.map((user) => [String(user._id), user]))

  const items = memberships.map((membership): ITeamMember => {
    const user = usersById.get(String(membership.userId))
    return {
      userId: String(membership.userId),
      firstName: user?.firstName ?? '',
      lastName: user?.lastName ?? '',
      email: user?.email ?? '',
      role: membership.role,
      joinedAt: membership.createdAt.toISOString(),
    }
  })

  return NextResponse.json({ items, total, page, limit })
}
