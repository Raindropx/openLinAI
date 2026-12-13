import { execFile, spawn } from 'child_process'
import { Readable, type Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'util'
import zlib from 'zlib'
import fs from 'fs-extra'

const execFileAsync = promisify(execFile)
const deflateAsync = promisify(zlib.deflate)

export const IMAGE_MAX_DIMENSION = 1600
export const IMAGE_COMPRESS_QUALITY = 60
export const THUMB_SIZE = 200
export const PREVIEW_MAX_DIMENSION = 960
const THUMB_COMPRESS_QUALITY = 40
const IMAGE_MAX_INPUT_PIXELS = 40_000_000

// ffmpeg 精简版通常不带 libwebp，但内置 mjpeg 编码器；走 JPEG 路线。
// mjpeg 的 -q:v 范围 1-31，越小质量越好（2≈无损，5 高，12 中等）。
const FFMPEG_JPEG_QUALITY_UPLOAD = 5
const FFMPEG_JPEG_QUALITY_THUMB = 12
// 路由器默认串行处理；内存充裕时可通过环境变量调高，最多 4 路。
const configuredFfmpegConcurrency = Number.parseInt(
  process.env.IMAGE_FFMPEG_CONCURRENCY || '',
  10,
)
const FFMPEG_MAX_CONCURRENCY = Math.max(
  1,
  Math.min(
    4,
    Number.isFinite(configuredFfmpegConcurrency)
      ? configuredFfmpegConcurrency
      : 1,
  ),
)
let activeFfmpegTasks = 0
interface QueuedFfmpegWaiter {
  run: () => void
  cancel: () => void
}
const ffmpegHighPriorityQueue: QueuedFfmpegWaiter[] = []
const ffmpegTaskQueue: QueuedFfmpegWaiter[] = []

type ImageBackend = 'sharp' | 'ffmpeg'

/**
 * 图像处理后端。默认使用 sharp（PC 开发，速度快、输出 webp、依赖原生模块）；
 * 在 OpenWrt 等 musl 环境下设置 IMAGE_BACKEND=ffmpeg 改用系统 ffmpeg
 * （输出 jpeg、无需原生模块、打包产物自包含）。
 */
function getBackend(): ImageBackend {
  return process.env.IMAGE_BACKEND === 'ffmpeg' ? 'ffmpeg' : 'sharp'
}

/**
 * ffmpeg 可执行文件路径。procd 等服务环境 PATH 通常不含 /opt/bin，
 * 因此允许通过 FFMPEG_BIN 指定绝对路径（如 /opt/bin/ffmpeg）。
 * PC 上默认 'ffmpeg'，靠 PATH 解析。
 */
function getFfmpegBin(): string {
  return process.env.FFMPEG_BIN || 'ffmpeg'
}

function makeAbortError(signal: AbortSignal): Error {
  const reason = signal.reason
  if (reason instanceof Error) return reason
  const err = new Error('Image processing aborted')
  err.name = 'AbortError'
  return err
}

async function withFfmpegSlot<T>(
  task: () => Promise<T>,
  priority = false,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw makeAbortError(signal)
  }
  if (activeFfmpegTasks >= FFMPEG_MAX_CONCURRENCY) {
    const queue = priority ? ffmpegHighPriorityQueue : ffmpegTaskQueue
    await new Promise<void>((resolve, reject) => {
      const waiter: QueuedFfmpegWaiter = {
        run: () => {
          signal?.removeEventListener('abort', waiter.cancel)
          resolve()
        },
        cancel: () => {
          const idx = queue.indexOf(waiter)
          if (idx !== -1) queue.splice(idx, 1)
          signal?.removeEventListener('abort', waiter.cancel)
          reject(makeAbortError(signal!))
        },
      }
      signal?.addEventListener('abort', waiter.cancel, { once: true })
      queue.push(waiter)
    })
  } else {
    activeFfmpegTasks += 1
  }

  try {
    return await task()
  } finally {
    const nextTask =
      ffmpegHighPriorityQueue.shift() ?? ffmpegTaskQueue.shift()
    if (nextTask) {
      nextTask.run()
    } else {
      activeFfmpegTasks -= 1
    }
  }
}

/** 缩放后将透明区域合成白底，再交给不支持 Alpha 的 MJPEG 编码器。 */
function buildJpegFilter(scaleFilter: string): string {
  return [
    `[0:v]${scaleFilter},format=rgba,split=2[foreground][background]`,
    '[background]drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:replace=1[white]',
    '[white][foreground]overlay=shortest=1:format=rgb,format=yuvj420p[output]',
  ].join(';')
}

/** 当前后端产出的文件后缀，供 static 层命名/查表使用。 */
export function getImageOutputExtension(): string {
  return getBackend() === 'ffmpeg' ? '.jpg' : '.webp'
}

/** 当前后端产出的 MIME，供缩略图响应使用。 */
export function getImageOutputMimeType(): string {
  return getBackend() === 'ffmpeg' ? 'image/jpeg' : 'image/webp'
}

/**
 * 以 stdin 喂入 buffer、收集 stdout 的方式运行 ffmpeg。
 * （异步 execFile 不支持 input 选项，必须手动写 stdin。）
 */
function runFfmpegStdin(input: Buffer, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(getFfmpegBin(), args, {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const chunks: Buffer[] = []
    let stderr = ''
    let settled = false

    // 超时保护：损坏图片可能导致 ffmpeg 挂起
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      if (!settled) {
        settled = true
        reject(new Error('ffmpeg timed out after 30s'))
      }
    }, 30000)

    child.stdout.on('data', (c: Buffer) => chunks.push(c))
    child.stderr.on('data', (c: Buffer) => {
      stderr += c.toString()
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (settled) return
      if (code !== 0) {
        settled = true
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr}`))
      } else {
        settled = true
        resolve(Buffer.concat(chunks))
      }
    })
    child.stdin.on('error', (err) => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    child.stdin.end(input)
  })
}

function runQueuedFfmpegStdin(input: Buffer, args: string[]): Promise<Buffer> {
  return withFfmpegSlot(() => runFfmpegStdin(input, args), true)
}

/**
 * 压缩上传的参考图：等比缩放到最长边不超过 IMAGE_MAX_DIMENSION（不放大）。
 * sharp 输出 webp；ffmpeg 输出 jpeg（精简版无 libwebp）。
 */
export async function compressUploadImage(
  buffer: Buffer,
  maxDimension = IMAGE_MAX_DIMENSION,
): Promise<Buffer> {
  if (getBackend() === 'ffmpeg') {
    return runQueuedFfmpegStdin(buffer, uploadFfmpegArgs(maxDimension))
  }
  return (await uploadSharp(maxDimension, buffer)).toBuffer()
}

async function uploadSharp(maxDimension: number, buffer?: Buffer) {
  const sharp = (await import('sharp')).default
  const options = { limitInputPixels: IMAGE_MAX_INPUT_PIXELS }
  const encoder = buffer ? sharp(buffer, options) : sharp(options)
  return encoder
    .resize(maxDimension, maxDimension, {
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: IMAGE_COMPRESS_QUALITY })
}

/** Open the source only when its encoder is ready. Pipeline propagates backpressure
 * and cancels the request/file stream on disconnect or a failed conversion. */
export async function compressUploadStream(
  openSource: () => Readable,
  validate: Transform,
  maxDimension = IMAGE_MAX_DIMENSION,
  signal?: AbortSignal,
): Promise<Buffer> {
  signal?.throwIfAborted()
  if (getBackend() !== 'ffmpeg') {
    const encoder = await uploadSharp(maxDimension)
    const chunks: Buffer[] = []
    await pipeline(openSource(), validate, encoder, async (output) => {
      for await (const chunk of output) chunks.push(chunk)
    }, { signal })
    return Buffer.concat(chunks)
  }

  return withFfmpegSlot(async () => {
    const source = openSource()
    const child = spawn(getFfmpegBin(), uploadFfmpegArgs(maxDimension), {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    })
    const chunks: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    const done = new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code) => {
        if (code === 0) resolve()
        else reject(new Error('图片处理失败'))
      })
    })
    const abort = () => { child.kill('SIGKILL') }
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(abort, 30000)
    try {
      await Promise.all([pipeline(source, validate, child.stdin, { signal }), done])
      signal?.throwIfAborted()
      if (!chunks.length) throw new Error('图片处理失败')
      return Buffer.concat(chunks)
    } catch (error) {
      source.destroy()
      abort()
      await done.catch(() => {})
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }, true, signal)
}

/**
 * 将图片等比缩放并居中裁切到指定尺寸，供要求固定宽高的上游 img2img 接口使用。
 * OpenWrt 使用 ffmpeg 输出 JPEG；桌面环境使用按需加载的 sharp 输出 PNG。
 */
export async function resizeImageToExactDimensions(
  buffer: Buffer,
  width: number,
  height: number,
): Promise<Buffer> {
  if (getBackend() === 'ffmpeg') {
    return runQueuedFfmpegStdin(buffer, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-max_pixels',
      String(IMAGE_MAX_INPUT_PIXELS),
      '-i',
      'pipe:0',
      '-filter_complex',
      buildJpegFilter(
        `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`,
      ),
      '-map',
      '[output]',
      '-frames:v',
      '1',
      '-c:v',
      'mjpeg',
      '-q:v',
      String(FFMPEG_JPEG_QUALITY_UPLOAD),
      '-f',
      'image2pipe',
      'pipe:1',
    ])
  }

  const sharp = (await import('sharp')).default
  return sharp(buffer, { limitInputPixels: IMAGE_MAX_INPUT_PIXELS })
    .resize(width, height, { fit: 'cover', position: 'centre' })
    .png()
    .toBuffer()
}

/** Crop a selected image region and scale it to a provider-valid inpaint canvas. */
export async function cropAndResizeImage(
  buffer: Buffer,
  left: number,
  top: number,
  size: number,
  targetSize: number,
): Promise<Buffer> {
  if (getBackend() === 'ffmpeg') {
    return runQueuedFfmpegStdin(buffer, [
      '-hide_banner', '-loglevel', 'error', '-max_pixels', String(IMAGE_MAX_INPUT_PIXELS),
      '-i', 'pipe:0',
      '-vf', `crop=${size}:${size}:${left}:${top},scale=${targetSize}:${targetSize},format=yuvj420p`,
      '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', String(FFMPEG_JPEG_QUALITY_UPLOAD),
      '-f', 'image2pipe', 'pipe:1',
    ])
  }
  const sharp = (await import('sharp')).default
  return sharp(buffer, { limitInputPixels: IMAGE_MAX_INPUT_PIXELS })
    .extract({ left, top, width: size, height: size })
    .resize(targetSize, targetSize)
    .png()
    .toBuffer()
}

/** Decode PNG or JPEG into RGBA without requiring Sharp on OpenWrt. */
export async function decodeImageRgba(
  buffer: Buffer,
  width: number,
  height: number,
): Promise<Buffer> {
  const rgba = getBackend() === 'ffmpeg'
    ? await runQueuedFfmpegStdin(buffer, [
        '-hide_banner', '-loglevel', 'error', '-max_pixels', String(IMAGE_MAX_INPUT_PIXELS),
        '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'rgba',
        '-f', 'rawvideo', 'pipe:1',
      ])
    : await (await import('sharp')).default(buffer, { limitInputPixels: IMAGE_MAX_INPUT_PIXELS })
        .ensureAlpha().raw().toBuffer()
  if (rgba.length !== width * height * 4)
    throw new Error('局部重绘图片尺寸与请求不一致')
  return rgba
}

/** NovelAI precise reference expects one of three fixed canvases with black padding. */
export async function padImageToExactDimensions(
  buffer: Buffer,
  width: number,
  height: number,
): Promise<Buffer> {
  if (getBackend() === 'ffmpeg') {
    return runQueuedFfmpegStdin(buffer, [
      '-hide_banner', '-loglevel', 'error', '-max_pixels', String(IMAGE_MAX_INPUT_PIXELS),
      '-i', 'pipe:0',
      '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,format=yuvj420p`,
      '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', String(FFMPEG_JPEG_QUALITY_UPLOAD),
      '-f', 'image2pipe', 'pipe:1',
    ])
  }
  const sharp = (await import('sharp')).default
  return sharp(buffer, { limitInputPixels: IMAGE_MAX_INPUT_PIXELS })
    .resize(width, height, { fit: 'contain', background: '#000000' })
    .png()
    .toBuffer()
}

function uploadFfmpegArgs(maxDimension: number) {
  // 用原图尺寸与上限的较小值作为缩放框，确保只缩小、不放大。
  const scaleFilter =
    `scale='min(iw,${maxDimension})':` +
    `'min(ih,${maxDimension})':force_original_aspect_ratio=decrease`
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-max_pixels',
    String(IMAGE_MAX_INPUT_PIXELS),
    '-i',
    'pipe:0',
    '-filter_complex',
    buildJpegFilter(scaleFilter),
    '-map',
    '[output]',
    '-frames:v',
    '1',
    '-c:v',
    'mjpeg',
    '-q:v',
    String(FFMPEG_JPEG_QUALITY_UPLOAD),
    '-f',
    'image2pipe',
    'pipe:1',
  ]
}

let fallbackCrcTable: Uint32Array | undefined

function computeCrc32(chunk: Buffer, initial?: number): number {
  const nativeCrc32 = (
    zlib as typeof zlib & { crc32?: (data: Buffer, value?: number) => number }
  ).crc32
  if (typeof nativeCrc32 === 'function') {
    return nativeCrc32(chunk, initial) >>> 0
  }
  if (!fallbackCrcTable) {
    fallbackCrcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      }
      fallbackCrcTable[n] = c >>> 0
    }
  }
  let crc = initial === undefined ? 0xffffffff : (initial ^ 0xffffffff) >>> 0
  for (let i = 0; i < chunk.length; i += 1) {
    crc = fallbackCrcTable[(crc ^ chunk[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'ascii')
  const out = Buffer.allocUnsafe(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  typeBytes.copy(out, 4)
  if (data.length > 0) data.copy(out, 8)
  const crc = computeCrc32(data, computeCrc32(typeBytes))
  out.writeUInt32BE(crc, 8 + data.length)
  return out
}

/**
 * Offload RGBA -> PNG compression to libuv's native zlib worker threadpool
 * with Sub (1) scanline filtering, avoiding pngjs's multi-buffer synchronous JS filter pass.
 */
export async function encodeRgbaToPng(
  rgba: Buffer,
  width: number,
  height: number,
): Promise<Buffer> {
  if (rgba.length !== width * height * 4) {
    throw new Error('RGBA 缓冲区长度与图片宽高不匹配')
  }
  const stride = width * 4
  const rawScanlines = Buffer.allocUnsafe((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const srcRow = y * stride
    const dstRow = y * (stride + 1)
    rawScanlines[dstRow] = 1 // Sub filter
    for (let i = 0; i < 4; i += 1) {
      rawScanlines[dstRow + 1 + i] = rgba[srcRow + i]
    }
    for (let i = 4; i < stride; i += 1) {
      rawScanlines[dstRow + 1 + i] = (rgba[srcRow + i] - rgba[srcRow + i - 4]) & 0xff
    }
  }
  const compressed = await deflateAsync(rawScanlines, { level: 6 })
  const ihdr = Buffer.allocUnsafe(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ])
}

/** The router's MJPEG thumbnails flatten transparency. Encode scaled RGBA
 * with zlib instead, so the FFmpeg build needs neither WebP nor PNG encoding. */
export async function generatePreviewFile(
  sourcePath: string,
  destination: string,
  dimensions: { width: number; height: number },
  signal?: AbortSignal,
) {
  const limit = PREVIEW_MAX_DIMENSION
  if (getBackend() === 'ffmpeg') {
    const scale = Math.min(1, limit / Math.max(dimensions.width, dimensions.height))
    const width = Math.max(1, Math.round(dimensions.width * scale))
    const height = Math.max(1, Math.round(dimensions.height * scale))
    return withFfmpegSlot(async () => {
      const { stdout } = await execFileAsync(getFfmpegBin(), [
        '-hide_banner', '-loglevel', 'error', '-max_pixels', String(IMAGE_MAX_INPUT_PIXELS),
        '-i', sourcePath, '-vf', `scale=${width}:${height},format=rgba`,
        '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
      ], { encoding: 'buffer', maxBuffer: limit * limit * 4, timeout: 30000, signal })
      await fs.writeFile(destination, await encodeRgbaToPng(stdout, width, height))
    }, false, signal)
  }
  const sharp = (await import('sharp')).default
  await sharp(sourcePath, { limitInputPixels: IMAGE_MAX_INPUT_PIXELS })
    .rotate()
    .resize(limit, limit, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 })
    .toFile(destination)
}

/**
 * 生成缩略图文件：短边缩放到 THUMB_SIZE，写入 thumbPath。
 * 无法读取尺寸或编码失败时不写入文件，由调用方按文件是否存在判断。
 */
export async function generateThumbnailFile(
  sourcePath: string,
  thumbPath: string,
  signal?: AbortSignal,
): Promise<void> {
  if (getBackend() === 'ffmpeg') {
    await generateThumbnailWithFfmpeg(sourcePath, thumbPath, signal)
    return
  }
  if (signal?.aborted) throw makeAbortError(signal)
  const sharp = (await import('sharp')).default
  const thumbBuffer = await sharp(sourcePath, {
    limitInputPixels: IMAGE_MAX_INPUT_PIXELS,
  })
    .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'outside' })
    .webp({ quality: THUMB_COMPRESS_QUALITY })
    .toBuffer()
  await fs.writeFile(thumbPath, thumbBuffer)
}

async function generateThumbnailWithFfmpeg(
  sourcePath: string,
  thumbPath: string,
  signal?: AbortSignal,
): Promise<void> {
  // 短边缩放到 THUMB_SIZE：横图 (iw>ih) 时 h=THUMB_SIZE、w 自适应；竖图反之。
  // 单引号保护表达式内的逗号不被当作滤镜链分隔符。
  const scaleFilter = `scale='if(gt(iw,ih),-2,${THUMB_SIZE})':'if(gt(iw,ih),${THUMB_SIZE},-2)'`
  await withFfmpegSlot(
    () =>
      execFileAsync(
        getFfmpegBin(),
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-max_pixels',
          String(IMAGE_MAX_INPUT_PIXELS),
          '-i',
          sourcePath,
          '-filter_complex',
          buildJpegFilter(scaleFilter),
          '-map',
          '[output]',
          '-frames:v',
          '1',
          '-c:v',
          'mjpeg',
          '-q:v',
          String(FFMPEG_JPEG_QUALITY_THUMB),
          thumbPath,
        ],
        { timeout: 30000 },
      ),
    false,
    signal,
  )
}
