import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Search, SlidersHorizontal, X } from 'lucide-react'
import { lookupOptions } from '@shared/books'
import type { AppSettings } from '@shared/types'
import { lookupLabels } from './lookup-modes'

export function QuickLookup({ onOpenSettings }: { onOpenSettings: () => void }): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [mode, setMode] = useState<ReturnType<typeof lookupOptions>>()

  useEffect(() => {
    void window.api.settingsGet().then((prefs) => setMode((current) => current ?? lookupOptions(prefs)))
    const off = window.api.onSettingsChanged((prefs: AppSettings) => setMode(lookupOptions(prefs)))
    const focus = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      e.preventDefault()
      input.current?.focus()
      input.current?.select()
    }
    window.addEventListener('keydown', focus)
    return () => { off(); window.removeEventListener('keydown', focus) }
  }, [])

  async function submit(): Promise<void> {
    const query = text.trim()
    if (!query) return
    if (query.length > 500) return window.api.alert('单次查询最多 500 个字符')
    input.current?.select()
    try { await window.api.lookupText(query) }
    catch (err) { await window.api.alert('查询失败', String(err)) }
  }

  const labels = mode && lookupLabels[mode.lookupMode]
  const unconfigured = mode?.noProvider && mode.lookupMode !== 'offline'
  return <div className="shrink-0 border-b border-zinc-800 bg-zinc-900">
    <div className="mx-auto flex max-w-5xl items-center gap-2 px-8 py-3">
      <form role="search" aria-label="快捷查询" onSubmit={(e) => { e.preventDefault(); void submit() }}
        className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border border-zinc-700 bg-zinc-950 pr-1 pl-3 text-zinc-500 transition-colors focus-within:border-teal-500 focus-within:text-teal-300">
        <Search size={16} className="shrink-0" />
        <input ref={input} aria-label="快速查询单词或句子" placeholder="快速查询单词或句子" spellCheck={false}
          className="h-full min-w-0 flex-1 text-sm text-zinc-100 outline-none placeholder:text-zinc-500"
          value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') { e.preventDefault(); setText(''); input.current?.blur() }
            if (e.key === 'Enter' && e.repeat) e.preventDefault()
          }} />
        {text && <button type="button" className="tool" title="清空查询" onClick={() => { setText(''); input.current?.focus() }}><X/></button>}
        <button className="tool enabled:text-teal-300" title="查询" type="submit" disabled={!text.trim()}><ArrowRight/></button>
      </form>
      <button type="button" aria-label="打开查词模式设置" onClick={onOpenSettings}
        title={'查词模式设置' + (labels ? ' · ' + labels.label : '') + (unconfigured ? '（AI 未配置）' : '')}
        className="group inline-flex h-9 w-[88px] shrink-0 items-center justify-center gap-1.5 text-[13px] text-zinc-400 transition-colors hover:text-teal-300 focus-visible:text-teal-300">
        <SlidersHorizontal size={15} aria-hidden />
        <span className="underline-offset-4 group-hover:underline">{labels?.short ?? '查词模式'}</span>
      </button>
    </div>
  </div>
}
