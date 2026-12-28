'use client'

import { useState } from 'react'
import { Provider } from 'react-redux'
import { ThemeProvider, CssBaseline } from '@mui/material'
import { makeStore } from '@/store'
import EmotionRegistry from './EmotionRegistry'
import theme from './theme'

export default function Providers({ children }: { children: React.ReactNode }) {
  // Lazy initializer: one store per mount, created on first render.
  const [store] = useState(makeStore)

  return (
    <Provider store={store}>
      <EmotionRegistry>
        <ThemeProvider theme={theme}>
          <CssBaseline />
          {children}
        </ThemeProvider>
      </EmotionRegistry>
    </Provider>
  )
}
