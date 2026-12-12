import type { Task } from '../server/common/task-manager'
import type { TaskFolder } from './task-folders'

export interface TaskCatalog {
  tasks: Task[]
  folders: TaskFolder[]
  revision: string
}

export interface TaskCatalogDelta {
  since: string
  revision: string
  folders: TaskFolder[]
  upserts: [number, Task][]
  removed: string[]
  total: number
}

/** Retain unchanged summaries and splice in changed records at server positions. */
export function mergeTaskCatalog(previous: TaskCatalog, delta: TaskCatalogDelta): TaskCatalog | undefined {
  if (delta.since !== previous.revision) return
  if (delta.revision === previous.revision) return previous
  const { upserts, removed, revision, folders, total } = delta
  if (!upserts.length && !removed.length && previous.tasks.length === total)
    return { tasks: previous.tasks, folders, revision }

  const replaced = new Set(removed)
  for (const [, task] of upserts) replaced.add(task.id)
  const tasks: Task[] = []
  let index = 0
  const insert = () => {
    while (upserts[index]?.[0] === tasks.length) tasks.push(upserts[index++][1])
  }
  for (const task of previous.tasks) {
    if (replaced.has(task.id)) continue
    insert()
    tasks.push(task)
  }
  insert()
  if (tasks.length !== total || index !== upserts.length) return
  return { tasks, folders, revision }
}
