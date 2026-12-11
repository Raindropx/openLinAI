import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

async function main() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'linai-retry-test-'))
  const originalFetch = globalThis.fetch
  process.env.DATA_DIR = dataDir
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const openAIRequests: unknown[] = []
  const novelAIRequests: unknown[] = []
  let entered!: () => void
  let release!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const resume = new Promise<void>((resolve) => { release = resolve })
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    if (request.url === 'https://mock.invalid/v1/images/generations') {
      openAIRequests.push(await request.json())
      if (openAIRequests.length < 3)
        return Response.json({ error: { message: `mock error ${openAIRequests.length}` } }, { status: 500 })
      entered()
      await resume
      return Response.json({ data: [{ b64_json: png }] })
    }
    assert.equal(request.url, 'https://image.novelai.net/ai/generate-image')
    novelAIRequests.push(await request.json())
    return novelAIRequests.length === 1
      ? Response.json({ message: 'NovelAI mock error' }, { status: 500 })
      : Response.json({ images: [{ image: png }] })
  }
  try {
    const { default: imageApi } = await import('../src/server/api/gpt-image')
    const { default: studioApi } = await import('../src/server/api/studio')
    const { getConfig, updateConfig } = await import('../src/server/common/config')
    const { taskManager } = await import('../src/server/common/task-manager')
    const { taskSnapshot } = await import('../src/server/common/task-pages')
    const { studioProviderSettings } = await import('../src/server/common/studio-provider-settings')
    const post = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }
    const endpoint = {
      id: 'mock-endpoint',
      name: 'Mock endpoint',
      type: 'custom' as const,
      apiKey: 'sk-test',
      baseURL: 'https://mock.invalid/v1',
      model: 'gpt-image-2',
    }
    updateConfig({ ...getConfig(), endpoints: [endpoint] })
    const folder = await taskManager.saveFolder('Retry test')
    const original = await imageApi.request('/trial', {
      ...post,
      body: JSON.stringify({
        endpointId: endpoint.id,
        prompt: 'A stone lion',
        language: 'zh-CN',
        folderId: folder.id,
        writeMetadata: false,
      }),
    })
    assert.equal(original.status, 500)
    const [task] = await taskManager.getTasks()
    const newer = await taskManager.createTaskFromTemplate({
      source: 'fixture',
      template: task.rawTemplate,
      folderId: folder.id,
    })
    const originalOrder = [newer.id, task.id]
    const snapshot = await taskSnapshot()
    assert.deepEqual(snapshot.tasks.map((item) => item.id), originalOrder)
    assert.equal(snapshot.summaries[1].listActions?.retryInPlace, 'image')
    assert.match(task.error!, /mock error 1/)
    assert.equal(task.writeMetadata, false)

    updateConfig({ endpoints: [{ ...endpoint, model: 'replacement-model' }] })
    const retry = () => imageApi.request(`/retry/${task.id}`, {
      ...post,
      body: JSON.stringify({ language: 'en-US', writeMetadata: true }),
    })
    assert.equal((await retry()).status, 500)
    assert.match((await taskSnapshot()).byId.get(task.id)!.error!, /mock error 2/)

    const successfulRetry = retry()
    await Promise.race([
      started,
      successfulRetry.then(() => { throw new Error('Retry failed before reaching the mock endpoint') }),
    ])
    const running = await taskSnapshot()
    assert.deepEqual(running.tasks.map((item) => item.id), originalOrder)
    assert.equal(running.byId.get(task.id)?.status, 'running')
    assert.equal(running.byId.get(task.id)?.error, undefined)
    assert.equal((await retry()).status, 400)
    release()
    assert.equal((await successfulRetry).status, 200)
    assert.deepEqual(openAIRequests, Array(3).fill(openAIRequests[0]))
    const completed = await taskSnapshot()
    assert.deepEqual(completed.tasks.map((item) => item.id), originalOrder)
    assert.equal(completed.byId.get(task.id)?.createdAt, task.createdAt)
    assert.equal(completed.byId.get(task.id)?.folderId, folder.id)
    assert.equal(completed.byId.get(task.id)?.outputUrls?.length, 1)
    assert.equal(completed.byId.get(task.id)?.status, 'completed')

    await studioProviderSettings.updateNovelAI({ apiKey: 'mock-token' })
    const studioResult = await studioApi.request('/providers/novelai/generate', {
      ...post,
      body: JSON.stringify({
        prompt: 'Misty mountains',
        model: 'nai-diffusion-5-full',
        width: 768, height: 512, steps: 24, scale: 5, cfgRescale: 0,
        sampler: 'k_euler', noiseSchedule: 'native', seed: 12345,
        n: 1, qualityToggle: false, characters: [],
        saveToTaskList: true, folderId: folder.id,
      }),
    })
    assert.equal(studioResult.status, 400)
    const studioTask = (await taskSnapshot()).tasks[0]
    assert.equal(studioTask.status, 'failed')
    assert.equal((await taskSnapshot()).summaries[0].listActions?.retryInPlace, 'novelai')
    const studioRetry = await studioApi.request(`/providers/novelai/retry/${studioTask.id}`, {
      method: 'POST',
    })
    assert.equal(studioRetry.status, 200, await studioRetry.text())
    assert.deepEqual(novelAIRequests, Array(2).fill(novelAIRequests[0]))
    const afterStudioRetry = await taskSnapshot()
    assert.deepEqual(afterStudioRetry.tasks.map((item) => item.id), [studioTask.id, ...originalOrder])
    assert.equal(afterStudioRetry.tasks[0].createdAt, studioTask.createdAt)
    assert.equal(afterStudioRetry.tasks[0].folderId, folder.id)
    assert.equal(afterStudioRetry.tasks[0].status, 'completed')
    console.log('In-place image retries passed')
  } finally {
    release()
    globalThis.fetch = originalFetch
    await fs.rm(dataDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
