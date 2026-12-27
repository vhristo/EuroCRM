import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { requirePermission } from '@/lib/rbac'
import { connectDB } from '@/lib/db'
import {
  NO_EMAIL_CONFIG,
  NO_RECIPIENTS,
  startCampaign,
  startUpdate,
} from '@/lib/campaigns/start'
import { wakeCampaignWorker } from '@/lib/campaigns/worker'
import Campaign from '@/models/Campaign'
import EmailConfig from '@/models/EmailConfig'

type RouteContext = { params: Promise<{ id: string }> }

/**
 * Starts or resumes a campaign. This only puts it in the queue; the background
 * worker (lib/campaigns/worker.ts) does the sending.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = requirePermission(auth, 'campaigns:write')
  if (denied) return denied

  const { id } = await context.params
  const scope = { _id: id, organizationId: auth.organizationId }

  try {
    await connectDB()

    const campaign = await Campaign.findOne(scope)
    if (!campaign) {
      return NextResponse.json({ error: 'Campaign not found' }, { status: 404 })
    }

    const config = await EmailConfig.exists({ organizationId: auth.organizationId })
    if (!config) {
      return NextResponse.json({ error: NO_EMAIL_CONFIG }, { status: 422 })
    }

    if (campaign.status === 'paused') {
      // Recipients already exist, and a batch may still be finishing its last
      // email, so leave any lease alone.
      const resumed = await Campaign.updateOne({ ...scope, status: 'paused' }, startUpdate())
      if (resumed.matchedCount === 0) return conflict()

      wakeCampaignWorker()
      return NextResponse.json({
        success: true,
        totalRecipients: campaign.stats.totalRecipients,
      })
    }

    const result = await startCampaign(id, auth.organizationId)
    if (result.status === 'conflict') return conflict()
    if (result.status === 'no-recipients') {
      return NextResponse.json({ error: NO_RECIPIENTS }, { status: 422 })
    }

    wakeCampaignWorker()
    return NextResponse.json({ success: true, totalRecipients: result.totalRecipients })
  } catch (error: unknown) {
    console.error('[POST /api/campaigns/[id]/send]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

function conflict() {
  return NextResponse.json(
    { error: 'Only draft, scheduled or paused campaigns can be started' },
    { status: 409 }
  )
}
