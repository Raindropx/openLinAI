import { assertInputImagesExist, generationSignal, cancelGenerationTask, registerGenerationTask, withImageLifecycle, checkGenerationCancelled, isGenerationTaskActive, withImageGeneration } from '../image-lifecycle'
import { isDeepStrictEqual } from 'node:util'
import { EventEmitter } from 'events'
import fs from 'fs-extra'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'
import type { StudioProvenance } from '../../../shared/studio'
import type { NovelAIGenerationSnapshot, NovelAIStudioGenerateRequest } from '../../../shared/studio-generation'
import { taskListActions, type TaskListActions } from '../../../shared/task-list'
import type { VideoTask } from '../../../shared/video'
import {
  taskFolderNameSchema,
  type TaskFolder,
} from '../../../shared/task-folders'
import type { ImageBilling } from '../../module/gpt-image/billing'
import { GptImageQuality, GptImageSize } from '../../module/gpt-image/enum'
import { Logger } from '../../module/utils/logger'
import { getDataDir } from '../data-dir'
import { SafeJsonStore } from '../safe-json-store'
import { deleteUnreferencedImagesUnlocked } from '../static'
import { GENERATED_IMAGES_API_PATH } from '../static/enum'
import { TaskTemplate } from '../template-manager'

export interface Task {
  id: string
  mediaType?: 'image' | 'video'
  video?: VideoTask
  folderId?: string
  rawTemplate: TaskTemplate
  source: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  error?: string
  duration?: number
  outputUrl?: string
  outputUrls?: string[]
  createdAt: number
  size?: GptImageSize
  /** Provider-specific effective size, when 4K falls back to a lower supported tier (e.g. '3k'). */
  providerSize?: string
  quality?: GptImageQuality
  /** Provider-specific effective quality, when it differs from the task setting. */
  providerQuality?: string
  /** 生成时使用的端点名快照（任务列表展示用） */
  endpointName?: string
  /** 采纳提示词优化结果前的本地文本，不参与生图请求 */
  originalPrompt?: string
  imageBilling?: ImageBilling
  studioItemId?: string
  studioProvenance?: StudioProvenance
  novelaiSnapshots?: NovelAIGenerationSnapshot[]
  novelaiRequest?: NovelAIStudioGenerateRequest
  writeMetadata?: boolean
  /** Lightweight catalog records carry action availability without snapshots. */
  listActions?: TaskListActions
  [key: string]: any
}

function cleanClone<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) =>
      item === undefined ? null : cleanClone(item),
    ) as unknown as T
  }
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) {
      out[key] = cleanClone(item)
    }
  }
  return out as T
}

export class TaskManager extends EventEmitter {
  private dataDir: string
  private logger: Logger
  private store: SafeJsonStore<Task[]>
  private folderStore: SafeJsonStore<TaskFolder[]>
  private folderQueue: Promise<unknown> = Promise.resolve()

  constructor() {
    super()
    this.dataDir = getDataDir()
    this.logger = new Logger('task-manager')
    this.store = new SafeJsonStore<Task[]>(path.join(this.dataDir, 'tasks.json'))
    this.folderStore = new SafeJsonStore<TaskFolder[]>(
      path.join(this.dataDir, 'task-folders.json'),
    )
    this.store.initializeRecordsSync(() => [], (tasks) => {
      let changed = false
      for (const task of tasks) {
        if (task.imageBilling?.status === 'pending') {
          task.imageBilling.status = 'unavailable'
          changed = true
        }
        if (!task.video && (task.status === 'pending' || task.status === 'running')) {
          task.status = 'failed'
          task.error = '[服务] 连接已丢失'
          changed = true
        }
      }
      return changed
    })
  }

  private async notifyTasksUpdate(tasks?: Task[]) {
    try {
      if (!this.listenerCount('tasks-updated')) return
      const list = tasks ?? (await this.getTasks())
      this.emit('tasks-updated', list)
    } catch (error) {
      this.logger.error('Failed to notify tasks update:', error)
    }
  }

  public async getTasks(shared = false): Promise<Task[]> {
    const tasks = await this.store.read(shared)
    return tasks ?? []
  }

  public async getFolders(shared = false): Promise<TaskFolder[]> {
    return (await this.folderStore.read(shared)) ?? []
  }

  // Serialize folder membership changes with creation/removal of folders.
  private withFolders<T>(action: () => Promise<T>): Promise<T> {
    const result = this.folderQueue.then(action)
    this.folderQueue = result.catch(() => {})
    return result
  }

  public async saveFolder(name: string, id?: string): Promise<TaskFolder> {
    return this.withFolders(async () => {
      const normalizedName = taskFolderNameSchema.parse(name)
      let folder!: TaskFolder
      let changed = true
      await this.folderStore.mutate(
        (list) => {
          if (
            list.some(
              (item) =>
                item.id !== id &&
                item.name.toLocaleLowerCase() ===
                  normalizedName.toLocaleLowerCase(),
            )
          ) {
            throw new Error('文件夹已存在')
          }
          if (id) {
            const index = list.findIndex((item) => item.id === id)
            if (index < 0) throw new Error('文件夹不存在')
            if (list[index].name === normalizedName) {
              folder = { ...list[index] }
              changed = false
              return list
            }
            folder = { id, name: normalizedName }
            const next = [...list]
            next[index] = folder
            return next
          }
          folder = { id: uuidv4(), name: normalizedName }
          return [...list, folder]
        },
        { copyOnWrite: true },
      )
      if (changed) await this.notifyTasksUpdate()
      return folder
    })
  }

  public async deleteFolder(id: string): Promise<void> {
    return this.withFolders(async () => {
      if (!(await this.getFolders(true)).some((folder) => folder.id === id))
        throw new Error('文件夹不存在')
      // Preserve tasks and images; if catalog writing fails, an empty folder remains.
      await this.mutateTasks(
        (list) => {
          if (!list.some((task) => task.folderId === id)) return list
          return list.map((task) => {
            if (task.folderId !== id) return task
            const { folderId, ...rest } = task
            return rest
          })
        },
        { copyOnWrite: true },
      )
      await this.folderStore.mutate(
        (list) => list.filter((folder) => folder.id !== id),
        { copyOnWrite: true },
      )
      await this.notifyTasksUpdate()
    })
  }

  public async moveTasks(ids: string[], folderId?: string): Promise<number> {
    return this.withFolders(async () => {
      if (
        folderId &&
        !(await this.getFolders(true)).some((folder) => folder.id === folderId)
      )
        throw new Error('文件夹不存在')
      const selected = new Set(ids)
      let changed = false
      const tasks = await this.mutateTasks(
        (list) => {
          // Validate the entire batch before writing so a stale selection cannot partially move.
          let found = 0
          let next = list
          for (let i = 0; i < list.length; i++) {
            const task = list[i]
            if (!selected.has(task.id)) continue
            found++
            if ((task.folderId ?? '') === (folderId ?? '')) continue
            if (next === list) next = [...list]
            next[i] = { ...task }
            if (folderId) next[i].folderId = folderId
            else delete next[i].folderId
          }
          if (found !== selected.size) throw new Error('任务不存在')
          changed = next !== list
          return next
        },
        { copyOnWrite: true },
      )
      if (changed) await this.notifyTasksUpdate(tasks)
      return selected.size
    })
  }

  public async addCompletedTask(task: Task): Promise<void> {
    if (task.status !== 'completed') throw new Error('只能归档已完成的作品')
    const tasks = await withImageLifecycle(() =>
      this.mutateTasks((list) => [...list, cleanClone(task)], {
        copyOnWrite: true,
      }),
    )
    this.notifyTasksUpdate(tasks)
  }

  public async addVideoTask(task: Task): Promise<void> {
    if (!task.video || task.mediaType !== 'video') throw new Error('无效的视频任务')
    await withImageLifecycle(async () => {
      await assertInputImagesExist(task.rawTemplate.images)
      const root = task.rawTemplate.images.length
        ? await fs.realpath(path.join(this.dataDir, 'images', 'input'))
        : ''
      for (const url of task.rawTemplate.images) {
        const file = path.join(root, url.split('/').pop()!)
        const resolved = await fs.realpath(file)
        if (path.dirname(resolved) !== root || (await fs.lstat(file)).isSymbolicLink()) throw new Error('参考图路径无效')
        const info = await fs.stat(file)
        if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('参考图不能超过 16 MiB')
        const handle = await fs.promises.open(file, 'r')
        const bytes = Buffer.alloc(12)
        let bytesRead = 0
        try {
          const readResult = await handle.read(bytes, 0, 12, 0)
          bytesRead = readResult.bytesRead
        } finally {
          await handle.close()
        }
        const header = bytes.subarray(0, bytesRead)
        const png = header.length >= 8 && header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        const jpeg = header.length >= 3 && header[0] === 255 && header[1] === 216 && header[2] === 255
        const webp = header.length >= 12 && header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP'
        if (!png && !jpeg && !webp) throw new Error('视频参考图必须是 PNG、JPEG 或 WebP')
      }
      const tasks = await this.mutateTasks(
        (list) => {
          if (list.some((item) => item.id === task.id)) throw new Error('任务编号已存在')
          return [...list, cleanClone(task)]
        },
        { copyOnWrite: true },
      )
      await this.notifyTasksUpdate(tasks)
    })
  }

  /** Atomic video updates prevent retrieval progress from overwriting generation state. */
  public async mutateVideoTask(id: string, mutate: (video: VideoTask) => void): Promise<void> {
    let changed = false
    const tasks = await this.mutateTasks(
      (list) => {
        const index = list.findIndex((task) => task.id === id && task.video)
        if (index === -1) return list
        const task = list[index]
        const video = cleanClone(task.video!)
        mutate(video)
        const state = video.generationStatus
        const next = [...list]
        next[index] = cleanClone({
          ...task,
          video,
          status:
            state === 'succeeded'
              ? ('completed' as const)
              : state === 'failed' || state === 'cancelled'
                ? ('failed' as const)
                : state === 'queued'
                  ? ('pending' as const)
                  : ('running' as const),
          error: video.error,
        })
        if (isDeepStrictEqual(task, next[index])) return list
        changed = true
        return next
      },
      { copyOnWrite: true },
    )
    if (changed) await this.notifyTasksUpdate(tasks)
  }

  /** Append a validated backup without replacing existing tasks or folders. */
  public async restoreTasks(
    tasks: Task[],
    folders: TaskFolder[],
  ): Promise<void> {
    return withImageLifecycle(() => this.withFolders(async () => {
      const addedFolderIds = new Set(folders.map((folder) => folder.id))
      await this.folderStore.mutate(
        (list) => {
          if (
            folders.some((folder) =>
              list.some(
                (item) =>
                  item.id === folder.id ||
                  item.name.toLocaleLowerCase() ===
                    folder.name.toLocaleLowerCase(),
              ),
            )
          )
            throw new Error('恢复文件夹编号冲突，请重试')
          const availableIds = new Set(
            [...list, ...folders].map((folder) => folder.id),
          )
          if (
            tasks.some(
              (task) => task.folderId && !availableIds.has(task.folderId),
            )
          )
            throw new Error('文件夹不存在')
          return [...list, ...cleanClone(folders)]
        },
        { copyOnWrite: true },
      )
      try {
        const restored = await this.mutateTasks(
          (list) => {
            const ids = new Set(list.map((task) => task.id))
            if (tasks.some((task) => ids.has(task.id)))
              throw new Error('恢复任务编号冲突，请重试')
            return [...list, ...cleanClone(tasks)]
          },
          { copyOnWrite: true },
        )
        await this.notifyTasksUpdate(restored)
      } catch (error) {
        await this.folderStore.mutate(
          (list) => list.filter((folder) => !addedFolderIds.has(folder.id)),
          { copyOnWrite: true },
        )
        throw error
      }
    }))
  }

  public getBackupSnapshot(shared = false): Promise<{
    tasks: Task[]
    folders: TaskFolder[]
  }> {
    return this.withFolders(async () => ({
      tasks: await this.getTasks(shared),
      folders: await this.getFolders(shared),
    }))
  }

  public async createTaskFromTemplate(options: {
    template: TaskTemplate
    source: string
    size?: GptImageSize
    quality?: GptImageQuality
    endpointName?: string
    originalPrompt?: string
    folderId?: string
    writeMetadata?: boolean
    novelaiRequest?: NovelAIStudioGenerateRequest
  }): Promise<Task> {
    return withImageLifecycle(() => this.withFolders(async () => {
      if (generationSignal()) await assertInputImagesExist(options.template.images)
      if (
        options.folderId &&
        !(await this.getFolders(true)).some(
          (folder) => folder.id === options.folderId,
        )
      )
        throw new Error('文件夹不存在')
      const newTask: Task = cleanClone({
        id: uuidv4(),
        folderId: options.folderId || undefined,
        rawTemplate: options.template,
        source: options.source,
        size: options.size,
        quality: options.quality,
        endpointName: options.endpointName,
        writeMetadata: options.writeMetadata,
        novelaiRequest: options.novelaiRequest,
        ...(options.originalPrompt !== undefined
          ? { originalPrompt: options.originalPrompt }
          : {}),
        status: 'pending',
        createdAt: Date.now(),
      })

      const tasks = await this.mutateTasks(
        (list) => [...list, newTask],
        { copyOnWrite: true },
      )
      registerGenerationTask(newTask.id)
      this.notifyTasksUpdate(tasks)
      return newTask
    }))
  }

  public retryImageTask<T extends { data: { success: boolean; error?: string } }>(
    id: string,
    kind: NonNullable<TaskListActions['retryInPlace']>,
    generate: (task: Task) => Promise<T>,
  ): Promise<T> {
    return withImageGeneration(async () => {
      const task = await withImageLifecycle(() => this.withFolders(async () => {
        const original = (await this.getTasks(true)).find((item) => item.id === id)
        if (!original) throw new Error('任务不存在')
        if (isGenerationTaskActive(id) || taskListActions(original).retryInPlace !== kind)
          throw new Error('任务当前无法重试')
        await assertInputImagesExist(original.rawTemplate.images)
        const next = cleanClone({
          ...original,
          status: 'running' as const,
          error: undefined,
          duration: undefined,
          providerSize: undefined,
          providerQuality: undefined,
          imageBilling: undefined,
          gptTokenUsage: undefined,
          usage: undefined,
        })
        const tasks = await this.mutateTasks(
          (list) => list.map((item) => item.id === id ? next : item),
          { copyOnWrite: true },
        )
        registerGenerationTask(id)
        this.notifyTasksUpdate(tasks)
        return next
      }))
      try {
        const result = await generate(task)
        if (!result.data.success) {
          // Provider handlers usually record the error themselves.
          const current = (await this.getTasks(true)).find((item) => item.id === id)
          if (current?.status === 'running')
            await this.updateTaskStatus(id, 'failed', result.data.error || '生成失败')
        }
        return result
      } catch (error) {
        const current = (await this.getTasks(true)).find((item) => item.id === id)
        if (current?.status === 'running')
          await this.updateTaskStatus(id, 'failed', error instanceof Error ? error.message : String(error))
        throw error
      }
    })
  }

  public async deleteTask(id: string, keepImage = false): Promise<{ success: boolean; error?: string }> {
    try {
      const count = await this.deleteTasks([id], keepImage)
      return { success: count === 1 }
    } catch (error) { return { success: false, error: (error as Error).message } }
  }

  public async deleteTasks(ids: string[], keepImage = false): Promise<number> {
    const selected = new Set(ids)
    if (!selected.size) throw new Error('请先选择要删除的任务')
    const currentTasks = await this.getTasks(true)
    const existing = new Set(currentTasks.map((task) => task.id))
    if ([...selected].some((id) => !existing.has(id))) throw new Error('任务不存在')
    if (currentTasks.some((task) => selected.has(task.id) && task.video)) {
      const { videoManager } = await import('../../module/video/manager')
      await videoManager.beforeDelete([...selected], !keepImage)
    }
    // Do not hold the image lock while awaiting generators: they need it to finish.
    for (;;) {
      await Promise.all([...selected].map(cancelGenerationTask))
      const count = await withImageLifecycle(async () => {
        // A retry can claim a task between the cancellation check and acquiring the lock.
        if (ids.some(isGenerationTaskActive)) return undefined
        let removed: Task[] = []
        const tasks = await this.mutateTasks(
          (list) => {
            // A concurrent delete may already have removed a validated task.
            removed = list.filter((task) => selected.has(task.id))
            if (!removed.length) return list
            return list.filter((task) => !selected.has(task.id))
          },
          { copyOnWrite: true },
        )
        await this.notifyTasksUpdate(tasks)
        if (!keepImage) {
          const urls = [...new Set(removed.flatMap((task) => task.outputUrls ?? (task.outputUrl ? [task.outputUrl] : [])))]
          if (urls.length) await deleteUnreferencedImagesUnlocked({ type: 'generated', urls })
        }
        return removed.length
      })
      if (count !== undefined) return count
    }
  }

  public async deleteTaskImage(
    id: string,
    imageIndex: number,
  ): Promise<{ success: boolean; error?: string }> {
    return withImageLifecycle(async () => {
    try {
      let outputUrl: string | undefined
      let error: string | undefined
      const tasks = await this.mutateTasks(
        (list) => {
          const taskIndex = list.findIndex((item) => item.id === id)
          if (taskIndex === -1) {
            error = 'Task not found'
            return list
          }
          const task = list[taskIndex]

          const outputUrls = task.outputUrls
            ? [...task.outputUrls]
            : task.outputUrl
              ? [task.outputUrl]
              : []
          if (
            !Number.isInteger(imageIndex) ||
            imageIndex < 0 ||
            imageIndex >= outputUrls.length
          ) {
            error = 'Task image not found'
            return list
          }
          if (outputUrls.length <= 1) {
            error = 'Cannot remove the only image from a task'
            return list
          }

          outputUrl = outputUrls[imageIndex]
          outputUrls.splice(imageIndex, 1)
          const next = [...list]
          next[taskIndex] = {
            ...task,
            outputUrls,
            ...(task.outputUrl !== undefined ? { outputUrl: outputUrls[0] } : {}),
          }
          return next
        },
        { copyOnWrite: true },
      )

      if (error || !outputUrl) {
        return { success: false, error: error || 'Task image not found' }
      }

      this.notifyTasksUpdate(tasks)
      await this.deleteGeneratedImageFile(outputUrl)
      return { success: true }
    } catch (error: any) {
      this.logger.error('Failed to delete task image:', error)
      return {
        success: false,
        error: `Failed to delete task image: ${error.message}`,
      }
    }
    })
  }

  private async deleteGeneratedImageFile(outputUrl: string) {
    const prefix = `${GENERATED_IMAGES_API_PATH}/`
    if (!outputUrl.startsWith(prefix)) return

    try {
      const filename = decodeURIComponent(
        outputUrl.slice(prefix.length).split(/[?#]/)[0],
      )
      await deleteUnreferencedImagesUnlocked({ type: 'generated', urls: [`${GENERATED_IMAGES_API_PATH}/${filename}`] })
    } catch (error: any) {
      this.logger.error('Failed to delete task file:', error)
    }
  }

  public async updateTask(
    id: string,
    updates: Partial<Task>,
  ): Promise<boolean> {
    return withImageLifecycle(async () => {
      if (updates.outputUrls || updates.status === 'completed') checkGenerationCancelled()
      let found = false
      let changed = false
      const tasks = await this.mutateTasks(
        (list) => {
          const index = list.findIndex((t) => t.id === id)
          if (index === -1) return list
          found = true
          const updated = cleanClone({ ...list[index], ...updates })
          if (isDeepStrictEqual(list[index], updated)) return list
          changed = true
          const next = [...list]
          next[index] = updated
          return next
        },
        { copyOnWrite: true },
      )

      if (changed) {
        this.notifyTasksUpdate(tasks)
      }
      return found
    })
  }

  // Other mutations are ordering barriers. A status batch closes as soon as
  // the store has read its snapshot, and every caller awaits the same commit.
  private statusBatch?: {
    updates: Map<string, Pick<Task, 'status' | 'error'>>
    committed: Promise<Set<string>>
  }

  private mutateTasks(...args: Parameters<SafeJsonStore<Task[]>['mutate']>) {
    this.statusBatch = undefined
    return this.store.mutate(...args)
  }

  public async updateTaskStatus(
    id: string,
    status: Task['status'],
    error?: string,
  ): Promise<boolean> {
    if (!this.statusBatch) {
      const updates = new Map<string, Pick<Task, 'status' | 'error'>>()
      const committed = this.commitStatuses(updates)
      this.statusBatch = { updates, committed }
    }
    const { updates, committed } = this.statusBatch
    updates.set(id, { ...updates.get(id), status, ...(error ? { error } : {}) })
    return (await committed).has(id)
  }

  private async commitStatuses(updates: Map<string, Pick<Task, 'status' | 'error'>>) {
    const close = () => {
      if (this.statusBatch?.updates === updates) this.statusBatch = undefined
    }
    const found = new Set<string>()
    let changed = false
    try {
      const tasks = await this.store.mutate((list) => {
        close()
        let next = list
        for (let i = 0; i < list.length; i++) {
          const task = list[i]
          const update = updates.get(task.id)
          if (!update) continue
          found.add(task.id)
          if (task.status === update.status &&
              (update.error === undefined || task.error === update.error)) continue
          if (next === list) next = [...list]
          next[i] = { ...task, ...update }
          changed = true
        }
        return next
      }, { copyOnWrite: true })
      if (changed) this.notifyTasksUpdate(tasks)
      return found
    } finally {
      close()
    }
  }
}

export const taskManager = new TaskManager()
