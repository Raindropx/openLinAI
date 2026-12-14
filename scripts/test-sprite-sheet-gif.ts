import assert from 'node:assert/strict'
import sharp from 'sharp'
import { encodeSpriteSheetGif } from '../src/server/module/gpt-image/sprite-sheet-gif'
import { encodeSheetRgba } from '../src/shared/sprite-sheet-gif'

async function main() {
  const layout = { frameCount: 3, columns: 3, rows: 1, delay: 80 }
  const pixels = new Uint8Array(9 * 3 * 4)
  for (let i = 0; i < pixels.length; i += 4) pixels.set([0, 255, 0, 255], i)
  const colors = [
    [255, 0, 0, 255],
    [0, 0, 255, 255],
    [255, 255, 0, 255],
  ]
  for (let i = 0; i < 3; i++) pixels.set(colors[i], 4 * (i * 9 + i * 3 + i))
  for (const playback of ['bounce', 'reverse', 'forward'] as const) {
    const bytes = await encodeSheetRgba(pixels, 9, 3, {
      ...layout,
      playback,
      removeGreen: true,
      align: true,
      requireAlpha: true,
    })
    const order =
      playback === 'bounce'
        ? [0, 1, 2, 1]
        : playback === 'reverse'
          ? [2, 1, 0]
          : [0, 1, 2]
    const gif = sharp(bytes, { animated: true })
    const meta = await gif.metadata()
    assert.deepEqual(
      meta.delay,
      order.map(() => 80),
    )
    assert.equal(meta.loop, 0)
    const decoded = await gif.ensureAlpha().raw().toBuffer()
    order.forEach((index, frame) => {
      for (let i = 0; i < 9; i++) {
        const start = 4 * (frame * 9 + i)
        if (i === 7)
          assert.deepEqual(
            [...decoded.subarray(start, start + 4)],
            colors[index],
          )
        else assert.equal(decoded[start + 3], 0)
      }
    })
  }
  await assert.rejects(
    encodeSheetRgba(pixels, 9, 3, { ...layout, rows: 0 }),
    /行列数/,
  )
  await assert.rejects(
    encodeSheetRgba(pixels, 9, 3, { ...layout, requireAlpha: true }),
    /透明像素/,
  )
  const source = sharp({
    create: { width: 65, height: 49, channels: 3, background: '#4499cc' },
  })
  for (const buffer of [
    await source.jpeg().toBuffer(),
    await source.webp().toBuffer(),
    await source.png().toBuffer(),
  ]) {
    const gif = await encodeSpriteSheetGif(buffer, {
      outputFormat: 'sheet-gif',
      frameCount: 16,
    })
    const result = await sharp(gif, { animated: true }).metadata()
    assert.deepEqual(
      [result.width, result.pageHeight, result.pages],
      [16, 12, 16],
    )
  }
  console.log(
    'PASS: PNG/JPEG/WebP, odd dimensions, 16 frames, playback order, green removal, alignment and alpha.',
  )
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
