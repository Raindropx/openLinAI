import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { resolveImageResolution } from '../src/shared/image-resolutions'

async function main() {
  // Unit tests for shared resolution resolver
  assert.deepEqual(
    resolveImageResolution('4k', ['1k', '1.5k', '2k', '3k']),
    {
      value: '3k',
      label: '3K',
      normalized: '3k',
      fallback: true,
      fallbackInfo: { requested: '4K', resolved: '3K' },
    },
  )
  assert.deepEqual(
    resolveImageResolution('4k', ['2K', '3K']),
    {
      value: '3K',
      label: '3K',
      normalized: '3k',
      fallback: true,
      fallbackInfo: { requested: '4K', resolved: '3K' },
    },
  )
  assert.deepEqual(
    resolveImageResolution('4k', ['1k', '1.5k', '2k']),
    {
      value: '2k',
      label: '2K',
      normalized: '2k',
      fallback: true,
      fallbackInfo: { requested: '4K', resolved: '2K' },
    },
  )
  assert.deepEqual(
    resolveImageResolution('4k', ['1k']),
    {
      value: '1k',
      label: '1K',
      normalized: '1k',
      fallback: true,
      fallbackInfo: { requested: '4K', resolved: '1K' },
    },
  )
  assert.deepEqual(
    resolveImageResolution('4k', ['1K', '2K', '4K']),
    {
      value: '4K',
      label: '4K',
      normalized: '4k',
      fallback: false,
    },
  )
  assert.equal(
    resolveImageResolution('4k', ['1k', '2k', '3k', '8k'])?.value,
    '3k',
  )
  assert.equal(resolveImageResolution('2k', ['1k']), undefined)
  assert.equal(resolveImageResolution('1k', ['2k', '4k']), undefined)
  assert.equal(resolveImageResolution('4k', ['standard', 'hd']), undefined)

  // Integration tests across all 6 capability-aware engines
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'linai-res-fallback-'))
  const originalDataDir = process.env.DATA_DIR
  process.env.DATA_DIR = directory
  const originalFetch = globalThis.fetch

  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const pngBuffer = Buffer.from(pngBase64, 'base64')
  const sentBodies: Array<{ url: string; body?: any }> = []

  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : input.url
    const body =
      typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    sentBodies.push({ url, body })
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })

    // SpicyAPI Seedream 5.5 (1k / 1.5k / 2k / 3k)
    if (url.includes('spicy.test/api/v1/models/')) {
      return json({
        code: 200,
        data: {
          model: 'bytedance/seedream-5.5/text-to-image',
          enabled: true,
          available: true,
          modality: 'image',
          tasks: ['text-to-image'],
          inputSchema: {
            required: ['prompt'],
            properties: {
              prompt: { type: 'string' },
              resolution: { enum: ['1k', '1.5k', '2k', '3k'] },
              aspect_ratio: { enum: ['1:1', '16:9'] },
              output_format: { enum: ['png'] },
            },
          },
        },
      })
    }
    if (url.endsWith('spicy.test/api/v1/jobs/createTask')) {
      return json({ code: 200, data: { taskId: 'spicy-job-1', state: 'queued' } }, 202)
    }
    if (url.includes('spicy.test/api/v1/jobs/recordInfo')) {
      return json({
        code: 200,
        data: {
          state: 'succeeded',
          output: { assets: [{ mime: 'image/png', url: 'https://cdn.test/out.png' }] },
          cost: '0.02',
          settled: true,
        },
      })
    }

    // APImart Seedream 5.5 (1K / 2K / 3K)
    if (url.includes('apimart.test/v1/models?expand=parameters&category=image')) {
      return json({
        data: [
          {
            id: 'seedream-5-5',
            parameters: {
              operation: 'image_generation',
              method: 'POST',
              endpoint: '/v1/images/generations',
              input_schema: {
                properties: {
                  prompt: {},
                  size: { enum: ['1:1', '16:9'] },
                  resolution: { enum: ['1K', '2K', '3K'] },
                },
              },
            },
          },
        ],
      })
    }
    if (url.endsWith('apimart.test/v1/images/generations')) {
      return json({ code: 200, data: [{ status: 'submitted', task_id: 'am-1' }] })
    }
    if (url.endsWith('apimart.test/v1/tasks/am-1')) {
      return json({
        code: 200,
        data: {
          status: 'completed',
          cost: 0.05,
          result: { images: [{ url: ['https://cdn.test/out.png'] }] },
        },
      })
    }

    // OpenRouter Seedream 5.5 (1K / 2K / 3K)
    if (url.endsWith('openrouter.test/api/v1/images/models')) {
      return json({
        data: [
          {
            id: 'bytedance-seed/seedream-5.5',
            supported_parameters: {
              resolution: { type: 'enum', values: ['1K', '2K', '3K'] },
              aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] },
            },
          },
        ],
      })
    }
    if (url.endsWith('openrouter.test/api/v1/images')) {
      return json({ data: [{ b64_json: pngBase64, media_type: 'image/png' }] })
    }

    // Venice Seedream 5.5 (1K / 2K / 3K)
    if (url.includes('venice.test/api/v1/models?type=image')) {
      return json({
        data: [
          {
            id: 'seedream-v5-5',
            type: 'image',
            model_spec: {
              constraints: {
                aspectRatios: ['1:1', '16:9'],
                resolutions: ['1K', '2K', '3K'],
              },
            },
          },
        ],
      })
    }
    if (url.endsWith('venice.test/api/v1/image/generate')) {
      return json({ images: [pngBase64] })
    }

    // LaoZhang Seedream 5.0 Pro (1k / 2k)
    if (url.endsWith('api.laozhang.ai/v1/images/generations')) {
      return json({ data: [{ b64_json: pngBase64 }] })
    }

    // Gemini 2.5 Flash Image (1k only)
    if (url.includes('generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent')) {
      return json({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [{ inlineData: { mimeType: 'image/png', data: pngBase64 } }],
            },
          },
        ],
      })
    }

    if (url === 'https://cdn.test/out.png') {
      return new Response(pngBuffer, { headers: { 'Content-Type': 'image/png' } })
    }

    throw new Error(`Unexpected fetch URL: ${url}`)
  }) as typeof fetch

  try {
    const { updateConfig } = await import('../src/server/common/config')
    const { taskManager } = await import('../src/server/common/task-manager')
    const { summarizeTask } = await import('../src/server/common/task-pages')
    const { default: gptImageApi } = await import('../src/server/api/gpt-image')
    const { TaskItemTags } = await import('../src/client/pages/common/TaskList/components/TaskItemTags')

    const endpoints = [
      {
        id: 'spicy-55',
        name: 'Spicy Seedream 5.5',
        baseURL: 'https://spicy.test/api/v1',
        model: 'bytedance/seedream-5.5/text-to-image',
        apiKey: 'k',
        type: 'custom' as const,
        engine: 'spicyapi-images' as const,
      },
      {
        id: 'apimart-55',
        name: 'APImart Seedream 5.5',
        baseURL: 'https://apimart.test/v1',
        model: 'seedream-5-5',
        apiKey: 'k',
        type: 'custom' as const,
        engine: 'apimart-images' as const,
      },
      {
        id: 'openrouter-55',
        name: 'OpenRouter Seedream 5.5',
        baseURL: 'https://openrouter.test/api/v1',
        model: 'bytedance-seed/seedream-5.5',
        apiKey: 'k',
        type: 'openrouter' as const,
        engine: 'openrouter-images' as const,
      },
      {
        id: 'venice-55',
        name: 'Venice Seedream 5.5',
        baseURL: 'https://venice.test/api/v1',
        model: 'seedream-v5-5',
        apiKey: 'k',
        type: 'venice' as const,
        engine: 'venice-images' as const,
      },
      {
        id: 'laozhang-50',
        name: 'LaoZhang Seedream 5.0 Pro',
        baseURL: 'https://api.laozhang.ai/v1',
        model: 'seedream-5-0-pro-260628',
        apiKey: 'k',
        type: 'laozhang' as const,
        engine: 'laozhang-images' as const,
      },
      {
        id: 'gemini-25',
        name: 'Gemini 2.5 Flash Image',
        baseURL: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash-image',
        apiKey: 'k',
        type: 'custom' as const,
        engine: 'gemini-images' as const,
      },
    ]
    updateConfig({ endpoints })

    const post = async (route: string, body: unknown) => {
      const response = await gptImageApi.request(route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      return { status: response.status, data: (await response.json()) as any }
    }

    const cases = [
      {
        endpointId: 'spicy-55',
        expectedLabel: '3K',
        expectedNormalized: '3k',
        verifyRequest: (last: any) => assert.equal(last.body.input.resolution, '3k'),
        matchUrl: 'spicy.test/api/v1/jobs/createTask',
      },
      {
        endpointId: 'apimart-55',
        expectedLabel: '3K',
        expectedNormalized: '3k',
        verifyRequest: (last: any) => assert.equal(last.body.resolution, '3K'),
        matchUrl: 'apimart.test/v1/images/generations',
      },
      {
        endpointId: 'openrouter-55',
        expectedLabel: '3K',
        expectedNormalized: '3k',
        verifyRequest: (last: any) => assert.equal(last.body.resolution, '3K'),
        matchUrl: 'openrouter.test/api/v1/images',
      },
      {
        endpointId: 'venice-55',
        expectedLabel: '3K',
        expectedNormalized: '3k',
        verifyRequest: (last: any) => assert.equal(last.body.resolution, '3K'),
        matchUrl: 'venice.test/api/v1/image/generate',
      },
      {
        endpointId: 'laozhang-50',
        expectedLabel: '2K',
        expectedNormalized: '2k',
        verifyRequest: (last: any) => assert.equal(last.body.size, '2048x2048'),
        matchUrl: 'api.laozhang.ai/v1/images/generations',
      },
      {
        endpointId: 'gemini-25',
        expectedLabel: '1K',
        expectedNormalized: '1k',
        verifyRequest: (last: any) =>
          assert.equal(last.body.generationConfig.imageConfig.imageSize, undefined),
        matchUrl: 'gemini-2.5-flash-image:generateContent',
      },
    ]

    for (const item of cases) {
      const preflight = await post('/resolve-size', {
        endpointId: item.endpointId,
        size: '4k',
        hasImages: false,
      })
      assert.equal(preflight.status, 200)
      assert.equal(preflight.data.fallback, true, item.endpointId)
      assert.equal(preflight.data.resolvedSize, item.expectedNormalized, item.endpointId)
      assert.deepEqual(preflight.data.resolutionFallback, {
        requested: '4K',
        resolved: item.expectedLabel,
      })

      const generated = await post('/trial', {
        endpointId: item.endpointId,
        prompt: 'test fallback',
        aspectRatio: '1:1',
        size: '4k',
        quality: 'medium',
        n: 1,
      })
      assert.equal(generated.status, 200, `${item.endpointId}: ${generated.data.error}`)
      assert.equal(generated.data.success, true)
      assert.deepEqual(generated.data.resolutionFallback, {
        requested: '4K',
        resolved: item.expectedLabel,
      })
      const submitted = [...sentBodies].reverse().find((req) => req.url.includes(item.matchUrl))
      assert.ok(submitted, `Missing submission for ${item.endpointId}`)
      item.verifyRequest(submitted)

      const task = (await taskManager.getTasks()).find((t) => t.id === generated.data.taskId)!
      assert.equal(task.size, '4k')
      assert.equal(task.providerSize, item.expectedNormalized)
      assert.equal(summarizeTask(task).providerSize, item.expectedNormalized)
    }

    // Verify UI tag displays the effective fallback resolution (3k instead of 4k)
    const spicyTask = (await taskManager.getTasks()).find(
      (t) => t.endpointName === 'Spicy Seedream 5.5',
    )!
    const tagsHtml = renderToStaticMarkup(
      createElement(TaskItemTags, { task: spicyTask, downloadedIds: [] }),
    )
    assert.ok(tagsHtml.includes('>3k<'), `Expected 3k tag in: ${tagsHtml}`)
    assert.ok(!tagsHtml.includes('>4k<'), `Did not expect 4k tag in: ${tagsHtml}`)

    // 2K preflight should never trigger 4K fallback
    const preflight2k = await post('/resolve-size', {
      endpointId: 'spicy-55',
      size: '2k',
      hasImages: false,
    })
    assert.equal(preflight2k.data.fallback, false)
    assert.equal(preflight2k.data.resolutionFallback, undefined)

    console.log(
      'Resolution fallback checks passed across unit helper, resolve-size preflight, SpicyAPI/APImart/OpenRouter/Venice/LaoZhang/Gemini generation, task summaries, and TaskItemTags.',
    )
  } finally {
    globalThis.fetch = originalFetch
    if (originalDataDir === undefined) delete process.env.DATA_DIR
    else process.env.DATA_DIR = originalDataDir
    await fs.rm(directory, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
