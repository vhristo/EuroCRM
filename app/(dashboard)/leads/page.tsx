'use client'

import { useState } from 'react'
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  MenuItem,
  Chip,
  IconButton,
  Typography,
  Card,
  CardContent,
  Select,
  FormControl,
  InputLabel,
} from '@mui/material'
import { DataGrid, GridColDef } from '@mui/x-data-grid'
import {
  Delete as DeleteIcon,
  Edit as EditIcon,
  SwapHoriz as ConvertIcon,
} from '@mui/icons-material'
import {
  useGetLeadsQuery,
  useDeleteLeadMutation,
  useConvertLeadMutation,
  type ILead,
} from '@/store/api/leadsApi'
import { useGetMembersQuery } from '@/store/api/teamApi'
import { useGetPipelinesQuery } from '@/store/api/pipelineApi'
import PageHeader from '@/components/layout/PageHeader'
import { LeadFormDialog } from '@/components/leads/LeadFormDialog'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { TagChips } from '@/components/shared/TagChips'
import { StatusChip } from '@/components/shared/StatusChip'
import { useDebounce } from '@/hooks/useDebounce'
import { formatDate } from '@/utils/formatters'
import { usePermission } from '@/hooks/usePermission'

export default function LeadsPage() {
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const [editedLead, setEditedLead] = useState<ILead | null>(null)
  const [convertId, setConvertId] = useState<string | null>(null)
  const [deleteId, setDeleteId] = useState<string | null>(null)

  const debouncedSearch = useDebounce(search)

  const { data, isLoading } = useGetLeadsQuery({
    page: page + 1,
    limit: 20,
    search: debouncedSearch || undefined,
    status: statusFilter || undefined,
  })
  const canDelete = usePermission('leads:delete')
  const canAssign = usePermission('records:assign')
  const { data: team } = useGetMembersQuery(undefined, { skip: !canAssign })
  const [deleteLead] = useDeleteLeadMutation()
  const [convertLead] = useConvertLeadMutation()
  const { data: pipelines } = useGetPipelinesQuery()

  const [convertForm, setConvertForm] = useState({
    dealTitle: '',
    dealValue: '',
    pipelineId: '',
    stage: '',
  })

  const pipeline = pipelines?.[0]

  const onConvert = async () => {
    if (!convertId || !convertForm.pipelineId || !convertForm.stage) return
    await convertLead({
      id: convertId,
      data: {
        dealTitle: convertForm.dealTitle,
        dealValue: Math.round(parseFloat(convertForm.dealValue || '0') * 100),
        currency: 'EUR',
        pipelineId: convertForm.pipelineId,
        stage: convertForm.stage,
      },
    })
    setConvertId(null)
    setConvertForm({ dealTitle: '', dealValue: '', pipelineId: '', stage: '' })
  }

  const columns: GridColDef<ILead>[] = [
    { field: 'name', headerName: 'Name', flex: 1.5 },
    { field: 'email', headerName: 'Email', flex: 1.5 },
    { field: 'company', headerName: 'Company', flex: 1 },
    { field: 'source', headerName: 'Source', flex: 0.8, renderCell: (params) => (
      <Chip label={params.value} size="small" variant="outlined" />
    )},
    { field: 'status', headerName: 'Status', flex: 0.8, renderCell: (params) => (
      <StatusChip status={params.value} />
    )},
    { field: 'tags', headerName: 'Tags', flex: 1.2, sortable: false, renderCell: (params) => (
      <TagChips tags={params.value} />
    )},
    ...(canAssign
      ? [{
          field: 'ownerId',
          headerName: 'Owner',
          flex: 1,
          sortable: false,
          valueFormatter: (value: string) => {
            const owner = team?.items.find((member) => member.userId === value)
            return owner ? `${owner.firstName} ${owner.lastName}` : '—'
          },
        }]
      : []),
    { field: 'createdAt', headerName: 'Created', flex: 1, valueFormatter: (value: string) => formatDate(value) },
    {
      field: 'actions',
      headerName: 'Actions',
      width: 120,
      sortable: false,
      renderCell: (params) => (
        <div className="flex gap-1">
          <IconButton
            size="small"
            color="primary"
            title="Edit"
            onClick={(e) => {
              e.stopPropagation()
              setEditedLead(params.row)
            }}
          >
            <EditIcon fontSize="small" />
          </IconButton>
          {params.row.status !== 'converted' && (
            <IconButton
              size="small"
              color="primary"
              title="Convert to Deal"
              onClick={(e) => {
                e.stopPropagation()
                setConvertId(params.row.id ?? params.row._id)
                if (pipeline) {
                  setConvertForm((f) => ({
                    ...f,
                    dealTitle: `Deal - ${params.row.name}`,
                    pipelineId: pipeline.id,
                    stage: pipeline.stages?.[0]?.id ?? '',
                  }))
                }
              }}
            >
              <ConvertIcon fontSize="small" />
            </IconButton>
          )}
          {canDelete && (
            <IconButton
              size="small"
              color="error"
              title="Delete"
              onClick={(e) => {
                e.stopPropagation()
                setDeleteId(params.row.id ?? params.row._id)
              }}
            >
              <DeleteIcon fontSize="small" />
            </IconButton>
          )}
        </div>
      ),
    },
  ]

  return (
    <div className="p-6">
      <PageHeader title="Leads" actionLabel="Add Lead" onAction={() => setIsCreating(true)} />

      <Card className="mt-4">
        <CardContent>
          <div className="flex gap-4 mb-4">
            <TextField
              size="small"
              placeholder="Search leads..."
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(0) }}
              sx={{ width: 300 }}
            />
            <FormControl size="small" sx={{ width: 150 }}>
              <InputLabel>Status</InputLabel>
              <Select
                value={statusFilter}
                label="Status"
                onChange={(e) => { setStatusFilter(e.target.value); setPage(0) }}
              >
                <MenuItem value="">All</MenuItem>
                <MenuItem value="new">New</MenuItem>
                <MenuItem value="contacted">Contacted</MenuItem>
                <MenuItem value="qualified">Qualified</MenuItem>
                <MenuItem value="unqualified">Unqualified</MenuItem>
                <MenuItem value="converted">Converted</MenuItem>
              </Select>
            </FormControl>
          </div>

          <DataGrid
            rows={data?.items ?? []}
            columns={columns}
            loading={isLoading}
            rowCount={data?.total ?? 0}
            paginationMode="server"
            paginationModel={{ page, pageSize: 20 }}
            onPaginationModelChange={(model) => setPage(model.page)}
            pageSizeOptions={[20]}
            getRowId={(row) => row.id ?? row._id}
            autoHeight
            disableRowSelectionOnClick
            onRowClick={({ row }) => setEditedLead(row)}
            sx={{ border: 'none', '& .MuiDataGrid-row': { cursor: 'pointer' } }}
          />
        </CardContent>
      </Card>

      {isCreating && <LeadFormDialog onClose={() => setIsCreating(false)} />}
      {editedLead && <LeadFormDialog lead={editedLead} onClose={() => setEditedLead(null)} />}

      {/* Convert Lead Dialog */}
      <Dialog open={Boolean(convertId)} onClose={() => setConvertId(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Convert Lead to Contact + Deal</DialogTitle>
        <DialogContent>
          <div className="flex flex-col gap-4 mt-2">
            <TextField
              label="Deal Title"
              fullWidth
              value={convertForm.dealTitle}
              onChange={(e) => setConvertForm((f) => ({ ...f, dealTitle: e.target.value }))}
            />
            <TextField
              label="Deal Value (EUR)"
              fullWidth
              type="number"
              value={convertForm.dealValue}
              onChange={(e) => setConvertForm((f) => ({ ...f, dealValue: e.target.value }))}
            />
            {pipeline && (
              <TextField
                label="Stage"
                fullWidth
                select
                value={convertForm.stage}
                onChange={(e) => setConvertForm((f) => ({ ...f, stage: e.target.value }))}
              >
                {pipeline.stages?.map((s) => (
                  <MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>
                ))}
              </TextField>
            )}
          </div>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConvertId(null)}>Cancel</Button>
          <Button variant="contained" onClick={onConvert}>Convert</Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleteId)}
        title="Delete Lead"
        message="Are you sure you want to delete this lead?"
        onConfirm={async () => {
          if (deleteId) await deleteLead(deleteId)
          setDeleteId(null)
        }}
        onCancel={() => setDeleteId(null)}
      />
    </div>
  )
}
