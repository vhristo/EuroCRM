import { connectDB } from '@/lib/db'
import { claimDueDelivery, retryDelivery } from '@/lib/webhooks'

/** Webhooks served at the same time, each with one event at a time. */
const CONCURRENCY = 5
const POLL_MS = 5_000

declare global {
  var isWebhookWorkerRunning: boolean | undefined
}

/**
 * Starts the background worker that repeats failed webhook deliveries. Called
 * once per server process from `instrumentation.ts`. Several processes can
 * share the work, because claiming a delivery is atomic.
 */
export function startWebhookWorker(): void {
  if (global.isWebhookWorkerRunning) return
  global.isWebhookWorkerRunning = true
  void run()
}

async function run(): Promise<never> {
  /** One entry per webhook, so a slow receiver delays only its own events. */
  const active = new Map<string, Promise<void>>()

  for (;;) {
    try {
      await connectDB()
      while (active.size < CONCURRENCY) {
        const delivery = await claimDueDelivery([...active.keys()])
        if (!delivery) break
        const webhookId = String(delivery.webhookId)
        active.set(
          webhookId,
          retryDelivery(delivery)
            .catch((error: unknown) => console.error('[webhooks] retry failed', error))
            .finally(() => active.delete(webhookId))
        )
      }
    } catch (error: unknown) {
      console.error('[webhooks] worker error', error)
    }
    await firstOf([...active.values()], POLL_MS)
  }
}

/** Resolves when one of the promises does, or after the given time. */
async function firstOf(promises: Promise<void>[], ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  await Promise.race([...promises, timeout])
  clearTimeout(timer)
}
