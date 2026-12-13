import { t } from '../i18n'
import { imageBlobToUploadBlob } from './image'

interface UploadOptions {
  maxDimension?: number
  onPrepared?: (blob: Blob) => void
}

// Queue the producer itself. Unstarted jobs hold File handles or URLs, never
// expanded data URLs, raster canvases, or downloaded copies of large files.
let tail = Promise.resolve()

function enqueue(upload: () => Promise<string>) {
  const result = tail.then(upload)
  tail = result.then(() => {}, () => {})
  return result
}

async function readResult(response: Response) {
  const data = await response.json()
  if (!response.ok || !data.success || typeof data.url !== 'string') {
    throw new Error(t(data.error || '图片上传失败'))
  }
  return data.url as string
}

async function sendBlob(file: Blob, options?: UploadOptions) {
  const blob = await imageBlobToUploadBlob(file)
  if (blob.size > 16 * 1024 * 1024)
    throw new Error(t('图片过大，请上传不超过 16 MiB 的图片'))
  options?.onPrepared?.(blob)
  const query = options?.maxDimension === undefined
    ? '' : `?maxDimension=${options.maxDimension}`
  return readResult(await fetch('/api/static/images/upload-binary' + query, {
    method: 'POST',
    body: blob,
  }))
}

export function uploadInputImageFile(file: Blob, options?: UploadOptions) {
  return enqueue(() => sendBlob(file, options))
}

// The shared canvas editor exports a data URL. Decode it locally before upload.
export function uploadInputImageBase64(dataUrl: string, options?: UploadOptions) {
  return enqueue(async () => {
    if (!dataUrl.startsWith('data:image/')) throw new Error(t('图片读取失败'))
    return sendBlob(await (await fetch(dataUrl)).blob(), options)
  })
}

function localSource(url: string) {
  const parsed = new URL(url, window.location.href)
  if (parsed.origin !== window.location.origin || parsed.search) return
  const image = /^\/api\/static\/(?:images\/)?(generated|input)\/([a-z0-9_-]+\.(?:png|jpe?g))$/i.exec(parsed.pathname)
  if (image) return { source: image[1], id: image[2] }
  const studio = /^\/api\/studio\/items\/([a-f0-9-]{36})\/file$/i.exec(parsed.pathname)
  if (studio) return { source: 'studio', id: studio[1] }
}

export function uploadInputImageFromUrl(url: string, options?: UploadOptions) {
  return enqueue(async () => {
    const local = localSource(url)
    if (local) {
      const response = await fetch('/api/static/images/from-local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...local, maxDimension: options?.maxDimension }),
      })
      if (response.status !== 415) return readResult(response)
    }
    // Keep browser rasterization for SVG, animations and formats that the
    // router's FFmpeg may not support. Never send an external URL to the server.
    const response = await fetch(url)
    if (!response.ok) throw new Error(t('图片下载失败'))
    return sendBlob(await response.blob(), options)
  })
}
