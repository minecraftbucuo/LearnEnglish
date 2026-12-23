import { app, dialog, ipcMain } from 'electron'
import { join } from 'node:path'
import { initDb } from './db'
import { getSettings } from './settings'
import { registerIpc } from './ipc'
import { registerShortcuts, unregisterShortcuts } from './shortcuts'
import {
  broadcast,
  createMainWindow,
  createOverlayWindow,
  createPopupWindow,
  setQuitting,
  showMainWindow
} from './windows'
import { initTray, destroyTray } from './tray'
import updater from 'electron-updater'
import { CH } from '@shared/channels'
import { createUpdates } from './updates'

app.setAppUserModelId('com.learnenglish.desktop')
// 本地交给 Chromium 选择合成器；远程桌面和旧驱动仍可走软件渲染。必须在 ready 前设置。
if (process.platform === 'win32' && (
  app.commandLine.hasSwitch('disable-gpu') || /^RDP-/i.test(process.env.SESSIONNAME ?? '') ||
  !getSettings().hardwareAcceleration
)) app.disableHardwareAcceleration()

// 单实例：再次启动时唤起主窗口
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => showMainWindow())

  app.whenReady().then(async () => {
    try {
      await initDb(join(app.getPath('userData'), 'learn-english.db'))
    } catch (err) {
      dialog.showErrorBox('词库初始化或备份失败', String(err))
      app.quit()
      return
    }
    registerIpc()
    const supported = app.isPackaged && (process.platform === 'win32' ||
      (process.platform === 'linux' && !!process.env.APPIMAGE))
    const updates = createUpdates(supported ? updater.autoUpdater : null, (s) => broadcast(CH.UPDATE_STATUS, s))
    ipcMain.handle(CH.UPDATE_STATUS, () => updates.status())
    ipcMain.handle(CH.UPDATE_ACTION, (_e, action) => updates.action(action))
    if (supported) {
      const check = () => {
        const prefs = getSettings()
        if (prefs.autoCheckUpdates && prefs.lookupMode !== 'offline' && updates.status().phase !== 'available') void updates.action('check')
      }
      const first = setTimeout(check, 15_000)
      const periodic = setInterval(check, 12 * 60 * 60 * 1000)
      app.once('will-quit', () => {
        clearTimeout(first)
        clearInterval(periodic)
      })
    }
    createMainWindow()
    createPopupWindow()
    createOverlayWindow()
    initTray()
    const failedKeys = registerShortcuts()
    if (failedKeys.length) {
      void dialog.showMessageBox({ type: 'warning', message: '部分快捷键不可用', detail: failedKeys.join('、') + ' 已被占用或无效，可在设置中更换。' })
    }

    // 未配置 AI 时也可从今日学习开始离线使用。
    const s = getSettings()
    if (!s.providers.length) showMainWindow('review')

    app.on('activate', () => showMainWindow())
  })

  app.on('before-quit', () => setQuitting(true))
  app.on('will-quit', () => unregisterShortcuts())
  app.on('quit', () => destroyTray())

  // 托盘常驻：关掉所有窗口也不退出
  app.on('window-all-closed', () => {
    // no-op：保持托盘常驻；退出请通过托盘菜单
  })
}
