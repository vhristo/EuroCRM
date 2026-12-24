import { randomUUID } from 'crypto'
import { connectDB } from '@/lib/db'
import Campaign, { type ICampaignDocument } from '@/models/Campaign'
import { deliverBatch, LEASE_MS } from './delivery'
import { startDueCampaign } from './start'

/** Campaigns sent at the same time, so a slow mail server delays only its owner. */
const CONCURRENCY = 3
const POLL_MS = 5_000
const ERROR_BACKOFF_MS = 15_000

interface CampaignWorker {
  waiting: Set<() => void>
}

declare global {
  var campaignWorker: CampaignWorker | undefined
}

/**
 * Starts the background sender. Called once per server process from
 * `instrumentation.ts`.
 *
 * The queue is the database: a restarted process continues where the last one
 * stopped, and several processes can share the work, because a campaign is only
 * ever sent by the one holding its lease.
 */
export function startCampaignWorker(): void {
  if (global.campaignWorker) return
  global.campaignWorker = { waiting: new Set() }

  for (let i = 0; i < CONCURRENCY; i++) void runLoop(global.campaignWorker)
}

/** Skips the poll delay. Harmless if the worker runs in another process. */
export function wakeCampaignWorker(): void {
  global.campaignWorker?.waiting.forEach((wake) => wake())
}

async function runLoop(worker: CampaignWorker): Promise<never> {
  const owner = randomUUID()

  for (;;) {
    try {
      await connectDB()
      if (await startDueCampaign()) continue

      const campaign = await claimCampaign(owner)
      if (campaign) {
        await deliverBatch(campaign, owner)
      } else {
        await pause(worker, POLL_MS)
      }
    } catch (error: unknown) {
      console.error('[campaigns] worker error', error)
      await pause(worker, ERROR_BACKOFF_MS)
    }
  }
}

function pause(worker: CampaignWorker, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer)
      worker.waiting.delete(wake)
      resolve()
    }
    const timer = setTimeout(wake, ms)
    worker.waiting.add(wake)
  })
}

/**
 * Takes the lease on the campaign that has waited longest.
 *
 * Not scoped to an organization, on purpose: the worker serves all of them, and
 * everything done with the campaign afterwards is scoped to its organization.
 *
 * `delivery.startedAt` is required because older versions could leave campaigns
 * in `sending` forever. Those must not start mailing people again on their own
 * after an upgrade; pausing and resuming one puts it in the queue.
 */
function claimCampaign(owner: string): Promise<ICampaignDocument | null> {
  const now = new Date()
  return Campaign.findOneAndUpdate(
    {
      status: 'sending',
      'delivery.startedAt': { $exists: true },
      $and: [
        { $or: [{ 'delivery.leaseUntil': null }, { 'delivery.leaseUntil': { $lt: now } }] },
        { $or: [{ 'delivery.nextRunAt': null }, { 'delivery.nextRunAt': { $lte: now } }] },
      ],
    },
    {
      $set: {
        'delivery.leaseOwner': owner,
        'delivery.leaseUntil': new Date(now.getTime() + LEASE_MS),
      },
    },
    { sort: { 'delivery.lastBatchAt': 1 }, returnDocument: 'after', timestamps: false }
  )
    .select('+delivery')
    .exec()
}
