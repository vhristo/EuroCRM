'use client'

import { useState } from 'react'
import {
  Alert,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  IconButton,
  List,
  ListItem,
  ListItemText,
  MenuItem,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import DeleteIcon from '@mui/icons-material/Delete'
import PersonAddIcon from '@mui/icons-material/PersonAdd'
import { useAuth } from '@/hooks/useAuth'
import { usePermission } from '@/hooks/usePermission'
import { ROLE_LABELS, ROLES, type Role } from '@/lib/permissions'
import {
  useGetInvitationsQuery,
  useGetMembersQuery,
  useUpdateMemberRoleMutation,
  useWithdrawInvitationMutation,
} from '@/store/api/teamApi'
import { useAppDispatch } from '@/store/hooks'
import { addNotification } from '@/store/slices/uiSlice'
import type { ITeamMember } from '@/types/team'
import { getApiErrorMessage } from '@/utils/apiError'
import { formatDate } from '@/utils/formatters'
import InviteDialog from './InviteDialog'
import RemoveMemberDialog from './RemoveMemberDialog'

export default function TeamManager() {
  const dispatch = useAppDispatch()
  const { user } = useAuth()
  const canWrite = usePermission('users:write')
  const { data: members, isLoading, isError } = useGetMembersQuery()
  const { data: invitations } = useGetInvitationsQuery()
  const [updateRole, { isLoading: isUpdating }] = useUpdateMemberRoleMutation()
  const [withdraw] = useWithdrawInvitationMutation()
  const [inviteOpen, setInviteOpen] = useState(false)
  const [removed, setRemoved] = useState<ITeamMember | null>(null)

  const run = async (action: Promise<unknown>, success: string, failure: string) => {
    try {
      await action
      dispatch(addNotification({ type: 'success', message: success }))
    } catch (error: unknown) {
      dispatch(addNotification({ type: 'error', message: getApiErrorMessage(error, failure) }))
    }
  }

  if (isLoading) return <CircularProgress size={24} />
  if (isError || !members) return <Alert severity="error">Could not load the team.</Alert>

  return (
    <Card>
      <CardContent>
        <div className="flex items-start justify-between gap-4">
          <div>
            <Typography variant="h6">Team</Typography>
            <Typography variant="body2" color="text.secondary">
              Everyone with access to this company. A changed role applies within 15 minutes.
            </Typography>
          </div>
          {canWrite && (
            <Button
              variant="contained"
              size="small"
              startIcon={<PersonAddIcon />}
              onClick={() => setInviteOpen(true)}
              sx={{ flexShrink: 0 }}
            >
              Invite
            </Button>
          )}
        </div>

        <Divider sx={{ my: 2 }} />

        <List disablePadding>
          {members.items.map((member) => {
            const isSelf = member.userId === user?.id
            const name = `${member.firstName} ${member.lastName}`
            return (
              <ListItem key={member.userId} divider className="flex gap-2">
                <ListItemText primary={isSelf ? `${name} (you)` : name} secondary={member.email} />
                {canWrite && !isSelf ? (
                  <>
                    <TextField
                      select
                      size="small"
                      value={member.role}
                      disabled={isUpdating}
                      inputProps={{ 'aria-label': `Role of ${name}` }}
                      onChange={(e) =>
                        run(
                          updateRole({ userId: member.userId, role: e.target.value as Role }).unwrap(),
                          `${name} has a new role.`,
                          'Could not change the role.'
                        )
                      }
                    >
                      {ROLES.map((role) => (
                        <MenuItem key={role} value={role}>{ROLE_LABELS[role]}</MenuItem>
                      ))}
                    </TextField>
                    <Tooltip title={`Remove ${name}`}>
                      <IconButton size="small" color="error" onClick={() => setRemoved(member)}>
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </>
                ) : (
                  <Chip label={ROLE_LABELS[member.role]} size="small" />
                )}
              </ListItem>
            )
          })}
        </List>

        {invitations && invitations.items.length > 0 && (
          <>
            <Typography variant="subtitle2" sx={{ mt: 4, mb: 1 }}>Open invitations</Typography>
            <List disablePadding>
              {invitations.items.map((invitation) => (
                <ListItem key={invitation.id} divider className="flex gap-2">
                  <ListItemText
                    primary={invitation.email}
                    secondary={`${ROLE_LABELS[invitation.role]}, valid until ${formatDate(invitation.expiresAt)}`}
                  />
                  {canWrite && (
                    <Button
                      size="small"
                      color="error"
                      onClick={() =>
                        run(
                          withdraw(invitation.id).unwrap(),
                          'The invitation was withdrawn.',
                          'Could not withdraw the invitation.'
                        )
                      }
                    >
                      Withdraw
                    </Button>
                  )}
                </ListItem>
              ))}
            </List>
            {canWrite && (
              <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
                Link lost? Invite the same address again. The old link then stops working.
              </Typography>
            )}
          </>
        )}
      </CardContent>

      {inviteOpen && <InviteDialog onClose={() => setInviteOpen(false)} />}
      {removed && user && (
        <RemoveMemberDialog
          member={removed}
          others={members.items.filter((member) => member.userId !== removed.userId)}
          defaultOwnerId={user.id}
          onClose={() => setRemoved(null)}
        />
      )}
    </Card>
  )
}
