'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Alert, Button, TextField, Typography } from '@mui/material'
import { ForgotPasswordSchema, type ForgotPasswordInput } from '@/lib/validators/authSchema'
import AuthCard from './AuthCard'
import { postJson } from './postJson'

export default function ForgotPasswordForm() {
  const [error, setError] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotPasswordInput>({ resolver: zodResolver(ForgotPasswordSchema) })

  const onSubmit = async (input: ForgotPasswordInput) => {
    const failure = await postJson('/api/auth/forgot-password', input)
    setError(failure)
    if (!failure) setSentTo(input.email)
  }

  return (
    <AuthCard title="Forgot your password?">
      {sentTo ? (
        <Alert severity="success" sx={{ mb: 2 }}>
          If there is an account for {sentTo}, we have sent a link to it. It works for one hour.
          Look in your spam folder too.
        </Alert>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-3 mb-3">
          <Typography variant="body2" color="text.secondary">
            Enter your email address, and we will send you a link to set a new one.
          </Typography>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            {...register('email')}
            label="Email"
            type="email"
            autoComplete="email"
            fullWidth
            size="small"
            error={!!errors.email}
            helperText={errors.email?.message}
          />
          <Button type="submit" variant="contained" size="large" fullWidth disabled={isSubmitting}>
            {isSubmitting ? 'Sending...' : 'Send link'}
          </Button>
        </form>
      )}
      <Button component={Link} href="/login" fullWidth>Back to sign in</Button>
    </AuthCard>
  )
}
