import fs from 'fs-extra'
import { open } from 'node:fs/promises'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'
import {
  STUDIO_MAX_FILE_BYTES,
  studioSourceLabel,
  type StudioItem,
  type StudioProvenance,
} from '../../shared/studio'
import type { NovelAIGenerationSnapshot } from '../../shared/studio-generation'
import {
  buildPngTextMetadataChunks,
  readImageHeaderDimensions,
  readPngGenerationText,
} from '../module/gpt-image/generation-metadata'
import { getDataDir } from './data-dir'
import { publishResource } from './resource-events'
import { SafeJsonStore } from './safe-json-store'
import {
  deleteCustomThumbnails,
  ensureCustomThumbnail,
  GENERATED_IMAGES_DIR,
  INPUT_IMAGES_DIR,
  streamStaticFile,
} from './static'
import { GENERATED_IMAGES_API_PATH, INPUT_IMAGES_API_PATH } from './static/enum'
import { taskManager, type Task } from './task-manager'

interface StudioDocument {
  id: string
  provenance: StudioProvenance
  createdAt: number
}
interface StudioState {
  items: StudioItem[]
  documents: StudioDocument[]
}

const MAX_STUDIO_DOCUMENTS = 128

function detectStudioHeaderFormat(
  header: Buffer,
  totalBytes: number,
): StudioItem['format'] {
  if (totalBytes > STUDIO_MAX_FILE_BYTES)
    throw new Error('文件不能超过 64 MiB')
  if (totalBytes < 12 || header.length < 12)
    throw new Error('文件为空或格式不受支持')
  if (
    header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return 'png'
  if (header[0] === 255 && header[1] === 216 && header[2] === 255) return 'jpeg'
  if (
    header.toString('ascii', 0, 4) === 'RIFF' &&
    header.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'webp'
  if (/^GIF8[79]a$/.test(header.toString('ascii', 0, 6))) return 'gif'
  if (header.toString('ascii', 0, 4) === '8BPS' && header.readUInt16BE(4) === 1)
    return 'psd'
  throw new Error('支持 PNG、JPEG、WebP、GIF 和 PSD 文件')
}

export function detectStudioFormat(buffer: Buffer): StudioItem['format'] {
  return detectStudioHeaderFormat(buffer.subarray(0, 12), buffer.length)
}

async function detectStudioFileFormat(
  filePath: string,
): Promise<StudioItem['format']> {
  const handle = await open(filePath, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('文件为空或格式不受支持')
    const header = Buffer.allocUnsafe(12)
    const { bytesRead } = await handle.read(header, 0, 12, 0)
    return detectStudioHeaderFormat(header.subarray(0, bytesRead), stat.size)
  } finally {
    await handle.close()
  }
}

async function writeChunksExclusive(filePath: string, chunks: Buffer[]) {
  const working = [...chunks]
  const handle = await open(filePath, 'wx')
  try {
    let index = 0
    while (index < working.length) {
      const batch = working.slice(index, index + 64)
      const total = batch.reduce((sum, item) => sum + item.length, 0)
      const { bytesWritten } = await handle.writev(batch)
      if (bytesWritten === total) {
        index += batch.length
        continue
      }
      let remaining = bytesWritten
      while (index < working.length && remaining >= working[index].length) {
        remaining -= working[index].length
        index += 1
      }
      if (index < working.length && remaining > 0) {
        working[index] = working[index].subarray(remaining)
      }
    }
  } finally {
    await handle.close()
  }
}

export const studioMimeType = (format: StudioItem['format']) =>
  format === 'psd' ? 'image/vnd.adobe.photoshop' : `image/${format}`
const extension = (format: StudioItem['format']) =>
  format === 'jpeg' ? 'jpg' : format
const safeName = (name: string, format: StudioItem['format']) =>
  `${
    name
      .replace(/\.[^.]+$/, '')
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
      .trim()
      .slice(0, 120) || '未命名'
  }.${extension(format)}`

/** All shelf mutations share one queue; immutable file reads stream outside the write lock. */
export class StudioManager {
  private root = path.join(getDataDir(), 'studio')
  private files = path.join(this.root, 'files')
  private store = new SafeJsonStore<StudioState>(
    path.join(this.root, 'index.json'),
    undefined,
    'studio',
  )
  private queue: Promise<unknown> = Promise.resolve()

  constructor() {
    fs.ensureDirSync(this.files)
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation)
    this.queue = next.catch(() => {})
    return next
  }

  private async read(shared = false): Promise<StudioState> {
    const state = await this.store.read(shared)
    if (state) return state
    if (await fs.pathExists(path.join(this.root, 'index.json')))
      throw new Error('暂存台索引无法读取，已保留文件，请检查服务日志')
    return { items: [], documents: [] }
  }

  private filePath(item: StudioItem) {
    if (!/^[\da-f-]{36}$/i.test(item.id)) throw new Error('无效的素材编号')
    return path.join(this.files, `${item.id}.${extension(item.format)}`)
  }

  private find(state: StudioState, id: string) {
    const item = state.items.find((entry) => entry.id === id)
    if (!item) throw new Error('素材不存在，可能已被清理')
    return item
  }

  async list(shared = false) {
    return (await this.read(shared)).items
  }

  async file(id: string) {
    const item = this.find(await this.read(true), id)
    return { item, buffer: await fs.readFile(this.filePath(item)) }
  }

  async fileMetadata(id: string) {
    const item = this.find(await this.read(true), id)
    if (item.width && item.height) {
      return { bytes: item.bytes, width: item.width, height: item.height }
    }
    const sourcePath = this.filePath(item)
    const handle = await open(sourcePath, 'r').catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!handle) throw new Error('素材不存在，可能已被清理')
    try {
      const stat = await handle.stat()
      const headerLen = Math.min(stat.size, 256 * 1024)
      const header = Buffer.allocUnsafe(headerLen)
      const { bytesRead } = await handle.read(header, 0, headerLen, 0)
      const dims = readImageHeaderDimensions(header.subarray(0, bytesRead))
      return { bytes: stat.size, ...dims }
    } finally {
      await handle.close()
    }
  }

  async serveFile(
    id: string,
    options?: {
      thumb?: boolean
      headOnly?: boolean
      ifNoneMatch?: string | null
      signal?: AbortSignal
    },
  ): Promise<Response> {
    const item = this.find(await this.read(true), id)
    const sourcePath = this.filePath(item)
    let targetPath = sourcePath
    let contentType = studioMimeType(item.format)

    if (options?.thumb && item.format !== 'psd' && item.format !== 'gif') {
      if (!(await fs.pathExists(sourcePath))) {
        throw new Error('素材不存在，可能已被清理')
      }
      const thumb = await ensureCustomThumbnail(
        sourcePath,
        'studio',
        item.id,
        options.signal,
      )
      if (thumb) {
        targetPath = thumb.filePath
        contentType = thumb.contentType
      }
    }

    const response = await streamStaticFile(targetPath, {
      contentType,
      cacheControl: 'private, max-age=86400, immutable',
      contentDisposition: `inline; filename*=UTF-8''${encodeURIComponent(item.name)}`,
      headOnly: options?.headOnly,
      ifNoneMatch: options?.ifNoneMatch,
      extraHeaders: { 'X-Content-Type-Options': 'nosniff' },
    })
    if (!response) throw new Error('素材不存在，可能已被清理')
    return response
  }

  backupFile(id: string, cachedFilesRoot?: string) {
    return this.run(async () => {
      const item = this.find(await this.read(true), id)
      const filePath = this.filePath(item)
      const root = cachedFilesRoot ?? (await fs.realpath(this.files))
      const resolved = await fs.realpath(filePath)
      if (!resolved.startsWith(`${root}${path.sep}`))
        throw new Error('备份图片地址无效')
      return { item, filePath: resolved }
    })
  }

  /** Import dependency files byte-for-byte; metadata must not rewrite the backup. */
  restoreBackupItems(
    entries: Array<{
      item: StudioItem
      buffer?: Buffer
      sourcePath?: string
      moveSource?: boolean
    }>,
  ) {
    return this.run(async () => {
      await fs.ensureDir(this.files)
      const state = await this.read()
      const existingIds = new Set(state.items.map((existing) => existing.id))
      const written: string[] = []
      try {
        for (const { item, buffer: supplied, sourcePath, moveSource } of entries) {
          if (existingIds.has(item.id))
            throw new Error('恢复素材编号冲突，请重试')
          const detected = sourcePath
            ? await detectStudioFileFormat(sourcePath)
            : detectStudioFormat(supplied!)
          if (detected !== item.format)
            throw new Error('备份素材格式不匹配')
          const destination = this.filePath(item)
          if (sourcePath) {
            if (moveSource) {
              if (await fs.pathExists(destination)) {
                throw new Error('恢复素材文件冲突，请重试')
              }
              try {
                await fs.rename(sourcePath, destination)
              } catch (err: any) {
                if (err?.code !== 'EXDEV') throw err
                await fs.copyFile(
                  sourcePath,
                  destination,
                  fs.constants.COPYFILE_EXCL,
                )
              }
            } else {
              await fs.copyFile(
                sourcePath,
                destination,
                fs.constants.COPYFILE_EXCL,
              )
            }
          } else {
            await fs.writeFile(destination, supplied!, { flag: 'wx' })
          }
          existingIds.add(item.id)
          written.push(destination)
          state.items.push(item)
        }
        await this.store.write(state)
      } catch (error) {
        for (const destination of written)
          await fs.unlink(destination).catch(() => {})
        throw error
      }
    })
  }

  removeBackupItems(ids: Set<string>) {
    return this.run(async () => {
      const state = await this.read()
      const removed = state.items.filter((item) => ids.has(item.id))
      state.items = state.items.filter((item) => !ids.has(item.id))
      await this.store.write(state)
      for (const item of removed) {
        await fs.unlink(this.filePath(item)).catch(() => {})
        await deleteCustomThumbnails('studio', item.id)
      }
    })
  }

  private async add(
    state: StudioState,
    buffer: Buffer,
    name: string,
    provenance: StudioProvenance,
  ) {
    await fs.ensureDir(this.files)
    const format = detectStudioFormat(buffer)
    const dims =
      format === 'psd'
        ? {}
        : readImageHeaderDimensions(
            buffer.subarray(0, Math.min(buffer.length, 256 * 1024)),
          )
    const item: StudioItem = {
      id: uuidv4(),
      name: safeName(name, format),
      format,
      bytes: buffer.length,
      ...dims,
      createdAt: Date.now(),
      pinned: false,
      provenance,
    }
    const targetPath = this.filePath(item)
    if (format === 'png') {
      const chunks = buildPngTextMetadataChunks(
        buffer,
        'openLinAIStudio',
        JSON.stringify({
          schema: 'openlinai.studio.v1',
          name: item.name,
          savedAt: item.createdAt,
          provenance,
        }),
      )
      item.bytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
      await writeChunksExclusive(targetPath, chunks)
    } else {
      await fs.writeFile(targetPath, buffer, { flag: 'wx' })
    }
    state.items.unshift(item)
    try {
      await this.store.write(state)
    } catch (error) {
      await fs.unlink(targetPath).catch(() => {})
      throw error
    }
    return item
  }

  upload(buffer: Buffer, name: string, documentId?: string) {
    return this.run(async () => {
      const state = await this.read()
      const document = documentId
        ? state.documents.find((entry) => entry.id === documentId)
        : undefined
      if (documentId && !document)
        throw new Error('文档来源记录不存在，请重新打开素材')
      return this.add(
        state,
        buffer,
        name,
        document?.provenance || { origin: 'import' },
      )
    })
  }

  fromCivitai(
    buffer: Buffer,
    snapshot: NonNullable<StudioProvenance['civitai']>,
  ) {
    return this.run(async () => {
      const state = await this.read()
      // Recover safely even if the process stopped after the shelf write.
      const existing = state.items.find(
        (item) =>
          item.provenance.civitai?.workflowId === snapshot.workflowId &&
          item.provenance.civitai.imageIndex === snapshot.imageIndex,
      )
      if (existing) return existing
      return this.add(state, buffer, `Civitai-${snapshot.imageIndex + 1}.png`, {
        origin: 'civitai',
        model: snapshot.request.model.name,
        civitai: snapshot,
        template: {
          id: uuidv4(),
          title: 'Civitai Studio',
          prompt: snapshot.request.prompt,
          images: [],
          usageType: 'image',
          aspectRatio: `${snapshot.request.width}:${snapshot.request.height}`,
          n: 1,
          createdAt: Date.now(),
        },
        sourceMetadata: readPngGenerationText(buffer),
      })
    })
  }

  fromInpaintRaw(buffer: Buffer, snapshot: NovelAIGenerationSnapshot) {
    return this.run(async () =>
      this.add(
        await this.read(),
        buffer,
        `${snapshot.request.title || 'NovelAI'}-${snapshot.imageIndex + 1}-上游原始结果.png`,
        {
          origin: 'novelai',
          model: snapshot.request.model,
          novelai: snapshot,
          inpaintRaw: true,
          sourceMetadata: readPngGenerationText(buffer),
        },
      ),
    )
  }

  fromTask(taskId: string, imageIndex: number, addedFromTask = false) {
    return this.run(async () => {
      const task = (await taskManager.getTasks(true)).find(
        (entry) => entry.id === taskId,
      )
      if (!task) throw new Error('原任务不存在')
      const url = (
        task.outputUrls?.length
          ? task.outputUrls
          : task.outputUrl
            ? [task.outputUrl]
            : []
      )[imageIndex]
      const prefix = `${GENERATED_IMAGES_API_PATH}/`
      if (!url?.startsWith(prefix))
        throw new Error('原任务没有可复制的本地图片')
      const filename = url.slice(prefix.length)
      if (
        !filename ||
        path.basename(filename) !== filename ||
        /[\\/?#]/.test(filename)
      )
        throw new Error('原图片路径无效')
      const template = task.rawTemplate
      // Whitelist the snapshot: endpoint configuration and credentials never enter metadata.
      const buffer = await fs.readFile(
        path.join(GENERATED_IMAGES_DIR, filename),
      )
      const provenance: StudioProvenance = task.studioProvenance
        ? {
            ...task.studioProvenance,
            addedFromTask,
            novelai:
              task.novelaiSnapshots?.[imageIndex] ||
              task.studioProvenance.novelai,
            sourceMetadata: readPngGenerationText(buffer),
            template: task.studioProvenance.template || {
              id: template.id,
              title: template.title,
              prompt: template.prompt,
              images: [...(template.images || [])],
              createdAt: template.createdAt,
              usageType: template.usageType,
              endpointId: template.endpointId,
              aspectRatio: template.aspectRatio,
              injectAspectRatio: template.injectAspectRatio,
              gpt2QualityOptimization: template.gpt2QualityOptimization,
              n: template.n,
            },
          }
        : {
            origin: /novelai/i.test(task.endpointName || task.source)
              ? 'novelai'
              : /civitai/i.test(task.endpointName || task.source)
                ? 'civitai'
                : 'other',
            sourceTaskId: task.id,
            addedFromTask,
            model: task.source,
            endpointName: task.endpointName,
            sourceMetadata: readPngGenerationText(buffer),
            template: {
              id: template.id,
              title: template.title,
              prompt: template.prompt,
              images: [...(template.images || [])],
              createdAt: template.createdAt,
              usageType: template.usageType,
              endpointId: template.endpointId,
              aspectRatio: template.aspectRatio,
              injectAspectRatio: template.injectAspectRatio,
              gpt2QualityOptimization: template.gpt2QualityOptimization,
              n: template.n,
            },
          }
      return this.add(
        await this.read(),
        buffer,
        `${template.title || '任务图片'}-${imageIndex + 1}.${path.extname(filename).slice(1)}`,
        provenance,
      )
    })
  }

  document(itemId?: string, external = false) {
    return this.run(async () => {
      const state = await this.read()
      const provenance: StudioProvenance = itemId
        ? {
            ...this.find(state, itemId).provenance,
            inpaintRaw: undefined,
            photopea: 'edited',
          }
        : external
          ? { origin: 'import', photopea: 'edited' }
          : { origin: 'photopea', photopea: 'created' }
      const document = { id: uuidv4(), provenance, createdAt: Date.now() }
      // Source snapshots have no file dependency: clearing the shelf must not
      // remove the provenance of a document still open in Photopea.
      state.documents.push(document)
      if (state.documents.length > MAX_STUDIO_DOCUMENTS) {
        state.documents.splice(
          0,
          state.documents.length - MAX_STUDIO_DOCUMENTS,
        )
      }
      await this.store.write(state)
      return document
    })
  }

  pin(id: string, pinned: boolean) {
    return this.run(async () => {
      const state = await this.read()
      this.find(state, id).pinned = pinned
      await this.store.write(state)
      return state.items
    })
  }

  remove(ids: string[], unpinnedOnly: boolean) {
    return this.run(async () => {
      const state = await this.read()
      const selected = new Set(ids)
      const targets = state.items.filter(
        (item) => selected.has(item.id) && (!unpinnedOnly || !item.pinned),
      )
      // Unlink only controlled individual files. Keep failed entries visible.
      const removed = new Set<string>()
      let failure: unknown
      for (const item of targets) {
        try {
          await fs.unlink(this.filePath(item))
          removed.add(item.id)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT')
            removed.add(item.id)
          else failure = error
        }
        if (removed.has(item.id)) {
          await deleteCustomThumbnails('studio', item.id)
        }
      }
      state.items = state.items.filter((item) => !removed.has(item.id))
      await this.store.write(state)
      if (failure) throw failure
      return { items: state.items, removed: removed.size }
    })
  }

  reference(id: string) {
    return this.run(async () => {
      const item = this.find(await this.read(true), id)
      if (item.format === 'psd')
        throw new Error('请先从 Photopea 保存 PNG 成图，再作为参考图使用')
      const filename = `studio-${uuidv4()}.${extension(item.format)}`
      await fs.copyFile(
        this.filePath(item),
        path.join(INPUT_IMAGES_DIR, filename),
      )
      publishResource('images')
      return { url: `${INPUT_IMAGES_API_PATH}/${filename}` }
    })
  }

  archive(id: string) {
    return this.run(async () => {
      const state = await this.read()
      const item = this.find(state, id)
      if (item.format === 'psd')
        throw new Error('任务列表保存图片，请先保存 PNG 成图')
      const tasks = await taskManager.getTasks(true)
      const existing = tasks.find((task) => task.studioItemId === id)
      if (existing) return { taskId: existing.id }
      const filename = `studio-${uuidv4()}.${extension(item.format)}`
      const destination = path.join(GENERATED_IMAGES_DIR, filename)
      await fs.copyFile(this.filePath(item), destination)
      const provenance = item.provenance
      const task: Task = {
        id: uuidv4(),
        status: 'completed',
        createdAt: Date.now(),
        source: provenance.model || provenance.origin,
        endpointName: studioSourceLabel(provenance),
        rawTemplate: provenance.template || {
          id: '',
          title: item.name,
          prompt: '',
          images: [],
          usageType: 'image',
          createdAt: item.createdAt,
        },
        outputUrls: [`${GENERATED_IMAGES_API_PATH}/${filename}`],
        studioItemId: id,
        studioProvenance: provenance,
      }
      try {
        await taskManager.addCompletedTask(task)
      } catch (error) {
        await fs.unlink(destination).catch(() => {})
        throw error
      }
      item.archivedTaskId = task.id
      await this.store.write(state)
      return { taskId: task.id }
    })
  }
}

export const studioManager = new StudioManager()
