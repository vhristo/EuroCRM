import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { applyOwnerFilter } from '@/lib/rbac'
import { hashEmail, suppress, unsuppress } from '@/lib/campaigns/suppression'
import { connectDB } from '@/lib/db'
import { ContactSubscriptionSchema } from '@/lib/validators/contactSchema'
import Contact from '@/models/Contact'

type RouteContext = { params: Promise<{ id: string }> }

/** Records that a contact asked, outside of a campaign email, to stop or restart campaigns. */
export async function PUT(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const parsed = ContactSubscriptionSchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const { id } = await context.params

  try {
    await connectDB()

    const contact = await Contact.findOne(
      applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth)
    )
      .select('email')
      .lean<{ email?: string } | null>()
    if (!contact) {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    }
    if (!contact.email) {
      return NextResponse.json({ error: 'The contact has no email address' }, { status: 422 })
    }

    const emailHash = hashEmail(contact.email)
    if (parsed.data.subscribed) {
      await unsuppress(auth.organizationId, emailHash)
    } else {
      await suppress(auth.organizationId, emailHash, { source: 'staff', createdBy: auth.userId })
    }

    return NextResponse.json({ success: true })
  } catch (error: unknown) {
    console.error('[PUT /api/contacts/[id]/subscription]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
