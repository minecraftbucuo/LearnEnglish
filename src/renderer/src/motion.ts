import { flushSync } from 'react-dom'
import { useSyncExternalStore } from 'react'
import type { AppSettings } from '@shared/types'

type Theme = AppSettings['theme']
const root = document.documentElement
const reduced = matchMedia('(prefers-reduced-motion: reduce)')

export function transition(types: string[], update: () => void): void {
  if (document.hidden || reduced.matches || !document.startViewTransition) {
    update()
    return
  }
  const view = document.startViewTransition({ types, update: () => flushSync(update) })
  // 连续点击会由 Chromium 跳过上一次过渡，更新回调仍会执行。
  void view.ready.catch(() => {})
}

function readTheme(): Theme {
  return root.classList.contains('light') ? 'light' : 'dark'
}

const listeners = new Set<() => void>()
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, readTheme)
}

// 只有发起切换的窗口做圆形揭幕，启动和其他窗口收到广播时直接应用。
let reveal: { theme: Theme; x: number; y: number } | undefined
let target: Theme = readTheme()
function applyTheme(theme: Theme): void {
  if (target === theme) return
  target = theme
  const apply = () => {
    if (theme !== target) return
    root.classList.toggle('light', theme === 'light')
    listeners.forEach((listener) => listener())
  }
  if (reveal?.theme !== theme) return apply()
  const { x, y } = reveal
  reveal = undefined
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
  root.style.setProperty('--reveal-center', `${x}px ${y}px`)
  root.style.setProperty('--reveal-radius', `${Math.ceil(radius)}px`)
  transition(['theme'], apply)
}

export function initTheme(): void {
  let received = false
  window.api.onSettingsChanged((s) => {
    received = true
    applyTheme(s.theme)
  })
  void window.api.settingsGet().then((s) => { if (!received) applyTheme(s.theme) })
}

export async function chooseTheme(event: React.MouseEvent<HTMLButtonElement>, theme: Theme): Promise<void> {
  if (theme === target) return
  const rect = event.currentTarget.getBoundingClientRect()
  const x = event.detail ? event.clientX : rect.left + rect.width / 2
  const y = event.detail ? event.clientY : rect.top + rect.height / 2
  reveal = { theme, x, y }
  try {
    await window.api.settingsSet({ theme })
  } catch (err) {
    reveal = undefined
    await window.api.alert('外观未保存', String(err))
  }
}
