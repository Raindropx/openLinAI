import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import sharp from 'sharp'

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linai-references-'))
  process.env.DATA_DIR = root
  process.env.IMAGE_BACKEND = process.argv.includes('--ffmpeg') ? 'ffmpeg' : 'sharp'
  const originalFetch = globalThis.fetch
  try {
    const { default: api } = await import('../src/server/api/common/static')
    const { studioManager } = await import('../src/server/common/studio-manager')
    const { IMAGE_UPLOAD_MAX_BYTES, GENERATED_IMAGES_DIR, INPUT_IMAGES_DIR } = await import('../src/server/common/static')
    const post = (route: string, data: unknown) => api.request('/images/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    })
    const local = (id: string, source = 'generated', maxDimension = 2048) =>
      post('from-local', { source, id, maxDimension })
    const binary = (body: BodyInit, init: RequestInit = {}, query = '') =>
      api.request('/images/upload-binary' + query, { method: 'POST', body, duplex: 'half', ...init } as RequestInit)
    const urlOf = async (response: Response) => {
      const data = await response.json()
      assert.equal(response.status, 200, JSON.stringify(data))
      return data.url as string
    }
    const png = await sharp({
      create: { width: 2200, height: 1100, channels: 4, background: '#6a339980' },
    }).png().toBuffer()
    const jpg = await sharp(png).jpeg().toBuffer()
    for (const [ext, bytes] of [['png', png], ['jpeg', jpg]] as const) {
      const id = 'sample.' + ext
      await fs.writeFile(path.join(GENERATED_IMAGES_DIR, id), bytes)
      const item = await studioManager.upload(bytes, id)
      const expected = await urlOf(await post('upload', {
        image: 'data:image/' + ext + ';base64,' + bytes.toString('base64'), maxDimension: 2048,
      }))
      const stream = new ReadableStream({
        start(controller) {
          for (let i = 0; i < 10; i++) controller.enqueue(bytes.subarray(i, i + 1))
          controller.enqueue(bytes.subarray(10))
          controller.close()
        },
      })
      assert.equal(await urlOf(await binary(stream, {}, '?maxDimension=2048')), expected)
      assert.equal(await urlOf(await local(id)), expected)
      assert.equal(await urlOf(await local(item.id, 'studio')), expected)
      const output = await urlOf(await binary(new Blob([bytes])))
      const info = await sharp(await fs.readFile(path.join(INPUT_IMAGES_DIR, path.basename(output)))).metadata()
      assert.deepEqual([info.width, info.height], [1600, 800])
      assert.deepEqual(await fs.readFile(path.join(GENERATED_IMAGES_DIR, id)), bytes)
    }

    const webp = await studioManager.upload(await sharp(png).webp().toBuffer(), 'sample.webp')
    assert.equal((await local(webp.id, 'studio')).status, 415)
    const before = await fs.readdir(INPUT_IMAGES_DIR)
    assert.equal((await local('missing.png')).status, 404)
    assert.equal((await local('../sample.png')).status, 400)
    assert.equal((await local('https://example.invalid/a.png')).status, 400)
    assert.equal((await local('sample.png', 'generated', 4096)).status, 400)
    assert.equal((await binary(new Blob([]))).status, 400)
    assert.equal((await binary(new Blob(['not an image']))).status, 400)
    const tooLarge = IMAGE_UPLOAD_MAX_BYTES + 1
    assert.equal((await binary(new Blob([png]), { headers: { 'Content-Length': String(tooLarge) } })).status, 413)
    const large = new ReadableStream({
      start(c) {
        const chunk = new Uint8Array(tooLarge)
        chunk.set(png)
        c.enqueue(chunk)
        c.close()
      },
    })
    assert.equal((await binary(large)).status, 413)

    // A slow request must prevent other clients from reading their bodies.
    const abort = new AbortController()
    let started!: () => void
    const ready = new Promise<void>((resolve) => { started = resolve })
    const stalled = binary(new ReadableStream({
      pull(c) { c.enqueue(png.subarray(0, 8)); started(); return new Promise(() => {}) },
    }, { highWaterMark: 0 }), { signal: abort.signal })
    await ready
    let pulled = false
    const second = binary(new ReadableStream({
      pull(c) { pulled = true; c.enqueue(png); c.close() },
    }, { highWaterMark: 0 }))
    await delay(40)
    assert.equal(pulled, false)
    abort.abort()
    assert.equal((await stalled).ok, false)
    assert.equal((await second).status, 200)
    assert.deepEqual(await fs.readdir(INPUT_IMAGES_DIR), before)

    // The browser queue serializes preparation as well as network calls.
    Object.assign(globalThis, { window: Object.assign(new EventTarget(), {
      location: new URL('http://localhost/'),
    }) })
    const { uploadInputImageFile, uploadInputImageFromUrl, uploadInputImageBase64 } =
      await import('../src/client/utils/uploadInputImage')
    const events: string[] = []
    globalThis.fetch = async (input, init) => {
      if (String(input).startsWith('data:')) return originalFetch(input, init)
      const route = String(input).replace('/api/static', '')
      events.push(route)
      if (route.startsWith('/images/upload-binary')) assert.ok(init?.body instanceof Blob)
      else assert.equal(route, '/images/from-local')
      await delay(15)
      const response = await api.request(route, init)
      events.push('done')
      return response
    }
    const file = new Blob([png], { type: 'image/png' })
    const batch = await Promise.allSettled([
      uploadInputImageFile(file, { onPrepared: () => events.push('prepare-1') }),
      uploadInputImageFromUrl('/api/static/images/generated/missing.png'),
      uploadInputImageFromUrl('/api/static/images/generated/sample.png'),
      uploadInputImageFile(file, { onPrepared: () => events.push('prepare-2') }),
      uploadInputImageBase64('data:image/png;base64,' + png.toString('base64')),
    ])
    assert.deepEqual(batch.map((entry) => entry.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled'])
    assert.deepEqual(events, [
      'prepare-1', '/images/upload-binary', 'done', '/images/from-local', 'done',
      '/images/from-local', 'done', 'prepare-2', '/images/upload-binary', 'done',
      '/images/upload-binary', 'done',
    ])
    console.log(process.env.IMAGE_BACKEND, 'binary/legacy equality, local and studio reuse, limits, abort and both queues passed')
  } finally {
    globalThis.fetch = originalFetch
    assert.equal(path.dirname(root), os.tmpdir())
    assert.ok(path.basename(root).startsWith('linai-references-'))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
