import {
  encodeSheetRgba,
  type SheetLayout,
} from '../../../../../shared/sprite-sheet-gif'

self.onmessage = async ({
  data,
}: MessageEvent<{ file: File; layout: SheetLayout }>) => {
  try {
    const bitmap = await createImageBitmap(data.file)
    const { width, height } = bitmap
    try {
      if (width * height > 40_000_000)
        throw new Error('帧图不能超过 4000 万像素')
      const ctx = new OffscreenCanvas(width, height).getContext('2d')
      if (!ctx) throw new Error('当前浏览器不支持本地合成')
      ctx.drawImage(bitmap, 0, 0)
      const rgba = ctx.getImageData(0, 0, width, height).data
      const bytes = await encodeSheetRgba(rgba, width, height, data.layout)
      self.postMessage({
        gif: new Blob([bytes.slice()], { type: 'image/gif' }),
      })
    } finally {
      bitmap.close()
    }
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : '无法读取帧图',
    })
  }
}
