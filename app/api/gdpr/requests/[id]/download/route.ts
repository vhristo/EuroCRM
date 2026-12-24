import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { connectDB } from '@/lib/db'
import { exportContactData } from '@/lib/gdpr/exporter'
import DataRequest from '@/models/DataRequest'

interface RouteParams {
  params: Promise<{ id: string }>
}

// GET /api/gdpr/requests/[id]/download — generate the export and download it as JSON
// Only available for export type requests
export async function GET(
  req: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  const auth = await requireAuth(req)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params

  if (auth.role !== 'admin' && auth.role !== 'manager') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await connectDB()

  const dataRequest = await DataRequest.findOne({
    _id: id,
    organizationId: auth.organizationId,
  })

  if (!dataRequest) {
    return NextResponse.json({ error: 'Data request not found' }, { status: 404 })
  }

  if (dataRequest.type !== 'export') {
    return NextResponse.json(
      { error: 'Download is only available for export requests' },
      { status: 400 }
    )
  }

  try {
    const exportData = await exportContactData(
      auth.organizationId,
      String(dataRequest.contactId)
    )

    // The data itself is not stored: a copy would keep personal data around, and
    // with email content it can outgrow what one MongoDB document can hold.
    await DataRequest.updateOne(
      { _id: id, organizationId: auth.organizationId },
      {
        $set: { status: 'completed', completedAt: dataRequest.completedAt ?? new Date() },
        // Left by older versions
        $unset: { 'result.exportData': '' },
      }
    )

    const filename = `gdpr-export-${String(dataRequest.contactId)}-${Date.now()}.json`
    return new NextResponse(JSON.stringify(exportData, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    })
  } catch (err) {
    // An export that worked before stays completed; the download can be repeated
    await DataRequest.updateOne(
      { _id: id, organizationId: auth.organizationId, status: { $ne: 'completed' } },
      { $set: { status: 'failed' } }
    )

    const message = err instanceof Error ? err.message : 'Export failed'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
