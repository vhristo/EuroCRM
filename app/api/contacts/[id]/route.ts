import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { applyOwnerFilter, requirePermission } from '@/lib/rbac'
import { getUnsubscribedAt, hashEmail } from '@/lib/campaigns/suppression'
import { connectDB } from '@/lib/db'
import { UpdateContactSchema } from '@/lib/validators/contactSchema'
import { resolveCustomFields, customFieldSetPaths } from '@/lib/customFields'
import Contact from '@/models/Contact'
import { serializeContact } from '@/lib/v1/handlers'
import { fireWebhooks } from '@/lib/webhooks'

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await context.params

  try {
    await connectDB()

    const contact = await Contact.findOne(
      applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth)
    ).lean<Record<string, unknown>>()

    if (!contact) {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    }

    const unsubscribedAt =
      typeof contact.email === 'string' && contact.email
        ? await getUnsubscribedAt(auth.organizationId, hashEmail(contact.email))
        : null

    return NextResponse.json({
      ...contact,
      id: String(contact._id),
      _id: undefined,
      unsubscribedAt: unsubscribedAt ?? undefined,
    })
  } catch (error: unknown) {
    console.error('[GET /api/contacts/[id]]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PUT(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body: unknown = await req.json()
  const parsed = UpdateContactSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const { id } = await context.params

  try {
    await connectDB()

    const { customFields, ...contactData } = parsed.data
    const customFieldResult = await resolveCustomFields(
      auth.organizationId,
      'contacts',
      customFields
    )
    if (!customFieldResult.ok) {
      return NextResponse.json({ error: customFieldResult.error }, { status: 400 })
    }

    const updated = await Contact.findOneAndUpdate(
      applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth),
      { $set: { ...contactData, ...customFieldSetPaths(customFieldResult.values) } },
      { returnDocument: 'after', runValidators: true }
    ).lean<Record<string, unknown>>()

    if (!updated) {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    }

    void fireWebhooks(auth.organizationId, 'contact.updated', serializeContact(updated))

    return NextResponse.json({
      ...updated,
      id: String(updated._id),
      _id: undefined,
    })
  } catch (error: unknown) {
    console.error('[PUT /api/contacts/[id]]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = requirePermission(auth, 'contacts:delete')
  if (denied) return denied

  const { id } = await context.params

  try {
    await connectDB()

    const deleted = await Contact.findOneAndDelete(
      applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth)
    )

    if (!deleted) {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    }

    void fireWebhooks(auth.organizationId, 'contact.deleted', { id })

    return NextResponse.json({ success: true })
  } catch (error: unknown) {
    console.error('[DELETE /api/contacts/[id]]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
