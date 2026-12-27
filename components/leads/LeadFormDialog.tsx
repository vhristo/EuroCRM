'use client'

import { useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Grid,
  MenuItem,
  TextField,
} from '@mui/material'
import type { z } from 'zod'
import { OwnerSelect } from '@/components/team/OwnerSelect'
import { TagsField } from '@/components/shared/TagsField'
import { CreateLeadSchema, type CreateLeadInput } from '@/lib/validators/leadSchema'
import { useCreateLeadMutation, useUpdateLeadMutation, type ILead } from '@/store/api/leadsApi'
import { useAssignOwnerMutation } from '@/store/api/teamApi'
import { usePermission } from '@/hooks/usePermission'
import { LEAD_SOURCES, LEAD_STATUSES } from '@/utils/constants'

interface LeadFormDialogProps {
  /** Pass a lead to edit it; omit to create one */
  lead?: ILead
  onClose: () => void
}

/** Render it only while it is open, so that it starts with the current values. */
export function LeadFormDialog({ lead, onClose }: LeadFormDialogProps) {
  const [createLead] = useCreateLeadMutation()
  const [updateLead] = useUpdateLeadMutation()
  const canAssign = usePermission('records:assign')
  const [assignOwner] = useAssignOwnerMutation()
  const [ownerId, setOwnerId] = useState(lead?.ownerId ?? '')
  const [error, setError] = useState<string | null>(null)

  const initialValues: CreateLeadInput = {
    name: lead?.name ?? '',
    email: lead?.email ?? '',
    phone: lead?.phone ?? '',
    company: lead?.company ?? '',
    source: lead?.source ?? 'other',
    status: lead?.status ?? 'new',
    tags: lead?.tags ?? [],
    notes: lead?.notes ?? '',
  }
  const {
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.input<typeof CreateLeadSchema>, unknown, CreateLeadInput>({
    resolver: zodResolver(CreateLeadSchema),
    defaultValues: initialValues,
  })

  const isConverted = Boolean(lead?.convertedToDealId)
  // Leads become converted with the "Convert" button, not by choosing the status
  const statuses = Object.values(LEAD_STATUSES).filter(
    (status) => status !== 'converted' || lead?.status === 'converted'
  )

  const onSubmit = async (values: CreateLeadInput) => {
    setError(null)
    try {
      if (lead) {
        const changes = getChanges(initialValues, values)
        if (Object.keys(changes).length > 0) {
          await updateLead({ id: lead.id ?? lead._id, data: changes }).unwrap()
        }
        if (ownerId !== lead.ownerId) {
          await assignOwner({ records: 'leads', id: lead.id ?? lead._id, ownerId }).unwrap()
        }
      } else {
        await createLead(values).unwrap()
      }
      onClose()
    } catch (failure: unknown) {
      const isConflict = (failure as { status?: unknown }).status === 409
      setError(
        isConflict
          ? 'This lead has been converted in the meantime, so its status can no longer change.'
          : 'The lead could not be saved. Please try again.'
      )
    }
  }

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <DialogTitle>{lead ? 'Edit Lead' : 'Add Lead'}</DialogTitle>
        <DialogContent>
          {error && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}
          <Grid container spacing={2} sx={{ pt: 1 }}>
            <Grid item xs={12}>
              <Controller
                name="name"
                control={control}
                render={({ field }) => (
                  <TextField {...field} label="Name" fullWidth error={!!errors.name} helperText={errors.name?.message} />
                )}
              />
            </Grid>
            <Grid item xs={6}>
              <Controller
                name="email"
                control={control}
                render={({ field }) => (
                  <TextField {...field} label="Email" fullWidth error={!!errors.email} helperText={errors.email?.message} />
                )}
              />
            </Grid>
            <Grid item xs={6}>
              <Controller
                name="phone"
                control={control}
                render={({ field }) => (
                  <TextField {...field} label="Phone" fullWidth error={!!errors.phone} helperText={errors.phone?.message} />
                )}
              />
            </Grid>
            <Grid item xs={12}>
              <Controller
                name="company"
                control={control}
                render={({ field }) => (
                  <TextField {...field} label="Company" fullWidth error={!!errors.company} helperText={errors.company?.message} />
                )}
              />
            </Grid>
            <Grid item xs={6}>
              <Controller
                name="source"
                control={control}
                render={({ field }) => (
                  <TextField {...field} label="Source" fullWidth select>
                    {LEAD_SOURCES.map((source) => (
                      <MenuItem key={source} value={source}>{toLabel(source)}</MenuItem>
                    ))}
                  </TextField>
                )}
              />
            </Grid>
            <Grid item xs={6}>
              <Controller
                name="status"
                control={control}
                render={({ field }) => (
                  <TextField
                    {...field}
                    label="Status"
                    fullWidth
                    select
                    // Not `disabled` on the Controller: that would leave the value out
                    disabled={isConverted}
                    helperText={isConverted ? 'A converted lead keeps its status' : undefined}
                  >
                    {statuses.map((status) => (
                      <MenuItem key={status} value={status}>{toLabel(status)}</MenuItem>
                    ))}
                  </TextField>
                )}
              />
            </Grid>
            {lead && canAssign && (
              <Grid item xs={12}>
                <OwnerSelect value={ownerId} onChange={setOwnerId} />
              </Grid>
            )}
            <Grid item xs={12}>
              <Controller
                name="tags"
                control={control}
                render={({ field }) => (
                  <TagsField
                    value={field.value ?? []}
                    onChange={field.onChange}
                    error={errors.tags?.message}
                  />
                )}
              />
            </Grid>
            <Grid item xs={12}>
              <Controller
                name="notes"
                control={control}
                render={({ field }) => (
                  <TextField {...field} label="Notes" fullWidth multiline rows={3} error={!!errors.notes} helperText={errors.notes?.message} />
                )}
              />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="contained" disabled={isSubmitting}>
            {lead ? 'Save Changes' : 'Create Lead'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

/** Only what was edited, so that other changes made meanwhile are kept. */
function getChanges(before: CreateLeadInput, after: CreateLeadInput): Partial<CreateLeadInput> {
  const keys = Object.keys(after) as Array<keyof CreateLeadInput>
  return Object.fromEntries(
    keys
      .filter((key) => JSON.stringify(after[key]) !== JSON.stringify(before[key]))
      .map((key) => [key, after[key]])
  )
}

function toLabel(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ')
}
