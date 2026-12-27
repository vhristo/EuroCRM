import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db'
import { requireAuth, unauthorizedResponse } from '@/lib/auth'
import { applyOwnerFilter } from '@/lib/rbac'
import { ConvertLeadSchema } from '@/lib/validators/leadSchema'
import Lead from '@/models/Lead'
import Membership from '@/models/Membership'
import Contact from '@/models/Contact'
import Deal from '@/models/Deal'
import { evaluateWorkflows } from '@/lib/workflows/engine'
import { serializeContact, serializeDeal, serializeLead } from '@/lib/v1/handlers'
import { fireWebhooks } from '@/lib/webhooks'

const MAX_CONTACT_TAGS = 20

interface RouteContext {
  params: Promise<{ id: string }>
}

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  const parsed = ConvertLeadSchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const { id } = await context.params
  await connectDB()

  const lead = await Lead.findOne(
    applyOwnerFilter(
      { _id: id, organizationId: auth.organizationId, status: { $ne: 'converted' } },
      auth
    )
  )

  if (!lead) {
    return NextResponse.json(
      { error: 'Lead not found or already converted' },
      { status: 404 }
    )
  }

  // A manager may convert the lead of a sales rep, who has to see the result
  const ownerInTeam = await Membership.exists({
    userId: lead.ownerId,
    organizationId: auth.organizationId,
  })
  const ownerId = ownerInTeam ? lead.ownerId : auth.userId

  const nameParts = lead.name.trim().split(/\s+/)
  const firstName = nameParts[0]
  const lastName = nameParts.slice(1).join(' ') || firstName

  const contact = await Contact.create({
    organizationId: auth.organizationId,
    firstName,
    lastName,
    email: lead.email,
    phone: lead.phone,
    company: lead.company,
    currency: parsed.data.currency,
    // The marker comes last: a contact with more tags than allowed could not be edited
    tags: [...new Set([...lead.tags, 'converted-lead'])].slice(0, MAX_CONTACT_TAGS),
    ownerId,
  })

  const deal = await Deal.create({
    organizationId: auth.organizationId,
    title: parsed.data.dealTitle,
    value: parsed.data.dealValue,
    currency: parsed.data.currency,
    stage: parsed.data.stage,
    pipelineId: parsed.data.pipelineId,
    contactId: contact._id,
    status: 'open',
    probability: 10,
    stageEnteredAt: new Date(),
    ownerId,
  })

  const updatedLead = await Lead.findOneAndUpdate(
    { _id: id, organizationId: auth.organizationId },
    {
      $set: {
        status: 'converted',
        convertedToDealId: deal._id,
        convertedToContactId: contact._id,
        convertedAt: new Date(),
      },
    },
    { returnDocument: 'after' }
  ).lean<Record<string, unknown> | null>()

  // Fire-and-forget
  if (updatedLead) {
    evaluateWorkflows(auth.organizationId, 'lead_converted', {
      ...updatedLead,
      id: String(updatedLead._id),
    }).catch(console.error)
    void fireWebhooks(auth.organizationId, 'lead.converted', serializeLead(updatedLead))
  }
  void fireWebhooks(
    auth.organizationId,
    'contact.created',
    serializeContact(contact.toObject({ flattenMaps: true }))
  )
  void fireWebhooks(
    auth.organizationId,
    'deal.created',
    serializeDeal(deal.toObject({ flattenMaps: true }))
  )

  return NextResponse.json(
    {
      contact: contact.toObject(),
      deal: deal.toObject(),
    },
    { status: 201 }
  )
}
