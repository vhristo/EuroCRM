'use client'

import { useState } from 'react'
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
} from '@mui/material'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ROLE_LABELS, ROLES } from '@/lib/permissions'
import { InviteSchema, type InviteInput } from '@/lib/validators/teamSchema'
import { useInviteMutation } from '@/store/api/teamApi'
import type { ICreatedInvitation } from '@/types/team'
import { getApiErrorMessage } from '@/utils/apiError'

const ROLE_HINTS: Record<InviteInput['role'], string> = {
  admin: 'Can do everything, including settings and the team',
  manager: 'Sees and changes all records, but not the company settings',
  sales_rep: 'Sees and edits only their own records',
}

// Not Tailwind: its classes do not apply in dialogs, which are outside #__next
const DIALOG_CONTENT_SX = { display: 'flex', flexDirection: 'column', gap: 2, '&&': { pt: 1 } }

export default function InviteDialog({ onClose }: { onClose: () => void }) {
  const [invite, { isLoading }] = useInviteMutation()
  const [created, setCreated] = useState<ICreatedInvitation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const { register, control, handleSubmit, formState } = useForm<InviteInput>({
    resolver: zodResolver(InviteSchema),
    defaultValues: { email: '', role: 'sales_rep' },
  })

  const onSubmit = async (input: InviteInput) => {
    setError(null)
    try {
      setCreated(await invite(input).unwrap())
    } catch (failure: unknown) {
      setError(getApiErrorMessage(failure, 'Could not create the invitation.'))
    }
  }

  const handleCopy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      setError('Could not copy the link. Select it and copy it yourself.')
    }
  }

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Invite a colleague</DialogTitle>
      {created ? (
        <>
          <DialogContent sx={DIALOG_CONTENT_SX}>
            <Alert severity={created.emailed ? 'success' : 'warning'}>
              {created.emailed
                ? `The invitation was sent to ${created.invitation.email}. You can also share the link yourself.`
                : `No email was sent. Send this link to ${created.invitation.email} yourself.`}
            </Alert>
            {error && <Alert severity="error">{error}</Alert>}
            <TextField
              label="Invitation link"
              value={created.link}
              fullWidth
              size="small"
              InputProps={{ readOnly: true }}
              onFocus={(e) => e.target.select()}
              helperText="Works once, for 7 days. It is not shown again. Anyone who has it can join."
            />
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button onClick={() => handleCopy(created.link)}>{copied ? 'Copied' : 'Copy link'}</Button>
            <Button variant="contained" onClick={onClose}>Done</Button>
          </DialogActions>
        </>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <DialogContent sx={DIALOG_CONTENT_SX}>
            {error && <Alert severity="error">{error}</Alert>}
            <TextField
              {...register('email')}
              label="Email"
              type="email"
              autoFocus
              fullWidth
              size="small"
              error={!!formState.errors.email}
              helperText={formState.errors.email?.message}
            />
            <Controller
              name="role"
              control={control}
              render={({ field }) => (
                <TextField {...field} select label="Role" fullWidth size="small" helperText={ROLE_HINTS[field.value]}>
                  {ROLES.map((role) => (
                    <MenuItem key={role} value={role}>{ROLE_LABELS[role]}</MenuItem>
                  ))}
                </TextField>
              )}
            />
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={isLoading}>
              {isLoading ? 'Inviting...' : 'Invite'}
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  )
}
