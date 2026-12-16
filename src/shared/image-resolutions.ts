export interface ResolutionFallback {
  requested: string
  resolved: string
}

export function extractResolutionFallback(
  value: unknown,
): ResolutionFallback | undefined {
  if (!value || typeof value !== 'object') return undefined
  const fallback = (value as { resolutionFallback?: unknown }).resolutionFallback
  if (!fallback || typeof fallback !== 'object') return undefined
  const { requested, resolved } = fallback as Record<string, unknown>
  return typeof requested === 'string' && typeof resolved === 'string'
    ? { requested, resolved }
    : undefined
}

export interface ResolvedImageResolution {
  /** Exact provider value to send in API requests (e.g. '3k', '3K', '2k'). */
  value: string
  /** Human-readable display label (e.g. '3K', '2K', '1.5K', '1K'). */
  label: string
  /** Normalized size stored on tasks/metadata (e.g. '3k', '2k', '1.5k', '1k'). */
  normalized: string
  /** True when 4K was unsupported and fell back to the maximum supported resolution. */
  fallback: boolean
  fallbackInfo?: ResolutionFallback
}

export function formatResolutionLabel(value: string): string {
  const trimmed = value.trim()
  return /^\d+(?:\.\d+)?k$/i.test(trimmed) ? trimmed.toUpperCase() : trimmed
}

export function normalizeResolutionValue(value: string): string {
  const trimmed = value.trim()
  return /^\d+(?:\.\d+)?k$/i.test(trimmed) ? trimmed.toLowerCase() : trimmed
}

export function parseResolutionScore(value: string): number | null {
  const trimmed = value.trim()
  const kMatch = /^(\d+(?:\.\d+)?)k$/i.exec(trimmed)
  if (kMatch) {
    const parsed = Number(kMatch[1])
    return Number.isFinite(parsed) && parsed > 0 ? parsed * 1024 : null
  }
  const dimMatch = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(trimmed)
  if (dimMatch) {
    const width = Number(dimMatch[1])
    const height = Number(dimMatch[2])
    return width > 0 && height > 0 ? Math.max(width, height) : null
  }
  const pxMatch = /^(\d+(?:\.\d+)?)(?:px|p)$/i.exec(trimmed)
  if (pxMatch) {
    const parsed = Number(pxMatch[1])
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

/**
 * Match a requested resolution against a provider's supported list.
 * When 4K is requested and unsupported, fall back to the highest supported
 * resolution (at most 4K, e.g. 3K, 2K, or 1K).
 */
export function resolveImageResolution(
  requested: string,
  supported: readonly string[] | undefined,
): ResolvedImageResolution | undefined {
  if (!supported?.length) return undefined
  const target = requested.trim().toLowerCase()
  const exact = supported.find((item) => item.trim().toLowerCase() === target)
  if (exact) {
    return {
      value: exact,
      label: formatResolutionLabel(exact),
      normalized: normalizeResolutionValue(exact),
      fallback: false,
    }
  }
  if (target !== '4k') return undefined

  let best: { value: string; score: number } | undefined
  for (const item of supported) {
    const score = parseResolutionScore(item)
    if (score === null || score > 4096) continue
    if (!best || score > best.score) {
      best = { value: item, score }
    }
  }
  if (!best) return undefined

  const label = formatResolutionLabel(best.value)
  return {
    value: best.value,
    label,
    normalized: normalizeResolutionValue(best.value),
    fallback: true,
    fallbackInfo: {
      requested: formatResolutionLabel(requested),
      resolved: label,
    },
  }
}
