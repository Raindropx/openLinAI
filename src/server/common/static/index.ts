import { exec } from 'child_process'
import crypto from 'crypto'
import fs from 'fs-extra'
import { open } from 'node:fs/promises'
import { Readable } from 'node:stream'
import path from 'path'
import { visitBackupImageUrls } from '../../../shared/task-backup'
import { sortTemplatesByDefaultOrder } from '../../../shared/template-order'
import { activeGeneratedFiles, withImageLifecycle } from '../image-lifecycle'
import { publishResource, resourceRevision } from '../resource-events'
import type { ThumbnailCacheStatus } from '../../../shared/thumbnail-cache'
import { readImageHeaderDimensions } from '../../module/gpt-image/generation-metadata'
import { getDataDir } from '../data-dir'
import { taskManager } from '../task-manager'
import { templateManager } from '../template-manager'
import { GENERATED_IMAGES_API_PATH, INPUT_IMAGES_API_PATH } from './enum'
import {
  compressUploadImage,
  generateThumbnailFile,
  generatePreviewFile,
  PREVIEW_MAX_DIMENSION,
  getImageOutputExtension,
  getImageOutputMimeType,
  IMAGE_MAX_DIMENSION,
} from './imageProcessor'

export const IMAGES_ROOT_DIR = path.join(getDataDir(), 'images')
export const GENERATED_IMAGES_DIR = path.join(IMAGES_ROOT_DIR, 'generated')
export const INPUT_IMAGES_DIR = path.join(IMAGES_ROOT_DIR, 'input')
export const THUMB_IMAGES_DIR = path.join(IMAGES_ROOT_DIR, 'thumb')
export const IMAGE_UPLOAD_MAX_BYTES = 16 * 1024 * 1024
export const IMAGE_UPLOAD_REQUEST_MAX_BYTES =
  Math.ceil(IMAGE_UPLOAD_MAX_BYTES / 3) * 4 + 4096

export class ImageUploadTooLargeError extends Error {
  constructor() {
    super('图片过大，请上传不超过 16 MiB 的图片')
    this.name = 'ImageUploadTooLargeError'
  }
}

export type ImageDirectoryType = 'generated' | 'input'
export type CustomThumbnailCategory = 'studio' | 'character-card'

interface ServeImageOptions {
  type: ImageDirectoryType
  filename: string
  thumb?: boolean
  preview?: boolean
  headOnly?: boolean
  ifNoneMatch?: string | null
  signal?: AbortSignal
}

export interface StreamStaticFileOptions {
  contentType: string
  cacheControl: string
  contentDisposition?: string
  headOnly?: boolean
  ifNoneMatch?: string | null
  extraHeaders?: Record<string, string>
}

interface ListedImageInfo {
  url: string
  type: ImageDirectoryType
  createdAt: number
}

interface DeleteUnreferencedImagesOptions {
  type: ImageDirectoryType
  urls?: string[]
}

fs.ensureDirSync(GENERATED_IMAGES_DIR)
fs.ensureDirSync(INPUT_IMAGES_DIR)
fs.ensureDirSync(THUMB_IMAGES_DIR)

function getImageDirectory(type: ImageDirectoryType) {
  return type === 'generated' ? GENERATED_IMAGES_DIR : INPUT_IMAGES_DIR
}

function getThumbnailPath(
  category: ImageDirectoryType | CustomThumbnailCategory,
  stemOrFilename: string,
) {
  return path.join(
    THUMB_IMAGES_DIR,
    category,
    `${path.parse(stemOrFilename).name}${getImageOutputExtension()}`,
  )
}

function getImageApiPath(type: ImageDirectoryType) {
  return type === 'generated'
    ? GENERATED_IMAGES_API_PATH
    : INPUT_IMAGES_API_PATH
}

function getImageMimeType(filename: string) {
  const ext = path.extname(filename).slice(1).toLowerCase()
  if (ext === 'jpg') {
    return 'image/jpeg'
  }
  if (ext === 'webp') {
    return 'image/webp'
  }
  if (ext === 'svg') {
    return 'image/svg+xml'
  }
  return `image/${ext}`
}

interface PendingThumbnailJob {
  promise: Promise<boolean>
  attach: (signal?: AbortSignal) => boolean
}

const thumbnailJobs = new Map<string, PendingThumbnailJob>()
const thumbnailLocks = new Map<string, Promise<unknown>>()

// Both backends use the same source stem. Serialize generation, deletion and
// maintenance for that stem so a pending encoder cannot resurrect deleted cache.
async function withThumbnailLock<T>(
  thumbPath: string,
  action: () => Promise<T>,
) {
  const key = path.join(path.dirname(thumbPath), path.parse(thumbPath).name)
  const previous = thumbnailLocks.get(key) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(action)
  thumbnailLocks.set(key, current)
  try {
    return await current
  } finally {
    if (thumbnailLocks.get(key) === current) thumbnailLocks.delete(key)
  }
}

type PreviewDimensions = { width: number; height: number }

function previewPath(filename: string) {
  const extension = getImageOutputExtension() === '.webp' ? '.webp' : '.png'
  return path.join(THUMB_IMAGES_DIR, 'preview', filename + extension)
}

async function ensureThumbnail(
  sourcePath: string,
  thumbPath: string,
  signal?: AbortSignal,
  preview?: PreviewDimensions,
): Promise<boolean> {
  if (signal?.aborted) return false
  const existing = thumbnailJobs.get(thumbPath)
  if (existing) {
    if (existing.attach(signal)) return existing.promise
    await existing.promise.catch(() => {})
    return ensureThumbnail(sourcePath, thumbPath, signal, preview)
  }
  // Register the shared job before the first await, including failed encodes.

  const controller = new AbortController()
  let unabortable = false
  const viewers = new Set<AbortSignal>()
  const cleanupListeners: Array<() => void> = []

  const attach = (viewerSignal?: AbortSignal): boolean => {
    if (controller.signal.aborted) return false
    if (!viewerSignal) {
      unabortable = true
      return true
    }
    if (viewerSignal.aborted) return false
    viewers.add(viewerSignal)
    const onAbort = () => {
      viewers.delete(viewerSignal)
      if (!unabortable && viewers.size === 0) {
        controller.abort()
      }
    }
    viewerSignal.addEventListener('abort', onAbort, { once: true })
    cleanupListeners.push(() => viewerSignal.removeEventListener('abort', onAbort))
    return true
  }

  attach(signal)

  const promise = withThumbnailLock(thumbPath, async () => {
    if (controller.signal.aborted) return false
    if (await fs.pathExists(thumbPath)) return true
    if (!(await fs.pathExists(sourcePath))) return false
    return writeThumbnail(sourcePath, thumbPath, controller.signal, preview)
  })
  const entry: PendingThumbnailJob = { promise, attach }
  thumbnailJobs.set(thumbPath, entry)
  try {
    return await promise
  } finally {
    for (const cleanup of cleanupListeners) cleanup()
    if (thumbnailJobs.get(thumbPath) === entry) thumbnailJobs.delete(thumbPath)
  }
}

/** Caller holds the per-image lock. */
async function writeThumbnail(
  sourcePath: string,
  thumbPath: string,
  signal?: AbortSignal,
  preview?: PreviewDimensions,
): Promise<boolean> {
  if (signal?.aborted) return false
  await fs.ensureDir(path.dirname(thumbPath))
  // Publish only complete files; another request must never read a partial JPEG.
  const temporary = `${thumbPath}.${crypto.randomUUID()}${path.extname(thumbPath)}`
  try {
    if (preview) await generatePreviewFile(sourcePath, temporary, preview, signal)
    else await generateThumbnailFile(sourcePath, temporary, signal)
    if (!(await fs.pathExists(temporary)) || !(await fs.pathExists(sourcePath)))
      return false
    await fs.rename(temporary, thumbPath)
    return true
  } catch {
    return false
  } finally {
    await fs.remove(temporary).catch(() => {})
  }
}

/** Generate/reuse a cached thumbnail for Studio shelf items or Character Cards. */
export async function ensureCustomThumbnail(
  sourcePath: string,
  category: CustomThumbnailCategory,
  stem: string,
  signal?: AbortSignal,
): Promise<{ filePath: string; contentType: string } | null> {
  if (/\.(?:gif|svg|psd)$/i.test(sourcePath)) return null
  const thumbPath = getThumbnailPath(category, stem)
  if (await ensureThumbnail(sourcePath, thumbPath, signal)) {
    return { filePath: thumbPath, contentType: getImageOutputMimeType() }
  }
  return null
}

/** Remove cached thumbnails (.jpg and .webp) for a Studio item or Character Card. */
export async function deleteCustomThumbnails(
  category: CustomThumbnailCategory,
  stem: string,
) {
  const thumbPath = getThumbnailPath(category, stem)
  await withThumbnailLock(thumbPath, async () => {
    for (const extension of ['.jpg', '.webp']) {
      await unlinkIfPresent(
        path.join(
          path.dirname(thumbPath),
          `${path.parse(thumbPath).name}${extension}`,
        ),
      )
    }
  })
}

export function matchesIfNoneMatch(
  ifNoneMatch: string | null | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatch) return false
  const bare = etag.replace(/^W\//, '')
  return ifNoneMatch.split(',').some((raw) => {
    const candidate = raw.trim()
    return candidate === '*' || candidate.replace(/^W\//, '') === bare
  })
}

export async function streamStaticFile(
  filePath: string,
  options: StreamStaticFileOptions,
): Promise<Response | null> {
  const file = await open(filePath, 'r').catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!file) return null
  try {
    const stat = await file.stat()
    if (!stat.isFile()) {
      await file.close()
      return null
    }
    const etag = `W/"${stat.size}-${Math.trunc(stat.mtimeMs)}"`
    const baseHeaders: Record<string, string> = {
      'Cache-Control': options.cacheControl,
      ETag: etag,
      ...(options.contentDisposition
        ? { 'Content-Disposition': options.contentDisposition }
        : {}),
      ...options.extraHeaders,
    }
    if (matchesIfNoneMatch(options.ifNoneMatch, etag)) {
      await file.close()
      return new Response(null, { status: 304, headers: baseHeaders })
    }
    const headers: Record<string, string> = {
      'Content-Type': options.contentType,
      'Content-Length': String(stat.size),
      ...baseHeaders,
    }
    if (options.headOnly) {
      await file.close()
      return new Response(null, { headers })
    }
    const stream = file.createReadStream({ highWaterMark: 64 * 1024 })
    return new Response(
      Readable.toWeb(stream, {
        strategy: {
          highWaterMark: 64 * 1024,
          size: (chunk: Uint8Array) => chunk.byteLength,
        },
      }) as ReadableStream<Uint8Array>,
      { headers },
    )
  } catch (error) {
    await file.close().catch(() => {})
    throw error
  }
}

function imageSourcePath(type: ImageDirectoryType, filename: string) {
  if (
    !filename ||
    /[\\/\x00]/.test(filename) ||
    filename === '.' ||
    filename === '..'
  )
    return null
  return path.join(getImageDirectory(type), filename)
}

const MAX_IMAGE_INFO_CACHE = 2048
const imageInfoCache = new Map<
  string,
  {
    mtimeMs: number
    size: number
    info: { bytes: number; width?: number; height?: number }
  }
>()

/** File size always refers to the original. Unknown dimensions are omitted. */
export async function getImageInfo(type: ImageDirectoryType, filename: string) {
  const sourcePath = imageSourcePath(type, filename)
  if (!sourcePath) return null
  const file = await open(sourcePath, 'r').catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!file) return null
  try {
    const stat = await file.stat()
    if (!stat.isFile()) return null
    const cacheKey = `${type}/${filename}`
    const cached = imageInfoCache.get(cacheKey)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      imageInfoCache.delete(cacheKey)
      imageInfoCache.set(cacheKey, cached)
      return cached.info
    }
    const initialLength = Math.min(stat.size, 4096)
    const initialHeader = Buffer.allocUnsafe(initialLength)
    const { bytesRead: initialRead } = await file.read(
      initialHeader,
      0,
      initialLength,
      0,
    )
    let dimensions = readImageHeaderDimensions(
      initialHeader.subarray(0, initialRead),
    )
    if (
      (!dimensions.width || !dimensions.height) &&
      stat.size > initialLength
    ) {
      const fullLength = Math.min(stat.size, 256 * 1024)
      const fullHeader = Buffer.allocUnsafe(fullLength)
      const { bytesRead: fullRead } = await file.read(
        fullHeader,
        0,
        fullLength,
        0,
      )
      dimensions = readImageHeaderDimensions(fullHeader.subarray(0, fullRead))
    }
    const info = {
      bytes: stat.size,
      ...dimensions,
    }
    imageInfoCache.delete(cacheKey)
    imageInfoCache.set(cacheKey, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      info,
    })
    if (imageInfoCache.size > MAX_IMAGE_INFO_CACHE) {
      const oldestKey = imageInfoCache.keys().next().value
      if (oldestKey !== undefined) imageInfoCache.delete(oldestKey)
    }
    return info
  } finally {
    await file.close()
  }
}

export async function uploadInputImageBuffer(
  buffer: Buffer,
  options?: { maxDimension?: number },
) {
  if (buffer.length > IMAGE_UPLOAD_MAX_BYTES) {
    throw new ImageUploadTooLargeError()
  }
  const outputBuffer = await compressUploadImage(
    buffer,
    options?.maxDimension ?? IMAGE_MAX_DIMENSION,
  )

  return saveInputImage(outputBuffer)
}

export async function saveInputImage(outputBuffer: Buffer) {
  const hash = crypto.createHash('md5').update(outputBuffer).digest('hex')
  const filename = `${hash}${getImageOutputExtension()}`
  const filepath = path.join(INPUT_IMAGES_DIR, filename)

  if (!(await fs.pathExists(filepath))) {
    await fs.writeFile(filepath, outputBuffer)
    publishResource('images')
  }

  return {
    url: `${INPUT_IMAGES_API_PATH}/${filename}`,
  }
}

export async function uploadInputImage(
  image: string,
  options?: { maxDimension?: number },
) {
  if (!image.startsWith('data:image')) {
    throw new Error('Invalid image format')
  }

  const sepIndex = image.indexOf(';base64,')
  if (
    sepIndex < 0 ||
    !/^data:image\/[a-zA-Z0-9]+$/.test(image.slice(0, sepIndex)) ||
    sepIndex + 8 >= image.length
  ) {
    throw new Error('Invalid base64 image data')
  }

  const buffer = Buffer.from(image.slice(sepIndex + 8), 'base64')
  return uploadInputImageBuffer(buffer, options)
}

export async function serveImage(
  options: ServeImageOptions,
): Promise<Response | null> {
  const {
    filename,
    thumb = false,
    type,
    headOnly = false,
    ifNoneMatch,
    signal,
  } = options
  const sourcePath = imageSourcePath(type, filename)
  if (!sourcePath) return null

  let filePath = sourcePath
  let contentType = getImageMimeType(filename)
  if (options.preview && type === 'generated' && !/\.(?:gif|svg)$/i.test(filename)) {
    const info = await getImageInfo(type, filename)
    if (!info) return null
    const { width, height } = info
    if (width && height && Math.max(width, height) > PREVIEW_MAX_DIMENSION) {
      const preview = previewPath(filename)
      if (await ensureThumbnail(sourcePath, preview, signal, { width, height })) {
        filePath = preview
        contentType = getImageMimeType(preview)
      }
    }
  } else if (thumb && !/\.(?:gif|svg)$/i.test(filename)) {
    if (!(await fs.pathExists(sourcePath))) return null
    const thumbPath = getThumbnailPath(type, filename)
    if (await ensureThumbnail(sourcePath, thumbPath, signal)) {
      filePath = thumbPath
      contentType = getImageOutputMimeType()
    }
  }

  return streamStaticFile(filePath, {
    contentType,
    cacheControl: 'public, max-age=86400, immutable',
    headOnly,
    ifNoneMatch,
    extraHeaders:
      contentType === 'image/svg+xml'
        ? {
            'Content-Security-Policy':
              "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
            'X-Content-Type-Options': 'nosniff',
          }
        : undefined,
  })
}

export function openImageDirectory(type: ImageDirectoryType) {
  const targetDir = getImageDirectory(type)
  const command =
    process.platform === 'win32'
      ? `start "" "${targetDir}"`
      : process.platform === 'darwin'
        ? `open "${targetDir}"`
        : `xdg-open "${targetDir}"`

  exec(command)
}

function getFilenameFromUrl(type: ImageDirectoryType, url: string) {
  const apiPath = `${getImageApiPath(type)}/`
  const normalized = url.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/api\/static\/(input|generated)\//, '/api/static/images/$1/')
  if (!normalized.startsWith(apiPath)) {
    return null
  }

  const filename = normalized
    .slice(apiPath.length)
    .split('?')[0]
    .split('#')[0]
    .trim()

  return filename && path.basename(filename) === filename ? filename : null
}

export async function getReferencedImageFilenames(type: ImageDirectoryType) {
  const referencedImages = new Set<string>()
  const { studioManager } = await import('../studio-manager')
  const { getPendingImages } = await import('../pending-images')
  const [templates, tasks, studio, pending] = await Promise.all([
    templateManager.getTemplates(true),
    taskManager.getTasks(true),
    studioManager.list(true),
    getPendingImages(true),
  ])
  // Task snapshots and shelf provenance remain references even without a saved template.
  visitBackupImageUrls([templates, tasks, studio], (url) => {
    const filename = getFilenameFromUrl(type, url)
    if (filename) referencedImages.add(filename)
  })
  for (const url of pending) {
    const filename = getFilenameFromUrl(type, url)
    if (filename) referencedImages.add(filename)
  }
  if (type === 'generated') for (const filename of activeGeneratedFiles.keys()) referencedImages.add(filename)
  return referencedImages
}

export async function getGalleryReferences() {
  const { studioManager } = await import('../studio-manager')
  const { getPendingImages } = await import('../pending-images')
  const [templates, tasks, studio, pending] = await Promise.all([
    templateManager.getTemplates(true), taskManager.getTasks(true), studioManager.list(true), getPendingImages(true),
  ])
  const collect = (value: unknown) => {
    const urls = new Set<string>()
    visitBackupImageUrls(value, (url) => {
      urls.add(url.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/api\/static\/(input|generated)\//, '/api/static/images/$1/').split('?')[0].split('#')[0].trim())
    })
    return [...urls]
  }
  const templateUrls = collect(
    sortTemplatesByDefaultOrder(templates).map((template) => ({
      ...template,
      images: Array.isArray(template.images)
        ? [...template.images].reverse()
        : template.images,
    })),
  )
  const taskUrls = collect([tasks, studio])
  return { templateUrls, taskUrls, protectedUrls: [...new Set([...templateUrls, ...taskUrls, ...pending, ...[...activeGeneratedFiles.keys()].map((filename) => `${GENERATED_IMAGES_API_PATH}/${filename}`)])] }
}

export async function deleteImageFile(
  type: ImageDirectoryType,
  filename: string,
) {
  const filePath = imageSourcePath(type, filename)
  if (!filePath) throw new Error('Invalid image filename')
  const thumbPath = getThumbnailPath(type, filename)
  imageInfoCache.delete(`${type}/${filename}`)
  const cachedDir = directoryFileCaches.get(type)
  if (cachedDir) {
    cachedDir.mtimeByFile.delete(filename)
    cachedDir.dirMtimeMs = -1
    cachedDir.revision = -1
  }
  await withThumbnailLock(thumbPath, async () => {
    await unlinkIfPresent(filePath)
    if (type === 'generated') {
      await withThumbnailLock(previewPath(filename), async () => {
        for (const extension of ['.png', '.webp'])
          await unlinkIfPresent(path.join(THUMB_IMAGES_DIR, 'preview', filename + extension))
      })
    }
    // Include old caches left by switching between Sharp and FFmpeg.
    for (const extension of ['.jpg', '.webp'])
      await unlinkIfPresent(
        path.join(
          path.dirname(thumbPath),
          `${path.parse(thumbPath).name}${extension}`,
        ),
      )
  })
}

async function unlinkIfPresent(filename: string) {
  await fs.unlink(filename).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
}

const THUMBNAIL_SWEEP_INTERVAL = 6 * 60 * 60 * 1000
const TEMP_THUMBNAIL_MAX_AGE = 24 * 60 * 60 * 1000
const TEMP_THUMBNAIL_PATTERN =
  /^(.*\.(?:jpg|webp|png))\.[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.(?:jpg|webp|png)$/i
let thumbnailSweep: Promise<{ removed: number }> | undefined

/** Only cache files are removed. Original images and task records are untouched. */
export function cleanupThumbnailCache(): Promise<{ removed: number }> {
  if (thumbnailSweep) return thumbnailSweep
  thumbnailSweep = sweepThumbnailCache().finally(() => {
    thumbnailSweep = undefined
  })
  return thumbnailSweep
}

function isCacheFile(category: string, name: string) {
  return category === 'preview' ? /\.(png|webp)$/i.test(name) : /\.(jpg|webp)$/i.test(name)
}

async function sweepThumbnailCategory(
  category: ImageDirectoryType | CustomThumbnailCategory | 'preview',
  sourceDir: string,
  requireSourceDir: boolean,
) {
  let removed = 0
  const thumbDir = path.join(THUMB_IMAGES_DIR, category)
  if (!(await fs.pathExists(thumbDir))) return 0
  let sourceDirectoryMtime: number
  try {
    sourceDirectoryMtime = (await fs.stat(sourceDir)).mtimeMs
  } catch (error: any) {
    if (!requireSourceDir && error?.code === 'ENOENT') return 0
    throw error
  }
  const sources = await fs.readdir(sourceDir)
  const sourceKey = (name: string) => category === 'preview' ? name : path.parse(name).name
  const sourceStems = new Set(sources.map(sourceKey))
  const entries = await fs.readdir(thumbDir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const temporary = TEMP_THUMBNAIL_PATTERN.exec(entry.name)
    if (!temporary && !isCacheFile(category, entry.name)) continue
    const cacheName = temporary?.[1] ?? entry.name
    const stem = path.parse(cacheName).name
    if (!temporary && sourceStems.has(stem)) continue
    const cachePath = path.join(thumbDir, cacheName)
    const key = path.join(thumbDir, stem)
    // Do not wait for or disturb an active/queued image operation.
    if (thumbnailLocks.has(key) || thumbnailJobs.has(cachePath)) continue
    await withThumbnailLock(cachePath, async () => {
      const target = path.join(thumbDir, entry.name)
      const stat = await fs.lstat(target).catch((error) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (!stat?.isFile()) return
      if (temporary && Date.now() - stat.mtimeMs < TEMP_THUMBNAIL_MAX_AGE)
        return
      // A source may have been restored since the directory snapshot. Refresh
      // only when its directory changes, not once for every orphan thumbnail.
      const currentSourceStat = await fs.stat(sourceDir)
      if (currentSourceStat.mtimeMs !== sourceDirectoryMtime) {
        sourceStems.clear()
        for (const name of await fs.readdir(sourceDir))
          sourceStems.add(sourceKey(name))
        sourceDirectoryMtime = currentSourceStat.mtimeMs
      }
      if (!temporary && sourceStems.has(stem)) return
      await unlinkIfPresent(target)
      removed++
    })
  }
  return removed
}

async function sweepThumbnailCache() {
  let removed = 0
  for (const type of ['generated', 'input'] as const) {
    // Fail closed if the primary source directory is unavailable (e.g. disconnected disk).
    removed += await sweepThumbnailCategory(type, getImageDirectory(type), true)
  }
  removed += await sweepThumbnailCategory('preview', GENERATED_IMAGES_DIR, true)
  removed += await sweepThumbnailCategory(
    'studio',
    path.join(getDataDir(), 'studio', 'files'),
    false,
  )
  removed += await sweepThumbnailCategory(
    'character-card',
    path.join(getDataDir(), 'character-cards'),
    false,
  )
  return { removed }
}

let thumbnailMaintenanceTimer: ReturnType<typeof setTimeout> | undefined

let thumbnailRebuild: ThumbnailCacheStatus = {
  state: 'idle',
  phase: 'clearing',
  total: 0,
  processed: 0,
  regenerated: 0,
  failed: 0,
  skipped: 0,
  removed: 0,
}

export function getThumbnailCacheStatus(): ThumbnailCacheStatus {
  return { ...thumbnailRebuild }
}

/** Idempotent while running, including requests from another settings window. */
export function startThumbnailCacheRebuild(): ThumbnailCacheStatus {
  if (thumbnailRebuild.state === 'running') return getThumbnailCacheStatus()
  const job: ThumbnailCacheStatus = {
    id: crypto.randomUUID(),
    state: 'running',
    phase: 'clearing',
    total: 0,
    processed: 0,
    regenerated: 0,
    failed: 0,
    skipped: 0,
    removed: 0,
  }
  thumbnailRebuild = job
  void rebuildThumbnailCache(job)
    .then(() => {
      job.state = 'completed'
    })
    .catch((error) => {
      job.state = 'failed'
      job.error = '缩略图缓存重建失败，请检查服务日志'
      console.error('Thumbnail cache rebuild failed:', error)
    })
  return getThumbnailCacheStatus()
}

async function rebuildThumbnailCache(job: ThumbnailCacheStatus) {
  const plans: {
    category: ImageDirectoryType | CustomThumbnailCategory
    source: string
    filename: string
  }[] = []
  // Read primary source directories before deleting any cache. An unavailable disk
  // is an error, never an empty library. Do not follow symlinks or recurse.
  for (const type of ['generated', 'input'] as const) {
    const dir = getImageDirectory(type)
    for (const file of await fs.readdir(dir, { withFileTypes: true })) {
      if (
        file.isFile() &&
        /\.(png|jpe?g|webp|avif|tiff?|bmp)$/i.test(file.name)
      )
        plans.push({
          category: type,
          source: path.join(dir, file.name),
          filename: file.name,
        })
    }
  }
  for (const [category, dir] of [
    ['studio', path.join(getDataDir(), 'studio', 'files')],
    ['character-card', path.join(getDataDir(), 'character-cards')],
  ] as const) {
    if (!(await fs.pathExists(dir))) continue
    for (const file of await fs.readdir(dir, { withFileTypes: true })) {
      if (
        file.isFile() &&
        /\.(png|jpe?g|webp|avif|tiff?|bmp)$/i.test(file.name)
      )
        plans.push({
          category,
          source: path.join(dir, file.name),
          filename: file.name,
        })
    }
  }
  job.total = plans.length
  for (const category of [
    'generated',
    'input',
    'studio',
    'character-card',
    'preview',
  ] as const) {
    const directory = path.join(THUMB_IMAGES_DIR, category)
    if (!(await fs.pathExists(directory))) continue
    for (const file of await fs.readdir(directory, { withFileTypes: true })) {
      if (!file.isFile() || !isCacheFile(category, file.name)) continue
      const target = path.join(directory, file.name)
      const cacheName = TEMP_THUMBNAIL_PATTERN.exec(file.name)?.[1] ?? file.name
      await withThumbnailLock(path.join(directory, cacheName), async () => {
        if (
          !(
            await fs.lstat(target).catch((error) => {
              if (error.code === 'ENOENT') return null
              throw error
            })
          )?.isFile()
        )
          return
        await unlinkIfPresent(target)
        job.removed++
      })
    }
  }
  job.phase = 'rebuilding'
  // Process one source at a time on both backends. No image buffers accumulate
  // in a job queue, and existing FFmpeg concurrency limits still apply.
  for (const { category, source, filename } of plans) {
    const thumbnail = getThumbnailPath(category, filename)
    await withThumbnailLock(thumbnail, async () => {
      if (!(await fs.pathExists(source))) {
        job.skipped++
        return
      }
      // A viewer may have warmed this cache during the clearing phase.
      await unlinkIfPresent(thumbnail)
      if (await writeThumbnail(source, thumbnail)) job.regenerated++
      else job.failed++
    })
    job.processed++
  }
}

/** One delayed startup sweep, then six hours after each completed sweep. */
export function startThumbnailCacheMaintenance() {
  if (thumbnailMaintenanceTimer) return
  const schedule = (delay: number) => {
    thumbnailMaintenanceTimer = setTimeout(async () => {
      try {
        await cleanupThumbnailCache()
      } catch (error) {
        console.error('Thumbnail cache maintenance failed:', error)
      } finally {
        schedule(THUMBNAIL_SWEEP_INTERVAL)
      }
    }, delay)
    thumbnailMaintenanceTimer.unref()
  }
  schedule(60 * 1000)
}

export async function deleteUnreferencedImages(
  options: DeleteUnreferencedImagesOptions,
) {
  return withImageLifecycle(() => deleteUnreferencedImagesUnlocked(options))
}

export async function deleteUnreferencedImagesUnlocked(
  options: DeleteUnreferencedImagesOptions,
) {
  const { type, urls } = options
  const referencedImages = await getReferencedImageFilenames(type)
  const targetDir = getImageDirectory(type)
  const targetFilenames = new Set<string>()

  if (Array.isArray(urls)) {
    for (const url of urls) {
      const filename = getFilenameFromUrl(type, url)
      if (filename) {
        targetFilenames.add(filename)
      }
    }
  } else {
    const entries = await fs.readdir(targetDir, { withFileTypes: true })

    for (const entry of entries) {
      if (entry.isFile()) {
        targetFilenames.add(entry.name)
      } else if (entry.isSymbolicLink()) {
        const stat = await fs.stat(path.join(targetDir, entry.name)).catch(() => null)
        if (stat?.isFile()) {
          targetFilenames.add(entry.name)
        }
      }
    }
  }

  let deletedCount = 0
  let skippedCount = 0

  for (const filename of targetFilenames) {
    if (referencedImages.has(filename)) {
      skippedCount++
      continue
    }

    await deleteImageFile(type, filename)
    deletedCount++
  }

  if (deletedCount) publishResource('images')
  return { deletedCount, skippedCount }
}

interface DirectoryFileCache {
  dirMtimeMs: number
  revision: number
  mtimeByFile: Map<string, number>
  list: ListedImageInfo[]
}
const directoryFileCaches = new Map<ImageDirectoryType, DirectoryFileCache>()
const directoryScanInflight = new Map<
  ImageDirectoryType,
  Promise<ListedImageInfo[]>
>()
const DIRECTORY_STAT_CONCURRENCY = 16

async function getFilesInfo(
  dir: string,
  apiPath: string,
  type: ImageDirectoryType,
): Promise<ListedImageInfo[]> {
  const dirStat = await fs.stat(dir).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!dirStat) {
    directoryFileCaches.delete(type)
    return []
  }
  const revision = resourceRevision('images')
  const cached = directoryFileCaches.get(type)
  if (
    cached &&
    cached.dirMtimeMs === dirStat.mtimeMs &&
    cached.revision === revision
  ) {
    return cached.list
  }

  const inflight = directoryScanInflight.get(type)
  if (inflight) return inflight

  const scanPromise = (async () => {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    const prevMtimeByFile = directoryFileCaches.get(type)?.mtimeByFile
    const nextMtimeByFile = new Map<string, number>()
    const info: ListedImageInfo[] = []
    const pendingStats: Array<{ name: string }> = []

    for (const entry of entries) {
      if (entry.isFile()) {
        const knownMtime = prevMtimeByFile?.get(entry.name)
        if (knownMtime !== undefined) {
          nextMtimeByFile.set(entry.name, knownMtime)
          info.push({
            url: `${apiPath}/${entry.name}`,
            type,
            createdAt: knownMtime,
          })
        } else {
          pendingStats.push({ name: entry.name })
        }
      } else if (entry.isSymbolicLink()) {
        pendingStats.push({ name: entry.name })
      }
    }

    for (
      let offset = 0;
      offset < pendingStats.length;
      offset += DIRECTORY_STAT_CONCURRENCY
    ) {
      const batch = pendingStats.slice(
        offset,
        offset + DIRECTORY_STAT_CONCURRENCY,
      )
      const results = await Promise.all(
        batch.map(async ({ name }) => {
          const stat = await fs.stat(path.join(dir, name)).catch(() => null)
          return stat?.isFile() ? { name, createdAt: stat.mtimeMs } : null
        }),
      )
      for (const item of results) {
        if (!item) continue
        nextMtimeByFile.set(item.name, item.createdAt)
        info.push({
          url: `${apiPath}/${item.name}`,
          type,
          createdAt: item.createdAt,
        })
      }
    }

    directoryFileCaches.set(type, {
      dirMtimeMs: dirStat.mtimeMs,
      revision,
      mtimeByFile: nextMtimeByFile,
      list: info,
    })
    return info
  })()

  directoryScanInflight.set(type, scanPromise)
  try {
    return await scanPromise
  } finally {
    if (directoryScanInflight.get(type) === scanPromise) {
      directoryScanInflight.delete(type)
    }
  }
}

export async function listImages() {
  const [generatedInfo, inputInfo] = await Promise.all([
    getFilesInfo(GENERATED_IMAGES_DIR, GENERATED_IMAGES_API_PATH, 'generated'),
    getFilesInfo(INPUT_IMAGES_DIR, INPUT_IMAGES_API_PATH, 'input'),
  ])

  return [...generatedInfo, ...inputInfo].sort(
    (a, b) => b.createdAt - a.createdAt,
  )
}
