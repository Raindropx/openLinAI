import type { GptImageOptions } from '../../../shared/gpt-image-options'
import { decodeImageRgba } from '../../common/static/imageProcessor'
import { readImageHeaderDimensions } from './generation-metadata'
import { buildSpriteSheetPrompt, encodeSpriteSheetGif } from './sprite-sheet-gif'

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export function nanoBananaPrompt(prompt: string, options?: GptImageOptions) {
  switch (options?.outputFormat) {
    case 'gif':
      return buildSpriteSheetPrompt(prompt, options)
    case 'layers':
      return [
        'Decompose the single input image into 3 to 6 separate full-canvas layers. Return the opaque, clean inpainted background first, then the isolated foreground elements as individual transparent PNGs in bottom-to-top stacking order.',
        'Keep every layer at the same dimensions, scale and alignment as the source composition. Preserve original positions and place shadows on their associated foreground layers. Do not combine the layers into a collage.',
        prompt,
      ].join('\n')
    default:
      return prompt
  }
}

export function nanoBananaNativeConfig(
  provider: 'gemini' | 'laozhang',
  size: string,
  options?: GptImageOptions,
) {
  if (options?.outputFormat === 'svg') {
    if (!['1k', '2k'].includes(size))
      throw new Error('分层 SVG 仅支持 1K 或 2K')
    return {
      responseModalities: ['IMAGE', 'TEXT'],
      imageConfig: { task: provider === 'gemini' ? 'SVG_LAYERING' : 'svg_layering' },
    }
  }
  const layers = options?.outputFormat === 'layers'
  return {
    responseModalities: ['IMAGE'],
    ...(layers && provider === 'gemini' ? { thinkingConfig: { thinkingLevel: 'HIGH' } } : {}),
    imageConfig: {
      ...(options?.transparentBackground
        ? { background: provider === 'gemini' ? 'TRANSPARENT' : 'transparent' }
        : {}),
    },
  }
}

export async function processNanoBananaOutput(buffers: Buffer[], options?: GptImageOptions) {
  // Generic sheets are decoded and checked once at persistence, including alpha.
  if (options?.outputFormat === 'sheet-gif') return buffers
  if (options?.outputFormat === 'gif') {
    const [sheet] = buffers
    if (buffers.length !== 1 || (!isPng(sheet) && !isJpeg(sheet)))
      throw new Error('Nano Banana 3 未返回单张 PNG 或 JPEG 帧图，无法合成 GIF')
    return [await encodeSpriteSheetGif(sheet, options)]
  }
  if (options?.outputFormat === 'layers') {
    const [background, ...foreground] = buffers
    const { width, height } = background ? readImageHeaderDimensions(background) : {}
    if (
      !width || !height || foreground.length < 2 || foreground.length > 5 ||
      (!isPng(background) && !isJpeg(background)) ||
      !foreground.every((layer) => {
        const dimensions = readImageHeaderDimensions(layer)
        return isPng(layer) && dimensions.width === width && dimensions.height === height
      })
    )
      throw new Error('Nano Banana 3 未返回 3–6 张尺寸一致的独立图层')
  }
  if (options?.transparentBackground)
    for (const buffer of buffers) await verifyNanoBananaTransparency(buffer)
  return buffers
}

async function verifyNanoBananaTransparency(buffer: Buffer) {
  const { width, height } = readImageHeaderDimensions(buffer)
  if (isPng(buffer) && width && height) {
    const rgba = await decodeImageRgba(buffer, width, height)
    for (let index = 3; index < rgba.length; index += 4)
      if (rgba[index] < 255) return
  }
  throw new Error('Nano Banana 3 未返回带透明像素的 PNG')
}

function isPng(buffer: Buffer) {
  return buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
}

function isJpeg(buffer: Buffer) {
  return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
}
