import type { AppUpdater } from 'electron-updater'
import type { UpdateStatus } from '@shared/types'

type Client = Pick<AppUpdater, 'autoDownload' | 'autoInstallOnAppQuit' | 'allowPrerelease' |
  'allowDowngrade' | 'on' | 'checkForUpdates' | 'downloadUpdate' | 'quitAndInstall'>

export function createUpdates(client: Client | null, notify: (status: UpdateStatus) => void) {
  let status: UpdateStatus = { phase: client ? 'idle' : 'unsupported' }
  function publish(next: UpdateStatus): void {
    status = next
    notify(next)
  }
  function fail(err: unknown): void {
    publish({ phase: 'error', message: err instanceof Error ? err.message.slice(0, 200) : '更新失败' })
  }
  if (client) {
    client.autoDownload = false
    client.autoInstallOnAppQuit = false
    client.allowPrerelease = false
    client.allowDowngrade = false
    client.on('error', fail)
    client.on('download-progress', ({ percent }) => {
      if (status.phase === 'downloading') publish({ ...status, percent: Math.round(percent) })
    })
    client.on('update-downloaded', () => publish({ ...status, phase: 'ready', percent: 100 }))
  }
  async function action(type: 'check' | 'download' | 'install'): Promise<void> {
    if (!client || status.phase === 'checking' || status.phase === 'downloading') return
    try {
      if (type === 'check' && status.phase !== 'ready') {
        publish({ phase: 'checking' })
        const result = await client.checkForUpdates()
        if (!result) return publish({ phase: 'unsupported' })
        const info = result.updateInfo
        publish(result.isUpdateAvailable
          ? { phase: 'available', version: info.version, size: info.files[0]?.size }
          : { phase: 'current' })
      } else if (type === 'download' && status.phase === 'available') {
        publish({ ...status, phase: 'downloading', percent: 0 })
        await client.downloadUpdate()
      } else if (type === 'install' && status.phase === 'ready') {
        client.quitAndInstall(false, true)
      }
    } catch (err) {
      fail(err)
    }
  }
  return { status: () => status, action }
}
