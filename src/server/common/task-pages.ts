import type { TaskCatalogDelta } from '../../shared/task-catalog'
import { randomUUID } from 'crypto'
import fs from 'fs-extra'
import path from 'path'
import { getDataDir } from './data-dir'
import type { Task } from './task-manager'
import { taskManager } from './task-manager'
import { resourceRevision } from './resource-events'
import { taskListActions } from '../../shared/task-list'

const epoch = randomUUID()
// Entware Node builds may omit Intl; keep the previous localeCompare fallback.
const titleCollator = typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
  ? new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
  : {
      compare: (a: string, b: string) =>
        a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' }),
    }
const summaryCache = new WeakMap<Task, Task>()
// Only retain changed IDs, never prior snapshots or their image payloads.
const changes = new Map<string, string[]>()
const MAX_REVISIONS = 32
const MAX_CHANGED_IDS = 256

interface TaskSnapshot {
  revision: string
  etag: string
  catalogJson: string
  tasks: Task[]
  summaries: Task[]
  byId: Map<string, Task>
  folders: Awaited<ReturnType<typeof taskManager.getFolders>>
  folderIdSet: Set<string>
  folderNameById: Map<string, string>
}

let cached: TaskSnapshot | undefined
let reading: Promise<TaskSnapshot> | undefined

function recordChanges(previous: TaskSnapshot, next: TaskSnapshot) {
  const ids: string[] = []
  if (previous.byId.size !== previous.tasks.length || next.byId.size !== next.tasks.length) {
    changes.clear()
    return
  }
  // Copy-on-write preserves identity for all unchanged tasks.
  for (const task of next.tasks) {
    if (previous.byId.get(task.id) !== task) ids.push(task.id)
    if (ids.length > MAX_CHANGED_IDS) break
  }
  for (const id of previous.byId.keys()) {
    if (ids.length > MAX_CHANGED_IDS) break
    if (!next.byId.has(id)) ids.push(id)
  }
  if (ids.length > MAX_CHANGED_IDS) {
    changes.clear()
    return
  }
  changes.set(previous.revision, ids)
  if (changes.size > MAX_REVISIONS) changes.delete(changes.keys().next().value!)
}

/** Use final server positions so browser locale differences cannot reorder ties. */
export function catalogDelta(snapshot: TaskSnapshot, since: string): TaskCatalogDelta | undefined {
  if (snapshot !== cached) return
  const changed = new Set<string>()
  if (since !== snapshot.revision) {
    if (!changes.has(since)) return
    let include = false
    for (const [revision, ids] of changes) {
      if (revision === since) include = true
      if (include) for (const id of ids) changed.add(id)
      if (changed.size > MAX_CHANGED_IDS) return
    }
  }
  const upserts: [number, Task][] = []
  if (changed.size) {
    snapshot.summaries.forEach((task, index) => {
      if (changed.delete(task.id)) upserts.push([index, task])
    })
  }
  return {
    since, revision: snapshot.revision, folders: snapshot.folders,
    upserts, removed: [...changed], total: snapshot.tasks.length,
  }
}

export async function taskSnapshot(): Promise<TaskSnapshot> {
  const stamps = await Promise.all(['tasks.json', 'task-folders.json'].map(async (name) => {
    try { const stat = await fs.stat(path.join(getDataDir(), name)); return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}` }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'; throw error }
  }))
  const eventRevision = resourceRevision('tasks')
  const revision = `${epoch}:${eventRevision}:${stamps.join(':')}`
  if (cached?.revision === revision) return cached
  if (reading) { await reading; return taskSnapshot() }
  const promise = (async () => {
    const [records, folders] = await Promise.all([taskManager.getTasks(true), taskManager.getFolders(true)])
    const tasks = [...records].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
    const summaries = tasks.map(summarizeTask)
    const folderIdSet = new Set(folders.map((folder) => folder.id))
    const folderNameById = new Map(folders.map((folder) => [folder.id, folder.name]))
    const etag = `W/"${revision}"`
    let catalogJson: string | undefined
    const snapshot = {
      revision,
      etag,
      get catalogJson() {
        return catalogJson ??= JSON.stringify({
          success: true, data: { tasks: summaries, folders, revision },
        })
      },
      tasks,
      summaries,
      folders,
      folderIdSet,
      folderNameById,
      byId: new Map(tasks.map((task) => [task.id, task])),
    }
    if (resourceRevision('tasks') === eventRevision) {
      if (cached) recordChanges(cached, snapshot)
      cached = snapshot
    }
    return snapshot
  })()
  reading = promise
  try { await promise } finally { if (reading === promise) reading = undefined }
  return taskSnapshot()
}

/** The catalog drives global selection/download/review without sending historical image snapshots. */
export function summarizeTask(task: Task): Task {
  const existing = summaryCache.get(task)
  if (existing) return existing
  const summary: Task = {
    id: task.id, folderId: task.folderId, source: task.source,
    mediaType: task.mediaType, video: task.video,
    status: task.status, createdAt: task.createdAt,
    outputUrl: task.outputUrl, outputUrls: task.outputUrls,
    size: task.size, providerSize: task.providerSize, quality: task.quality, endpointName: task.endpointName,
    error: task.error, duration: task.duration, providerQuality: task.providerQuality,
    imageBilling: task.imageBilling, gptTokenUsage: task.gptTokenUsage, usage: task.usage,
    studioProvenance: task.studioProvenance ? {
      origin: task.studioProvenance.origin, photopea: task.studioProvenance.photopea,
      inpaintRaw: task.studioProvenance.inpaintRaw,
    } : undefined,
    listActions: taskListActions(task),
    originalPrompt: task.originalPrompt,
    rawTemplate: {
      id: task.rawTemplate?.id ?? '', title: task.rawTemplate?.title,
      prompt: task.rawTemplate?.prompt ?? '', images: [],
      folder: task.rawTemplate?.folder, usageType: task.rawTemplate?.usageType ?? 'image',
      aspectRatio: task.rawTemplate?.aspectRatio,
      createdAt: task.rawTemplate?.createdAt ?? task.createdAt,
    },
    summaryOnly: true,
  }
  summaryCache.set(task, summary)
  return summary
}

export async function getTaskPage(options: { page: number; pageSize: number; ids?: string[]; folderId?: string; search?: string; sort?: string }) {
  const snapshot = await taskSnapshot()
  let tasks = options.ids
    ? options.ids.flatMap((id) => { const task = snapshot.byId.get(id); return task ? [task] : [] })
    : snapshot.tasks.filter((task) => options.folderId === undefined || (options.folderId ? task.folderId === options.folderId : !task.folderId || !snapshot.folderIdSet.has(task.folderId)))
  const keyword = options.search?.trim().toLocaleLowerCase('zh-CN')
  if (keyword) tasks = tasks.filter((task) => [task.rawTemplate?.title, task.rawTemplate?.prompt, task.originalPrompt, task.rawTemplate?.folder, task.endpointName, task.status, task.folderId ? snapshot.folderNameById.get(task.folderId) : undefined].some((value) => String(value ?? '').toLocaleLowerCase('zh-CN').includes(keyword)))
  if (options.sort && options.sort !== 'default') {
    tasks = [...tasks].sort((a, b) => {
      const title = () => titleCollator.compare(a.rawTemplate?.title || a.rawTemplate?.prompt || '', b.rawTemplate?.title || b.rawTemplate?.prompt || '')
      return options.sort === 'time-asc' ? a.createdAt - b.createdAt : options.sort === 'title-asc' ? title() : options.sort === 'title-desc' ? -title() : b.createdAt - a.createdAt
    })
  }
  const page = Math.min(options.page, Math.max(0, Math.ceil(tasks.length / options.pageSize) - 1))
  return { items: tasks.slice(page * options.pageSize, (page + 1) * options.pageSize), total: tasks.length, page, pageSize: options.pageSize, revision: snapshot.revision }
}
