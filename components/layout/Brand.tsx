'use client'

import { Box, Typography } from '@mui/material'

/** The logo and the name. Styled with `sx`, because the phone menu is outside `#__next`. */
export default function Brand({ size = 32 }: { size?: number }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
      <Box
        aria-hidden
        sx={{
          width: size,
          height: size,
          borderRadius: `${size / 4}px`,
          bgcolor: 'primary.main',
          color: 'white',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: size * 0.4,
          fontWeight: 700,
        }}
      >
        EC
      </Box>
      <Typography
        component="span"
        sx={{ fontSize: size * 0.56, fontWeight: 700, letterSpacing: '-0.02em', color: 'text.primary' }}
      >
        EuroCRM
      </Typography>
    </Box>
  )
}
