'use client'

import { useState } from 'react'
import { Box, Button, Typography } from '@mui/material'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { useSetContactSubscriptionMutation } from '@/store/api/contactsApi'
import { useAppDispatch } from '@/store/hooks'
import { addNotification } from '@/store/slices/uiSlice'
import type { IContact } from '@/types/contact'
import { getApiErrorMessage } from '@/utils/apiError'
import { formatDate } from '@/utils/formatters'

interface CampaignSubscriptionProps {
  contact: IContact
}

/** Shows whether the contact receives campaigns and automatic emails, and records requests made outside of an email. */
export function CampaignSubscription({ contact }: CampaignSubscriptionProps) {
  const dispatch = useAppDispatch()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [setSubscription, { isLoading }] = useSetContactSubscriptionMutation()

  if (!contact.email) return null
  const isUnsubscribed = Boolean(contact.unsubscribedAt)

  const handleConfirm = async () => {
    setConfirmOpen(false)
    try {
      await setSubscription({ id: contact.id, subscribed: isUnsubscribed }).unwrap()
    } catch (error: unknown) {
      dispatch(
        addNotification({
          type: 'error',
          message: getApiErrorMessage(error, 'Failed to change the subscription'),
        })
      )
    }
  }

  return (
    <Box display="flex" alignItems="center" justifyContent="space-between" gap={1} py={0.75}>
      <Box>
        <Typography variant="caption" color="text.secondary" display="block">
          Campaigns and automatic emails
        </Typography>
        <Typography variant="body2" color={isUnsubscribed ? 'error' : undefined}>
          {contact.unsubscribedAt
            ? `Unsubscribed on ${formatDate(contact.unsubscribedAt)}`
            : 'Subscribed'}
        </Typography>
      </Box>
      <Button size="small" onClick={() => setConfirmOpen(true)} disabled={isLoading}>
        {isUnsubscribed ? 'Resubscribe' : 'Unsubscribe'}
      </Button>

      <ConfirmDialog
        open={confirmOpen}
        title={isUnsubscribed ? 'Resubscribe this contact' : 'Unsubscribe this contact'}
        message={
          isUnsubscribed
            ? `${contact.email} unsubscribed. Only continue if this person asked to receive campaigns and automatic emails again.`
            : `${contact.email} will no longer receive campaigns and automatic emails. You can still email this person individually.`
        }
        confirmLabel={isUnsubscribed ? 'Resubscribe' : 'Unsubscribe'}
        onConfirm={handleConfirm}
        onCancel={() => setConfirmOpen(false)}
      />
    </Box>
  )
}
