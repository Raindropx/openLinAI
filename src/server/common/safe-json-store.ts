import { createHash, randomUUID } from 'node:crypto'
import fs from 'fs-extra'
import path from 'path'
import { publishResource, type ResourceName } from './resource-events'

const DEFAULT_RESOURCES: Record<string, ResourceName> = {
  'tasks.json': 'tasks',
  'task-folders.json': 'tasks',
  'templates.json': 'templates',
  'pending-images.json': 'pending-images',
  'studio.json': 'studio',
}

function resolveResourceName(
  filePath: string,
  explicit?: ResourceName,
): ResourceName | undefined {
  if (explicit) return explicit
  const base = path.basename(filePath)
  if (DEFAULT_RESOURCES[base]) return DEFAULT_RESOURCES[base]
  if (base === 'index.json' && path.basename(path.dirname(filePath)) === 'studio') {
    return 'studio'
  }
  return undefined
}

/**
 * 安全的 JSON 文件存储，解决三个核心问题：
 *
 * 1. 并发写入竞态 —— 内部 Promise 队列串行化所有写操作，
 *    read-modify-write 期间不会被其他写操作插入。
 * 2. 写入中途崩溃 —— 采用「写临时文件 + rename」原子写入，
 *    进程被 kill / 断电时不会留下截断的残缺 JSON。
 * 3. 文件损坏后误覆盖 —— read 解析失败时自动备份损坏文件
 *    并返回 null，调用方可决定是否重置，避免用空数组静默覆盖。
 */
export class SafeJsonStore<T> {
  private filePath: string
  private corruptBackupDir: string
  private resource?: ResourceName
  private writeQueue: Promise<void> = Promise.resolve()
  private cached?: { stamp: string; data: T }
  private epoch = 0
  private reading?: { epoch: number; promise: Promise<T | null> }

  private changed(nextCache?: { stamp: string; data: T }) {
    this.epoch++
    this.cached = nextCache
    if (this.resource) publishResource(this.resource)
  }

  constructor(
    filePath: string,
    corruptBackupDir?: string,
    resourceName?: ResourceName,
  ) {
    this.filePath = filePath
    this.corruptBackupDir =
      corruptBackupDir || path.join(path.dirname(filePath), '.corrupt-backups')
    this.resource = resolveResourceName(filePath, resourceName)
  }

  /**
   * 同步预热缓存（供启动期已完成同步读取校验的 Manager 复用解析结果，避免重复读盘）。
   */
  seedCacheSync(data: T): void {
    try {
      const stat = fs.statSync(this.filePath)
      this.cached = {
        stamp: `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`,
        data,
      }
    } catch {
      // 忽略异常，后续按常规读取
    }
  }

  /**
   * 读取数据。
   * - 文件不存在 → 返回 null
   * - 文件存在但 JSON 解析失败 → 备份损坏文件后返回 null
   * - 其他系统 I/O 错误（如 EMFILE / EIO / EBUSY）→ 原样抛出，避免误判为文件损坏
   */
  async read(shared = false): Promise<T | null> {
    const epoch = this.epoch
    if (!this.reading || this.reading.epoch !== epoch)
      this.reading = { epoch, promise: this.readSnapshot(epoch) }
    const reading = this.reading
    try {
      const value = await reading.promise
      if (epoch !== this.epoch) return this.read(shared)
      return value === null || shared ? value : structuredClone(value)
    } finally {
      if (this.reading === reading) this.reading = undefined
    }
  }

  private async readSnapshot(epoch: number): Promise<T | null> {
    try {
      const stat = await fs.stat(this.filePath)
      const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`
      if (this.cached?.stamp === stamp) return this.cached.data
      const data = await fs.readFile(this.filePath, 'utf-8')
      const parsed = JSON.parse(data) as T
      if (epoch === this.epoch) this.cached = { stamp, data: parsed }
      return parsed
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return null
      }
      if (error instanceof SyntaxError) {
        // 文件存在但 JSON 损坏 → 备份损坏文件并返回 null
        await this.backupCorruptFile()
        return null
      }
      throw error
    }
  }

  /**
   * 原子写入：先写 .tmp 临时文件，再 rename 覆盖目标文件。
   * 通过内部 Promise 队列串行化，避免并发写入竞态。
   */
  async write(data: T): Promise<void> {
    let thrownError: unknown
    this.writeQueue = this.writeQueue
      .then(async () => {
        const tmp = this.filePath + '.tmp'
        await fs.writeFile(tmp, JSON.stringify(data), 'utf-8')
        await fs.rename(tmp, this.filePath)
        let nextCache: { stamp: string; data: T } | undefined
        const stat = await fs.stat(this.filePath).catch(() => null)
        if (stat) {
          nextCache = {
            stamp: `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`,
            data: structuredClone(data),
          }
        }
        this.changed(nextCache)
      })
      .catch((e) => {
        // 捕获错误以保持队列健康，但记录下来重新抛给调用方
        thrownError = e
      })
    await this.writeQueue
    if (thrownError) throw thrownError
  }

  /**
   * 读取 → 修改 → 写回，整个操作串行化。
   * 若文件不存在，以空数组作为默认值（适用于数组类存储）；
   * 若文件存在但已损坏，拒绝用空数组静默覆盖。
   * 返回修改后的数据，避免调用方重复读取。
   */
  async mutate(
    mutator: (data: T) => T,
    options?: { copyOnWrite?: boolean },
  ): Promise<T> {
    let result: T
    let thrownError: unknown
    const copyOnWrite = options?.copyOnWrite === true
    this.writeQueue = this.writeQueue
      .then(async () => {
        const raw = await this.read(copyOnWrite)
        if (raw === null && (await fs.pathExists(this.filePath))) {
          throw new Error(
            `存储文件无法解析，已保留备份并拒绝覆盖: ${path.basename(this.filePath)}`,
          )
        }
        const current: T = raw === null ? ([] as unknown as T) : raw
        result = mutator(current)
        if (copyOnWrite && raw !== null && result === raw) {
          return
        }
        const tmp = this.filePath + '.tmp'
        await fs.writeFile(tmp, JSON.stringify(result), 'utf-8')
        await fs.rename(tmp, this.filePath)
        let nextCache: { stamp: string; data: T } | undefined
        if (copyOnWrite) {
          const stat = await fs.stat(this.filePath).catch(() => null)
          if (stat) {
            nextCache = {
              stamp: `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`,
              data: result,
            }
          }
        }
        this.changed(nextCache)
      })
      .catch((e) => {
        thrownError = e
      })
    await this.writeQueue
    if (thrownError) throw thrownError
    return result!
  }

  /** Startup only. Never turn failed reads, repairs or backups into empty databases. */
  initializeRecordsSync(initial: () => T, repair?: (records: T) => boolean): void {
    fs.ensureDirSync(path.dirname(this.filePath))
    let text: string
    try {
      text = fs.readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const records = initial()
      fs.writeFileSync(this.filePath, JSON.stringify(records), { flag: 'wx' })
      this.seedCacheSync(records)
      return
    }

    let records: T
    try {
      records = JSON.parse(text)
      if (!Array.isArray(records) || records.some((item) =>
        !item || typeof item !== 'object' || Array.isArray(item)))
        throw new SyntaxError('预期为记录数组')
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      // A service supervisor may restart repeatedly against the same bad file.
      const digest = createHash('sha256').update(text).digest('hex')
      const backup = path.join(
        this.corruptBackupDir,
        `${path.basename(this.filePath)}.${digest}.corrupt`,
      )
      fs.ensureDirSync(this.corruptBackupDir)
      try {
        fs.copyFileSync(this.filePath, backup, fs.constants.COPYFILE_EXCL)
      } catch (copyError) {
        if ((copyError as NodeJS.ErrnoException).code !== 'EEXIST') throw copyError
        if (fs.readFileSync(backup, 'utf8') !== text) throw copyError
      }
      throw new Error(`${this.filePath} 格式错误，已停止启动并保留原件。备份位于 ${backup}`)
    }

    if (repair?.(records)) {
      const tmp = `${this.filePath}.${randomUUID()}.init.tmp`
      try {
        fs.writeFileSync(tmp, JSON.stringify(records), { flag: 'wx' })
        fs.renameSync(tmp, this.filePath)
      } finally {
        fs.rmSync(tmp, { force: true })
      }
    }
    this.seedCacheSync(records)
  }

  private async backupCorruptFile(): Promise<void> {
    try {
      if (!(await fs.pathExists(this.filePath))) return
      await fs.ensureDir(this.corruptBackupDir)
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
      const backupName = `${path.basename(this.filePath)}.${timestamp}.corrupt`
      await fs.copy(
        this.filePath,
        path.join(this.corruptBackupDir, backupName),
      )
    } catch {
      // 备份失败不影响主流程
    }
  }
}
