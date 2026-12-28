import { createTheme } from '@mui/material/styles'
import type {} from '@mui/x-data-grid/themeAugmentation'

// The shades 50 to 900 are the ones of Tailwind, so that `bgcolor: 'primary.50'`
// and `className="bg-primary-50"` are the same colour.
const blue = {
  50: '#eff6ff', 100: '#dbeafe', 200: '#bfdbfe', 300: '#93c5fd', 400: '#60a5fa',
  500: '#3b82f6', 600: '#2563eb', 700: '#1d4ed8', 800: '#1e40af', 900: '#1e3a8a',
}
const violet = {
  50: '#f5f3ff', 100: '#ede9fe', 200: '#ddd6fe', 300: '#c4b5fd', 400: '#a78bfa',
  500: '#8b5cf6', 600: '#7c3aed', 700: '#6d28d9', 800: '#5b21b6', 900: '#4c1d95',
}
const green = {
  50: '#f0fdf4', 100: '#dcfce7', 200: '#bbf7d0', 300: '#86efac', 400: '#4ade80',
  500: '#22c55e', 600: '#16a34a', 700: '#15803d', 800: '#166534', 900: '#14532d',
}
const red = {
  50: '#fef2f2', 100: '#fee2e2', 200: '#fecaca', 300: '#fca5a5', 400: '#f87171',
  500: '#ef4444', 600: '#dc2626', 700: '#b91c1c', 800: '#991b1b', 900: '#7f1d1d',
}
const amber = {
  50: '#fffbeb', 100: '#fef3c7', 200: '#fde68a', 300: '#fcd34d', 400: '#fbbf24',
  500: '#f59e0b', 600: '#d97706', 700: '#b45309', 800: '#92400e', 900: '#78350f',
}
const sky = {
  50: '#f0f9ff', 100: '#e0f2fe', 200: '#bae6fd', 300: '#7dd3fc', 400: '#38bdf8',
  500: '#0ea5e9', 600: '#0284c7', 700: '#0369a1', 800: '#075985', 900: '#0c4a6e',
}
const slate = {
  50: '#f8fafc', 100: '#f1f5f9', 200: '#e2e8f0', 300: '#cbd5e1', 400: '#94a3b8',
  500: '#64748b', 600: '#475569', 700: '#334155', 800: '#1e293b', 900: '#0f172a',
}

const FONT_FAMILY = '"Inter Variable", "Inter", "Roboto", "Helvetica", "Arial", sans-serif'

const theme = createTheme({
  palette: {
    primary: { ...blue, main: blue[600], dark: blue[700], contrastText: '#ffffff' },
    secondary: { ...violet, main: violet[600], dark: violet[700], contrastText: '#ffffff' },
    success: { ...green, main: green[700], dark: green[800], contrastText: '#ffffff' },
    error: { ...red, main: red[600], dark: red[700], contrastText: '#ffffff' },
    warning: { ...amber, main: amber[700], dark: amber[800], contrastText: '#ffffff' },
    info: { ...sky, main: sky[700], dark: sky[800], contrastText: '#ffffff' },
    grey: slate,
    text: { primary: slate[900], secondary: slate[600] },
    divider: slate[200],
    background: { default: slate[50] },
  },
  typography: {
    fontFamily: FONT_FAMILY,
    h4: { fontWeight: 600, letterSpacing: '-0.02em' },
    h5: { fontWeight: 600, letterSpacing: '-0.015em' },
    h6: { fontSize: '1.0625rem', fontWeight: 600, letterSpacing: '-0.01em' },
    subtitle1: { fontWeight: 600 },
    subtitle2: { fontWeight: 600 },
    button: { fontWeight: 600, textTransform: 'none' },
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        // Digits of the same width, so that amounts and dates line up in columns
        '.MuiDataGrid-root, .MuiTable-root': { fontVariantNumeric: 'tabular-nums' },
      },
    },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: { root: { borderRadius: 8 } },
    },
    MuiAlert: { styleOverrides: { root: { borderRadius: 8 } } },
    MuiCard: {
      styleOverrides: {
        root: {
          borderRadius: 12,
          border: `1px solid ${slate[200]}`,
          boxShadow: '0 1px 2px rgb(15 23 42 / 0.05)',
        },
      },
    },
    MuiDialog: { styleOverrides: { paper: { borderRadius: 14 } } },
    MuiMenu: {
      styleOverrides: {
        paper: {
          borderRadius: 10,
          border: `1px solid ${slate[200]}`,
          boxShadow: '0 10px 30px rgb(15 23 42 / 0.12)',
        },
      },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: { borderRadius: 8, backgroundColor: '#ffffff' },
        notchedOutline: { borderColor: slate[300] },
      },
    },
    MuiChip: {
      styleOverrides: {
        // Filled chips show a status: a light background with dark text of the same colour
        root: ({ ownerState, theme: { palette } }) => {
          const { color, variant } = ownerState
          if (variant === 'outlined') return { fontWeight: 500, borderColor: slate[300] }
          if (!color || color === 'default') {
            return { fontWeight: 500, backgroundColor: slate[100], color: slate[700] }
          }
          const shades = palette[color] as unknown as typeof blue
          return { fontWeight: 500, backgroundColor: shades[100], color: shades[800] }
        },
      },
    },
    MuiToggleButton: {
      styleOverrides: {
        root: {
          borderRadius: 8,
          textTransform: 'none',
          paddingInline: 14,
          backgroundColor: '#ffffff',
          color: slate[600],
          borderColor: slate[300],
          '&.Mui-selected, &.Mui-selected:hover': { backgroundColor: blue[50], color: blue[700] },
        },
      },
    },
    MuiTab: { styleOverrides: { root: { textTransform: 'none', minWidth: 0 } } },
    MuiTableCell: {
      styleOverrides: {
        root: { borderColor: slate[200] },
        head: { color: slate[600], fontWeight: 600 },
      },
    },
    MuiDataGrid: {
      styleOverrides: {
        root: {
          '--DataGrid-containerBackground': slate[50],
          '--DataGrid-rowBorderColor': slate[200],
          backgroundColor: '#ffffff',
          borderColor: slate[200],
          borderRadius: 12,
          // Icon buttons have no line of text to be centred on
          '& .MuiDataGrid-cell:has(.MuiIconButton-root)': { display: 'flex', alignItems: 'center' },
          '& .MuiDataGrid-row:hover': { backgroundColor: slate[50] },
          '& .MuiDataGrid-cell:focus, & .MuiDataGrid-columnHeader:focus': { outlineOffset: -2 },
        },
        columnHeaderTitle: { color: slate[600], fontWeight: 600 },
      },
    },
  },
})

export default theme
