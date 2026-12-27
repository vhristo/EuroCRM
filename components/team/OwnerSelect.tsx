'use client'

import { MenuItem, TextField } from '@mui/material'
import { useGetMembersQuery } from '@/store/api/teamApi'

interface OwnerSelectProps {
  value: string
  onChange: (ownerId: string) => void
  disabled?: boolean
  size?: 'small' | 'medium'
  helperText?: string
}

/** Only for managers and admins: others cannot load the team. */
export function OwnerSelect({ value, onChange, disabled, size, helperText }: OwnerSelectProps) {
  const { data, isLoading } = useGetMembersQuery()
  const members = data?.items ?? []
  const isKnown = members.some((member) => member.userId === value)

  return (
    <TextField
      select
      fullWidth
      size={size}
      label="Owner"
      value={value}
      disabled={disabled || isLoading}
      helperText={helperText}
      onChange={(e) => onChange(e.target.value)}
    >
      {value && !isKnown && (
        <MenuItem value={value} disabled>
          {isLoading ? 'Loading...' : 'Nobody in the team'}
        </MenuItem>
      )}
      {members.map((member) => (
        <MenuItem key={member.userId} value={member.userId}>
          {member.firstName} {member.lastName}
        </MenuItem>
      ))}
    </TextField>
  )
}
