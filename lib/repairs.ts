import { connectDB } from '@/lib/db'
import Deal from '@/models/Deal'
import Pipeline, { type IPipelineDocument } from '@/models/Pipeline'

const RETRY_MS = 15_000

/**
 * Corrects data written by older versions. Called once per server process from
 * `instrumentation.ts`; it changes nothing when there is nothing to correct.
 */
export async function repairOldData(): Promise<void> {
  for (;;) {
    try {
      await connectDB()
      const count = await repairDealStages()
      if (count > 0) console.log(`[repairs] put ${count} deals back into their pipeline stage`)
      return
    } catch (error: unknown) {
      console.error('[repairs] failed, trying again', error)
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }
}

/**
 * Converting a lead in the app used to store the name of the stage instead of
 * its id, which kept the deal off the pipeline board.
 *
 * Goes through the pipelines of all organizations, on purpose. The deals are
 * matched by the organization of their pipeline.
 */
async function repairDealStages(): Promise<number> {
  let count = 0
  for await (const pipeline of Pipeline.find().lean<IPipelineDocument[]>().cursor()) {
    const { _id: pipelineId, organizationId, stages } = pipeline as IPipelineDocument
    const ids = new Set(stages.map(({ id }) => id))
    for (const { id, name } of stages) {
      if (ids.has(name)) continue
      const { modifiedCount } = await Deal.updateMany(
        { organizationId, pipelineId, stage: name },
        { $set: { stage: id } },
        { timestamps: false }
      )
      count += modifiedCount
    }
  }
  return count
}
