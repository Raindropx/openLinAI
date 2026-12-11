import { EventEmitter } from 'events'
import fs from 'fs-extra'
import path from 'path'
import { getDataDir } from '../../common/data-dir'

const LOG_DIR = path.join(getDataDir(), 'logs')

/** 单个日志文件最大字节数，超过后轮转 */
const MAX_LOG_SIZE = 2 * 1024 * 1024 // 2MB
/** 保留的轮转文件数量（app.log.1, app.log.2, ...） */
const MAX_ROTATED_FILES = 2
/** 内存环形尾缓冲区容量，避免 SSE 建立连接时同步整文件读取 */
const MAX_BUFFER_LINES = 200

const loggers = new Map<string, Logger>()

export class Logger extends EventEmitter {
  private id: string
  private logFile: string
  private writeQueue: Promise<void> = Promise.resolve()
  private currentSize: number | null = null
  private recentLines: string[] = []
  private pendingLines = new Set<{ line: string }>()
  private bufferSeeded = false

  constructor(id: string) {
    super()
    const safeId = path.basename(id).replace(/[^a-zA-Z0-9._-]/g, '_') || 'app'
    this.id = safeId
    fs.ensureDirSync(LOG_DIR)
    this.logFile = path.join(LOG_DIR, `${safeId}.log`)
    loggers.set(safeId, this)
  }

  private formatMessage(message: any, ...args: any[]): string {
    const timestamp = new Date().toLocaleString()
    let formattedMessage =
      typeof message === 'string' ? message : JSON.stringify(message, null, 2)

    if (args.length > 0) {
      args.forEach((arg) => {
        const argStr =
          typeof arg === 'string' ? arg : JSON.stringify(arg, null, 2)
        formattedMessage += ' ' + argStr
      })
    }

    return `[${timestamp}] [${this.id}] ${formattedMessage}`
  }

  private appendRecentLine(line: string) {
    this.recentLines.push(line)
    if (this.recentLines.length > MAX_BUFFER_LINES + 50) {
      this.recentLines = this.recentLines.slice(-MAX_BUFFER_LINES)
    }
  }

  /**
   * 检查日志文件大小，超过阈值时轮转：
   * app.log → app.log.1 → app.log.2（删除最老的）
   */
  private async rotateIfNeeded(incomingBytes: number) {
    try {
      if (this.currentSize === null) {
        try {
          const stat = await fs.stat(this.logFile)
          this.currentSize = stat.size
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            this.currentSize = 0
          } else {
            throw error
          }
        }
      }
      if (this.currentSize + incomingBytes < MAX_LOG_SIZE || this.currentSize === 0) {
        return
      }

      // 删除最老的轮转文件
      const oldest = `${this.logFile}.${MAX_ROTATED_FILES}`
      if (await fs.pathExists(oldest)) {
        await fs.remove(oldest)
      }

      // 依次重命名 app.log.N → app.log.N+1
      for (let i = MAX_ROTATED_FILES - 1; i >= 1; i--) {
        const from = `${this.logFile}.${i}`
        const to = `${this.logFile}.${i + 1}`
        if (await fs.pathExists(from)) {
          await fs.rename(from, to)
        }
      }

      // 当前日志 → app.log.1
      await fs.rename(this.logFile, `${this.logFile}.1`)
      this.currentSize = 0
    } catch {
      // 轮转失败不影响日志写入
    }
  }

  private writeToFile(message: string) {
    if (this.bufferSeeded) {
      this.appendRecentLine(message)
    }
    const pendingEntry = this.bufferSeeded ? null : { line: message }
    if (pendingEntry) this.pendingLines.add(pendingEntry)
    const payload = message + '\n'
    const byteLength = Buffer.byteLength(payload, 'utf-8')

    // 异步串行写入，避免并发轮转竞态且不阻塞事件循环
    this.writeQueue = this.writeQueue
      .then(() => this.rotateIfNeeded(byteLength))
      .then(() => fs.appendFile(this.logFile, payload))
      .then(() => {
        if (this.currentSize !== null) this.currentSize += byteLength
        if (pendingEntry) this.pendingLines.delete(pendingEntry)
        this.emit('log', message)
      })
      .catch((error) => {
        if (pendingEntry) this.pendingLines.delete(pendingEntry)
        this.currentSize = null
        console.error('无法写入日志文件:', error)
      })
  }

  log(message: any, ...args: any[]) {
    console.log(message, ...args)
    const fullMessage = this.formatMessage(message, ...args)
    this.writeToFile(fullMessage)
  }

  error(message: any, ...args: any[]) {
    console.error(message, ...args)
    const fullMessage = this.formatMessage(message, ...args)
    this.writeToFile(fullMessage)
  }

  info(message: any, ...args: any[]) {
    this.log(message, ...args)
  }

  warn(message: any, ...args: any[]) {
    console.warn(message, ...args)
    const fullMessage = this.formatMessage(`⚠️ ${message}`, ...args)
    this.writeToFile(fullMessage)
  }

  private readLinesFromDisk(limit: number): string[] {
    const lines: string[] = []

    if (fs.existsSync(this.logFile)) {
      const content = fs.readFileSync(this.logFile, 'utf-8')
      const currentLines = content.trim().split('\n').filter(Boolean)
      lines.push(...currentLines.slice(-limit))
    }

    for (let i = 1; i <= MAX_ROTATED_FILES && lines.length < limit; i++) {
      const rotated = `${this.logFile}.${i}`
      if (!fs.existsSync(rotated)) continue
      const content = fs.readFileSync(rotated, 'utf-8')
      const rotatedLines = content.trim().split('\n').filter(Boolean)
      const needed = limit - lines.length
      lines.unshift(...rotatedLines.slice(-needed))
    }

    return lines.slice(-limit)
  }

  /**
   * 读取最近的日志行。优先命中内存尾缓冲区，首次或超大 limit 时回退磁盘。
   */
  getLogs(limit: number = 100): string[] {
    try {
      if (!this.bufferSeeded) {
        const seeded = this.readLinesFromDisk(Math.max(limit, MAX_BUFFER_LINES))
        for (const entry of this.pendingLines) {
          seeded.push(entry.line)
        }
        this.pendingLines.clear()
        this.recentLines = seeded.slice(-MAX_BUFFER_LINES)
        this.bufferSeeded = true
        if (limit > MAX_BUFFER_LINES) {
          return seeded.slice(-limit)
        }
      } else if (limit > MAX_BUFFER_LINES) {
        return this.readLinesFromDisk(limit)
      }

      return this.recentLines.slice(-limit)
    } catch (error) {
      console.error('无法读取日志文件:', error)
      return []
    }
  }

  clearLogs() {
    try {
      this.recentLines = []
      this.pendingLines.clear()
      this.bufferSeeded = true
      this.currentSize = 0
      if (fs.existsSync(this.logFile)) {
        fs.writeFileSync(this.logFile, '')
      }
      // 同时清理轮转文件
      for (let i = 1; i <= MAX_ROTATED_FILES; i++) {
        const rotated = `${this.logFile}.${i}`
        if (fs.existsSync(rotated)) {
          fs.writeFileSync(rotated, '')
        }
      }
      this.emit('clear')
    } catch (error) {
      console.error('无法清除日志文件:', error)
    }
  }
}

export function getLogger(id: string): Logger | undefined {
  return loggers.get(id)
}

// Default logger for backward compatibility if needed, or update references
export const logger = new Logger('app')
