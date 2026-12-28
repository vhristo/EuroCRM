import type { ReactNode } from 'react'
import { Card, CardContent, Typography } from '@mui/material'
import Brand from '@/components/layout/Brand'

/** The frame of the small pages around signing in. */
export default function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <div className="w-full max-w-sm">
        <div className="flex justify-center mb-8">
          <Brand size={40} />
        </div>
        <Card>
          <CardContent sx={{ p: 4 }}>
            <Typography variant="h6" sx={{ fontWeight: 600, mb: 2 }}>{title}</Typography>
            {children}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
