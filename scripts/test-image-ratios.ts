import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { GptImageEndpoint } from '../src/server/common/config'
import {
  closestImageRatio,
  imageRatioOptions,
} from '../src/shared/image-ratios'

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linai-ratios-'))
  const originalFetch = globalThis.fetch
  process.env.DATA_DIR = root
  const ratios = ['4:5', '5:4']
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const posts: any[] = []
  try {
    globalThis.fetch = async (url, init) => {
      const request = new Request(url, init)
      const { pathname } = new URL(request.url)
      if (request.method === 'GET') {
        assert.ok(pathname.endsWith('/models'))
        return Response.json({
          data: ['supported', 'limited', 'pixels'].map((id) => {
            const values = id === 'supported' ? ratios : ['1:1', '3:4', '4:3']
            return {
              id,
              supported_parameters: { aspect_ratio: { type: 'enum', values } },
              model_spec: {
                constraints:
                  id === 'pixels'
                    ? { widthHeightDivisor: 32 }
                    : { aspectRatios: values },
              },
            }
          }),
        })
      }
      posts.push(await request.json())
      if (pathname.endsWith('/ai/generate-image'))
        return Response.json({ images: [{ image: png }] })
      if (pathname.endsWith('/image/generate'))
        return Response.json({ images: [png] })
      if (pathname.endsWith('/chat/completions'))
        return Response.json({
          choices: [{ message: { images: ['data:image/png;base64,' + png] } }],
        })
      return Response.json({ data: [{ b64_json: png }] })
    }
    const { updateConfig } = await import('../src/server/common/config')
    const { default: api } = await import('../src/server/api/gpt-image')
    const { buildAPIMartImageBody } =
      await import('../src/server/module/gpt-image/apimart-api')
    const { buildGeminiImageRequest } =
      await import('../src/server/module/gpt-image/gemini-api')
    const { buildLaoZhangImageRequest } =
      await import('../src/server/module/gpt-image/laozhang-api')
    const { buildSpicyImageBody } =
      await import('../src/server/module/gpt-image/spicyapi-api')
    const base = {
      id: 'mock',
      name: 'mock',
      type: 'custom' as const,
      apiKey: 'fixture',
      baseURL: 'https://fixture.invalid/v1',
    }
    const trial = async (
      engine: GptImageEndpoint['engine'],
      model: string,
      aspectRatio: string,
      size = '1k',
      reject = false,
    ) => {
      updateConfig({ endpoints: [{ ...base, engine, model }] })
      const count = posts.length
      const result = await api.request('/trial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpointId: base.id,
          prompt: 'test',
          aspectRatio,
          size,
          writeMetadata: false,
        }),
      })
      const data = (await result.json()) as any
      assert.equal(data.success, !reject, JSON.stringify(data))
      assert.equal(posts.length - count, reject ? 0 : 1)
      return posts.at(-1)
    }
    const mixed = {
      ...base,
      engine: 'laozhang-images',
      model: 'gpt-image-2-vip',
      editModel: 'grok-imagine-image-2.0',
    }
    for (const aspectRatio of ratios) {
      const [w, h] = aspectRatio.split(':').map(Number)
      const check = (width: number, height: number, step: number) => {
        assert.ok(
          width > 0 && height > 0 && width % step === 0 && height % step === 0,
        )
        assert.equal(width * h, height * w)
      }
      assert.equal(closestImageRatio(w * 320, h * 320), aspectRatio)
      assert.notEqual(closestImageRatio(w, h, mixed), aspectRatio)
      for (const editing of [false, true])
        assert.equal(
          imageRatioOptions(mixed, editing).find((o) => o.value === aspectRatio)
            ?.disabled,
          editing,
        )
      const model = 'gemini-3.1-flash-image'
      const options = imageRatioOptions(
        { ...base, engine: 'gemini-images', model },
        false,
      )
      assert.equal(
        options.filter((o) => o.value === aspectRatio && !o.disabled).length,
        1,
      )
      assert.ok(options.some((o) => o.value === '8:1' && !o.disabled))
      assert.ok(options.some((o) => o.value === '2:1' && o.disabled))
      const args = {
        ...base,
        model,
        aspectRatio,
        prompt: 'test',
        quality: 'medium' as const,
        imagePaths: [],
        size: '1k' as const,
      }
      const gemini = await buildGeminiImageRequest(args)
      assert.equal(
        JSON.parse(gemini.serializedBody).generationConfig.imageConfig
          .aspectRatio,
        aspectRatio,
      )
      const lao = await buildLaoZhangImageRequest(args)
      assert.equal(
        JSON.parse(lao.init.body as string).generationConfig.imageConfig
          .aspectRatio,
        aspectRatio,
      )
      for (const preset of ['gpt-image-2', 'gemini-3.1-flash-image-preview'])
        assert.equal(
          (await buildAPIMartImageBody({ ...args, images: [], model: preset }))
            .size,
          aspectRatio,
        )
      const spicy = buildSpicyImageBody({
        ...args,
        images: [],
        resolution: '1k',
        record: {
          tasks: ['text-to-image'],
          inputSchema: {
            properties: { prompt: {}, aspect_ratio: { enum: ratios } },
          },
        },
      })
      assert.equal(spicy.input.aspect_ratio, aspectRatio)
      for (const size of ['1k', '2k', '4k'] as const) {
        const gpt = await trial(
          'openai-images',
          'gpt-image-2',
          aspectRatio,
          size,
        )
        const [width, height] = gpt.size.split('x').map(Number)
        check(width, height, 16)
        assert.ok(width * height <= 8294400)
        const vip = await buildLaoZhangImageRequest({
          ...args,
          model: 'gpt-image-2-vip',
          size,
        })
        assert.equal(JSON.parse(vip.init.body as string).size, gpt.size)
        const seedream = await buildLaoZhangImageRequest({
          ...args,
          model: 'seedream-4-0-250828',
          size,
        })
        const [sw, sh] = JSON.parse(seedream.init.body as string)
          .size.split('x')
          .map(Number)
        check(sw, sh, 16)
        assert.ok(sw * sh >= 921600 && sw * sh <= 4096 ** 2)
        const novel = await trial(
          'novelai-images',
          'nai-diffusion-5-full',
          aspectRatio,
          size,
        )
        check(novel.parameters.width, novel.parameters.height, 64)
      }
      assert.equal(
        (await trial('chat-completions', model, aspectRatio)).image_config
          .aspect_ratio,
        aspectRatio,
      )
      for (const engine of ['openrouter-images', 'venice-images'] as const) {
        assert.equal(
          (await trial(engine, 'supported', aspectRatio)).aspect_ratio,
          aspectRatio,
        )
        await trial(engine, 'limited', aspectRatio, '1k', true)
      }
      const pixels = await trial('venice-images', 'pixels', aspectRatio)
      check(pixels.width, pixels.height, 32)
      await trial('laozhang-images', mixed.editModel, aspectRatio, '1k', true)
      await trial('laozhang-images', 'gpt-image-2', aspectRatio, '1k', true)
      await trial('openai-images', 'gpt-image-1.5', aspectRatio, '1k', true)
    }
    console.log(
      '4:5 and 5:4 passed across nine image adapters (local fixtures only)',
    )
  } finally {
    globalThis.fetch = originalFetch
    await fs.rm(root, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
