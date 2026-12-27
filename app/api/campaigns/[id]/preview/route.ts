import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { requirePermission } from '@/lib/rbac'
import { connectDB } from '@/lib/db'
import Campaign from '@/models/Campaign'
import Contact from '@/models/Contact'
import Organization from '@/models/Organization'
import { renderCampaign } from '@/lib/campaignProcessor'
import { TEST_UNSUBSCRIBE_TOKEN, unsubscribeUrl } from '@/lib/campaigns/unsubscribeLink'

type RouteContext = { params: Promise<{ id: string }> }

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // Shows contacts of the whole company, so reading campaigns is not enough
  const denied = requirePermission(auth, 'campaigns:write')
  if (denied) return denied

  const { id } = await context.params

  try {
    await connectDB()

    const campaign = await Campaign.findOne({
      _id: id,
      organizationId: auth.organizationId,
    })

    if (!campaign) {
      return NextResponse.json({ error: 'Campaign not found' }, { status: 404 })
    }

    // Pick a sample contact from the org (first alphabetically)
    const sampleContact = await Contact.findOne({
      organizationId: auth.organizationId,
    })
      .sort({ firstName: 1 })
      .lean<Record<string, unknown>>()

    const mergeContact = sampleContact
      ? {
          firstName: sampleContact.firstName as string | undefined,
          lastName: sampleContact.lastName as string | undefined,
          email: sampleContact.email as string | undefined,
          company: sampleContact.company as string | undefined,
        }
      : {
          firstName: 'Jane',
          lastName: 'Smith',
          email: 'jane.smith@example.com',
          company: 'Acme Corp',
        }

    const organization = await Organization.findOne({ _id: auth.organizationId })
      .select('name')
      .lean<{ name: string } | null>()

    return NextResponse.json({
      ...renderCampaign(campaign, mergeContact, {
        organizationName: organization?.name ?? '',
        unsubscribeUrl: unsubscribeUrl(TEST_UNSUBSCRIBE_TOKEN),
      }),
      sampleContact: mergeContact,
    })
  } catch (error: unknown) {
    console.error('[POST /api/campaigns/[id]/preview]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
