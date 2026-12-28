'use client'

import { useState } from 'react'
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  MenuItem,
  TextField,
} from '@mui/material'
import { useRemoveMemberMutation } from '@/store/api/teamApi'
import type { ITeamMember } from '@/types/team'
import { getApiErrorMessage } from '@/utils/apiError'

// Not Tailwind: its classes do not apply in dialogs, which are outside #__next
const DIALOG_CONTENT_SX = { display: 'flex', flexDirection: 'column', gap: 2, '&&': { pt: 1 } }

interface RemoveMemberDialogProps {
  member: ITeamMember
  /** Who can take over the records. */
  others: ITeamMember[]
  defaultOwnerId: string
  onClose: () => void
}

export default function RemoveMemberDialog({
  member,
  others,
  defaultOwnerId,
  onClose,
}: RemoveMemberDialogProps) {
  const [transferTo, setTransferTo] = useState(defaultOwnerId)
  const [error, setError] = useState<string | null>(null)
  const [removeMember, { isLoading }] = useRemoveMemberMutation()
  const name = `${member.firstName} ${member.lastName}`

  const handleRemove = async () => {
    setError(null)
    try {
      await removeMember({ userId: member.userId, transferTo }).unwrap()
      onClose()
    } catch (failure: unknown) {
      setError(getApiErrorMessage(failure, `Could not remove ${name}.`))
    }
  }

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Remove {name}?</DialogTitle>
      <DialogContent sx={DIALOG_CONTENT_SX}>
        <DialogContentText>
          They lose access to this company within 15 minutes. Their account and their other
          companies are not affected.
        </DialogContentText>
        {error && <Alert severity="error">{error}</Alert>}
        <TextField
          select
          label="Who takes over their contacts, deals, leads and activities?"
          value={transferTo}
          onChange={(e) => setTransferTo(e.target.value)}
          fullWidth
          size="small"
          helperText="They also take their place in automations that assign or check the owner."
        >
          {others.map((other) => (
            <MenuItem key={other.userId} value={other.userId}>
              {other.firstName} {other.lastName}
            </MenuItem>
          ))}
        </TextField>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" color="error" onClick={handleRemove} disabled={isLoading}>
          {isLoading ? 'Removing...' : 'Remove'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
