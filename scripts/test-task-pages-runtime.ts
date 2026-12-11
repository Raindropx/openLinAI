import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linai-task-pages-runtime-'))
  const previousDataDir = process.env.DATA_DIR
  const previousIntl = Object.getOwnPropertyDescriptor(globalThis, 'Intl')
  const withoutIntl = process.argv.includes('--no-intl')
  process.env.DATA_DIR = root
  if (withoutIntl) Reflect.deleteProperty(globalThis, 'Intl')

  try {
    const titles = ['作品 10', '作品 2', 'Alpha', 'Bravo']
    const tasks = titles.map((title, index) => ({
      id: `fixture-${index}`,
      source: 'fixture',
      status: 'completed',
      createdAt: index + 1,
      rawTemplate: {
        id: 'template', title, prompt: 'test', images: [],
        usageType: 'image', createdAt: 1,
      },
    }))
    await fs.writeFile(path.join(root, 'tasks.json'), JSON.stringify(tasks))

    // Import the actual API after removing Intl to reproduce Entware startup.
    const { default: api } = await import('../src/server/api/common/task')
    const expectedTitles = [...titles].sort((a, b) =>
      a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' }),
    )
    for (const sort of ['title-asc', 'title-desc']) {
      const response = await api.request(`/page?sort=${sort}&pageSize=100`)
      assert.equal(response.status, 200)
      const result = await response.json()
      assert.equal(result.data.total, titles.length)
      assert.deepEqual(
        result.data.items.map((task: typeof tasks[number]) => task.rawTemplate.title),
        sort === 'title-asc' ? expectedTitles : [...expectedTitles].reverse(),
        'Title sorting preserves the existing runtime localeCompare behavior',
      )
    }
    const searchResponse = await api.request('/page?search=%E4%BD%9C%E5%93%81')
    assert.equal(searchResponse.status, 200)
    assert.equal((await searchResponse.json()).data.total, 2)
    const catalogResponse = await api.request('/catalog')
    assert.equal(catalogResponse.status, 200)
    assert.equal((await catalogResponse.json()).data.tasks.length, titles.length)
    console.log(`Task API startup, title sorting, search and catalog passed (${withoutIntl ? 'without Intl' : 'with Intl'})`)
  } finally {
    if (previousIntl) Object.defineProperty(globalThis, 'Intl', previousIntl)
    if (previousDataDir === undefined) delete process.env.DATA_DIR
    else process.env.DATA_DIR = previousDataDir
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('linai-task-pages-runtime-'))
    await fs.rm(root, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
