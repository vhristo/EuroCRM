export interface ICampaignRecipientFilter {
  tags?: string[]
  ownerId?: string
  country?: string
}

export interface ICampaignStats {
  totalRecipients: number
  sent: number
  opened: number
  clicked: number
  failed: number
  /** Missing on campaigns sent before unsubscribe links existed. */
  unsubscribed?: number
}

export interface ICampaign {
  id: string
  organizationId: string
  name: string
  subject: string
  htmlBody: string
  textBody?: string
  recipientFilter: ICampaignRecipientFilter
  status: 'draft' | 'scheduled' | 'sending' | 'sent' | 'paused'
  scheduledAt?: string
  stats: ICampaignStats
  /** Why sending paused or is being retried. */
  lastError?: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface ICampaignRecipient {
  id: string
  campaignId: string
  organizationId: string
  contactId: string
  email: string
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'opened' | 'clicked'
  sentAt?: string
  openedAt?: string
  clickedAt?: string
  unsubscribedAt?: string
  errorMessage?: string
}
