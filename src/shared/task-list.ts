import type { Task } from '../server/common/task-manager'
import { TRIAL_TEMPLATE_TITLE } from '../server/common/template-manager/enum'

export interface TaskListActions {
  addToTemplate: boolean
  refill: boolean
  retry: boolean
  retryInPlace?: 'image' | 'novelai'
}

/** Determine available actions from the full record before removing snapshots. */
export function taskListActions(task: Task): TaskListActions {
  if (task.video) return { addToTemplate: false, refill: true, retry: false }
  if (task.summaryOnly && task.listActions) return task.listActions
  const provenance = task.studioProvenance
  const retryInPlace = task.status === 'failed' && !task.outputUrls?.length && !task.outputUrl
    ? task.novelaiRequest
      ? 'novelai'
      : !provenance && task.endpointName !== 'NovelAI Studio' && task.rawTemplate?.prompt
        ? 'image'
        : undefined
    : undefined
  return {
    addToTemplate: Boolean(task.rawTemplate && (!provenance || provenance.template)),
    refill: Boolean(task.rawTemplate && (!provenance || provenance.template || provenance.novelai)),
    retry: Boolean(
      task.status === 'completed' && (!provenance || provenance.novelai) &&
      (task.endpointName !== 'NovelAI Studio' || task.novelaiSnapshots?.length || provenance?.novelai) &&
      task.rawTemplate?.title !== TRIAL_TEMPLATE_TITLE,
    ),
    ...(retryInPlace ? { retryInPlace } : {}),
  }
}
