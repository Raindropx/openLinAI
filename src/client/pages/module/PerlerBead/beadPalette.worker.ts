import { createBeadMatcher } from './beadPalette'
import type { BeadConversion } from './types'

self.onmessage = (
  event: MessageEvent<{
    requestId?: number
    colors: string[]
    conversion: BeadConversion
  }>,
) => {
  const { requestId, colors, conversion } = event.data
  try {
    const match = createBeadMatcher(conversion)
    self.postMessage({
      requestId,
      mapping: colors.map((color) => [color, match(color)]),
    })
  } catch {
    self.postMessage({ requestId, error: true })
  }
}
