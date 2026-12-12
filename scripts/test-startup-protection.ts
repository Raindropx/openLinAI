import fs from 'fs-extra'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { SafeJsonStore } from '../src/server/common/safe-json-store'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linai-startup-'))
process.env.DATA_DIR = root
const { readFileSync, renameSync, copyFileSync } = fs
function failIo(): never {
  throw Object.assign(new Error('simulated I/O failure'), { code: 'EIO' })
}

async function main() {
  try {
    for (const name of ['tasks.json', 'templates.json']) {
      const file = path.join(root, name)
      const store = new SafeJsonStore<{ status: string }[]>(file)
      const initial = () => [{ status: 'running' }]
      const init = () => store.initializeRecordsSync(initial, (records) => {
        records[0].status = 'failed'
        return true
      })
      init()
      const original = readFileSync(file, 'utf8')
      assert.deepEqual(JSON.parse(original), initial())
      fs.readFileSync = failIo
      assert.throws(init, { code: 'EIO' })
      fs.readFileSync = readFileSync
      fs.renameSync = failIo
      assert.throws(init, { code: 'EIO' })
      fs.renameSync = renameSync
      assert.equal(readFileSync(file, 'utf8'), original)
      assert.ok(!fs.readdirSync(root).some((entry) => entry.endsWith('.tmp')))
      for (const bad of ['[', '{}', '[null]']) {
        fs.writeFileSync(file, bad)
        fs.copyFileSync = failIo
        assert.throws(init, { code: 'EIO' })
        fs.copyFileSync = copyFileSync
        assert.equal(readFileSync(file, 'utf8'), bad)
        assert.throws(init, /已停止启动/)
        const dir = path.join(root, '.corrupt-backups')
        const backups = fs.readdirSync(dir)
        assert.ok(backups.some((entry) => entry.startsWith(name) && fs.readFileSync(path.join(dir, entry), 'utf8') === bad))
        assert.throws(init, /已停止启动/)
        assert.deepEqual(fs.readdirSync(dir), backups)
        assert.equal(readFileSync(file, 'utf8'), bad)
      }
      fs.writeFileSync(file, original)
    }
    const { taskManager } = await import('../src/server/common/task-manager')
    assert.equal((await taskManager.getTasks())[0].status, 'failed')
    assert.equal(fs.readJsonSync(path.join(root, 'tasks.json'))[0].status, 'failed')
    assert.equal(fs.readJsonSync(path.join(root, 'templates.json'))[0].status, 'running')
    console.log('First run, startup repair, I/O errors, malformed records and failed backups passed')
  } finally {
    Object.assign(fs, { readFileSync, renameSync, copyFileSync })
    assert.equal(path.dirname(root), os.tmpdir())
    fs.rmSync(root, { recursive: true, force: true })
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
