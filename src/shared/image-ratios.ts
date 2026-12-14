import { geminiImageCapabilities } from './gemini'
import { nanoBanana3Provider } from './gpt-image-options'
import {
  NANO_BANANA_3_EXTRA_RATIOS,
  normalizeLaoZhangModel,
  usesLaoZhangImages,
} from './laozhang'

const commonRatios = [
  '21:9',
  '2:1',
  '16:9',
  '3:2',
  '4:3',
  '5:4',
  '1:1',
  '4:5',
  '3:4',
  '2:3',
  '9:16',
  '1:2',
  '9:21',
]

interface ImageEndpoint {
  engine?: string
  baseURL: string
  model: string
  editModel?: string
  laozhangGptImage2Mode?: string
}

export function isFourFiveRatio(ratio: string) {
  return ratio === '4:5' || ratio === '5:4'
}

// Keep both dimensions aligned without rounding the two edges independently.
export function fourFiveDimensions(
  ratio: string,
  longEdge: number,
  alignment: number,
) {
  const unit = Math.max(1, Math.floor(longEdge / (5 * alignment))) * alignment
  return ratio === '4:5'
    ? { width: 4 * unit, height: 5 * unit }
    : { width: 5 * unit, height: 4 * unit }
}

// 1K uses a 1024px short edge. Larger sizes cap the long edge at 2048px
// or the 8,294,400 pixel budget, respectively.
export function gptFourFiveSize(ratio: string, size: '1k' | '2k' | '4k') {
  const longEdge =
    size === '1k' ? 1280 : size === '2k' ? 2048 : Math.sqrt((8294400 * 5) / 4)
  const { width, height } = fourFiveDimensions(ratio, longEdge, 16)
  return `${width}x${height}`
}

// Catalog-backed models are checked against the live schema by their adapters.
export function imageRatioError(
  endpoint: ImageEndpoint,
  editing: boolean,
  ratio?: string,
) {
  if (!ratio || !isFourFiveRatio(ratio)) return
  const model = ((editing && endpoint.editModel) || endpoint.model).trim()
  if (usesLaoZhangImages(endpoint)) {
    const id = normalizeLaoZhangModel(model)
    if (id === 'gpt-image-2' && endpoint.laozhangGptImage2Mode !== 'official')
      return '老张 GPT Image 2 按次线路不支持指定尺寸，请使用 VIP 或官转线路'
    if (id === 'grok-imagine-image-2.0')
      return 'Grok 2.0 不支持 4:5 和 5:4 比例'
  }
  if (
    (!endpoint.engine || endpoint.engine === 'openai-images') &&
    /^(?:openai\/)?(?:gpt-image-1(?:\.5|-mini)?(?:-\d{4}-\d{2}-\d{2})?|dall-e-[23])$/i.test(
      model,
    )
  )
    return '当前模型不支持 4:5 和 5:4 比例'
}

export function imageRatioOptions(
  endpoint: ImageEndpoint | undefined,
  editing: boolean,
) {
  let supported: string[] | undefined
  if (endpoint?.engine === 'gemini-images') {
    try {
      supported = geminiImageCapabilities(
        (editing && endpoint.editModel) || endpoint.model,
      ).ratios
    } catch {
      /* Invalid manual model IDs are reported on submission. */
    }
  }
  const nano = endpoint && nanoBanana3Provider(endpoint, editing)
  const extra = NANO_BANANA_3_EXTRA_RATIOS.filter(
    (ratio) => nano || supported?.includes(ratio),
  )
  return [...commonRatios, ...extra, 'auto'].map((value) => ({
    value,
    label: value === 'auto' ? 'Auto' : value,
    disabled: Boolean(
      (supported && value !== 'auto' && !supported.includes(value)) ||
      (endpoint && imageRatioError(endpoint, editing, value)),
    ),
  }))
}

export function closestImageRatio(
  width: number,
  height: number,
  endpoint?: ImageEndpoint,
) {
  const target = width / height
  let closest = '1:1'
  let minDiff = Infinity
  // The first reference switches the request to the edit model.
  for (const { value, disabled } of imageRatioOptions(endpoint, true)) {
    if (disabled || value === 'auto') continue
    const [w, h] = value.split(':').map(Number)
    const diff = Math.abs(target - w / h)
    if (diff < minDiff) {
      closest = value
      minDiff = diff
    }
  }
  return closest
}
