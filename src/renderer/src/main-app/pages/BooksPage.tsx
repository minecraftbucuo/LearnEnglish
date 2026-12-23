import { useEffect, useRef, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronLeft, ChevronRight, CloudDownload,
  FileDown, FileUp, History, Link2, Pause, Play, Star, Trash2, Volume2, X } from 'lucide-react'
import type { BookInfo, BookTransfer, BookWord, Collection, CollectionCounts, ImportPreview } from '@shared/books'
import type { AppSettings } from '@shared/types'
import { LibraryPage } from './LibraryPage'
import { BookArticle } from '../../components/BookArticle'
import { fmtBytes, speak } from '../../utils'

const primary = 'inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-md bg-teal-700 px-3 text-[13px] font-medium text-white transition hover:bg-teal-600 disabled:opacity-50'
const secondary = 'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md border border-zinc-700 px-3 text-[13px] transition hover:border-teal-500 hover:text-teal-300 disabled:opacity-50'
const input = 'h-9 min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-3 text-sm outline-none transition placeholder:text-zinc-500 focus:border-teal-500'

function message(err: unknown): string {
  return String(err).replace(/^.*?Error invoking remote method '[^']+': /, '').replace(/^Error: /, '')
}

export function BooksPage({ onStudy }: { onStudy: () => void }): React.JSX.Element {
  const [list, setList] = useState<BookInfo[]>([])
  const [collection, setCollection] = useState<Collection>()
  const [counts, setCounts] = useState<CollectionCounts>()
  const [settings, setSettings] = useState<AppSettings>()
  const [transfer, setTransfer] = useState<BookTransfer | null>(null)
  const [importing, setImporting] = useState(false)
  const [reading, setReading] = useState<{ book: BookInfo; words: BookWord[] }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const mounted = useRef(false)

  async function refresh(): Promise<void> {
    try {
      const [data, prefs] = await Promise.all([window.api.bookList(), window.api.settingsGet()])
      setSettings(prefs)
      setList(data.books)
      setCounts(data.collections)
      setTransfer(data.transfer)
    } catch (err) { setError(message(err)) }
  }

  useEffect(() => {
    mounted.current = true
    void refresh()
    const off = window.api.onBookTransfer((value) => {
      setTransfer(value)
      if (!value) void refresh()
    })
    const entries = window.api.onEntriesChanged(() => void refresh())
    const changed = window.api.onSettingsChanged(setSettings)
    return () => { mounted.current = false; off(); entries(); changed() }
  }, [])

  async function run(key: string, fn: () => Promise<unknown>): Promise<void> {
    if (busy) return
    setBusy(key)
    setError('')
    try { await fn(); await refresh() } catch (err) {
      if (mounted.current) setError(message(err))
      else await window.api.alert('词书操作失败', message(err))
    } finally { setBusy('') }
  }

  async function install(b: BookInfo): Promise<void> {
    const size = fmtBytes(b.download)
    if (!await window.api.confirm({
      message: b.compact ? '升级为完整词书？' : '从 GitHub 下载词书？', subject: b.title + ' · 下载 ' + size,
      detail: `安装后占用 ${size}，含例句、词形、词源和助记等原文。` +
        (b.compact ? `校验成功后替换 ${fmtBytes(b.bytes)} 精简版，保留学习进度。` : '不会自动加入学习计划。') +
        'Ceelog · CC BY-SA 4.0，AI 生成内容可能有误。',
      okLabel: b.compact ? '升级完整版' : '下载词书'
    })) return
    await run(b.id, () => window.api.bookInstall(b.id))
  }

  async function remove(b: BookInfo): Promise<void> {
    const own = b.kind === 'personal'
    if (await window.api.confirm({ kind: 'delete', message: own ? '删除个人词表？' : '移除离线词书？',
      subject: b.title + ' · ' + fmtBytes(b.bytes), okLabel: own ? '删除词表' : '移除词书',
      detail: (own ? '个人词表不在数据库备份内，删除后无法恢复。' : b.kind === 'legacy' ? '旧版样本已下架，无法重新安装。' : '需要时可重新下载完整版。') + '已学词条、笔记和复习进度保留。'
    })) await run(b.id, () => window.api.bookRemove(b.id))
  }

  async function plan(b: BookInfo, active: boolean): Promise<void> {
    const previous = list.find((x) => x.id === settings?.activeBook)
    if (!active && previous && !await window.api.confirm({ message: '切换学习词书？', subject: b.title,
      detail: `《${previous.title}》将停止引入新词，已学词继续按原计划复习。`, okLabel: '切换词书' })) return
    await run(b.id, () => window.api.settingsSet({ activeBook: active ? '' : b.id }))
  }

  if (collection) return <LibraryPage key={collection} collection={collection} onCollection={setCollection} />
  if (reading) return <WordList {...reading} back={() => setReading(undefined)} />
  const installed = list.filter((b) => b.installed)
  const available = list.filter((b) => !b.installed)
  const total = list.reduce((sum, b) => sum + (b.installed || b.damaged ? b.bytes : 0), 0)

  function row(b: BookInfo): React.JSX.Element {
    const active = b.id === settings?.activeBook && b.installed
    const p = b.progress
    const downloading = transfer?.id === b.id
    const color = b.kind === 'download' ? 'bg-sky-500/10 text-sky-400' : 'bg-amber-500/10 text-amber-300'
    return <article key={b.id} className="rise-in border-b border-zinc-800 py-4">
      <div className="flex items-start gap-4">
        <div className={`flex h-16 w-12 shrink-0 items-center justify-center rounded-r-md border-l-4 border-current ${color}`}>
          <BookOpen strokeWidth={1.6} size={23} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="min-w-0 break-all font-semibold">{b.title}</h3>
            {active && <span className="flex items-center gap-1 text-xs text-teal-300"><Check size={14} />学习中</span>}
            {b.kind === 'download' && !b.damaged && <span className="text-xs text-zinc-500">{b.compact ? '精简版' : '完整版'}</span>}
            {b.damaged && <span className="text-xs text-red-400">文件异常</span>}
          </div>
          <p className="mt-1 text-[13px] text-zinc-400">{b.count.toLocaleString()} 词 · {b.installed || b.damaged ? '占用 ' : '安装后 '}{fmtBytes(b.bytes)} · {b.version}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1 text-xs leading-5 text-zinc-500">
            {b.url ? <button className="inline-flex items-center gap-1 text-left hover:text-teal-300" onClick={() => void window.api.openExternal(b.url!)}>{b.source}<Link2 size={13} /></button> : b.source}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {b.kind === 'personal' && b.installed && <button className="tool" title="导出 CSV" onClick={() => void run(b.id, () => window.api.bookExport(b.id))}><FileDown /></button>}
          {downloading ? <button className={secondary} onClick={() => void window.api.bookCancel()}><X size={15}/>取消 {transfer.percent}%</button>
            : b.kind === 'download' && (!b.installed || b.compact) && <button className={secondary} disabled={!!busy || !!transfer} onClick={() => void install(b)}>
              <CloudDownload size={16}/>{b.compact ? '升级完整版' : b.damaged ? '重新下载' : '下载 ' + fmtBytes(b.download)}
            </button>}
          {(b.installed || b.damaged) && <button className="tool danger" disabled={!!busy || downloading} title={b.kind === 'personal' ? '删除个人词表' : '移除词书'} onClick={() => void remove(b)}><Trash2 /></button>}
        </div>
      </div>
      {downloading && <progress className="study-progress mt-3" max={100} value={transfer.percent} />}
      {!p && b.samples.length > 0 && <div className="exam-text ml-16 mt-1 text-base text-zinc-400">{b.samples.join(' · ')}</div>}
      {p && <div className="ml-16 mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-48 flex-1">
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-400">
            <span>已学 {p.learned}</span><span>熟记 {p.mastered}</span><span>待学 {b.count - p.learned - p.mastered - p.paused}</span>
            {!!p.paused && <span>暂停 {p.paused}</span>}<span>词库重合 {p.overlap}</span>
          </div>
          <progress className="study-progress mt-2" aria-label="词书进度" max={b.count} value={p.learned + p.mastered} />
        </div>
        <div className="flex items-center gap-2">
          <button className={secondary} onClick={() => void run(b.id, async () => setReading({ book: b, words: await window.api.bookWords(b.id) }))}>浏览</button>
          {active && <button className="tool" title="暂停引入新词" onClick={() => void plan(b, true)}><Pause/></button>}
          <button className={primary} disabled={!!busy} onClick={active ? onStudy : () => void plan(b, false)}>
            {active ? <>今日学习<ArrowRight size={15}/></> : <><Play size={14}/>加入计划</>}
          </button>
        </div>
      </div>}
    </article>
  }

  return <div className="h-full overflow-y-auto">
    <div className="mx-auto max-w-5xl px-8 py-7">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">我的词书</h1>
        <button className={primary} onClick={() => setImporting(true)}><FileUp size={16}/>导入词表</button>
      </header>
      {error && <div role="alert" className="mt-4 flex items-center justify-between gap-2 text-sm text-red-400"><span className="break-all">{error}</span><button className="tool" title="关闭提示" onClick={() => setError('')}><X/></button></div>}
      <section className="mt-6">
        <h2 className="font-semibold">个人词库</h2>
        <div className="mt-3 grid grid-cols-2 gap-3">
          {([
            ['starred', '星标学习', Star, 'text-amber-300', `待复习 ${counts?.due ?? 0} · 未学 ${counts?.fresh ?? 0}`],
            ['unstarred', '未加星', History, 'text-sky-400', '查询记录']
          ] as const).map(([key, label, Icon, color, summary]) => (
            <button key={key} onClick={() => setCollection(key)} className="group flex min-w-0 items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3 text-left transition-colors hover:border-teal-500">
              <Icon size={20} className={color + ' shrink-0'} />
              <span className="min-w-0 flex-1"><span className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
                {label}<span className="text-xs text-zinc-500 tabular-nums">{counts?.[key] ?? 0} 条</span>
              </span><span className="mt-1 block text-xs text-zinc-500">{summary}</span></span>
              <ChevronRight size={16} className="shrink-0 text-zinc-500 transition-transform group-hover:translate-x-0.5" />
            </button>
          ))}
        </div>
      </section>
      {!!installed.length && <section className="mt-6">
        <div className="flex items-baseline justify-between gap-4"><h2 className="font-semibold">已安装</h2><span className="text-xs text-zinc-500">{installed.length} 本 · {fmtBytes(total)}</span></div>
        {installed.map(row)}
      </section>}
      {!!available.length && <section className="mt-6">
        <h2 className="font-semibold">可选词书</h2>{available.map(row)}
      </section>}
      <ImportDialog open={importing} close={() => setImporting(false)} refresh={refresh}/>
    </div>
  </div>
}

function WordList({ book, words, back }: { book: BookInfo; words: BookWord[]; back: () => void }): React.JSX.Element {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(0)
  const search = q.trim().toLowerCase()
  const filtered = search ? words.filter((w) => w.word.toLowerCase().includes(search) || w.meaning.includes(search)) : words
  const size = 40
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => { scroll.current?.scrollTo(0, 0) }, [page, q])
  return <div className="mx-auto flex h-full max-w-5xl flex-col px-8 py-6">
    <div className="flex items-center gap-3"><button title="返回词书" className="tool" onClick={back}><ArrowLeft/></button><h1 className="truncate text-lg font-semibold">{book.title}</h1></div>
    <div className="my-4 flex items-center gap-2">
      <input className={input + ' flex-1'} placeholder="搜索单词或释义" aria-label="搜索词书" value={q} onChange={(e) => { setPage(0); setQ(e.target.value) }}/>
      <span className="text-xs text-zinc-500">{filtered.length} 词 · {page + 1} / {Math.max(1, Math.ceil(filtered.length / size))}</span>
      <button className="tool" title="上一页" onClick={() => setPage(page - 1)} disabled={!page}><ChevronLeft /></button>
      <button className="tool" title="下一页" onClick={() => setPage(page + 1)} disabled={(page + 1) * size >= filtered.length}><ChevronRight /></button>
    </div>
    <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto">
      {filtered.slice(page * size, (page + 1) * size).map((w) => <div key={w.word} className="flex items-start gap-3 border-b border-zinc-800 py-3">
        <button className="tool" title="朗读" onClick={() => speak(w.word)}><Volume2/></button>
        <div className="min-w-0 flex-1 select-text text-sm leading-6 [overflow-wrap:anywhere]">
          <span className="exam-text mr-3 text-lg font-semibold">{w.word}</span><span className="text-zinc-500">{w.phonetic}</span>
          {w.article ? <BookArticle word={w.word}>
            <p className="text-zinc-300">{w.meaning}</p>
            {w.example && <p className="text-xs text-zinc-500">{w.example.en} {w.example.zh}</p>}
          </BookArticle> : <p className="text-zinc-300">{w.meaning}</p>}
        </div>
      </div>)}
      {!filtered.length && <p className="py-8 text-center text-sm text-zinc-500">没有匹配的词条</p>}
    </div>
  </div>
}

function ImportDialog({ open, close, refresh }: { open: boolean; close: () => void; refresh: () => Promise<void> }): React.JSX.Element {
  const file = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<ImportPreview>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  async function read(f: File): Promise<void> {
    setError('')
    setPending(true)
    try {
      if (f.size > 1024 * 1024) throw new Error('文件大小不能超过 1 MB')
      const data = await f.text()
      if (data.includes('\ufffd') || data.includes('\0')) throw new Error('仅支持 UTF-8 文本')
      setText(data)
      setTitle(f.name.replace(/\.[^.]+$/, '').slice(0, 40))
    } catch (err) { setError(message(err)) } finally { setPending(false) }
  }

  async function submit(): Promise<void> {
    setPending(true)
    setError('')
    try {
      if (!preview) setPreview(await window.api.bookPreview(text))
      else {
        await window.api.bookCreate(title, text)
        await refresh()
        setPreview(undefined); setText(''); setTitle(''); close()
      }
    } catch (err) { setError(message(err)) } finally { setPending(false) }
  }

  return <Dialog.Root open={open} onOpenChange={(v) => { if (!v && !pending) close() }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="modal-shade"/>
      <Dialog.Popup className="modal-panel space-y-4" style={{ width: 'min(540px, calc(100% - 32px))' }}>
        <div className="flex items-center justify-between"><Dialog.Title className="font-semibold">{preview ? '确认词表' : '导入个人词表'}</Dialog.Title><Dialog.Close className="tool" title="关闭"><X/></Dialog.Close></div>
        <input aria-label="词书名称" className={input + ' w-full'} placeholder="词书名称" maxLength={40} value={title} onChange={(e) => setTitle(e.target.value)}/>
        {preview ? <>
          <div className="flex flex-wrap gap-3 text-[13px] text-zinc-400"><strong className="text-teal-300">可导入 {preview.words.length}</strong><span>补义 {preview.filled}</span><span>重复 {preview.duplicates}</span><span>无效 {preview.invalid}</span><span>缺义 {preview.missing.length}</span></div>
          {!!preview.missing.length && <p className="break-all text-xs leading-5 text-amber-300">缺义将跳过：{preview.missing.slice(0, 12).join('、')}{preview.missing.length > 12 && '…'}</p>}
          <div className="max-h-56 select-text overflow-auto text-sm">
            {preview.words.slice(0, 50).map((w) => <div key={w.word} className="grid grid-cols-[1fr_2fr] gap-2 border-b border-zinc-800 py-2 [overflow-wrap:anywhere]"><span className="exam-text text-base">{w.word}</span><span className="text-zinc-400">{w.meaning}</span></div>)}
            {preview.words.length > 50 && <p className="py-2 text-xs text-zinc-500">预览前 50 词</p>}
          </div>
        </> : <>
          <textarea className={input + ' block w-full resize-none py-2 leading-6'} style={{ height: 180 }} aria-label="词表内容" spellCheck={false}
            value={text} onChange={(e) => setText(e.target.value)} placeholder={'study,学习\napproach,方法\nreduce,减少'} />
          <input hidden ref={file} type="file" accept=".txt,.csv,.tsv" onChange={(e) => {
            const selected = e.target.files?.[0]
            if (selected) void read(selected)
            e.target.value = ''
          }} />
        </>}
        {error && <p role="alert" className="break-all text-xs text-red-400">{error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {preview ? <button className={secondary} disabled={pending} onClick={() => { setPreview(undefined); setError('') }}><ArrowLeft size={15} />返回编辑</button>
            : <button className={secondary} disabled={pending} onClick={() => file.current?.click()}><FileUp size={15}/>TXT / CSV · 1 MB</button>}
          <button className={primary} disabled={pending || !text.trim() || (!!preview && (!preview.words.length || !title.trim()))} onClick={() => void submit()}>
            {preview ? '确认导入' : '预览词表'}<ArrowRight size={15}/>
          </button>
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
