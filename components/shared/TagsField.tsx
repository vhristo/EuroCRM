'use client'

import { Autocomplete, TextField } from '@mui/material'

const SUGGESTED_TAGS = [
  'VIP',
  'Prospect',
  'Customer',
  'Partner',
  'Supplier',
  'Hot Lead',
  'Cold Lead',
]

interface TagsFieldProps {
  value: string[]
  onChange: (tags: string[]) => void
  error?: string
  size?: 'small' | 'medium'
}

export function TagsField({ value, onChange, error, size }: TagsFieldProps) {
  return (
    <Autocomplete
      multiple
      freeSolo
      options={SUGGESTED_TAGS}
      value={value}
      onChange={(_event, tags) => onChange(tags)}
      renderInput={(params) => (
        <TextField
          {...params}
          label="Tags"
          size={size}
          placeholder="Add tag..."
          error={Boolean(error)}
          helperText={error ?? 'Press Enter to add a custom tag'}
        />
      )}
    />
  )
}
