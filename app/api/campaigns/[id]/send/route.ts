import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { connectDB } from '@/lib/db'
import { buildRecipientList } from '@/lib/campaignProcessor'
import { LEASE_MS } from '@/lib/campaigns/delivery'
import { wakeCampaignWorker } from '@/lib/campaigns/worker'
import Campaign, { type ICampaignDocument } from '@/models/Campaign'
import CampaignRecipient from '@/models/CampaignRecipient'
import EmailConfig from '@/models/EmailConfig'

type RouteContext = { params: Promise<{ id: string }> }

/**
 * Starts or resumes a campaign. This only puts it in the queue; the background
 * worker (lib/campaigns/worker.ts) does the sending.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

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
      return NextResponse.json(
        { error: 'No email configuration found. Configure SMTP in Settings.' },
        { status: 422 }
      )
    }

    const start = {
      $set: { status: 'sending', 'delivery.startedAt': new Date() },
      $unset: { lastError: '', 'delivery.nextRunAt': '', 'delivery.connectionFailures': '' },
    }

    if (campaign.status === 'paused') {
      // Recipients already exist, and a batch may still be finishing its last
      // email, so leave any lease alone.
      const resumed = await Campaign.updateOne({ ...scope, status: 'paused' }, start)
      if (resumed.matchedCount === 0) return conflict()

      wakeCampaignWorker()
      return NextResponse.json({
        success: true,
        totalRecipients: campaign.stats.totalRecipients,
      })
    }

    // Lock the draft while its recipient list is built, so that a double click
    // cannot build it twice. The lock expires by itself if we crash.
    const owner = randomUUID()
    const locked: ICampaignDocument | null = await Campaign.findOneAndUpdate(
      {
        ...scope,
        status: 'draft',
        $or: [{ 'delivery.leaseUntil': null }, { 'delivery.leaseUntil': { $lt: new Date() } }],
      },
      {
        $set: {
          'delivery.leaseOwner': owner,
          'delivery.leaseUntil': new Date(Date.now() + LEASE_MS),
        },
      },
      { returnDocument: 'after' }
    )
    if (!locked) return conflict()

    const lock = { ...scope, status: 'draft', 'delivery.leaseOwner': owner }
    const unlock = { 'delivery.leaseOwner': '', 'delivery.leaseUntil': '' }

    try {
      // Leftovers of an attempt that never started sending
      await CampaignRecipient.deleteMany({
        campaignId: id,
        organizationId: auth.organizationId,
      })
      const totalRecipients = await buildRecipientList(
        id,
        auth.organizationId,
        locked.recipientFilter
      )

      if (totalRecipients === 0) {
        await Campaign.updateOne(lock, { $unset: unlock })
        return NextResponse.json(
          { error: 'No contacts match the recipient filter, or all of them have no email address or are unsubscribed' },
          { status: 422 }
        )
      }

      const started = await Campaign.updateOne(lock, {
        $set: {
          ...start.$set,
          stats: { totalRecipients, sent: 0, opened: 0, clicked: 0, failed: 0, unsubscribed: 0 },
        },
        $unset: { ...start.$unset, ...unlock },
      })
      if (started.matchedCount === 0) return conflict()

      wakeCampaignWorker()
      return NextResponse.json({ success: true, totalRecipients })
    } catch (error: unknown) {
      await Campaign.updateOne(lock, { $unset: unlock }).catch(() => undefined)
      throw error
    }
  } catch (error: unknown) {
    console.error('[POST /api/campaigns/[id]/send]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

function conflict() {
  return NextResponse.json(
    { error: 'Only draft or paused campaigns can be started' },
    { status: 409 }
  )
}
