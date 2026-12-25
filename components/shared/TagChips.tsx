import { Box, Chip } from '@mui/material'

const MAX_VISIBLE = 3

/** The first few tags, for a table cell. */
export function TagChips({ tags = [] }: { tags?: string[] }) {
  return (
    <Box display="flex" gap={0.5} flexWrap="wrap" alignItems="center" height="100%">
      {tags.slice(0, MAX_VISIBLE).map((tag) => (
        <Chip key={tag} label={tag} size="small" variant="outlined" />
      ))}
      {tags.length > MAX_VISIBLE && (
        <Chip label={`+${tags.length - MAX_VISIBLE}`} size="small" variant="outlined" />
      )}
    </Box>
  )
}
