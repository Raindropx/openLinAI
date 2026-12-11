import { assertInputImagesExist, withImageLifecycle } from '../image-lifecycle'
import fs from 'fs-extra'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'
import { getDataDir } from '../data-dir'
import { SafeJsonStore } from '../safe-json-store'
import type { GptImageOptions } from '../../../shared/gpt-image-options'

export interface TaskTemplate {
  id: string
  title?: string
  /** 保存模板时选中的生图端点；旧模板可能没有此字段。 */
  endpointId?: string
  images: string[]
  prompt: string
  createdAt: number
  /** 模板用途；图片调用引擎由生成时选中的端点决定，chat-image 为兼容旧数据保留。 */
  usageType: 'image' | 'chat-image'
  aspectRatio?: string
  /** 勾选后会在提示词末尾追加“。画面比例X:Y”，用于不支持 size 参数的模型 */
  injectAspectRatio?: boolean
  /** 勾选后会在提示词末尾追加 GPT Image 2 画质优化指令。 */
  gpt2QualityOptimization?: boolean
  gptImageOptions?: GptImageOptions
  /** Language of built-in generation text for this request. */
  generationLanguage?: 'zh-CN' | 'en-US'
  folder?: string
  n?: number
  /** 用户拖动调整后的显示顺序；未设置的旧模板仍按创建时间倒序显示。 */
  sortOrder?: number
}

type RenameFolderResult =
  | { status: 'renamed'; updatedCount: number; newFolder: string }
  | { status: 'not-found' }
  | { status: 'conflict' }
  | { status: 'same-name' }

class TemplateManager {
  private dataDir: string
  private dbPath: string
  private store: SafeJsonStore<TaskTemplate[]>

  constructor() {
    this.dataDir = getDataDir()
    this.dbPath = path.join(this.dataDir, 'templates.json')
    this.store = new SafeJsonStore<TaskTemplate[]>(this.dbPath)
    this.init()
  }

  private init() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true })
    }
    if (!fs.existsSync(this.dbPath)) {
      // 首次启动：同步写入示例模板，避免 async addTemplate 在构造函数中未 await
      const sample: TaskTemplate = {
        id: uuidv4(),
        title: '模板示例1',
        images: [],
        prompt: '生成一张2030年福瑞（furry）科目的中考试卷',
        usageType: 'image',
        aspectRatio: '16:9',
        createdAt: Date.now(),
      }
      fs.writeFileSync(this.dbPath, JSON.stringify([sample]), 'utf-8')
      this.store.seedCacheSync([sample])
      return
    }

    // 校验现有文件是否可解析，损坏则备份并重建
    try {
      const data = fs.readFileSync(this.dbPath, 'utf-8')
      const parsed = JSON.parse(data) as TaskTemplate[]
      this.store.seedCacheSync(parsed)
    } catch (error) {
      console.error('templates.json 解析失败，正在备份并重建:', error)
      this.store.backupCorruptFileSync()
      fs.writeFileSync(this.dbPath, JSON.stringify([]), 'utf-8')
      this.store.seedCacheSync([])
    }
  }

  public async getTemplates(shared = false): Promise<TaskTemplate[]> {
    const templates = await this.store.read(shared)
    return templates ?? []
  }

  public async addTemplate(
    template: Omit<TaskTemplate, 'id' | 'createdAt'>,
  ): Promise<TaskTemplate> {
    return withImageLifecycle(async () => {
      await assertInputImagesExist(template.images || [])
      const newTemplate: TaskTemplate = {
        ...template,
        images: template.images || [],
        id: uuidv4(),
        createdAt: Date.now(),
      }
      await this.store.mutate((list) => [...list, newTemplate], {
        copyOnWrite: true,
      })
      return newTemplate
    })
  }

  public async deleteTemplate(id: string): Promise<boolean> {
    let deleted = false
    await this.store.mutate(
      (list) => {
        const target = list.find((t) => t.id === id)
        if (!target) return list
        deleted = true
        return list.filter((t) => t.id !== id)
      },
      { copyOnWrite: true },
    )
    return deleted
  }

  public async deleteTemplates(ids: string[]): Promise<number> {
    const selected = new Set(ids)
    if (!selected.size) return 0
    let deletedCount = 0
    await this.store.mutate(
      (list) => {
        const next = list.filter((t) => {
          if (!selected.has(t.id)) return true
          deletedCount++
          return false
        })
        return deletedCount ? next : list
      },
      { copyOnWrite: true },
    )
    return deletedCount
  }

  public async moveTemplates(ids: string[], folder: string): Promise<number> {
    const selected = new Set(ids)
    if (!selected.size) return 0
    const normalizedFolder = folder || ''
    let movedCount = 0
    await this.store.mutate(
      (list) => {
        if (!list.some((t) => selected.has(t.id))) return list
        return list.map((t) => {
          if (!selected.has(t.id)) return t
          movedCount++
          return {
            ...t,
            ...(normalizedFolder !== (t.folder || '')
              ? { sortOrder: undefined }
              : {}),
            folder: normalizedFolder,
          }
        })
      },
      { copyOnWrite: true },
    )
    return movedCount
  }

  public async updateTemplate(
    id: string,
    updates: Partial<
      Pick<
        TaskTemplate,
        | 'title'
        | 'endpointId'
        | 'prompt'
        | 'aspectRatio'
        | 'injectAspectRatio'
        | 'gpt2QualityOptimization'
        | 'gptImageOptions'
        | 'folder'
        | 'images'
        | 'n'
      >
    >,
  ): Promise<TaskTemplate | null> {
    return withImageLifecycle(async () => {
      if (updates.images) await assertInputImagesExist(updates.images)
      let result: TaskTemplate | null = null
      await this.store.mutate(
        (list) => {
          const index = list.findIndex((t) => t.id === id)
          if (index === -1) return list
          const next = [...list]
          next[index] = {
            ...list[index],
            ...(updates.folder !== undefined &&
            updates.folder !== list[index].folder
              ? { sortOrder: undefined }
              : {}),
            ...updates,
          }
          result = next[index]
          return next
        },
        { copyOnWrite: true },
      )
      return result
    })
  }

  public async reorderTemplates(orderedIds: string[]): Promise<boolean> {
    let updated = false
    await this.store.mutate(
      (list) => {
        const orderById = new Map(orderedIds.map((id, index) => [id, index]))
        const existingIds = new Set(list.map((template) => template.id))
        if (orderedIds.some((id) => !existingIds.has(id))) return list

        updated = true
        return list.map((template) => {
          const sortOrder = orderById.get(template.id)
          return sortOrder !== undefined && template.sortOrder !== sortOrder
            ? { ...template, sortOrder }
            : template
        })
      },
      { copyOnWrite: true },
    )
    return updated
  }

  public async renameFolder(
    oldFolder: string,
    newFolder: string,
  ): Promise<RenameFolderResult> {
    const normalizedNewFolder = newFolder.trim()
    let result: RenameFolderResult = { status: 'not-found' }
    await this.store.mutate(
      (list) => {
        if (oldFolder === normalizedNewFolder) {
          result = { status: 'same-name' }
          return list
        }

        const sourceExists = list.some(
          (template) => template.folder === oldFolder,
        )
        if (!sourceExists) return list

        const targetExists = list.some(
          (template) => template.folder === normalizedNewFolder,
        )
        if (targetExists) {
          result = { status: 'conflict' }
          return list
        }

        let updatedCount = 0
        const next = list.map((t) => {
          if (t.folder === oldFolder) {
            updatedCount++
            return { ...t, folder: normalizedNewFolder }
          }
          return t
        })
        result = {
          status: 'renamed',
          updatedCount,
          newFolder: normalizedNewFolder,
        }
        return next
      },
      { copyOnWrite: true },
    )
    return result
  }
}

export const templateManager = new TemplateManager()
