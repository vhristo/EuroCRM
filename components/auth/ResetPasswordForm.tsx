'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Alert, Button, TextField, Typography } from '@mui/material'
import { NewPasswordSchema, type NewPasswordInput } from '@/lib/validators/authSchema'
import AuthCard from './AuthCard'
import { postJson } from './postJson'

export default function ResetPasswordForm({ token }: { token: string }) {
  const [error, setError] = useState<string | null>(null)
  const [isDone, setIsDone] = useState(false)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<NewPasswordInput>({ resolver: zodResolver(NewPasswordSchema) })

  const onSubmit = async ({ password }: NewPasswordInput) => {
    const failure = await postJson('/api/auth/reset-password', { token, password })
    setError(failure)
    setIsDone(!failure)
  }

  if (isDone) {
    return (
      <AuthCard title="Your password was changed">
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          You were signed out everywhere. Sign in with your new password.
        </Typography>
        <Button component={Link} href="/login" variant="contained" fullWidth>Sign in</Button>
      </AuthCard>
    )
  }

  return (
    <AuthCard title="Set a new password">
      <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-3">
        {error && (
          <Alert severity="error">
            {error} <Link href="/forgot-password" className="underline">Get a new link</Link>
          </Alert>
        )}
        <TextField
          {...register('password')}
          label="New password"
          type="password"
          autoComplete="new-password"
          fullWidth
          size="small"
          error={!!errors.password}
          helperText={errors.password?.message}
        />
        <Button type="submit" variant="contained" size="large" fullWidth disabled={isSubmitting}>
          {isSubmitting ? 'Saving...' : 'Save password'}
        </Button>
      </form>
    </AuthCard>
  )
}
