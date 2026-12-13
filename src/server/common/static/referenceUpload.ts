import { open, lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import {
  GENERATED_IMAGES_DIR,
  INPUT_IMAGES_DIR,
  IMAGE_UPLOAD_MAX_BYTES,
  ImageUploadTooLargeError,
  saveInputImage,
} from './index'
import { compressUploadStream } from './imageProcessor'

// Serialize before reading the body (including legacy JSON), not just at FFmpeg.
// Keep the wait list bounded when several tabs or devices upload at once.
let tail = Promise.resolve()
let queued = 0

export class UploadBusyError extends Error {}
export class BrowserConversionRequired extends Error {}

export async function withReferenceUpload<T>(action: () => Promise<T>) {
  if (queued >= 32) throw new UploadBusyError('图片上传失败')
  queued++
  const previous = tail
  let release!: () => void
  tail = new Promise<void>((resolve) => { release = resolve })
  try {
    await previous
    return await action()
  } finally {
    queued--
    release()
  }
}

function imageValidator() {
  let bytes = 0
  // Hold just the signature until it is complete, even for chunked requests.
  const header = Buffer.alloc(8)
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const offset = bytes
      bytes += chunk.length
      if (bytes > IMAGE_UPLOAD_MAX_BYTES) return callback(new ImageUploadTooLargeError())
      if (offset < header.length) {
        const copied = chunk.copy(header, offset)
        if (bytes < header.length) return callback()
        const png = header.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        const jpeg = header[0] === 255 && header[1] === 216 && header[2] === 255
        if (!png && !jpeg) return callback(new Error('图片读取失败'))
        this.push(header)
        return callback(null, chunk.subarray(copied))
      }
      callback(null, chunk)
    },
    flush(callback) {
      callback(bytes < header.length ? new Error('图片读取失败') : undefined)
    },
  })
}

async function convert(
  source: () => Readable,
  maxDimension?: number,
  signal?: AbortSignal,
) {
  const compressed = await compressUploadStream(source, imageValidator(), maxDimension, signal)
  signal?.throwIfAborted()
  return saveInputImage(compressed)
}

export function uploadBinaryImage(request: Request, maxDimension?: number) {
  if (Number(request.headers.get('content-length')) > IMAGE_UPLOAD_MAX_BYTES)
    throw new ImageUploadTooLargeError()
  const body = request.body
  if (!body) throw new Error('图片读取失败')
  return convert(
    () => Readable.fromWeb(body as ReadableStream<Uint8Array>),
    maxDimension,
    AbortSignal.any([request.signal, AbortSignal.timeout(120_000)]),
  )
}

export type ReferenceSource = 'generated' | 'input' | 'studio'

export async function uploadLocalImage(
  source: ReferenceSource,
  id: string,
  maxDimension?: number,
  signal?: AbortSignal,
) {
  let file: string
  if (source === 'studio') {
    const { studioManager } = await import('../studio-manager')
    const { item, filePath } = await studioManager.backupFile(id)
    if (item.format !== 'png' && item.format !== 'jpeg')
      throw new BrowserConversionRequired()
    file = filePath
  } else {
    if (!/^[a-z0-9_-]+\.(png|jpe?g)$/i.test(id))
      throw new Error('图片不存在或地址无效')
    const root = await realpath(source === 'generated' ? GENERATED_IMAGES_DIR : INPUT_IMAGES_DIR)
    file = path.join(root, id)
    if (!(await lstat(file)).isFile()) throw new Error('图片不存在或地址无效')
  }

  const handle = await open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('图片不存在或地址无效')
    if (stat.size > IMAGE_UPLOAD_MAX_BYTES) throw new ImageUploadTooLargeError()
    return await convert(() => handle.createReadStream({ autoClose: false }), maxDimension, signal)
  } finally {
    await handle.close()
  }
}
