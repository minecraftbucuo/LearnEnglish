import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Search, X } from 'lucide-react'
import type { LookupMode } from '@shared/books'
import type { AppSettings } from '@shared/types'
import { Choice } from '../components/Choice'

export function QuickLookup(): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [mode, setMode] = useState<LookupMode>('online')
  const [hasAI, setHasAI] = useState(false)

  useEffect(() => {
    const update = (prefs: AppSettings) => {
      setMode(prefs.lookupMode)
      setHasAI(!!prefs.providers.length && !!prefs.activeProviderId)
    }
    void window.api.settingsGet().then(update)
    const off = window.api.onSettingsChanged(update)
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

  return <div className="shrink-0 border-b border-zinc-800 bg-zinc-900">
    <div className="mx-auto flex max-w-5xl items-center gap-3 px-8 py-3">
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
      <Choice<LookupMode> label="查词模式" value={mode} className="w-56 shrink-0" options={[
        { value: 'online', label: hasAI ? '自动 AI 讲解' : '自动 AI（未配置）' },
        { value: 'fallback', label: '本地优先，未命中自动 AI' },
        { value: 'local', label: '本地优先，手动 AI' },
        { value: 'offline', label: '仅离线' }
      ]} onChange={(lookupMode) => {
        void window.api.settingsSet({ lookupMode }).catch((err) => window.api.alert('切换查词模式失败', String(err)))
      }} />
    </div>
  </div>
}
