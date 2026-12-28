import { useCallback, useMemo } from 'react'
import { useGetPipelinesQuery } from '@/store/api/pipelineApi'

/** Deals store the id of their stage. This finds the name, and the place in the pipeline. */
export function useStageNames() {
  const { data: pipelines, isLoading } = useGetPipelinesQuery()

  const stages = useMemo(() => {
    const list = (pipelines ?? []).flatMap((pipeline) =>
      [...pipeline.stages]
        .sort((a, b) => a.order - b.order)
        .map((stage) => ({ id: stage.id, name: stage.name, pipelineName: pipeline.name }))
    )
    return new Map(list.map((stage, position) => [stage.id, { ...stage, position }]))
  }, [pipelines])

  /** Falls back to the stored value: some older deals hold a name instead of an id. */
  const stageName = useCallback(
    (stage: string) => stages.get(stage)?.name ?? (isLoading ? '' : stage),
    [stages, isLoading]
  )

  return { stages, stageName, isLoading, hasSeveralPipelines: (pipelines?.length ?? 0) > 1 }
}
