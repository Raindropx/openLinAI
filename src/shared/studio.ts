import type { TaskTemplate } from '../server/common/template-manager'
import type { GenerationMetadataInput } from '../server/module/gpt-image/generation-metadata'
import type { CivitaiGenerationSnapshot } from './civitai-generation'
import type { NovelAIGenerationSnapshot } from './studio-generation'

export const STUDIO_TOOLS = [
  { value: 'novelai', label: 'NovelAI Image' },
  { value: 'civitai', label: 'Civitai Image' },
  { value: 'video', label: '视频生成' },
  { value: 'photopea', label: 'Photopea' },
  { value: 'perler-bead', label: '拼豆 / 像素图' },
] as const

export type StudioTool = (typeof STUDIO_TOOLS)[number]['value']

export interface StudioProvenance {
  origin: 'photopea' | 'novelai' | 'civitai' | 'import' | 'other'
  photopea?: 'created' | 'edited'
  sourceTaskId?: string
  /** Copied into the shelf from an image preview or task card. */
  addedFromTask?: boolean
  model?: string
  endpointName?: string
  template?: TaskTemplate
  /** Provider adapters supply the actual generation snapshot when implemented. */
  generation?: GenerationMetadataInput
  /** Original embedded generation fields, retained when Photopea rewrites pixels. */
  sourceMetadata?: Record<string, string>
  novelai?: NovelAIGenerationSnapshot
  civitai?: CivitaiGenerationSnapshot
  inpaintRaw?: boolean
}

export interface StudioItem {
  id: string
  name: string
  format: 'png' | 'jpeg' | 'webp' | 'gif' | 'psd'
  bytes: number
  width?: number
  height?: number
  createdAt: number
  pinned: boolean
  provenance: StudioProvenance
  archivedTaskId?: string
}

export const STUDIO_MAX_FILE_BYTES = 64 * 1024 * 1024

export function studioSourceLabel(
  source: StudioProvenance,
  translate = (text: string) => text,
) {
  const origin = {
    novelai: 'NovelAI',
    civitai: 'Civitai',
    photopea: 'Photopea',
    import: '导入素材',
    other: '生成图片',
  }[source.origin]
  if (source.photopea === 'created') return translate('Photopea 创建')
  if (source.photopea === 'edited') {
    return source.origin === 'novelai' || source.origin === 'civitai'
      ? `${origin} · ${translate('Photopea 已编辑')}`
      : translate('Photopea 已编辑')
  }
  if (source.inpaintRaw)
    return `${translate(origin)} · ${translate('上游原始结果')}`
  return translate(origin)
}

export function studioSourceTypeLabels(source: StudioProvenance) {
  const labels: string[] = []
  if (source.novelai) {
    switch (source.novelai.request.action) {
      case 'infill':
        labels.push('局部重绘')
        break
      case 'img2img':
        labels.push('图生图')
        break
      default:
        labels.push('文生图')
    }
  } else if (source.civitai) {
    labels.push(source.civitai.request.referenceItemId ? '图生图' : '文生图')
  } else if (source.origin === 'import') labels.push('上传')
  if (
    source.addedFromTask ||
    (source.origin === 'other' && source.sourceTaskId)
  ) {
    labels.push('来自任务')
  }
  return labels
}

export function studioFileUrl(id: string) {
  return `/api/studio/items/${encodeURIComponent(id)}/file`
}

export function studioThumbnailUrl(
  id: string,
  format?: StudioItem['format'],
  cacheVersion = '',
) {
  const base = studioFileUrl(id)
  if (format === 'gif' || format === 'psd') return base
  return cacheVersion
    ? `${base}?thumb=true&cacheVersion=${encodeURIComponent(cacheVersion)}`
    : `${base}?thumb=true`
}

export function studioMetadataUrl(id: string) {
  return `${studioFileUrl(id)}?metadata=true`
}
