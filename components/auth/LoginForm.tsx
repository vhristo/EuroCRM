'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  Card,
  CardContent,
  TextField,
  Button,
  Typography,
  Alert,
  Box,
  CircularProgress,
} from '@mui/material'
import { LoginSchema, LoginInput } from '@/lib/validators/authSchema'
import { useAppDispatch } from '@/store/hooks'
import { setSession } from '@/store/slices/authSlice'
import type { IAuthResponse } from '@/types/auth'

interface LoginFormProps {
  canResetPassword: boolean
  canRegister: boolean
}

export default function LoginForm({ canResetPassword, canRegister }: LoginFormProps) {
  const router = useRouter()
  const dispatch = useAppDispatch()
  const [serverError, setServerError] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({
    resolver: zodResolver(LoginSchema),
  })

  const onSubmit = async (data: LoginInput) => {
    setServerError(null)

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })

      const body: IAuthResponse | { error: string } = await res.json()

      if (!res.ok) {
        setServerError('error' in body ? body.error : 'Login failed. Please try again.')
        return
      }

      if ('accessToken' in body) {
        dispatch(
          setSession({
            user: body.user,
            accessToken: body.accessToken,
            organizations: body.organizations ?? [],
          })
        )
        router.push('/dashboard')
      }
    } catch {
      setServerError('Network error. Please check your connection and try again.')
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <div className="w-full max-w-sm">
        {/* Brand mark */}
        <div className="flex items-center justify-center gap-2 mb-8">
          <Box
            sx={{
              width: 40,
              height: 40,
              borderRadius: 1.5,
              bgcolor: 'primary.main',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Typography sx={{ color: 'white', fontWeight: 700, fontSize: '1rem' }}>
              EC
            </Typography>
          </Box>
          <Typography variant="h5" sx={{ fontWeight: 700 }}>
            EuroCRM
          </Typography>
        </div>

        <Card>
          <CardContent sx={{ p: 4 }}>
            <Typography variant="h6" sx={{ fontWeight: 600, mb: 0.5 }}>
              Sign in
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              Enter your credentials to access your account.
            </Typography>

            {serverError && (
              <Alert severity="error" sx={{ mb: 2 }}>
                {serverError}
              </Alert>
            )}

            <form onSubmit={handleSubmit(onSubmit)} noValidate>
              <div className="flex flex-col gap-3">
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

                <TextField
                  {...register('password')}
                  label="Password"
                  type="password"
                  autoComplete="current-password"
                  fullWidth
                  size="small"
                  error={!!errors.password}
                  helperText={errors.password?.message}
                />

                <Button
                  type="submit"
                  variant="contained"
                  fullWidth
                  size="large"
                  disabled={isSubmitting}
                  sx={{ mt: 1 }}
                >
                  {isSubmitting ? (
                    <CircularProgress size={22} color="inherit" />
                  ) : (
                    'Sign in'
                  )}
                </Button>
              </div>
            </form>

            {canResetPassword && (
              <Typography variant="body2" align="center" sx={{ mt: 2 }}>
                <Link href="/forgot-password" className="text-primary-600 hover:underline">
                  Forgot password?
                </Link>
              </Typography>
            )}
          </CardContent>
        </Card>

        {canRegister && (
          <Typography
            variant="body2"
            color="text.secondary"
            align="center"
            sx={{ mt: 3 }}
          >
            Don&apos;t have an account?{' '}
            <Link href="/register" className="text-primary-600 hover:underline font-medium">
              Create one
            </Link>
          </Typography>
        )}
      </div>
    </div>
  )
}
