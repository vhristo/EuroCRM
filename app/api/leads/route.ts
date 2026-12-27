import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db'
import { requireAuth, unauthorizedResponse } from '@/lib/auth'
import { applyOwnerFilter } from '@/lib/rbac'
import { CreateLeadSchema } from '@/lib/validators/leadSchema'
import Lead from '@/models/Lead'
import { PAGINATION } from '@/utils/constants'
import { evaluateWorkflows } from '@/lib/workflows/engine'
import { serializeLead } from '@/lib/v1/handlers'
import { fireWebhooks } from '@/lib/webhooks'

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  await connectDB()

  const { searchParams } = req.nextUrl
  const page = Math.max(1, Number(searchParams.get('page')) || PAGINATION.DEFAULT_PAGE)
  const limit = Math.min(PAGINATION.MAX_LIMIT, Math.max(1, Number(searchParams.get('limit')) || PAGINATION.DEFAULT_LIMIT))
  const search = searchParams.get('search') || ''
  const status = searchParams.get('status') || ''
  const ownerId = searchParams.get('ownerId') || ''

  const requested: Record<string, unknown> = { organizationId: auth.organizationId }
  if (status) requested.status = status
  if (ownerId) requested.ownerId = ownerId
  if (search) {
    requested.$or = [
      { name: { $regex: search, $options: 'i' } },
      { email: { $regex: search, $options: 'i' } },
      { company: { $regex: search, $options: 'i' } },
    ]
  }

  const filter = applyOwnerFilter(requested, auth)

  const [items, total] = await Promise.all([
    Lead.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Lead.countDocuments(filter),
  ])

  return NextResponse.json({ items, total, page, limit })
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  const parsed = CreateLeadSchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  await connectDB()

  const lead = await Lead.create({
    ...parsed.data,
    organizationId: auth.organizationId,
    ownerId: auth.userId,
  })

  const obj = lead.toObject() as Record<string, unknown>

  const serializedLead: Record<string, unknown> = {
    ...obj,
    id: (obj._id as { toString(): string }).toString(),
    _id: undefined,
    organizationId: auth.organizationId,
    ownerId: auth.userId,
    createdAt: (obj.createdAt as Date).toISOString(),
    updatedAt: (obj.updatedAt as Date).toISOString(),
  }

  // Fire-and-forget
  evaluateWorkflows(auth.organizationId, 'lead_created', serializedLead).catch(console.error)
  void fireWebhooks(
    auth.organizationId,
    'lead.created',
    serializeLead(lead.toObject({ flattenMaps: true }))
  )

  return NextResponse.json(serializedLead, { status: 201 })
}
