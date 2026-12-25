/** Runs once when a server process starts (not during `next build`). */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startCampaignWorker } = await import('@/lib/campaigns/worker')
    startCampaignWorker()
    const { startWebhookWorker } = await import('@/lib/webhookWorker')
    startWebhookWorker()
    const { repairOldData } = await import('@/lib/repairs')
    void repairOldData()
  }
}
