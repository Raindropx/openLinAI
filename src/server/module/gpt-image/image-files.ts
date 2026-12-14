import crypto from 'crypto'
import fs from 'fs-extra'
import { writeGenerationImage } from '../../common/image-lifecycle'
import path from 'path'
import type { GptImageOptions } from '../../../shared/gpt-image-options'
import { encodeSpriteSheetGif } from './sprite-sheet-gif'
import { fetchWithTimeout } from '../utils/fetch'
import { logger } from '../utils/logger'
import {
  embedGenerationMetadata,
  type GenerationImageFormat,
  type GenerationMetadataInput,
} from './generation-metadata'

interface PersistedImageFormat {
  extension: 'jpg' | 'png' | 'webp' | 'gif' | 'avif' | 'tiff' | 'svg'
  metadataFormat: GenerationImageFormat
}

const MIME_FORMATS: Record<string, PersistedImageFormat> = {
  'image/jpeg': { extension: 'jpg', metadataFormat: 'jpeg' },
  'image/jpg': { extension: 'jpg', metadataFormat: 'jpeg' },
  'image/png': { extension: 'png', metadataFormat: 'png' },
  'image/webp': { extension: 'webp', metadataFormat: 'webp' },
  'image/gif': { extension: 'gif', metadataFormat: 'gif' },
  'image/avif': { extension: 'avif', metadataFormat: 'avif' },
  'image/tiff': { extension: 'tiff', metadataFormat: 'tiff' },
  'image/svg+xml': { extension: 'svg', metadataFormat: 'svg' },
}

export function getImageMimeType(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.png':
      return 'image/png'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    case '.avif':
      return 'image/avif'
    case '.tif':
    case '.tiff':
      return 'image/tiff'
    case '.svg':
      return 'image/svg+xml'
    default:
      throw new Error(
        `[服务] Unsupported image format: ${path.extname(filePath) || 'unknown'}`,
      )
  }
}

export async function readImageAsDataUrl(filePath: string): Promise<string> {
  const buffer = await fs.readFile(filePath)
  return `data:${getImageMimeType(filePath)};base64,${buffer.toString('base64')}`
}

function detectImageFormat(
  buffer: Buffer,
  mimeHint?: string | null,
): PersistedImageFormat | null {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return MIME_FORMATS['image/jpeg']
  }

  if (
    buffer.length >= 8 &&
    buffer
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return MIME_FORMATS['image/png']
  }

  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return MIME_FORMATS['image/webp']
  }

  if (buffer.length >= 6) {
    const signature = buffer.toString('ascii', 0, 6)
    if (signature === 'GIF87a' || signature === 'GIF89a') {
      return MIME_FORMATS['image/gif']
    }
  }

  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 4, 8) === 'ftyp' &&
    ['avif', 'avis'].includes(buffer.toString('ascii', 8, 12))
  ) {
    return MIME_FORMATS['image/avif']
  }

  if (
    buffer.length >= 4 &&
    (buffer.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0x00])) ||
      buffer.subarray(0, 4).equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2a])))
  ) {
    return MIME_FORMATS['image/tiff']
  }

  if (isSvgImage(buffer)) {
    return MIME_FORMATS['image/svg+xml']
  }

  const normalizedMime = mimeHint?.split(';', 1)[0].trim().toLowerCase()
  if (normalizedMime && MIME_FORMATS[normalizedMime]) {
    return MIME_FORMATS[normalizedMime]
  }

  return null
}

export function isSvgImage(buffer: Buffer) {
  const prefix = buffer.subarray(0, 4096).toString('utf8').trimStart()
  return /^(?:<\?xml[^?]*\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE\s+svg[^>]*>\s*)*<svg\b/i.test(prefix)
}

/** 清除 SVG 中可能在同源站点执行脚本或加载外部资源的内容。 */
export function sanitizeSvg(buffer: Buffer): Buffer {
  let svg = buffer.toString('utf8')
  svg = svg
    .replace(/<!DOCTYPE\s+svg[^>]*>/gi, '')
    .replace(
      /<(?:script|foreignObject|iframe|object|embed)\b[\s\S]*?<\/(?:script|foreignObject|iframe|object|embed)\s*>/gi,
      '',
    )
    .replace(
      /<(?:script|foreignObject|iframe|object|embed)\b[^>]*\/?\s*>/gi,
      '',
    )
    .replace(/@import\s+[^;]+;?/gi, '')
    .replace(/\son[a-z]+\s*=\s*(["'])[\s\S]*?\1/gi, '')
    .replace(/\s(?:href|xlink:href)\s*=\s*(["'])([\s\S]*?)\1/gi, (attribute, _quote, value: string) =>
      value.startsWith('#') || /^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/|webp;base64,UklGR)[a-z0-9+/=\s]+$/i.test(value)
        ? attribute
        : '',
    )
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi,
      (url, double: string | undefined, single: string | undefined, bare: string | undefined) =>
        (double ?? single ?? bare)?.trim().startsWith('#') ? url : 'none',
    )
  return Buffer.from(svg, 'utf8')
}

async function normalizeImageBuffer(
  buffer: Buffer,
  format: PersistedImageFormat,
): Promise<{ buffer: Buffer; format: PersistedImageFormat }> {
  if (format.extension !== 'svg') return { buffer, format }
  return { buffer: sanitizeSvg(buffer), format }
}

async function persistImageBuffer(
  sourceBuffer: Buffer,
  mimeHint: string | null,
  generationMetadata?: GenerationMetadataInput,
  requestedFormat?: GptImageOptions['outputFormat'],
): Promise<string | null> {
  const exactFormat = requestedFormat === 'gif' || requestedFormat === 'svg'
  const detectedFormat = detectImageFormat(
    sourceBuffer,
    exactFormat ? null : mimeHint,
  )
  if (exactFormat && detectedFormat?.extension !== requestedFormat) {
    const actual = detectedFormat?.extension.toUpperCase() || '未知格式'
    throw new Error(
      `上游返回 ${actual}，请求的格式为 ${requestedFormat.toUpperCase()}`,
    )
  }
  if (!detectedFormat) {
    logger.error(`Unsupported generated image format: ${mimeHint || 'unknown'}`)
    return null
  }

  const normalized = await normalizeImageBuffer(sourceBuffer, detectedFormat)
  let outputBuffer = normalized.buffer
  if (generationMetadata) {
    try {
      outputBuffer = await embedGenerationMetadata(
        normalized.buffer,
        normalized.format.metadataFormat,
        generationMetadata,
      )
    } catch (error) {
      logger.error(
        `Failed to write ${normalized.format.metadataFormat} generation metadata`,
        error,
      )
    }
  }
  const hash = crypto.createHash('md5').update(outputBuffer).digest('hex')
  const filename = `${hash}.${normalized.format.extension}`
  await writeGenerationImage(filename, outputBuffer)
  return filename
}

function isValidBase64Body(encoded: string, pad: number): boolean {
  const end = encoded.length - pad
  if (end <= 0) return false
  for (let i = 0; i < end; i++) {
    const c = encoded.charCodeAt(i)
    const ok =
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      (c >= 48 && c <= 57) ||
      c === 43 ||
      c === 47
    if (!ok) return false
  }
  return true
}

/** Images gateways may return a data URL prefix, whitespace or missing padding. */
export function decodeImageBase64(value: string): Buffer {
  let encoded = value.trim()
  if (encoded.length >= 5 && encoded.slice(0, 5).toLowerCase() === 'data:') {
    const marker = encoded.toLowerCase().indexOf(';base64,')
    if (marker >= 0) encoded = encoded.slice(marker + 8)
  }
  if (/\s/.test(encoded)) {
    encoded = encoded.replace(/\s+/g, '')
  }
  const pad = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  if (
    !encoded ||
    !isValidBase64Body(encoded, pad) ||
    (encoded.length - pad) % 4 === 1
  )
    throw new Error('图片响应包含无效的 Base64 数据')
  const buffer = Buffer.from(encoded, 'base64')
  if (!detectImageFormat(buffer))
    throw new Error('图片响应不包含可识别的图片数据')
  return buffer
}

// Always process the actual bytes, including URL downloads and tasks without metadata.
// Keep the original as an ordinary task output so backup, download and deletion work together.
export async function persistGeneratedImage(
  buffer: Buffer,
  mimeHint: string | null,
  metadata?: GenerationMetadataInput,
  options?: GptImageOptions,
): Promise<string[]> {
  if (options?.outputFormat !== 'sheet-gif') {
    const name = await persistImageBuffer(buffer, mimeHint, metadata, options?.outputFormat)
    return name ? [name] : []
  }
  const format = detectImageFormat(buffer)?.extension
  if (format !== 'png' && format !== 'jpg' && format !== 'webp')
    throw new Error('通用 GIF 需要 PNG、JPEG 或 WebP 帧图')
  const gif = await encodeSpriteSheetGif(buffer, options)
  const info = metadata && { ...metadata, gptImageOptions: options }
  const name = await persistImageBuffer(gif, null, info, 'gif')
  if (!name) throw new Error('GIF 保存失败')
  if (!options.keepSheet) return [name]
  const sheet = await persistImageBuffer(buffer, null)
  if (!sheet) throw new Error('原始帧图保存失败')
  return [name, sheet]
}

export async function persistImageBuffers(
  buffers: Buffer[],
  generationMetadata?: GenerationMetadataInput,
  options?: GptImageOptions,
): Promise<string[]> {
  const filenames: string[] = []
  for (const buffer of buffers) {
    filenames.push(...await persistGeneratedImage(buffer, null, generationMetadata, options))
  }
  return filenames
}

export async function downloadGeneratedImage(url: string) {
  const response = await fetchWithTimeout(url, {}, 30000)
  if (!response.ok) {
    logger.error(`Failed to fetch image: ${url} (${response.status})`)
    return
  }
  return {
    mimeHint: response.headers.get('content-type'),
    buffer: Buffer.from(await response.arrayBuffer()),
  }
}

/** 把 data URL 或远程图片按真实格式落盘，返回文件名列表。 */
export async function persistImages(
  imageUrls: string[],
  generationMetadata?: GenerationMetadataInput,
  options?: GptImageOptions,
): Promise<string[]> {
  const filenames: string[] = []
  for (const url of imageUrls) {
    let buffer: Buffer
    let mimeHint: string | null = null

    if (url.startsWith('data:')) {
      const sepIndex = url.indexOf(';base64,')
      if (sepIndex <= 5 || url.slice(5, sepIndex).includes(';')) continue
      mimeHint = url.slice(5, sepIndex)
      buffer = decodeImageBase64(url.slice(sepIndex + 8))
    } else {
      const result = await downloadGeneratedImage(url)
      if (!result) continue
      mimeHint = result.mimeHint
      buffer = result.buffer
    }

    filenames.push(...await persistGeneratedImage(buffer, mimeHint, generationMetadata, options))
  }
  return filenames
}
