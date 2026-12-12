/** Only local image routes support thumbnails and lightweight metadata. */
export function localImageVariant(
  src: string,
  variant: 'thumb' | 'metadata' | 'preview',
): string | undefined {
  const isStaticImage = /^\/api\/static\/images\/(generated|input)\/[^/?#]+(?:[?#]|$)/.test(src)
  const isCharacterCardThumb =
    variant === 'thumb' &&
    /^\/api\/character-card\/[^/?#]+\/image(?:[?#]|$)/.test(src)
  if (!isStaticImage && !isCharacterCardThumb) return undefined
  const url = new URL(src, 'http://localhost')
  url.searchParams.delete('preview')
  url.searchParams.delete('thumb')
  url.searchParams.delete('metadata')
  url.searchParams.set(variant, 'true')
  return `${url.pathname}${url.search}${url.hash}`
}

export function imageOutputFormatLabel(src: string): string | undefined {
  const [pathname] = src.split(/[?#]/, 1)
  return /\.(gif|svg)$/i.exec(pathname)?.[1].toUpperCase()
}

export function workspacePreviewUrl(src: string, version = '') {
  if (!src.startsWith('/api/static/images/generated/') || imageOutputFormatLabel(src)) return src
  const preview = localImageVariant(src, 'preview')
  if (!preview) return src
  return version ? `${preview}&cacheVersion=${encodeURIComponent(version)}` : preview
}

export const imageThumbnailUrl = (src: string, version = '') => {
  // GIF previews must keep every frame. Also bypass old cached static thumbnails.
  if (imageOutputFormatLabel(src) === 'GIF') return src
  const thumbnail = localImageVariant(src, 'thumb')
  if (!thumbnail) return src
  if (!version) return thumbnail
  const url = new URL(thumbnail, 'http://localhost')
  url.searchParams.set('cacheVersion', version)
  return `${url.pathname}${url.search}${url.hash}`
}

export interface LocalImageMetadata {
  width?: number
  height?: number
  bytes?: number
}

const MAX_CLIENT_METADATA_CACHE = 1024
const clientMetadataCache = new Map<string, LocalImageMetadata>()
const pendingMetadataRequests = new Map<string, Promise<LocalImageMetadata>>()

export function getCachedImageMetadata(
  metadataUrl?: string,
): LocalImageMetadata | undefined {
  if (!metadataUrl) return undefined
  const cached = clientMetadataCache.get(metadataUrl)
  if (cached) {
    clientMetadataCache.delete(metadataUrl)
    clientMetadataCache.set(metadataUrl, cached)
  }
  return cached
}

export async function fetchLocalImageMetadata(
  metadataUrl: string,
): Promise<LocalImageMetadata> {
  const cached = getCachedImageMetadata(metadataUrl)
  if (cached) return cached
  const inflight = pendingMetadataRequests.get(metadataUrl)
  if (inflight) return inflight

  const request = fetch(metadataUrl)
    .then((response) => {
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      return response.json() as Promise<LocalImageMetadata>
    })
    .then((metadata) => {
      clientMetadataCache.delete(metadataUrl)
      clientMetadataCache.set(metadataUrl, metadata)
      if (clientMetadataCache.size > MAX_CLIENT_METADATA_CACHE) {
        const oldestKey = clientMetadataCache.keys().next().value
        if (oldestKey !== undefined) clientMetadataCache.delete(oldestKey)
      }
      return metadata
    })
    .finally(() => {
      pendingMetadataRequests.delete(metadataUrl)
    })

  pendingMetadataRequests.set(metadataUrl, request)
  return request
}
