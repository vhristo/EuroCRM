import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db'
import { requireAuth, unauthorizedResponse } from '@/lib/auth'
import { applyOwnerFilter, requirePermission } from '@/lib/rbac'
import { UpdateActivitySchema } from '@/lib/validators/activitySchema'
import { changedLinks, checkRecordLinks } from '@/lib/recordLinks'
import Activity from '@/models/Activity'
import { fireWebhooks } from '@/lib/webhooks'

interface RouteContext {
  params: Promise<{ id: string }>
}

export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  const { id } = await context.params
  await connectDB()

  const activity = await Activity.findOne(
    applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth)
  ).lean()

  if (!activity) {
    return NextResponse.json({ error: 'Activity not found' }, { status: 404 })
  }

  return NextResponse.json(activity)
}

export async function PUT(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  const parsed = UpdateActivitySchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const { id } = await context.params
  await connectDB()

  if (parsed.data.contactId || parsed.data.dealId) {
    const current = await Activity.findOne(
      applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth)
    ).lean<{ contactId?: unknown; dealId?: unknown } | null>()
    if (!current) return NextResponse.json({ error: 'Activity not found' }, { status: 404 })

    const linkError = await checkRecordLinks(auth, changedLinks(current, parsed.data))
    if (linkError) return linkError
  }

  const updateData: Record<string, unknown> = { ...parsed.data }
  if (parsed.data.dueDate) {
    updateData.dueDate = new Date(parsed.data.dueDate)
  }

  const activity = await Activity.findOneAndUpdate(
    applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth),
    { $set: updateData },
    { returnDocument: 'after' }
  ).lean()

  if (!activity) {
    return NextResponse.json({ error: 'Activity not found' }, { status: 404 })
  }

  return NextResponse.json(activity)
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()
  const denied = requirePermission(auth, 'activities:delete')
  if (denied) return denied

  const { id } = await context.params
  await connectDB()

  const result = await Activity.deleteOne(
    applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth)
  )

  if (result.deletedCount === 0) {
    return NextResponse.json({ error: 'Activity not found' }, { status: 404 })
  }

  void fireWebhooks(auth.organizationId, 'activity.deleted', { id })

  return NextResponse.json({ success: true })
}
