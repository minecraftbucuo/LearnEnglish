import { app, Menu, Tray, nativeImage } from 'electron'
import { TRAY_ICON_BASE64 } from './tray-icon'
import { triggerLookup, triggerScreenshot } from './lookup'
import { showMainWindow, setQuitting, restorePopup } from './windows'
import { getSettings } from './settings'

let tray: Tray | null = null

export function initTray(): void {
  const icon = nativeImage.createFromBuffer(Buffer.from(TRAY_ICON_BASE64, 'base64'))
  tray = new Tray(icon)
  tray.setToolTip('LearnEnglish — 快捷查词')
  rebuildTrayMenu()
  tray.on('double-click', () => showMainWindow())
}

export function rebuildTrayMenu(): void {
  const { hotkeys } = getSettings()
  const label = (name: string, key: string) => key ? name + ' (' + key.replace('CommandOrControl', 'Ctrl') + ')' : name
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: label('查词', hotkeys.lookup), click: () => void triggerLookup() },
      { label: label('截图查询', hotkeys.screenshot), visible: process.platform === 'win32', click: () => void triggerScreenshot() },
      { label: label('找回查词弹窗', hotkeys.recover), click: restorePopup },
      { type: 'separator' },
      { label: '今日学习', click: () => showMainWindow('review') },
      { label: label('生词本', hotkeys.main), click: () => showMainWindow('library') },
      { label: '设置', click: () => showMainWindow('settings') },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          setQuitting(true)
          app.quit()
        }
      }
    ])
  )
}

export function destroyTray(): void {
  tray?.destroy()
  tray = null
}
