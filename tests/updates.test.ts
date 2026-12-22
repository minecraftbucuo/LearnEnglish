import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { AppUpdater } from 'electron-updater'
import { createUpdates } from '../src/main/updates'

test('更新必须分别确认下载和安装，检查失败可以重试', async () => {
  let tries = 0
  let downloads = 0
  let installs = 0
  const client = Object.assign(new EventEmitter(), {
    autoDownload: true, autoInstallOnAppQuit: true,
    async checkForUpdates() {
      if (++tries === 1) throw new Error('offline')
      return { isUpdateAvailable: true, updateInfo: { version: '1.0.0', files: [{ size: 500 }] } }
    },
    async downloadUpdate() { downloads++ },
    quitAndInstall() { installs++ }
  })
  const updates = createUpdates(client as unknown as AppUpdater, () => {})
  assert.equal(client.autoDownload, false)
  assert.equal(client.autoInstallOnAppQuit, false)
  await updates.action('check')
  assert.equal(updates.status().phase, 'error')
  await updates.action('check')
  assert.equal(updates.status().phase, 'available')
  assert.equal(downloads, 0)
  await updates.action('download')
  client.emit('download-progress', { percent: 66.6 })
  assert.equal(updates.status().percent, 67)
  await updates.action('install')
  assert.equal(installs, 0)
  client.emit('update-downloaded')
  await updates.action('install')
  assert.equal(installs, 1)
})
