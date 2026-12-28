'use client'

import Link from 'next/link'
import { Button, Typography } from '@mui/material'
import AuthCard from './AuthCard'

export default function RegistrationClosed() {
  return (
    <AuthCard title="Registration is closed">
      <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
        New people can only join with an invitation. Ask an admin of your company to send you one.
      </Typography>
      <Button component={Link} href="/login" variant="contained" fullWidth>Back to sign in</Button>
    </AuthCard>
  )
}
