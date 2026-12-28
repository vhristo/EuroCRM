import { baseApi } from './baseApi'
import type { ICreatedInvitation, IInvitation, ITeamMember } from '@/types/team'
import type { InviteInput } from '@/lib/validators/teamSchema'
import type { Role } from '@/lib/permissions'

interface ListResponse<T> {
  items: T[]
  total: number
  page: number
  limit: number
}

export type OwnedRecords = 'contacts' | 'deals' | 'leads'

const RECORD_LISTS = (['Contact', 'Deal', 'Lead', 'Activity', 'Report'] as const).map((type) => ({ type }))

export const teamApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getMembers: builder.query<ListResponse<ITeamMember>, void>({
      query: () => '/settings/members?limit=100',
      providesTags: ['Member'],
    }),

    updateMemberRole: builder.mutation<{ success: true }, { userId: string; role: Role }>({
      query: ({ userId, role }) => ({
        url: `/settings/members/${userId}`,
        method: 'PUT',
        body: { role },
      }),
      invalidatesTags: ['Member'],
    }),

    removeMember: builder.mutation<{ success: true }, { userId: string; transferTo: string }>({
      query: ({ userId, transferTo }) => ({
        url: `/settings/members/${userId}?transferTo=${transferTo}`,
        method: 'DELETE',
      }),
      // Their records have a new owner, also in automations
      invalidatesTags: ['Member', 'Workflow', ...RECORD_LISTS],
    }),

    assignOwner: builder.mutation<
      { success: true },
      { records: OwnedRecords; id: string; ownerId: string }
    >({
      query: ({ records, id, ownerId }) => ({
        url: `/${records}/${id}/owner`,
        method: 'PUT',
        body: { ownerId },
      }),
      invalidatesTags: RECORD_LISTS,
    }),

    getInvitations: builder.query<ListResponse<IInvitation>, void>({
      query: () => '/settings/invitations',
      providesTags: ['Invitation'],
    }),

    invite: builder.mutation<ICreatedInvitation, InviteInput>({
      query: (body) => ({ url: '/settings/invitations', method: 'POST', body }),
      invalidatesTags: ['Invitation'],
    }),

    withdrawInvitation: builder.mutation<{ success: true }, string>({
      query: (id) => ({ url: `/settings/invitations/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Invitation'],
    }),
  }),
  overrideExisting: false,
})

export const {
  useGetMembersQuery,
  useUpdateMemberRoleMutation,
  useRemoveMemberMutation,
  useAssignOwnerMutation,
  useGetInvitationsQuery,
  useInviteMutation,
  useWithdrawInvitationMutation,
} = teamApi
