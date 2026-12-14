import { applyPalette, GIFEncoder, quantize } from 'gifenc'

export interface SheetLayout {
  frameCount: number
  delay: number
  columns: number
  rows: number
  playback?: 'forward' | 'reverse' | 'bounce'
  requireAlpha?: boolean
  removeGreen?: boolean
  align?: boolean
}

/** Shared by the server and the browser's local re-encoding worker. */
export async function encodeSheetRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  layout: SheetLayout,
  afterFrame?: () => Promise<void>,
) {
  const {
    frameCount,
    delay,
    columns,
    rows,
    playback,
    requireAlpha,
    removeGreen,
    align,
  } = layout
  if (
    ![frameCount, delay, columns, rows].every(Number.isInteger) ||
    frameCount < 2 ||
    frameCount > 16 ||
    delay < 20 ||
    delay > 2000 ||
    delay % 10 ||
    columns < 1 ||
    rows < 1 ||
    columns * rows < frameCount ||
    width < columns ||
    height < rows ||
    rgba.length !== width * height * 4
  )
    throw new Error('请检查帧数、时长和网格行列数')

  const frameWidth = Math.floor(width / columns)
  const frameHeight = Math.floor(height / rows)
  const frameStride = frameWidth * 4
  const sheetStride = width * 4
  // gifenc reads the entire backing ArrayBuffer, so each frame uses a standalone buffer.
  const frame = new Uint8Array(frameStride * frameHeight)
  const encoder = GIFEncoder()
  let hasTransparentPixel = false
  const order = Array.from({ length: frameCount }, (_, index) => index)
  if (playback === 'reverse') order.reverse()
  if (playback === 'bounce') order.push(...order.slice(1, -1).reverse())
  for (const index of order) {
    const left = Math.floor(((index % columns) * width) / columns) * 4
    const top = Math.floor((Math.floor(index / columns) * height) / rows)
    for (let row = 0; row < frameHeight; row++) {
      const start = (top + row) * sheetStride + left
      frame.set(rgba.subarray(start, start + frameStride), row * frameStride)
    }

    if (removeGreen || align) {
      let xMin = frameWidth,
        xMax = -1,
        yMax = -1
      for (let pixel = 0; pixel < frame.length; pixel += 4) {
        const green = frame[pixel + 1]
        if (
          removeGreen &&
          green >= 180 &&
          green - Math.max(frame[pixel], frame[pixel + 2]) > 100
        )
          frame[pixel + 3] = 0
        if (!align || frame[pixel + 3] < 128) continue
        const x = (pixel / 4) % frameWidth
        xMin = Math.min(xMin, x)
        xMax = Math.max(xMax, x)
        yMax = Math.floor(pixel / frameStride)
      }
      if (align && yMax >= 0) {
        // Anchor the visible silhouette at bottom center without scaling or clipping.
        const dx = Math.floor((frameWidth - 1 - xMax - xMin) / 2)
        const dy = frameHeight - 1 - yMax
        for (let y = yMax; y >= 0; y--) {
          const source = y * frameStride
          const dest = (y + dy) * frameStride
          const left = (xMin + dx) * 4
          const right = (xMax + dx + 1) * 4
          frame.copyWithin(
            dest + left,
            source + xMin * 4,
            source + (xMax + 1) * 4,
          )
          frame.fill(0, dest, dest + left)
          frame.fill(0, dest + right, dest + frameStride)
        }
        frame.fill(0, 0, dy * frameStride)
      }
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
    await afterFrame?.()
  }
  if (requireAlpha && !hasTransparentPixel)
    throw new Error('返回的帧图没有可用于 GIF 的透明像素')
  encoder.finish()
  return encoder.bytesView()
}
