import { useEffect, useRef, useState } from 'react'
import { ArrowUp, BookOpen, Library, RefreshCw, Settings2, Square, Star, Volume2, X } from 'lucide-react'
import type { AiDonePayload, LookupStartPayload } from '@shared/types'
import type { LocalMatch } from '@shared/books'
import type { AiChunkPayload, AiErrorPayload, NestedLookupResult } from '@shared/api'
import { Md } from '../components/Md'
import { BookArticle } from '../components/BookArticle'
import { isZhText, speak } from '../utils'
import { prepareSpeech, stopSpeech } from '../speech'

interface Bubble {
  role: 'user' | 'assistant'
  content: string
}

/** 弹窗内双击/选词触发的嵌套查询卡片（追加在正文后，不顶掉当前内容） */
interface NestedCard {
  matches?: LocalMatch[]
  lookupId: string
  text: string
  bubbles: Bubble[] // 讲解 + 追问对话（用户气泡右侧小条）
  streaming: boolean
  error: string | null
  starred: boolean
  noProvider: boolean
  fromCache: boolean
  context: string | null // 句中释义模式：双击所在的原句
}

/** 正文时间线：对话气泡与嵌套查询卡片按发生顺序混排 */
type Item =
  | { kind: 'bubble'; role: 'user' | 'assistant'; content: string }
  | { kind: 'nested'; card: NestedCard }

/** 最后一个对话气泡的下标（没有则 -1） */
function lastBubbleIndex(items: Item[]): number {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === 'bubble') return i
  return -1
}

/** 最后一个嵌套卡片的下标（没有则 -1） */
function lastNestedIndex(items: Item[]): number {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === 'nested') return i
  return -1
}

/** 把增量接到气泡列表最后一个 assistant 气泡上，没有则新开 */
function appendAssistantDelta(bubbles: Bubble[], delta: string): Bubble[] {
  const last = bubbles[bubbles.length - 1]
  if (last?.role === 'assistant')
    return [...bubbles.slice(0, -1), { ...last, content: last.content + delta }]
  return [...bubbles, { role: 'assistant', content: delta }]
}

/** 流结束：用最终 markdown 定格最后一个 assistant 气泡，没有则新开 */
function applyFinalMarkdown(bubbles: Bubble[], markdown: string): Bubble[] {
  const last = bubbles[bubbles.length - 1]
  if (last?.role === 'assistant')
    return [...bubbles.slice(0, -1), { role: 'assistant', content: markdown || last.content }]
  return markdown ? [...bubbles, { role: 'assistant', content: markdown }] : bubbles
}

function LocalSummary({ match }: { match: LocalMatch }): React.JSX.Element {
  return <>
    <p className="leading-6">{match.meaning}</p>
    {match.example && <div className="text-zinc-400">
      <p className="exam-text text-base">{match.example.en.replaceAll('**', '')}</p>
      <p className="mt-0.5 text-xs">{match.example.zh}</p>
    </div>}
  </>
}

function LocalResults({ text, matches = [], ask, save }: {
  text: string; matches?: LocalMatch[]; ask?: () => void; save?: (meaning: string) => Promise<void>
}): React.JSX.Element {
  const [meaning, setMeaning] = useState('')
  const [busy, setBusy] = useState(false)
  return <div className="space-y-3 text-sm">
    {matches.map((match, i) => <div key={i} className="space-y-1.5 border-l-2 border-teal-500/50 pl-3">
      <div className="flex flex-wrap items-baseline gap-2">
        {match.word.toLowerCase() !== text.toLowerCase() && <span className="text-teal-300">可能的原形 · {match.word}</span>}
        {match.phonetic && <span className="text-zinc-300">{match.phonetic}</span>}
        <span className="text-xs text-zinc-500">{match.source}{match.credited && ' · Ceelog · AI 生成'}</span>
      </div>
      {match.article ? <BookArticle word={match.word}><LocalSummary match={match}/></BookArticle> : <LocalSummary match={match}/>}
    </div>)}
    {!matches.length && <p className="text-zinc-400">本地未收录此词条</p>}
    {!matches.length && save && <form className="flex gap-2" onSubmit={async (e) => {
      e.preventDefault()
      if (!meaning.trim() || busy) return
      setBusy(true)
      try { await save(meaning.trim()) } catch (err) { await window.api.alert('保存失败', String(err)) }
      finally { setBusy(false) }
    }}>
      <input className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 outline-none focus:border-teal-500"
        placeholder="手填释义" aria-label="手填释义" maxLength={500} value={meaning} onChange={(e) => setMeaning(e.target.value)} />
      <button className="rounded-md bg-teal-700 px-3 py-2 text-xs text-white disabled:opacity-50" disabled={!meaning.trim() || busy}>保存到重点</button>
    </form>}
    <div className="flex gap-4 text-xs text-teal-300">
      {ask && <button onClick={ask}>请求 AI 讲解</button>}
      {!matches.length && <button onClick={() => void window.api.openMain('books')}>管理离线词书</button>}
      {!matches.length && !ask && <button onClick={() => void window.api.openMain('settings')}>模型设置</button>}
    </div>
  </div>
}

export default function App(): React.JSX.Element {
  const [session, setSession] = useState<LookupStartPayload | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [starred, setStarred] = useState(false)
  const [input, setInput] = useState('')
  const [capturing, setCapturing] = useState(false)
  const [manual, setManual] = useState(false)
  const [fromCache, setFromCache] = useState(false)
  // 嵌套卡各自的追问输入框内容（按 lookupId 分键）
  const [cardInputs, setCardInputs] = useState<Record<string, string>>({})
  const bodyRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const followEnd = useRef(true)
  const lookupIdRef = useRef<string | null>(null) // 根会话

  useEffect(() => {
    const offs = [
      window.api.onEntriesChanged((change) => {
        const stars = change?.stars
        if (!stars) return
        const id = lookupIdRef.current
        if (id && id in stars) setStarred(stars[id])
        setItems((xs) => xs.map((x) => x.kind === 'nested' && x.card.lookupId in stars
          ? { ...x, card: { ...x.card, starred: stars[x.card.lookupId] } } : x))
      }),
      window.api.onSettingsChanged((s) => {
        const noProvider = s.lookupMode === 'offline' || !s.providers.length || !s.activeProviderId
        setSession((current) => current && { ...current, noProvider, manualAI: s.lookupMode !== 'online' })
        setItems((xs) => xs.map((x) => x.kind === 'nested' ? { ...x, card: { ...x.card, noProvider } } : x))
      }),
      window.api.onLookupStart((p) => {
        // 嵌套查询（Alt+Q 在弹窗内选词）：追加卡片，不重置当前内容
        if (p.nested) {
          pushNestedCard({
            matches: p.matches, manualAI: p.manualAI,
            lookupId: p.lookupId,
            text: p.text,
            cachedMarkdown: p.cachedMarkdown ?? null,
            isStarred: p.isStarred,
            noProvider: p.noProvider,
            context: p.context ?? null
          })
          return
        }
        lookupIdRef.current = p.lookupId
        stopSpeech()
        prepareSpeech(p.text, 'lookup')
        followEnd.current = false
        setEditTitle(false)
        titleEditingRef.current = false
        if (bodyRef.current) bodyRef.current.scrollTop = 0
        setCardInputs({})
        setManual(false)
        setSession(p)
        setError(null)
        setStarred(p.isStarred)
        setInput('')
        if (p.capturing) {
          setCapturing(true)
          setFromCache(false)
          setItems([])
          setStreaming(false)
          return
        }
        setCapturing(false)
        setFromCache(false)
        setItems([{ kind: 'bubble', role: 'user', content: p.text }])
        if (p.cachedMarkdown) {
          setStreaming(false)
          setFromCache(true)
          setItems((xs) => [...xs, { kind: 'bubble', role: 'assistant', content: p.cachedMarkdown! }])
        } else if (p.noProvider || p.manualAI) {
          setStreaming(false)
        } else {
          setStreaming(true)
          void window.api.aiStart(p.lookupId)
        }
      }),
      window.api.onLookupFailed(({ lookupId, message }) => {
        if (lookupId !== lookupIdRef.current) return
        setError(message ?? null)
        // 没抓到选中文本 → 转为手动查询模式（自己输入单词查询）
        setCapturing(false)
        setStreaming(false)
        setFromCache(false)
        setItems([])
        setManual(true)
      }),
      window.api.onAiChunk(({ lookupId, delta }: AiChunkPayload) => {
        if (lookupId === lookupIdRef.current) {
          setItems((xs) => {
            const idx = lastBubbleIndex(xs)
            const last = idx >= 0 ? xs[idx] : undefined
            if (last?.kind === 'bubble' && last.role === 'assistant') {
              return [
                ...xs.slice(0, idx),
                { ...last, content: last.content + delta },
                ...xs.slice(idx + 1)
              ]
            }
            return [...xs, { kind: 'bubble', role: 'assistant', content: delta }]
          })
        } else {
          setItems((xs) =>
            xs.map((x) =>
              x.kind === 'nested' && x.card.lookupId === lookupId
                ? { ...x, card: { ...x.card, bubbles: appendAssistantDelta(x.card.bubbles, delta) } }
                : x
            )
          )
        }
      }),
      window.api.onAiDone(({ lookupId, markdown }: AiDonePayload) => {
        if (lookupId === lookupIdRef.current) {
          setStreaming(false)
          setItems((xs) => {
            const idx = lastBubbleIndex(xs)
            const last = idx >= 0 ? xs[idx] : undefined
            if (last?.kind === 'bubble' && last.role === 'assistant') {
              return [
                ...xs.slice(0, idx),
                { ...last, content: markdown || last.content },
                ...xs.slice(idx + 1)
              ]
            }
            return markdown ? [...xs, { kind: 'bubble', role: 'assistant', content: markdown }] : xs
          })
        } else {
          setItems((xs) =>
            xs.map((x) =>
              x.kind === 'nested' && x.card.lookupId === lookupId
                ? {
                    ...x,
                    card: { ...x.card, streaming: false, bubbles: applyFinalMarkdown(x.card.bubbles, markdown) }
                  }
                : x
            )
          )
        }
      }),
      window.api.onAiError(({ lookupId, message }: AiErrorPayload) => {
        if (lookupId === lookupIdRef.current) {
          setStreaming(false)
          setError(message)
        } else {
          setItems((xs) =>
            xs.map((x) =>
              x.kind === 'nested' && x.card.lookupId === lookupId
                ? { ...x, card: { ...x.card, streaming: false, error: message } }
                : x
            )
          )
        }
      })
    ]
    window.api.popupReady()
    return () => offs.forEach((f) => f())
  }, [])

  useEffect(() => {
    if (manual) inputRef.current?.focus()
  }, [manual, session?.lookupId])

  // 首答从头阅读，追问和嵌套卡跟随末尾，主动上滚后暂停跟随。
  useEffect(() => {
    const el = bodyRef.current
    if (el && followEnd.current) el.scrollTop = el.scrollHeight
  }, [items, error, capturing])

  // 快捷键：Esc 先弹出嵌套卡再关闭；Ctrl+S 划重点
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || document.querySelector('[role="dialog"]')) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setItems((xs) => {
          const idx = lastNestedIndex(xs)
          if (idx >= 0) {
            const it = xs[idx]
            if (it.kind === 'nested') void window.api.aiAbort(it.card.lookupId)
            return xs.filter((_, i) => i !== idx)
          }
          void window.api.hidePopup()
          return xs
        })
      } else if (e.ctrlKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault()
        if (!e.repeat && !e.isComposing && session?.text) void star()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [session?.text])

  async function star(id = lookupIdRef.current): Promise<void> {
    if (!id) return
    try { await window.api.starCurrent(id) }
    catch (err) { await window.api.alert('星标未更改', String(err)) }
  }

  /** 弹窗内双击单词 → 嵌套查询卡片 */
  function pushNestedCard(n: {
    matches?: LocalMatch[]
    manualAI?: boolean
    lookupId: string
    text: string
    cachedMarkdown: string | null
    isStarred: boolean
    noProvider: boolean
    context: string | null
  }): void {
    const fromCache = !!n.cachedMarkdown
    const streaming = !fromCache && !n.noProvider && !n.manualAI
    followEnd.current = true
    setItems((xs) => [
      ...xs,
      {
        kind: 'nested' as const,
        card: {
          lookupId: n.lookupId,
          text: n.text,
          bubbles: fromCache ? [{ role: 'assistant', content: n.cachedMarkdown! }] : [],
          streaming, matches: n.matches,
          error: null,
          starred: n.isStarred,
          noProvider: n.noProvider,
          fromCache,
          context: n.context
        }
      }
    ])
    if (streaming) void window.api.aiStart(n.lookupId)
  }

  /** 根查询文本是否是"句子"（镜像主进程 isSingleWord / isZhShort 的粗判） */
  function isSentenceText(t: string): boolean {
    if (isZhText(t)) return t.length > 12 || /[。！？；，、,.!?;]/.test(t)
    const hasSpace = /\s/.test(t)
    return t.length > 32 || (hasSpace && !/^[A-Za-z'-]+ [A-Za-z'-]+$/.test(t))
  }

  async function dblClickLookup(): Promise<void> {
    const sel = window.getSelection()?.toString().trim() ?? ''
    if (!sel || sel.length > 48) return
    const isZh = isZhText(sel)
    if (!isZh && sel.split(/\s+/).length > 2) return
    // 句中释义：双击的词就在当前查询的句子里 → 把原句作为上下文传入
    const root = (session?.text ?? '').trim()
    const context =
      root && isSentenceText(root) && root.toLowerCase().includes(sel.toLowerCase())
        ? root
        : undefined
    try {
      const n: NestedLookupResult = await window.api.nestedLookup(sel, context)
      pushNestedCard(n)
    } catch {
      // 无效文本，忽略
    }
  }

  async function send(): Promise<void> {
    const q = input.trim()
    if (!q || streaming) return
    if (newQuery && q.length > 500) {
      setError('单次查询最多 500 个字符')
      return
    }
    followEnd.current = true
    setError(null)
    // 手动查询模式：无会话/空文本时，输入即为发起查询
    if (newQuery || !lookupIdRef.current) {
      setManual(false)
      await window.api.lookupText(q)
      return
    }
    const id = lookupIdRef.current
    setInput('')
    setItems((xs) => [...xs, { kind: 'bubble', role: 'user', content: q }])
    setStreaming(true)
    await window.api.aiFollowup(id, q)
  }

  /** 在嵌套卡里和该词交流：对话追加在卡内，并落库到该词条的追问 AI 记录 */
  async function sendNested(lookupId: string): Promise<void> {
    const q = (cardInputs[lookupId] ?? '').trim()
    if (!q) return
    const found = items.find((x) => x.kind === 'nested' && x.card.lookupId === lookupId)
    const card = found?.kind === 'nested' ? found.card : undefined
    if (!card || card.streaming || card.noProvider) return
    setCardInputs((m) => ({ ...m, [lookupId]: '' }))
    setItems((xs) =>
      xs.map((x) =>
        x.kind === 'nested' && x.card.lookupId === lookupId
          ? {
              ...x,
              card: { ...x.card, streaming: true, bubbles: [...x.card.bubbles, { role: 'user', content: q }] }
            }
          : x
      )
    )
    await window.api.aiFollowup(lookupId, q)
  }

  /** 嵌套卡重新生成：丢弃当前内容强制重问（句中释义卡会带上原句上下文，缓存命中的旧讲解也会被刷新） */
  async function regenerateNested(lookupId: string): Promise<void> {
    const found = items.find((x) => x.kind === 'nested' && x.card.lookupId === lookupId)
    const card = found?.kind === 'nested' ? found.card : undefined
    if (!card || card.streaming || card.noProvider) return
    setItems((xs) =>
      xs.map((x) =>
        x.kind === 'nested' && x.card.lookupId === lookupId
          ? { ...x, card: { ...x.card, streaming: true, error: null, fromCache: false, bubbles: [] } }
          : x
      )
    )
    await window.api.aiStart(lookupId, true)
  }

  const manualMode = manual && !!session
  const lastItem = items[items.length - 1]
  const lastBubbleIdx = lastBubbleIndex(items)
  const hasAnswer = items.some((it) => it.kind === 'bubble' && it.role === 'assistant')
  const newQuery = manualMode || !session || session.noProvider || !hasAnswer
  const title = manualMode ? '手动查询' : session ? session.text : '查词'

  // 标题点击编辑：修正抓取缺漏的字母（AI 能猜对但记录的文本是错的）
  const [editTitle, setEditTitle] = useState(false)
  const [titleVal, setTitleVal] = useState('')
  const titleEditingRef = useRef(false)

  function startEditTitle(): void {
    if (!session?.text || capturing) return
    setTitleVal(session.text)
    titleEditingRef.current = true
    setEditTitle(true)
  }
  function cancelEditTitle(): void {
    titleEditingRef.current = false
    setEditTitle(false)
  }
  async function saveEditTitle(): Promise<void> {
    if (!titleEditingRef.current) return
    titleEditingRef.current = false
    setEditTitle(false)
    const id = lookupIdRef.current
    const old = session?.text ?? ''
    const t = titleVal.trim()
    if (!id || !t || t === old) return
    const r = await window.api.updateLookupText(id, t)
    if (id !== lookupIdRef.current) return
    if (!r.ok) {
      await window.api.alert(r.message ?? '保存失败')
      return
    }
    if (session?.manualAI || session?.noProvider || streaming) {
      await window.api.lookupText(t)
      return
    }
    setSession((p) => (p ? { ...p, text: t, matches: [], entryId: r.entryId ?? p.entryId } : p))
    setItems((xs) =>
      xs.map((x) =>
        x.kind === 'bubble' && x.role === 'user' && x.content === old ? { ...x, content: t } : x
      )
    )
  }

  const isZh = !!session && !manualMode && isZhText(session.text)
  const badge = manualMode
    ? '手动'
    : isZh
      ? '中→英'
      : (session?.text.trim().split(/\s+/).length ?? 1) > 1
        ? '句子'
        : '单词'

  return (
    <div className="flex h-full flex-col bg-zinc-950 text-zinc-100">
      {/* 标题栏（可拖动） */}
      <header className="app-drag flex shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-900 px-3 py-2">
        <BookOpen size={16} className="text-teal-300" />
        <span className="text-xs font-medium text-zinc-400">{badge}</span>
        {fromCache && <span className="text-xs text-zinc-500">· 缓存</span>}
        <div className="app-no-drag ml-auto flex gap-1">
          {session?.text && !manualMode && !session.noProvider && (hasAnswer || streaming) && (
            <IconBtn title={streaming ? '停止生成' : '重新生成讲解'}
              onClick={() => streaming ? void window.api.aiAbort(session.lookupId) : void regenerate()} busy={capturing}>
              {streaming ? <Square size={14}/> : <RefreshCw size={16}/>}
            </IconBtn>
          )}
          <IconBtn title="生词本" onClick={() => void window.api.openMain('library')}><Library size={17}/></IconBtn>
          <IconBtn title="设置" onClick={() => void window.api.openMain('settings')}><Settings2 size={17}/></IconBtn>
          <IconBtn title="关闭 (Esc)" onClick={() => void window.api.hidePopup()}><X size={18}/></IconBtn>
        </div>
      </header>

      {/* 正文（双击单词即可在下方追加该词的讲解卡片） */}
      <div
        ref={bodyRef}
        onScroll={({ currentTarget: el }) => {
          followEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32
        }}
        className="min-h-0 flex-1 select-text space-y-3 overflow-y-auto px-5 py-4 [overflow-wrap:anywhere]"
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement
          if (target.closest('button, input, textarea, a')) return
          void dblClickLookup()
        }}
      >
        {session?.text && !manualMode && (
          <div key={'title:' + session.lookupId} className="rise-in flex items-start gap-2 pb-1">
            {editTitle ? (
              <input autoFocus value={titleVal} onChange={(e) => setTitleVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) void saveEditTitle()
                  if (e.key === 'Escape') { e.stopPropagation(); cancelEditTitle() }
                }}
                onBlur={() => void saveEditTitle()}
                className="min-w-0 flex-1 rounded-md border border-teal-500 bg-zinc-900 px-2 py-1 outline-none" />
            ) : (
              <h1 onClick={startEditTitle} title="修正查询文本"
                className={`word-title min-w-0 flex-1 cursor-text font-semibold leading-snug hover:text-teal-300 ${title.length > 28 ? 'text-lg' : 'text-[27px]'}`}>
                {title}
              </h1>
            )}
            {!isZh && <button className="tool" title="朗读" onClick={() => speak(session.text)}><Volume2/></button>}
            <button className="tool" title={starred ? '取消重点 (Ctrl+S)' : '划入重点 (Ctrl+S)'}
              onClick={() => void star()} aria-pressed={starred}>
              <Star className={starred ? 'fill-amber-400 text-amber-400' : ''}/>
            </button>
          </div>
        )}
        {!session && <Empty text="暂无查询记录" />}
        {manualMode && !error && <Empty text="手动查询" />}

        {session?.text && !manualMode && (!!session.matches?.length || (!hasAnswer && !streaming)) &&
          <LocalResults key={'local:' + session.lookupId} text={session.text} matches={session.matches}
            save={!hasAnswer && !streaming ? async (meaning) => {
              const saved = await window.api.starCurrent(session.lookupId, meaning)
              if (lookupIdRef.current !== session.lookupId) return
              if (!saved.starred) throw new Error('查询已过期，请重新查询。')
              setStarred(true)
              setSession({ ...session, entryId: saved.entryId, isStarred: true,
                matches: [{ word: session.text, source: '生词本', meaning }] })
            } : undefined}
            ask={!session.noProvider && !streaming && !hasAnswer ? () => void regenerate() : undefined} />}

        {/* 时间线：对话气泡与嵌套查询卡片按发生顺序混排 */}
        {items.map((it, i) =>
          it.kind === 'bubble' ? (
            it.role === 'user' ? i === 0 ? null : (
              <div key={i} className="rise-in flex justify-end">
                <div className="max-w-[85%] rounded-xl rounded-br-sm bg-teal-600 px-3 py-1.5 text-[13px] text-white">
                  {it.content}
                </div>
              </div>
            ) : (
              <div key={i} className="rise-in">
                <div className="pb-2">
                  <Md>{it.content}</Md>
                  {streaming && i === lastBubbleIdx && (
                    <span className="stream-cursor text-teal-400" />
                  )}
                </div>
              </div>
            )
          ) : (
            /* 嵌套查询卡片（双击单词 / 弹窗内 Alt+Q 追加） */
            <div
              key={it.card.lookupId}
              className="rise-in rounded-lg border border-teal-500/25 bg-zinc-900/60"
            >
              <div className="flex items-center gap-2 border-b border-zinc-800 px-3 py-1.5">
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    it.card.context
                      ? 'bg-amber-500/15 text-amber-300'
                      : isZhText(it.card.text)
                        ? 'bg-violet-500/15 text-violet-300'
                        : 'bg-teal-500/15 text-teal-300'
                  }`}
                  title={it.card.context ?? undefined}
                >
                  {it.card.context ? '句中' : isZhText(it.card.text) ? '中→英' : '词'}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-zinc-200">
                  {it.card.text}
                </span>
                {!isZhText(it.card.text) && <button className="tool" title="朗读单词" onClick={() => speak(it.card.text)}><Volume2/></button>}
                <button
                  title={it.card.starred ? '取消重点' : '划入重点'}
                  onClick={() => void star(it.card.lookupId)}
                  className={`rounded px-1 py-0.5 text-[11px] transition hover:bg-zinc-800 ${
                    it.card.starred ? 'text-amber-400' : 'text-zinc-500'
                  }`}
                >
                  <Star size={15} fill={it.card.starred ? 'currentColor' : 'none'} />
                </button>
                <button
                  title="重新生成讲解（句中卡会结合原句上下文）"
                  onClick={() => void regenerateNested(it.card.lookupId)}
                  disabled={it.card.streaming || it.card.noProvider}
                  className="rounded px-1 py-0.5 text-[11px] text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <RefreshCw size={15}/>
                </button>
                <button
                  title="收起（Esc 也可）"
                  onClick={() => {
                    void window.api.aiAbort(it.card.lookupId)
                    setItems((xs) =>
                      xs.filter(
                        (x) => !(x.kind === 'nested' && x.card.lookupId === it.card.lookupId)
                      )
                    )
                  }}
                  className="rounded px-1 py-0.5 text-[11px] text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-300"
                >
                  <X size={16}/>
                </button>
              </div>
              <div className="px-3.5 py-2.5">
                {(!!it.card.matches?.length || (!it.card.streaming && !it.card.bubbles.length)) &&
                  <LocalResults text={it.card.text} matches={it.card.matches}
                    ask={!it.card.noProvider && !it.card.streaming && !it.card.bubbles.length ? () => void regenerateNested(it.card.lookupId) : undefined} />}
                {(
                  <>
                    <div className="space-y-2">
                      {it.card.bubbles.map((b, j) =>
                        b.role === 'user' ? (
                          <div key={j} className="flex justify-end">
                            <div className="max-w-[85%] rounded-lg rounded-br-sm bg-teal-600 px-2.5 py-1 text-[12px] text-white">
                              {b.content}
                            </div>
                          </div>
                        ) : (
                          <div key={j} className="md-body">
                            <Md>{b.content}</Md>
                            {it.card.streaming && j === it.card.bubbles.length - 1 && (
                              <span className="stream-cursor text-teal-400" />
                            )}
                          </div>
                        )
                      )}
                      {it.card.streaming && it.card.bubbles.at(-1)?.role !== 'assistant' && (
                          <div className="text-xs text-zinc-500">正在讲解…</div>
                        )}
                    </div>
                    {it.card.fromCache && !it.card.streaming && (
                      <div className="mt-1 text-right text-[10px] text-zinc-600">
                        已使用缓存
                      </div>
                    )}
                    {it.card.error && (
                      <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] leading-5 text-red-300">
                        {it.card.error}
                      </div>
                    )}
                    {/* 和这个词继续交流：追问记录在该词条的追问 AI 中 */}
                    {!it.card.noProvider && it.card.bubbles.length > 0 && <div className="mt-2.5 flex items-center gap-1.5 border-t border-zinc-800/80 pt-2.5">
                      <input
                        value={cardInputs[it.card.lookupId] ?? ''}
                        onChange={(e) =>
                          setCardInputs((m) => ({ ...m, [it.card.lookupId]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing)
                            void sendNested(it.card.lookupId)
                        }}
                        placeholder={`和「${it.card.text}」交流…`}
                        disabled={it.card.streaming}
                        className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-800/60 px-2.5 py-1 text-[12px] text-zinc-100 outline-none transition placeholder:text-zinc-600 focus:border-teal-500 disabled:opacity-50"
                      />
                      <button
                        onClick={() => void sendNested(it.card.lookupId)}
                        disabled={it.card.streaming || !(cardInputs[it.card.lookupId] ?? '').trim()}
                        className="rounded-md bg-teal-600 px-2.5 py-1 text-[12px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-40"
                      >
                        发送
                      </button>
                    </div>}
                  </>
                )}
              </div>
            </div>
          )
        )}

        {capturing && (
          <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-3 text-xs text-zinc-400">
            <span className="h-2 w-2 animate-pulse rounded-full bg-teal-400" />
            正在获取选中的文本…
          </div>
        )}

        {streaming && lastItem?.kind === 'bubble' && lastItem.role === 'user' && (
          <div className="text-xs text-zinc-500">正在讲解…</div>
        )}

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs leading-5 text-red-300">
            {error}
          </div>
        )}
      </div>

      {/* 追问输入（针对当前主查询） */}
      <footer className="border-t border-zinc-800 bg-zinc-900 p-2.5">
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void send()
            }}
            placeholder={
              newQuery && !streaming
                ? '查询单词或句子'
                : streaming
                  ? '讲解中…'
                  : '继续追问…'
            }
            disabled={streaming || capturing}
            className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-800/60 px-3 py-1.5 text-[13px] text-zinc-100 outline-none transition placeholder:text-zinc-500 focus:border-teal-500 focus:bg-zinc-800 disabled:opacity-50"
          />
          <button
            onClick={() => void send()}
            disabled={streaming || capturing || !input.trim()}
            title={newQuery ? '查询' : '发送'}
            className="flex h-9 w-9 items-center justify-center rounded-md bg-teal-700 text-white transition hover:bg-teal-600 disabled:opacity-40"
          >
            <ArrowUp size={19}/>
          </button>
        </div>
      </footer>
    </div>
  )

  async function regenerate(): Promise<void> {
    const id = lookupIdRef.current
    if (!id || streaming || !session) return
    setError(null)
    followEnd.current = false
    if (bodyRef.current) bodyRef.current.scrollTop = 0
    setFromCache(false)
    setItems([{ kind: 'bubble', role: 'user', content: session.text }])
    setStreaming(true)
    await window.api.aiStart(id, true)
  }
}

function IconBtn({
  children,
  title,
  onClick,
  active,
  busy
}: {
  children: React.ReactNode
  title: string
  onClick: () => void
  active?: boolean
  busy?: boolean
}): React.JSX.Element {
  return (
    <button
      title={title}
      onClick={onClick}
      disabled={busy}
      className={`flex h-7 w-7 items-center justify-center rounded-md text-[13px] transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 ${
        active ? 'text-amber-400' : 'text-zinc-400'
      }`}
    >
      {children}
    </button>
  )
}

function Empty({ text }: { text: string }): React.JSX.Element {
  return <div className="pt-16 text-center text-xs text-zinc-500">{text}</div>
}
