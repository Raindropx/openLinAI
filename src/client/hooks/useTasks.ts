import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import type { Task } from '../../server/common/task-manager'
import { mergeTaskCatalog, type TaskCatalog, type TaskCatalogDelta } from '../../shared/task-catalog'
import { createResourceCache, resourceData } from '../service/resources'
import { useGlobalStore } from '../store/global'

async function loadCatalog(previous: TaskCatalog): Promise<TaskCatalog> {
  const url = '/api/task/catalog'
  if (previous.revision) {
    const response = await resourceData<TaskCatalog | TaskCatalogDelta>(
      `${url}?since=${encodeURIComponent(previous.revision)}`, undefined, false,
    )
    if ('tasks' in response) return response
    const merged = mergeTaskCatalog(previous, response)
    if (merged) return merged
  }
  return resourceData<TaskCatalog>(url, undefined, false)
}

const catalog = createResourceCache<TaskCatalog>(
  'tasks', { tasks: [], folders: [], revision: '' }, loadCatalog, 60,
)

export function useTasks(enabled = true) {
  const state = catalog.useCache(enabled)
  const { tasks, folders, revision } = state.data
  useEffect(() => {
    if (!state.loaded) return
    const global = useGlobalStore.getState()
    if (global.taskFolderId && !folders.some((folder) => folder.id === global.taskFolderId)) global.setTaskFolderId('')
    if (global.generationFolderId && !folders.some((folder) => folder.id === global.generationFolderId)) global.setGenerationFolderId('')
  }, [folders, state.loaded])
  return { ...state, data: tasks, folders, revision }
}

// A delta retains object identity only for unchanged tasks, including hidden
// detail fields. Full reloads invalidate the old detail cache automatically.
let nextStamp = 0
const summaryStampCache = new WeakMap<Task, string>()
let cachedSummaryRevision = ''
let cachedSummaryById = new Map<string, Task>()

function getSummaryById(): Map<string, Task> {
  const { tasks, revision } = catalog.getState().data
  if (revision !== cachedSummaryRevision) {
    cachedSummaryRevision = revision
    cachedSummaryById = new Map(tasks.map((task) => [task.id, task]))
  }
  return cachedSummaryById
}

function getTaskStamp(summary: Task | undefined, fallbackRevision: string): string {
  if (!summary) return fallbackRevision
  const cached = summaryStampCache.get(summary)
  if (cached !== undefined) return cached
  const stamp = String(++nextStamp)
  summaryStampCache.set(summary, stamp)
  return stamp
}

type Detail = { task: Task & { outputUrls: string[] }; stamp: string }
const useDetails = create<{ entries: Map<string, Detail>; error: Error | null }>(() => ({ entries: new Map(), error: null }))
const pending = new Map<string, Promise<Task | undefined>>()
const MAX_DETAILS = 160
async function ensureDetails(ids: string[], revision: string) {
  const entries = useDetails.getState().entries
  const summaryById = getSummaryById()
  const uniqueIds = [...new Set(ids)]
  const missing = uniqueIds.filter((id) => {
    const stamp = getTaskStamp(summaryById.get(id), revision)
    return entries.get(id)?.stamp !== stamp && !pending.has(`${stamp}:${id}`)
  })
  for (let offset = 0; offset < missing.length; offset += 100) {
    const batch = missing.slice(offset, offset + 100)
    const request = resourceData<{ items: Task[]; revision: string }>('/api/task/page', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: batch, page: 0, pageSize: 100 }) })
      .then((result) => {
        if (result.revision !== revision && result.revision !== catalog.getState().data.revision) {
          catalog.refresh()
          return []
        }
        const latestSummaryById = getSummaryById()
        useDetails.setState((state) => {
          const next = new Map(state.entries)
          for (const task of result.items) {
            const summary = latestSummaryById.get(task.id)
            if (!summary || summary !== summaryById.get(task.id)) continue
            const stamp = getTaskStamp(summary, revision)
            next.delete(task.id)
            next.set(task.id, { task: { ...task, outputUrls: task.outputUrls ?? (task.outputUrl ? [task.outputUrl] : []) }, stamp })
          }
          while (next.size > MAX_DETAILS) next.delete(next.keys().next().value!)
          return { entries: next, error: null }
        })
        return result.items
      }).catch((error) => { useDetails.setState({ error }); throw error })
    for (const id of batch) {
      const stamp = getTaskStamp(summaryById.get(id), revision)
      const key = `${stamp}:${id}`
      pending.set(key, request.then((items) => items.find((task) => task.id === id)).finally(() => pending.delete(key)))
    }
  }
  await Promise.all(uniqueIds.map((id) => {
    const stamp = getTaskStamp(summaryById.get(id), revision)
    return pending.get(`${stamp}:${id}`)
  }))
}
export function useTaskDetails(ids: string[], revision: string) {
  const entries = useDetails((state) => state.entries)
  const error = useDetails((state) => state.error)
  const [attempt, setAttempt] = useState(0)
  const key = [...new Set(ids)].join(',')
  const uniqueIds = useMemo(() => (key ? key.split(',') : []), [key])
  useEffect(() => { if (uniqueIds.length && revision) void ensureDetails(uniqueIds, revision).catch(() => {}) }, [uniqueIds, revision, attempt])
  const data = useMemo(() => {
    const map = new Map<string, Task & { outputUrls: string[] }>()
    for (const id of uniqueIds) {
      const entry = entries.get(id)
      if (entry && entry.stamp === getTaskStamp(getSummaryById().get(id), revision))
        map.set(id, entry.task)
    }
    return map
  }, [entries, uniqueIds, revision])
  return { data, error, retry: () => setAttempt((value) => value + 1) }
}
export async function loadTask(id: string): Promise<Task> {
  await catalog.refreshAsync()
  const revision = catalog.getState().data.revision
  await ensureDetails([id], revision)
  const stamp = getTaskStamp(getSummaryById().get(id), revision)
  const entry = useDetails.getState().entries.get(id)
  if (!entry || entry.stamp !== stamp) throw new Error('任务不存在或已更新，请重试')
  return entry.task
}
