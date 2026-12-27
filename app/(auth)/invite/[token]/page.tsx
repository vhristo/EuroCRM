'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  Alert,
  Button,
  Card,
  CardContent,
  CircularProgress,
  TextField,
  Typography,
} from '@mui/material'
import { useOrganizationSwitch } from '@/hooks/useOrganizationSwitch'
import { ROLE_LABELS } from '@/lib/permissions'
import {
  ExistingAccountSchema,
  NewAccountSchema,
  type NewAccountInput,
} from '@/lib/validators/teamSchema'
import type { IAuthResponse } from '@/types/auth'
import type { IInvitationPreview } from '@/types/team'

/** The same fields as for a new account, so that one form can serve both. */
const ExistingAccountFormSchema = ExistingAccountSchema.extend({
  firstName: z.string(),
  lastName: z.string(),
})

// Plain fetch, as on the other sign-in pages: the store's 401 handling would try
// to renew the session of whoever is signed in here already.
async function readError(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null)
  return body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
    ? body.error
    : 'Something went wrong. Please try again.'
}

export default function InvitePage() {
  const { token } = useParams<{ token: string }>()
  const url = `/api/public/invitations/${encodeURIComponent(token)}`
  const [preview, setPreview] = useState<IInvitationPreview | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    let ignore = false
    async function load() {
      try {
        const response = await fetch(url)
        if (response.ok) {
          const body: IInvitationPreview = await response.json()
          if (!ignore) setPreview(body)
          return
        }
        const message = await readError(response)
        if (!ignore) setLoadError(message)
      } catch {
        if (!ignore) setLoadError('Network error. Please check your connection and try again.')
      }
    }
    void load()
    return () => {
      ignore = true
    }
  }, [url])

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <div className="w-full max-w-sm">
        <Typography variant="h5" align="center" sx={{ fontWeight: 700, mb: 4 }}>EuroCRM</Typography>
        <Card>
          <CardContent sx={{ p: 4 }}>
            {preview ? (
              <AcceptForm url={url} preview={preview} />
            ) : loadError ? (
              <>
                <Alert severity="error" sx={{ mb: 2 }}>{loadError}</Alert>
                <Button component={Link} href="/login" fullWidth>Go to sign in</Button>
              </>
            ) : (
              <div className="flex justify-center"><CircularProgress /></div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function AcceptForm({ url, preview }: { url: string; preview: IInvitationPreview }) {
  const { applySession } = useOrganizationSwitch()
  const [error, setError] = useState<string | null>(null)
  const { hasAccount } = preview

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<NewAccountInput>({
    resolver: zodResolver(hasAccount ? ExistingAccountFormSchema : NewAccountSchema),
    defaultValues: { firstName: '', lastName: '', password: '' },
  })

  const onSubmit = async (input: NewAccountInput) => {
    setError(null)
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      })
      if (!response.ok) {
        setError(await readError(response))
        return
      }
      const session: IAuthResponse = await response.json()
      applySession(session)
    } catch {
      setError('Network error. Please check your connection and try again.')
    }
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-3">
      <Typography variant="h6" sx={{ fontWeight: 600 }}>Join {preview.organizationName}</Typography>
      <Typography variant="body2" color="text.secondary">
        You were invited as {ROLE_LABELS[preview.role].toLowerCase()}.{' '}
        {hasAccount
          ? 'Enter the password of your EuroCRM account to accept.'
          : 'Create your account to accept.'}
      </Typography>
      {error && <Alert severity="error">{error}</Alert>}
      <TextField label="Email" value={preview.email} autoComplete="username" disabled fullWidth size="small" />
      {!hasAccount && (
        <div className="grid grid-cols-2 gap-3">
          <TextField
            {...register('firstName')}
            label="First name"
            autoComplete="given-name"
            size="small"
            error={!!errors.firstName}
            helperText={errors.firstName?.message}
          />
          <TextField
            {...register('lastName')}
            label="Last name"
            autoComplete="family-name"
            size="small"
            error={!!errors.lastName}
            helperText={errors.lastName?.message}
          />
        </div>
      )}
      <TextField
        {...register('password')}
        label="Password"
        type="password"
        autoComplete={hasAccount ? 'current-password' : 'new-password'}
        fullWidth
        size="small"
        error={!!errors.password}
        helperText={errors.password?.message}
      />
      <Button type="submit" variant="contained" size="large" fullWidth disabled={isSubmitting}>
        {isSubmitting ? 'Joining...' : `Join ${preview.organizationName}`}
      </Button>
    </form>
  )
}
