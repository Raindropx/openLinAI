import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import type { Task } from '../../server/common/task-manager'
import type { TaskFolder } from '../../shared/task-folders'
import { createResourceCache, resourceData } from '../service/resources'
import { useGlobalStore } from '../store/global'

type Catalog = { tasks: Task[]; folders: TaskFolder[]; revision: string }
const catalog = createResourceCache('tasks', { tasks: [], folders: [], revision: '' } as Catalog, () => resourceData<Catalog>('/api/task/catalog'))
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
  const stamp = JSON.stringify([
    summary.status,
    summary.folderId ?? '',
    summary.error ?? '',
    summary.duration ?? 0,
    summary.outputUrl ?? '',
    summary.outputUrls ?? null,
    summary.imageBilling ?? null,
    summary.video ?? null,
    summary.listActions ?? null,
  ])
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
        if (catalog.getState().data.revision !== revision || result.revision !== revision) { catalog.refresh(); return [] }
        const latestSummaryById = getSummaryById()
        useDetails.setState((state) => {
          const next = new Map(state.entries)
          for (const task of result.items) {
            const stamp = getTaskStamp(latestSummaryById.get(task.id) ?? task, revision)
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
      if (entry) map.set(id, entry.task)
    }
    return map
  }, [entries, uniqueIds])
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
