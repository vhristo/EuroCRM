'use client'

import { usePermission } from '@/hooks/usePermission'
import { useAssignOwnerMutation, type OwnedRecords } from '@/store/api/teamApi'
import { useAppDispatch } from '@/store/hooks'
import { addNotification } from '@/store/slices/uiSlice'
import { getApiErrorMessage } from '@/utils/apiError'
import { OwnerSelect } from './OwnerSelect'

interface RecordOwnerProps {
  records: OwnedRecords
  id: string
  ownerId: string
}

/** Shows who owns a record and hands it over. Renders nothing for sales reps. */
export function RecordOwner({ records, id, ownerId }: RecordOwnerProps) {
  const dispatch = useAppDispatch()
  const canAssign = usePermission('records:assign')
  const [assignOwner, { isLoading }] = useAssignOwnerMutation()
  if (!canAssign) return null

  const handleChange = async (newOwnerId: string) => {
    try {
      await assignOwner({ records, id, ownerId: newOwnerId }).unwrap()
      dispatch(addNotification({ type: 'success', message: 'The owner was changed.' }))
    } catch (error: unknown) {
      const message = getApiErrorMessage(error, 'Could not change the owner.')
      dispatch(addNotification({ type: 'error', message }))
    }
  }

  return (
    <OwnerSelect
      size="small"
      value={ownerId}
      onChange={handleChange}
      disabled={isLoading}
      helperText="Their activities on it move along"
    />
  )
}
