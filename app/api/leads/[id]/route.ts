import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db'
import { requireAuth, unauthorizedResponse } from '@/lib/auth'
import { applyOwnerFilter, requirePermission } from '@/lib/rbac'
import { UpdateLeadSchema } from '@/lib/validators/leadSchema'
import Lead from '@/models/Lead'
import { serializeLead } from '@/lib/v1/handlers'
import { fireWebhooks } from '@/lib/webhooks'

interface RouteContext {
  params: Promise<{ id: string }>
}

export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  const { id } = await context.params
  await connectDB()

  const lead = await Lead.findOne(
    applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth)
  ).lean()

  if (!lead) {
    return NextResponse.json({ error: 'Lead not found' }, { status: 404 })
  }

  return NextResponse.json(lead)
}

export async function PUT(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  const parsed = UpdateLeadSchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const { id } = await context.params
  await connectDB()

  const filter = applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth)
  // A lead that went back to an earlier status could be converted a second time
  const changesStatus = parsed.data.status !== undefined && parsed.data.status !== 'converted'

  const lead = await Lead.findOneAndUpdate(
    changesStatus ? { ...filter, convertedToDealId: null } : filter,
    { $set: parsed.data },
    { returnDocument: 'after' }
  ).lean<Record<string, unknown> | null>()

  if (!lead && changesStatus && (await Lead.exists(filter))) {
    return NextResponse.json(
      { error: 'The status of a converted lead cannot be changed' },
      { status: 409 }
    )
  }
  if (!lead) {
    return NextResponse.json({ error: 'Lead not found' }, { status: 404 })
  }

  void fireWebhooks(auth.organizationId, 'lead.updated', serializeLead(lead))

  return NextResponse.json(lead)
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()
  const denied = requirePermission(auth, 'leads:delete')
  if (denied) return denied

  const { id } = await context.params
  await connectDB()

  const result = await Lead.deleteOne(
    applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth)
  )

  if (result.deletedCount === 0) {
    return NextResponse.json({ error: 'Lead not found' }, { status: 404 })
  }

  void fireWebhooks(auth.organizationId, 'lead.deleted', { id })

  return NextResponse.json({ success: true })
}
