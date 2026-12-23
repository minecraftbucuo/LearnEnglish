import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { StorageInfo } from '@shared/types'
import { CACHE_FILE, type SpeechCache } from './speech-cache'

/** 仅按数据目录内普通文件的长度统计，不跟随链接去扫描其他目录。 */
export async function getStorageInfo(dataDir: string, disk: SpeechCache): Promise<StorageInfo> {
  const result: StorageInfo = {
    dataDir, dbBytes: 0, dbWalBytes: 0, configBytes: 0,
    autoBackupBytes: 0, autoBackupCount: 0, manualBackupBytes: 0, manualBackupCount: 0,
    speechBytes: 0, ...disk.stats(), bookBytes: 0, bookTempBytes: 0, otherBytes: 0, totalBytes: 0, incomplete: false
  }
  async function scan(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const path = join(dir, entry.name)
      try {
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) { await scan(path); continue }
        if (!entry.isFile()) continue
        const { size } = await lstat(path)
        const name = entry.name
        result.totalBytes += size
        if (dir === dataDir && name === CACHE_FILE) result.speechBytes += size
        else if (dir === join(dataDir, 'packs') && name.endsWith('.json.tmp')) result.bookTempBytes += size
        else if (dir === join(dataDir, 'packs') && name.endsWith('.json')) result.bookBytes += size
        else if (dir === dataDir && name === 'learn-english.db') result.dbBytes += size
        else if (dir === dataDir && ['learn-english.db-shm', 'learn-english.db-wal'].includes(name)) result.dbWalBytes += size
        else if (dir === dataDir && ['config.json', 'ui-prefs.json'].includes(name)) result.configBytes += size
        else if (dir === join(dataDir, 'backups') && /^daily-.*\.db$/.test(name)) {
          result.autoBackupBytes += size
          result.autoBackupCount++
        } else if (dir === join(dataDir, 'backups') && /^manual-.*\.db$/.test(name)) {
          result.manualBackupBytes += size
          result.manualBackupCount++
        } else result.otherBytes += size
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') result.incomplete = true
      }
    }
  }

  await scan(dataDir)
  return result
}
