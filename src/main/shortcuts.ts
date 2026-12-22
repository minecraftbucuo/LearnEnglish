import { globalShortcut } from 'electron'
import { getSettings } from './settings'
import type { HotkeyConfig } from '@shared/types'
import { triggerLookup, triggerScreenshot } from './lookup'
import { showMainWindow, restorePopup } from './windows'

export function registerShortcuts(hotkeys: HotkeyConfig = getSettings().hotkeys): string[] {
  unregisterShortcuts()
  const failed: string[] = []
  const map: Record<string, () => void> = {
    lookup: () => void triggerLookup(),
    screenshot: () => void triggerScreenshot(),
    main: () => showMainWindow('library'),
    recover: () => restorePopup()
  }
  for (const [action, key] of Object.entries(hotkeys)) {
    if (!key) continue
    if (action === 'screenshot' && process.platform !== 'win32') continue // Linux 暂不支持截图查询
    const fn = map[action]
    if (!fn) continue
    try {
      if (globalShortcut.isRegistered(key) || !globalShortcut.register(key, fn)) failed.push(key)
    } catch {
      failed.push(key)
    }
  }
  return failed
}

export function unregisterShortcuts(): void {
  globalShortcut.unregisterAll()
}
