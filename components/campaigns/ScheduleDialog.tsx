'use client'

import { useState } from 'react'
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
} from '@mui/material'
import { addHours, format, startOfHour } from 'date-fns'
import { useScheduleCampaignMutation } from '@/store/api/campaignsApi'
import { useAppDispatch } from '@/store/hooks'
import { addNotification } from '@/store/slices/uiSlice'
import type { ICampaign } from '@/types/campaign'
import { getApiErrorMessage } from '@/utils/apiError'
import { formatDateTime } from '@/utils/formatters'

/** The format of <input type="datetime-local">, in the browser's time zone */
const toInputValue = (date: Date) => format(date, "yyyy-MM-dd'T'HH:mm")

/** Mount it when it opens, so that it starts with a fresh time. */
export function ScheduleDialog({
  campaign,
  onClose,
}: {
  campaign: ICampaign
  onClose: () => void
}) {
  const dispatch = useAppDispatch()
  const [scheduleCampaign, { isLoading }] = useScheduleCampaignMutation()
  const [value, setValue] = useState(() =>
    toInputValue(
      campaign.status === 'scheduled' && campaign.scheduledAt
        ? new Date(campaign.scheduledAt)
        : startOfHour(addHours(new Date(), 2))
    )
  )
  const [error, setError] = useState<string>()

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    const date = new Date(value)
    if (Number.isNaN(date.getTime()) || date.getTime() <= Date.now()) {
      setError('Choose a time in the future')
      return
    }
    try {
      await scheduleCampaign({ id: campaign.id, scheduledAt: date.toISOString() }).unwrap()
      dispatch(
        addNotification({ type: 'success', message: `Scheduled for ${formatDateTime(date)}` })
      )
      onClose()
    } catch (cause: unknown) {
      setError(getApiErrorMessage(cause, 'Failed to schedule campaign'))
    }
  }

  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <form onSubmit={handleSubmit} noValidate>
        <DialogTitle>Schedule Campaign</DialogTitle>
        <DialogContent>
          <TextField
            label="Send at"
            type="datetime-local"
            fullWidth
            margin="dense"
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setError(undefined)
            }}
            InputLabelProps={{ shrink: true }}
            error={Boolean(error)}
            helperText={error ?? `Your time zone: ${timeZone}`}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="contained" disabled={isLoading}>
            {isLoading ? 'Scheduling...' : 'Schedule'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}
