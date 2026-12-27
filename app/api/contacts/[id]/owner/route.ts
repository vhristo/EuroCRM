import { NextRequest } from 'next/server'
import { assignOwner } from '@/lib/assignOwner'

type RouteContext = { params: Promise<{ id: string }> }

/** Hands the contact to a colleague. Authentication and validation are in `assignOwner`. */
export async function PUT(req: NextRequest, context: RouteContext) {
  return assignOwner(req, 'contact', (await context.params).id)
}
