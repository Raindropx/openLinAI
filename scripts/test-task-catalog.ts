import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { mergeTaskCatalog, type TaskCatalog } from '../src/shared/task-catalog'

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linai-delta-'))
  process.env.DATA_DIR = root
  try {
    const fixture = (index: number) => ({
      id: 'task-' + index, createdAt: Math.floor(index / 2), status: 'completed' as const,
      source: 'fixture', rawTemplate: {
        id: 'sample', title: 'sample', prompt: 'x'.repeat(300), images: [],
        usageType: 'image' as const, createdAt: 1,
      },
    })
    const file = path.join(root, 'tasks.json')
    await fs.writeFile(file, JSON.stringify(Array.from({ length: 5000 }, (_, i) => fixture(i))))
    const { default: api } = await import('../src/server/api/common/task')
    const { taskManager } = await import('../src/server/common/task-manager')
    const { resourceRevision } = await import('../src/server/common/resource-events')
    const read = async (since?: string) => {
      const response = await api.request(since ? '/catalog?since=' + encodeURIComponent(since) : '/catalog')
      assert.equal(response.status, 200)
      return (await response.json()).data
    }
    const initial: TaskCatalog = await read()
    const initialRevision = resourceRevision('tasks')
    let notifications = 0
    taskManager.on('tasks-updated', () => notifications++)
    await taskManager.updateTaskStatus('task-1', 'completed')
    await taskManager.updateTask('task-1', { rawTemplate: fixture(1).rawTemplate })
    assert.equal(resourceRevision('tasks'), initialRevision)
    assert.equal(notifications, 0)
    assert.equal(mergeTaskCatalog(initial, await read(initial.revision)), initial)

    assert.deepEqual(await Promise.all([
      taskManager.updateTaskStatus('task-1', 'pending'),
      taskManager.updateTaskStatus('task-1', 'running'),
      taskManager.updateTaskStatus('missing', 'failed'),
    ]), [true, true, false])
    assert.equal(resourceRevision('tasks'), initialRevision + 1)
    assert.equal(notifications, 1)
    const delta = await read(initial.revision)
    assert.equal(delta.upserts.length, 1)
    assert.equal(delta.upserts[0][1].status, 'running')
    const merged = mergeTaskCatalog(initial, delta)!
    assert.equal(merged.tasks[0], initial.tasks[0])
    assert.deepEqual(merged, await read())
    assert.equal(mergeTaskCatalog(merged, delta), undefined)
    assert.equal(mergeTaskCatalog(initial, { ...delta, total: 1 }), undefined)
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
    console.log('5000 tasks: full / delta bytes', bytes(initial), bytes(delta))
    assert.ok(bytes(delta) < bytes(initial) / 100)
    const folder = await taskManager.saveFolder('Group')
    await taskManager.moveTasks(['task-1', 'task-4'], folder.id)
    const moved = resourceRevision('tasks')
    assert.equal(await taskManager.moveTasks(['task-1', 'task-4'], folder.id), 2)
    await taskManager.saveFolder(folder.name, folder.id)
    assert.equal(resourceRevision('tasks'), moved)
    await read()
    await taskManager.addCompletedTask(fixture(5001))
    await taskManager.addCompletedTask(fixture(5000))
    await read()
    await taskManager.deleteTasks(['task-4', 'task-5'], true)
    await taskManager.updateTaskStatus('task-1', 'completed')
    const final = await read()
    for (const base of [initial, merged])
      assert.deepEqual(mergeTaskCatalog(base, await read(base.revision)), final)
    assert.deepEqual(await read('unknown'), final)
    await taskManager.moveTasks(Array.from({ length: 300 }, (_, i) => 'task-' + (i + 20)), folder.id)
    assert.deepEqual(await read(final.revision), await read(), 'bulk edits recover via full catalog')
    console.log('No-op writes, batching, revision gaps, ordering, moves, deletions and fallback passed')
  } finally {
    assert.equal(path.dirname(root), os.tmpdir())
    await fs.rm(root, { recursive: true, force: true })
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
