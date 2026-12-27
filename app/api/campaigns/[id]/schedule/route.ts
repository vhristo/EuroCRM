import { NextRequest, NextResponse } from 'next/server'
import { requireAuth, unauthorizedResponse } from '@/lib/auth'
import { requirePermission } from '@/lib/rbac'
import { NO_EMAIL_CONFIG } from '@/lib/campaigns/start'
import { connectDB } from '@/lib/db'
import { ScheduleCampaignSchema } from '@/lib/validators/campaignSchema'
import Campaign from '@/models/Campaign'
import EmailConfig from '@/models/EmailConfig'

type RouteContext = { params: Promise<{ id: string }> }

/**
 * Schedules a draft, or moves a scheduled campaign to another time. The worker
 * (lib/campaigns/worker.ts) starts it when the time comes.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()
  const denied = requirePermission(auth, 'campaigns:write')
  if (denied) return denied

  const parsed = ScheduleCampaignSchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  try {
    await connectDB()

    if (!(await EmailConfig.exists({ organizationId: auth.organizationId }))) {
      return NextResponse.json({ error: NO_EMAIL_CONFIG }, { status: 422 })
    }

    return await changeSchedule(
      auth.organizationId,
      (await context.params).id,
      ['draft', 'scheduled'],
      {
        $set: { status: 'scheduled', scheduledAt: parsed.data.scheduledAt },
        $unset: { lastError: '' },
      }
    )
  } catch (error: unknown) {
    console.error('[POST /api/campaigns/[id]/schedule]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/** Cancels the schedule. The campaign becomes a draft again. */
export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()
  const denied = requirePermission(auth, 'campaigns:write')
  if (denied) return denied

  try {
    await connectDB()

    return await changeSchedule(auth.organizationId, (await context.params).id, ['scheduled'], {
      $set: { status: 'draft' },
      $unset: { scheduledAt: '' },
    })
  } catch (error: unknown) {
    console.error('[DELETE /api/campaigns/[id]/schedule]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

async function changeSchedule(
  organizationId: string,
  id: string,
  allowed: string[],
  update: Record<string, unknown>
): Promise<NextResponse> {
  const scope = { _id: id, organizationId }
  const changed = await Campaign.updateOne({ ...scope, status: { $in: allowed } }, update)
  if (changed.matchedCount === 1) return NextResponse.json({ success: true })

  if (!(await Campaign.exists(scope))) {
    return NextResponse.json({ error: 'Campaign not found' }, { status: 404 })
  }
  return NextResponse.json(
    { error: 'This campaign has already started or was changed. Reload to see its status.' },
    { status: 409 }
  )
}
