import { createHash } from 'node:crypto'
import { lstatSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import type { EdgeVoice } from '@shared/speech'
import { isEdgeAudio } from './edge-speech'

export const CACHE_FILE = 'edge-speech.db'
const pageSize = 4096

export function audioKey(voice: EdgeVoice, text: string): string {
  return createHash('sha256').update(JSON.stringify([voice, text])).digest('hex')
}

/** 缓存和词库分开，按 SQLite 实际页数限额，淘汰后立即归还文件空间。 */
export class SpeechCache {
  private readonly file: string
  private db?: Database.Database
  private limit: number
  private failed = false
  private revision = 0

  constructor(dir: string, limitMB: number, private readonly notify: () => void = () => {}) {
    this.file = join(dir, CACHE_FILE)
    this.limit = limitMB * 1024 * 1024
    if (this.limit) this.tryOpen(false)
  }

  get generation(): number { return this.revision }
  get enabled(): boolean { return this.limit > 0 }

  private tryOpen(create: boolean): Database.Database | undefined {
    if (!this.limit || this.failed || this.db) return this.db
    try {
      const info = lstatSync(this.file, { throwIfNoEntry: false })
      if (!info && !create) return
      if (info && !info.isFile()) throw new Error('语音缓存路径不是普通文件')
      const db = this.db = new Database(this.file, { timeout: 250 })
      db.pragma(`page_size = ${pageSize}`)
      db.pragma('auto_vacuum = FULL')
      db.pragma('journal_mode = MEMORY')
      db.exec(`CREATE TABLE IF NOT EXISTS audio (
        id TEXT PRIMARY KEY, mp3 BLOB NOT NULL, used INTEGER NOT NULL
      ); CREATE INDEX IF NOT EXISTS audio_used ON audio(used)`)
      this.enforceLimit(db)
      return db
    } catch {
      this.markFailed()
    }
  }

  private markFailed(): void {
    this.close()
    this.failed = true
    this.notify()
  }

  private enforceLimit(db: Database.Database): void {
    const pages = Math.floor(this.limit / pageSize)
    this.makeRoom(db, pages)
    db.pragma(`max_page_count = ${pages}`)
  }

  private makeRoom(db: Database.Database, targetPages: number): void {
    let pages = db.pragma('page_count', { simple: true }) as number
    while (pages > targetPages) {
      const count = db.prepare('SELECT COUNT(*) FROM audio').pluck().get() as number
      if (!count) break
      const batch = Math.max(1, Math.ceil(count * Math.max(0.01, 1 - targetPages / pages)))
      db.prepare('DELETE FROM audio WHERE id IN (SELECT id FROM audio ORDER BY used, rowid LIMIT ?)').run(batch)
      pages = db.pragma('page_count', { simple: true }) as number
    }
  }

  get(id: string): Buffer | undefined {
    const db = this.db
    if (!db) return
    try {
      const data = db.prepare('SELECT mp3 FROM audio WHERE id=?').pluck().get(id) as Buffer | undefined
      if (!data) return
      if (!isEdgeAudio(data)) {
        db.prepare('DELETE FROM audio WHERE id=?').run(id)
        this.notify()
        return
      }
      db.prepare('UPDATE audio SET used=? WHERE id=?').run(Date.now(), id)
      return data
    } catch {
      this.markFailed()
    }
  }

  put(id: string, data: Uint8Array, generation: number): void {
    if (!this.enabled || generation !== this.revision || !isEdgeAudio(data)) return
    // 为主键、访问时间索引和页分裂留余量。SQLite 另有硬上限。
    const space = Math.floor(this.limit / pageSize) - Math.ceil(data.length / pageSize) - 5
    if (space < 5) return
    const db = this.tryOpen(true)
    if (!db) return
    try {
      this.makeRoom(db, space)
      db.prepare('INSERT OR REPLACE INTO audio (id, mp3, used) VALUES (?, ?, ?)').run(id, data, Date.now())
      this.notify()
    } catch {
      this.markFailed()
    }
  }

  resize(limitMB: number): void {
    const wasDisabled = !this.enabled
    this.limit = limitMB * 1024 * 1024
    if (!this.enabled) {
      // 即使文件被占用、清理失败，也要先停写，不能让实际行为和设置不一致。
      this.clear()
      return
    }
    if (wasDisabled) {
      this.revision++
      this.tryOpen(false)
    }
    if (this.db) {
      try { this.enforceLimit(this.db) } catch { this.markFailed() }
    }
    this.notify()
  }

  clear(): boolean {
    this.close()
    try {
      const file = lstatSync(this.file, { throwIfNoEntry: false })
      if (file && !file.isFile()) throw new Error('语音缓存路径不是普通文件')
      if (file) unlinkSync(this.file)
      this.failed = false
    } catch {
      this.failed = true
    }
    this.notify()
    return !this.failed
  }

  stats(): { speechCount: number; speechError: boolean } {
    let speechCount = 0
    if (this.db) {
      try { speechCount = this.db.prepare('SELECT COUNT(*) FROM audio').pluck().get() as number }
      catch { this.markFailed() }
    }
    return { speechCount, speechError: this.failed }
  }

  close(): void {
    this.revision++
    this.db?.close()
    this.db = undefined
  }
}
