import { applyPalette, GIFEncoder, quantize } from 'gifenc'
import { setImmediate } from 'node:timers/promises'
import {
  GPT_IMAGE_GIF_DEFAULT_FRAME_MS,
  GPT_IMAGE_GIF_DEFAULT_FRAMES,
  type GptImageOptions,
} from '../../../shared/gpt-image-options'
import { decodeImageRgba } from '../../common/static/imageProcessor'
import { readImageHeaderDimensions } from './generation-metadata'

function animationLayout(options: GptImageOptions) {
  const frameCount = options.frameCount ?? GPT_IMAGE_GIF_DEFAULT_FRAMES
  return { frameCount, gridSize: Math.ceil(Math.sqrt(frameCount)) }
}

export function buildNanoBananaGifPrompt(
  prompt: string,
  options: GptImageOptions,
) {
  const { frameCount, gridSize } = animationLayout(options)
  return [
    `Create one sprite sheet for a seamless looping animation in a ${gridSize} by ${gridSize} grid of equal rectangular cells.`,
    `Put exactly ${frameCount} consecutive frames in row-major order, from left to right and top to bottom, one frame per cell. Leave any remaining cells empty.`,
    'Cells must meet edge to edge without gutters, borders, labels or outer margins. Keep the character design, camera, scale and alignment consistent between frames. Nothing may cross cell boundaries.',
    `Animation brief:\n${prompt}`,
  ].join('\n')
}

export async function encodeNanoBananaGif(
  sheet: Buffer,
  options: GptImageOptions,
) {
  const { frameCount, gridSize } = animationLayout(options)
  const delay = options.frameDurationMs ?? GPT_IMAGE_GIF_DEFAULT_FRAME_MS
  const { width, height } = readImageHeaderDimensions(sheet)
  if (!width || !height || width < gridSize || height < gridSize)
    throw new Error('Nano Banana 3 返回的帧图尺寸无效')

  const frameWidth = Math.floor(width / gridSize)
  const frameHeight = Math.floor(height / gridSize)
  const frameStride = frameWidth * 4
  const sheetStride = width * 4
  const rgba = await decodeImageRgba(sheet, width, height)
  // gifenc reads the entire backing ArrayBuffer, so each frame uses a standalone buffer.
  const frame = new Uint8Array(frameStride * frameHeight)
  const encoder = GIFEncoder()
  let hasTransparentPixel = false
  for (let index = 0; index < frameCount; index++) {
    const left = Math.floor(((index % gridSize) * width) / gridSize) * 4
    const top = Math.floor((Math.floor(index / gridSize) * height) / gridSize)
    for (let row = 0; row < frameHeight; row++) {
      const start = (top + row) * sheetStride + left
      rgba.copy(frame, row * frameStride, start, start + frameStride)
    }

    const palette = quantize(frame, 255)
    const pixels = applyPalette(frame, palette)
    // Reserve index 0 in every palette so transparent pixels clear between frames.
    for (let pixel = 0; pixel < pixels.length; pixel++) {
      const transparent = frame[pixel * 4 + 3] < 128
      hasTransparentPixel ||= transparent
      pixels[pixel] = transparent ? 0 : pixels[pixel] + 1
    }
    encoder.writeFrame(pixels, frameWidth, frameHeight, {
      palette: [[0, 0, 0], ...palette],
      delay,
      repeat: 0,
      transparent: true,
      transparentIndex: 0,
      dispose: 2,
    })
    await setImmediate()
  }
  if (options.transparentBackground && !hasTransparentPixel)
    throw new Error('Nano Banana 3 返回的帧图没有可用于 GIF 的透明像素')
  encoder.finish()
  return Buffer.from(encoder.bytesView())
}
