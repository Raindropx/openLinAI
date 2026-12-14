import { setImmediate } from 'node:timers/promises'
import {
  GPT_IMAGE_GIF_DEFAULT_FRAME_MS,
  GPT_IMAGE_GIF_DEFAULT_FRAMES,
  type GptImageOptions,
} from '../../../shared/gpt-image-options'
import { encodeSheetRgba } from '../../../shared/sprite-sheet-gif'
import { checkGenerationCancelled } from '../../common/image-lifecycle'
import { decodeImageRgba } from '../../common/static/imageProcessor'
import { readImageHeaderDimensions } from './generation-metadata'

function animationLayout(options: GptImageOptions) {
  const frameCount = options.frameCount ?? GPT_IMAGE_GIF_DEFAULT_FRAMES
  return { frameCount, gridSize: Math.ceil(Math.sqrt(frameCount)) }
}

export function buildSpriteSheetPrompt(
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

export async function encodeSpriteSheetGif(
  sheet: Buffer,
  options: GptImageOptions,
) {
  const { frameCount, gridSize } = animationLayout(options)
  const delay = options.frameDurationMs ?? GPT_IMAGE_GIF_DEFAULT_FRAME_MS
  const { width, height } = readImageHeaderDimensions(sheet)
  if (!width || !height || width < gridSize || height < gridSize)
    throw new Error('无法合成 GIF，帧图尺寸无效或小于网格尺寸')

  checkGenerationCancelled()
  const rgba = await decodeImageRgba(sheet, width, height)
  const bytes = await encodeSheetRgba(
    rgba,
    width,
    height,
    {
      frameCount,
      delay,
      columns: gridSize,
      rows: gridSize,
      requireAlpha: options.transparentBackground,
    },
    async () => {
      await setImmediate()
      checkGenerationCancelled()
    },
  )
  return Buffer.from(bytes)
}
