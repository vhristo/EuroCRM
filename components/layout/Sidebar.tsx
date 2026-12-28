'use client'

import { usePathname } from 'next/navigation'
import Link from 'next/link'
import {
  Drawer,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  Box,
} from '@mui/material'
import DashboardIcon from '@mui/icons-material/Dashboard'
import ViewKanbanIcon from '@mui/icons-material/ViewKanban'
import PeopleIcon from '@mui/icons-material/People'
import HandshakeIcon from '@mui/icons-material/Handshake'
import LeaderboardIcon from '@mui/icons-material/Leaderboard'
import EventNoteIcon from '@mui/icons-material/EventNote'
import EmailIcon from '@mui/icons-material/Email'
import BarChartIcon from '@mui/icons-material/BarChart'
import SettingsIcon from '@mui/icons-material/Settings'
import DynamicFormIcon from '@mui/icons-material/DynamicForm'
import CampaignIcon from '@mui/icons-material/Campaign'
import SmartToyIcon from '@mui/icons-material/SmartToy'
import Brand from '@/components/layout/Brand'
import { useAppDispatch } from '@/store/hooks'
import { setSidebarOpen } from '@/store/slices/uiSlice'
import { useTheme, useMediaQuery } from '@mui/material'

const DRAWER_WIDTH = 240

const navGroups = [
  {
    items: [{ label: 'Dashboard', href: '/dashboard', icon: <DashboardIcon /> }],
  },
  {
    title: 'Sales',
    items: [
      { label: 'Pipeline', href: '/pipeline', icon: <ViewKanbanIcon /> },
      { label: 'Contacts', href: '/contacts', icon: <PeopleIcon /> },
      { label: 'Deals', href: '/deals', icon: <HandshakeIcon /> },
      { label: 'Leads', href: '/leads', icon: <LeaderboardIcon /> },
      { label: 'Activities', href: '/activities', icon: <EventNoteIcon /> },
    ],
  },
  {
    title: 'Marketing',
    items: [
      { label: 'Email', href: '/email', icon: <EmailIcon /> },
      { label: 'Campaigns', href: '/campaigns', icon: <CampaignIcon /> },
      { label: 'Web Forms', href: '/web-forms', icon: <DynamicFormIcon /> },
      { label: 'Automations', href: '/workflows', icon: <SmartToyIcon /> },
    ],
  },
  {
    title: 'Company',
    items: [
      { label: 'Reports', href: '/reports', icon: <BarChartIcon /> },
      { label: 'Settings', href: '/settings', icon: <SettingsIcon /> },
    ],
  },
]

interface SidebarProps {
  open: boolean
  onClose: () => void
}

export default function Sidebar({ open, onClose }: SidebarProps) {
  const pathname = usePathname()
  const dispatch = useAppDispatch()
  const theme = useTheme()
  const isMobile = useMediaQuery(theme.breakpoints.down('md'))

  const handleClose = () => {
    dispatch(setSidebarOpen(false))
    onClose()
  }

  // Only `sx` here: on phones the menu is outside `#__next`, where Tailwind has no effect
  const drawerContent = (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', height: 64, px: 2.5, flexShrink: 0 }}>
        <Brand />
      </Box>

      <Box component="nav" sx={{ flex: 1, overflowY: 'auto', px: 1.5, pb: 2 }}>
        {navGroups.map((group, i) => (
          <List
            key={group.title ?? i}
            disablePadding
            subheader={
              group.title && (
                <ListSubheader
                  disableSticky
                  sx={{ px: 1.5, pt: 2, pb: 0.5, lineHeight: 1.5, fontSize: '0.75rem', fontWeight: 500 }}
                >
                  {group.title}
                </ListSubheader>
              )
            }
          >
            {group.items.map((item) => {
              const isActive = pathname === item.href || pathname.startsWith(`${item.href}/`)

              return (
                <ListItem key={item.href} disablePadding sx={{ py: '1px' }}>
                  <ListItemButton
                    component={Link}
                    href={item.href}
                    onClick={isMobile ? handleClose : undefined}
                    selected={isActive}
                    aria-current={isActive ? 'page' : undefined}
                    sx={{
                      borderRadius: 2,
                      px: 1.5,
                      py: 0.75,
                      color: 'grey.700',
                      '& .MuiListItemIcon-root': { minWidth: 32, color: 'grey.500' },
                      '& .MuiSvgIcon-root': { fontSize: 20 },
                      '&:hover': { bgcolor: 'grey.100' },
                      '&.Mui-selected, &.Mui-selected:hover': {
                        bgcolor: 'primary.50',
                        color: 'primary.700',
                        '& .MuiListItemIcon-root': { color: 'primary.600' },
                      },
                    }}
                  >
                    <ListItemIcon>{item.icon}</ListItemIcon>
                    <ListItemText
                      primary={item.label}
                      primaryTypographyProps={{ fontSize: '0.875rem', fontWeight: isActive ? 600 : 500 }}
                    />
                  </ListItemButton>
                </ListItem>
              )
            })}
          </List>
        ))}
      </Box>
    </Box>
  )

  // Mobile: temporary drawer (slides in/out)
  if (isMobile) {
    return (
      <Drawer
        variant="temporary"
        open={open}
        onClose={handleClose}
        ModalProps={{ keepMounted: true }}
        sx={{
          '& .MuiDrawer-paper': {
            width: DRAWER_WIDTH,
            boxSizing: 'border-box',
          },
        }}
      >
        {drawerContent}
      </Drawer>
    )
  }

  // Desktop: permanent drawer
  return (
    <Drawer
      variant="permanent"
      open
      sx={{
        width: DRAWER_WIDTH,
        flexShrink: 0,
        '& .MuiDrawer-paper': {
          width: DRAWER_WIDTH,
          boxSizing: 'border-box',
          borderRight: '1px solid',
          borderColor: 'divider',
        },
      }}
    >
      {drawerContent}
    </Drawer>
  )
}
