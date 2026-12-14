import { z } from 'zod'
import { GEMINI_NANO_BANANA_3 } from './gemini'
import {
  LAOZHANG_NANO_BANANA_3,
  normalizeLaoZhangModel,
  usesLaoZhangImages,
} from './laozhang'
import { isSpicyNanoBanana3 } from './spicyapi'

// Both the guide and API reference specify 2–16 frames (checked 2026-11-07).
export const GPT_IMAGE_GIF_MAX_FRAMES = 16
export const GPT_IMAGE_GIF_DEFAULT_FRAMES = 9
export const GPT_IMAGE_GIF_DEFAULT_FRAME_MS = 200
export const gptImageOptionsSchema = z.object({
  outputFormat: z.enum(['png', 'jpeg', 'webp', 'gif', 'sheet-gif', 'svg', 'layers']).optional(),
  complexity: z.enum(['low', 'medium', 'high']).optional(),
  svgModel: z.string().trim().max(200).optional(),
  frameCount: z.number().int().min(2).max(GPT_IMAGE_GIF_MAX_FRAMES).optional(),
  frameDurationMs: z.number().int().min(20).max(2000).multipleOf(10).optional(),
  transparentBackground: z.boolean().optional(),
  keepSheet: z.boolean().optional(),
})
export type GptImageOptions = z.infer<typeof gptImageOptionsSchema>

export function isGptImage26(model: string) {
  return /^(?:openai\/)?gpt-image-2\.6-(?:sunburst|flare)(?:-\d{4}-\d{2}-\d{2})?$/i.test(
    model,
  )
}

interface GptImageOptionsEndpoint {
  model: string
  editModel?: string
  baseURL: string
  engine?: string
}

function compatibleModelProvider(baseURL: string, model: string) {
  try {
    const { hostname } = new URL(baseURL)
    if (hostname === 'api.openlux.ai' && model === 'gpt-image-2.6-sunburst-c')
      return 'openlux'
    if (hostname === 'newapi.dragon3api.com' && model === 'gpt-image-2.6')
      return 'dragon'
  } catch {
    return
  }
}

export function nanoBanana3Provider(
  endpoint: GptImageOptionsEndpoint,
  editing = false,
) {
  const model = editing ? endpoint.editModel || endpoint.model : endpoint.model
  if (usesLaoZhangImages(endpoint) && normalizeLaoZhangModel(model) === LAOZHANG_NANO_BANANA_3)
    return 'laozhang'
  if (endpoint.engine === 'gemini-images' && model.trim().replace(/^models\//, '') === GEMINI_NANO_BANANA_3)
    return 'gemini'
  if (endpoint.engine === 'spicyapi-images' && isSpicyNanoBanana3(model))
    return 'spicyapi'
}

/** Output controls available for the active generation or edit model. */
export function supportsGptImageOptions(
  endpoint: GptImageOptionsEndpoint,
  editing = false,
) {
  if (nanoBanana3Provider(endpoint, editing)) return true
  const model = editing ? endpoint.editModel || endpoint.model : endpoint.model
  if (usesLaoZhangImages(endpoint)) {
    return isGptImage26(normalizeLaoZhangModel(model))
  }
  if (endpoint.engine && endpoint.engine !== 'openai-images') return false
  return (
    isGptImage26(model) ||
    Boolean(compatibleModelProvider(endpoint.baseURL, model))
  )
}

export function gptImageSvgRestriction(
  endpoint: GptImageOptionsEndpoint,
  editing: boolean,
) {
  if (nanoBanana3Provider(endpoint, editing)) return
  if (editing && usesLaoZhangImages(endpoint))
    return '老张端点仅支持文生图输出 SVG'
  const model = editing ? endpoint.editModel || endpoint.model : endpoint.model
  if (compatibleModelProvider(endpoint.baseURL, model) === 'dragon')
    return '此 Dragon 模型的 SVG 请求会返回 PNG'
}

export function validateGptImageOptions(
  options: GptImageOptions | undefined,
  endpoint: GptImageOptionsEndpoint,
  imageCount: number,
  n = 1,
): string | undefined {
  if (!options || !Object.values(options).some((value) => value !== undefined))
    return
  if (!gptImageOptionsSchema.safeParse(options).success)
    return '图片输出参数无效'
  const sheet = options.outputFormat === 'sheet-gif'
  if (!sheet && options.keepSheet !== undefined)
    return '保留原始帧图仅适用于通用 GIF'
  const supported = supportsGptImageOptions(endpoint, imageCount > 0)
  if (!supported && (!sheet || options.complexity))
    return '当前端点或模型不支持所选图片输出参数'
  const provider = nanoBanana3Provider(endpoint, imageCount > 0)
  const format = options.outputFormat
  if (provider) {
    const spicyEdit = provider === 'spicyapi' && format !== 'svg'
    if (imageCount > (spicyEdit ? 10 : 14))
      return spicyEdit
        ? 'SpicyAPI Nano Banana 3 最多使用 10 张参考图'
        : '该 Nano Banana 模型最多使用 14 张参考图'
    if (
      (format && !['gif', 'sheet-gif', 'svg', 'layers'].includes(format)) ||
      options.complexity ||
      options.svgModel
    )
      return '当前 Nano Banana 3 输出参数无效'
    if ((format === 'svg' || format === 'layers') && options.transparentBackground)
      return '分层模式会自动处理各图层的透明度'
    if (format === 'layers') {
      if (provider === 'spicyapi') return 'SpicyAPI Nano Banana 3 支持分层 SVG'
      if (imageCount !== 1) return '位图拆层需要且仅需要一张参考图'
      if (n !== 1) return '位图拆层每次只提交一组'
    }
  } else {
    if (supported && imageCount > 16) return 'GPT Image 最多支持 16 张参考图'
    if (options.transparentBackground !== undefined)
      return '按任务设置透明背景需要 Nano Banana 3'
    if (format === 'layers') return '位图拆层需要支持该功能的 Nano Banana 3 端点'
  }
  if (options.outputFormat === 'svg') {
    const restriction = gptImageSvgRestriction(endpoint, imageCount > 0)
    if (restriction) return restriction
    if (n !== 1) return 'SVG 每次只能生成一张'
  }
  if (options.outputFormat !== 'svg' && options.svgModel?.trim())
    return 'SVG 作者模型仅适用于 SVG 输出'
  if (
    !sheet && options.outputFormat !== 'gif' &&
    (options.frameCount !== undefined || options.frameDurationMs !== undefined)
  )
    return '动画参数仅适用于 GIF 输出'
}

export function gptImageRequestParams(options?: GptImageOptions) {
  return {
    ...(options?.outputFormat && options.outputFormat !== 'layers' && options.outputFormat !== 'sheet-gif'
      ? { output_format: options.outputFormat }
      : {}),
    ...(options?.complexity ? { complexity: options.complexity } : {}),
    ...(options?.outputFormat === 'svg' && options.svgModel?.trim()
      ? { svg: { model: options.svgModel.trim() } }
      : {}),
    ...(options?.outputFormat === 'gif'
      ? {
          frame_count: options.frameCount ?? GPT_IMAGE_GIF_DEFAULT_FRAMES,
          frame_duration_ms:
            options.frameDurationMs ?? GPT_IMAGE_GIF_DEFAULT_FRAME_MS,
          // The API chooses a valid per-frame size within its total pixel budget.
          size: 'auto' as const,
        }
      : {}),
  }
}
