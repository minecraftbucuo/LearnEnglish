import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, CheckCheck, ChevronLeft, ChevronRight, Pause, Play, RefreshCw, Search, SlidersHorizontal, Star, Trash2, Volume2, X } from 'lucide-react'
import type { Collection } from '@shared/books'
import type { EntriesFilter, Entry, EntryChat, EntryType, ReviewWordStatus } from '@shared/types'
import { fmtDateTime, isZhText, speak } from '../../utils'
import { EmText } from '../../components/EmText'
import { Choice } from '../../components/Choice'
import { DateFilter, localDay, type DateFilterValue } from '../../components/DateFilter'
import { Md } from '../../components/Md'
import { BookArticle } from '../../components/BookArticle'

type TypeFilter = EntryType | 'all'

export function LibraryPage({
  initialStatus, initialId, collection, onCollection
}: {
  initialStatus?: ReviewWordStatus
  initialId?: number
  collection?: Collection
  onCollection?: (group?: Collection) => void
}): React.JSX.Element {
  const [entries, setEntries] = useState<Entry[]>([])
  const [selected, setSelected] = useState<Entry | null>(null)
  useEffect(() => {
    if (initialId) void window.api.entryGet(initialId).then(setSelected)
  }, [initialId])
  const [detailWidth, setDetailWidth] = useState<number>(() => {
    const v = Number(localStorage.getItem('le_detail_width'))
    return v >= 300 && v <= 760 ? v : 400
  })
  const draggingRef = useRef(false)
  const widthRef = useRef(detailWidth)

  // 详情面板宽度拖拽（带记忆）
  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      if (!draggingRef.current) return
      const max = Math.min(760, window.innerWidth - 340)
      const w = Math.min(Math.max(window.innerWidth - e.clientX, 300), max)
      widthRef.current = w
      setDetailWidth(w)
    }
    const onUp = (): void => {
      if (!draggingRef.current) return
      draggingRef.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      localStorage.setItem('le_detail_width', String(widthRef.current))
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])
  const [query, setQuery] = useState('')
  const [type, setType] = useState<TypeFilter>('all')
  const [starredOnly, setStarredOnly] = useState(false)
  const [masteredOnly, setMasteredOnly] = useState(false)
  const [status, setStatus] = useState<ReviewWordStatus | null>(initialStatus ?? null)
  const [dateRange, setDateRange] = useState<DateFilterValue>(null)
  const createdFrom = dateRange ? localDay(dateRange.from) : undefined
  const createdTo = dateRange ? localDay(dateRange.to) : undefined

  const [filtersOpen, setFiltersOpen] = useState(false)
  const [sort, setSort] = useState<NonNullable<EntriesFilter['sort']>>('recent')
  const [hasMore, setHasMore] = useState(false)
  const [page, setPage] = useState(0)
  const pageSize = 60
  const listRef = useRef<HTMLDivElement>(null)
  const request = useRef(0)
  const selectedId = selected?.id
  const filtered = !!(starredOnly || masteredOnly || status || dateRange || type !== 'all')
  const load = useCallback(async (): Promise<void> => {
    const token = ++request.current
    const items = await window.api.entriesList({
      query: query.trim() || undefined, type, collection, starredOnly, masteredOnly, sort,
      reviewStatus: status ?? undefined, createdFrom, createdTo,
      limit: pageSize + 1, offset: page * pageSize
    })
    if (token !== request.current) return
    if (!items.length && page > 0) { setPage((n) => n - 1); return }
    setHasMore(items.length > pageSize)
    setEntries(items.slice(0, pageSize))
  }, [query, type, collection, starredOnly, masteredOnly, status, sort, page, createdFrom, createdTo])

  useEffect(() => { setPage(0) }, [query, type, starredOnly, masteredOnly, status, sort, createdFrom, createdTo])
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
    void load()
  }, [load])

  const refreshSelected = useCallback(async () => {
    if (!selectedId) return
    const fresh = await window.api.entryGet(selectedId)
    const moved = collection && fresh && (collection === 'starred') !== fresh.isStarred
    setSelected((current) => current?.id === selectedId ? moved ? null : fresh : current)
  }, [selectedId, collection])
  useEffect(() => window.api.onEntriesChanged(() => {
    void load()
    void refreshSelected()
  }), [load, refreshSelected])

  function resetFilters(): void {
    setStarredOnly(false)
    setMasteredOnly(false)
    setStatus(null)
    setType('all')
    setDateRange(null)
  }

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-zinc-800 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            {collection && onCollection ? <div className="flex items-center gap-1">
              <button className="tool" onClick={() => onCollection()} title="返回我的词书"><ArrowLeft/></button>
              <Choice<Collection> compact label="个人词库分类" value={collection} onChange={onCollection}
                options={[{ value: 'starred', label: '星标学习' }, { value: 'unstarred', label: '未加星' }]} />
            </div> : <h1 className="shrink-0 text-lg font-semibold">生词本</h1>}
            <Choice compact className="choice-quiet" label="排序" value={sort} onChange={setSort} options={[
              { value: 'recent', label: '最近查询' }, { value: 'created', label: '添加时间' },
              { value: 'count', label: '查询次数' }, { value: 'lapses', label: '遗忘次数' },
              { value: 'due', label: '复习时间' }
            ]} />
          </div>
          <div className="flex items-center gap-2">
            <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-2 focus-within:border-teal-500">
              <Search size={15} className="shrink-0 text-zinc-500"/>
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索单词、句子或笔记…"
                className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-zinc-500" />
              {!!query && <button title="清除搜索" onClick={() => setQuery('')}><X size={14}/></button>}
            </label>
            <button className="tool" title="筛选" aria-pressed={filtersOpen || filtered}
              aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}><SlidersHorizontal /></button>
          </div>
          <div className="filter-drawer" aria-hidden={!filtersOpen} inert={!filtersOpen}>
            <div className="min-h-0 overflow-hidden">
              <div className="flex flex-wrap items-center gap-2 px-1 pt-3 pb-1 text-xs text-zinc-300">
                <Choice compact label="类型" value={type} onChange={setType} options={[
                  { value: 'all', label: '全部类型' }, { value: 'word', label: '单词' }, { value: 'sentence', label: '句子' }
                ]} />
                <Choice<ReviewWordStatus | ''> compact label="学习状态" value={status ?? ''} onChange={(next) => {
                  setStatus(next || null)
                  setMasteredOnly(false)
                }} options={[
                  { value: '', label: '全部状态' }, { value: 'new', label: '未学' }, { value: 'due', label: '待复习' },
                  { value: 'today', label: '今日新学' }, { value: 'learned', label: '已学' }
                ]} />
                <DateFilter value={dateRange} onChange={setDateRange} />
                {!collection && <label className="filter-check">
                  <input type="checkbox" checked={starredOnly} onChange={() => setStarredOnly(!starredOnly)} />
                  <Check size={12} strokeWidth={3} />重点
                </label>}
                <label className="filter-check">
                  <input type="checkbox" checked={masteredOnly} onChange={() => { setMasteredOnly(!masteredOnly); setStatus(null) }} />
                  <Check size={12} strokeWidth={3} />熟记
                </label>
              </div>
            </div>
          </div>
          {filtered && <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-teal-300">
            {type !== 'all' && <span>{type === 'word' ? '单词' : '句子'}</span>}
            {status && <span>{{ new: '未学', today: '今日新学', due: '待复习', learned: '已学' }[status]}</span>}
            {starredOnly && <span>重点</span>}{masteredOnly && <span>熟记</span>}
            {dateRange && <span>{createdFrom === createdTo ? createdFrom : `${createdFrom} 至 ${createdTo}`}</span>}
            <button onClick={resetFilters} className="ml-auto text-zinc-500">清除筛选</button>
          </div>}
        </div>
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
          {entries.length === 0 && <p className="p-8 text-center text-sm text-zinc-500">{filtered || query ? '没有匹配的词条' : '暂无查询记录'}</p>}
          {entries.map((e) => {
            const meaning = e.structured?.definitionZh || e.structured?.translation || e.structured?.equivalents?.[0]?.en
            const seen = e.review && (e.review.introducedAt || e.review.reps || e.review.lapses)
            const state = e.mastered ? '熟记' : e.suspended ? '暂停' : !(e.isStarred || e.bookLearner) ? '' :
              !seen ? '未学' : new Date(e.review!.dueAt).getTime() <= Date.now() ? '待复习' : '已学'
            return (
              <div key={e.id} className={`flex w-full items-center gap-2 border-b border-zinc-800 px-4 transition ${
                  selectedId === e.id ? 'bg-teal-500/10' : 'hover:bg-zinc-800/50'}`}>
                {collection && <button className="tool shrink-0" title={e.isStarred ? '取消星标' : '加入星标学习'}
                  onClick={() => void window.api.entryToggleStar(e.id)}>
                  <Star className={e.isStarred ? 'fill-amber-400 text-amber-400' : ''} />
                </button>}
                <button onClick={() => setSelected(e)} className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[15px] font-semibold">{e.text}</span>
                    {!collection && e.isStarred && <Star size={13} className="shrink-0 fill-amber-400 text-amber-400"/>}
                  </div>
                  <div className="mt-1 truncate text-[13px] text-zinc-400">
                    {e.structured?.phonetic && <span className="mr-2 text-zinc-500">{e.structured.phonetic}</span>}
                    {meaning || e.note || (e.type === 'word' ? '单词' : '句子')}
                  </div>
                </div>
                <div className="shrink-0 text-right text-xs text-zinc-500">
                  <div className={state === '待复习' ? 'text-teal-300' : ''}>{state}</div>
                  <div className="mt-1">{sort === 'lapses' ? '遗忘 ' + (e.review?.lapses ?? 0) : '×' + e.lookupCount}</div>
                </div>
                </button>
              </div>
            )
          })}
        </div>
        <footer className="flex items-center justify-between border-t border-zinc-800 px-3 py-1 text-xs text-zinc-500">
          {page || hasMore ? `第 ${page + 1} 页` : `${entries.length} 条`}
          <div><button className="tool" title="上一页" disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft/></button>
            <button className="tool" title="下一页" disabled={!hasMore} onClick={() => setPage(page + 1)}><ChevronRight/></button></div>
        </footer>
      </div>

      {/* 拖拽分隔条 + 详情区 */}
      {selected && (
        <div
          className="w-1.5 shrink-0 cursor-col-resize bg-zinc-800/60 transition-colors hover:bg-teal-500/60"
          onMouseDown={(e) => {
            e.preventDefault()
            draggingRef.current = true
            document.body.style.cursor = 'col-resize'
            document.body.style.userSelect = 'none'
          }}
        />
      )}
      {selected && (
        <EntryDetail
          key={selected.id}
          entry={selected}
          width={detailWidth}
          onChanged={refreshSelected}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  )
}

function EntryDetail({
  entry,
  width,
  onChanged,
  onClose
}: {
  entry: Entry
  width: number
  onChanged: () => Promise<void> | void
  onClose: () => void
}): React.JSX.Element {
  const [chats, setChats] = useState<EntryChat[]>([])
  const [chatQ, setChatQ] = useState('')
  const [pending, setPending] = useState<{
    chatId: string
    entryId: number
    question: string
    answer: string
    error: string | null
  } | null>(null)
  const [relookup, setRelookup] = useState<{
    relookupId: string
    answer: string
    error: string | null
  } | null>(null)
  const entryIdRef = useRef(entry.id)
  const onChangedRef = useRef(onChanged)

  useEffect(() => {
    onChangedRef.current = onChanged
  })

  useEffect(() => {
    void window.api.entryChatList(entry.id).then(setChats)
    entryIdRef.current = entry.id
    setPending(null) // 切换词条：进行中的流继续在后台完成并存库
    setRelookup(null)
    editingRef.current = false // 切换词条：退出文本编辑态
    setEditingText(false)
    return window.api.onEntriesChanged((change) => {
      if (change?.chatEntryId === entry.id) void window.api.entryChatList(entry.id).then(setChats)
    })
  }, [entry.id])

  useEffect(() => {
    const offs = [
      window.api.onChatChunk(({ chatId, delta }) => {
        setPending((p) =>
          p && p.chatId === chatId ? { ...p, answer: p.answer + delta } : p
        )
      }),
      window.api.onChatDone(({ chatId, chat }) => {
        setPending((p) => (p && p.chatId === chatId ? null : p))
        // 只追加到当前正在查看的词条；否则已存库，切回时自然加载
        if (chat.entryId === entryIdRef.current) setChats((cs) => cs.some((c) => c.id === chat.id) ? cs : [...cs, chat])
      }),
      window.api.onChatError(({ chatId, message }) => {
        setPending((p) => (p && p.chatId === chatId ? { ...p, error: message } : p))
      }),
      window.api.onRelookupChunk(({ relookupId, delta }) => {
        setRelookup((r) =>
          r && r.relookupId === relookupId ? { ...r, answer: r.answer + delta } : r
        )
      }),
      window.api.onRelookupDone(({ relookupId, entry: updated }) => {
        setRelookup((r) => (r && r.relookupId === relookupId ? null : r))
        // 只就地刷新当前查看的词条；截图合并等场景 id 已变，切回时自然加载
        if (updated.id === entryIdRef.current) void onChangedRef.current()
      }),
      window.api.onRelookupError(({ relookupId, message }) => {
        setRelookup((r) =>
          r && r.relookupId === relookupId ? { ...r, error: message } : r
        )
      })
    ]
    return () => offs.forEach((f) => f())
  }, [])

  async function toggleStar(): Promise<void> {
    await window.api.entryToggleStar(entry.id)
    await onChanged()
  }
  async function toggleSuspend(): Promise<void> {
    await window.api.entryToggleSuspend(entry.id)
    await onChanged()
  }
  async function toggleMastered(): Promise<void> {
    await window.api.entrySetMastered(entry.id, !entry.mastered)
    await onChanged()
  }
  async function remove(): Promise<void> {
    const ok = await window.api.confirm({
      kind: 'delete', message: '删除词条？', subject: entry.text,
      detail: '讲解、笔记、追问记录和复习进度也将删除。此操作无法撤销。',
      okLabel: '删除'
    })
    if (!ok) return
    try {
      await window.api.entryDelete(entry.id)
      onClose()
    } catch (err) {
      await window.api.alert('删除词条失败', String(err))
    }
  }
  async function ask(): Promise<void> {
    const q = chatQ.trim()
    if (!q || pending) return
    const chatId = crypto.randomUUID()
    setPending({ chatId, entryId: entry.id, question: q, answer: '', error: null })
    setChatQ('')
    try {
      await window.api.entryChatAsk(entry.id, q, chatId)
    } catch (err) {
      setPending((p) => p?.chatId === chatId ? { ...p, error: String(err) } : p)
    }
  }
  async function delChat(chat: EntryChat): Promise<void> {
    if (!await window.api.confirm({
      kind: 'delete', message: '删除这条问答？', subject: chat.question,
      detail: '问题和回答将一并删除，其他记录不受影响。', okLabel: '删除'
    })) return
    try {
      await window.api.entryChatDelete(chat.id)
      setChats((cs) => cs.filter((c) => c.id !== chat.id))
    } catch (err) {
      await window.api.alert('删除问答失败', String(err))
    }
  }
  /** 重新调用 AI 查询：流式显示在下方卡片，完成后覆盖讲解缓存并刷新词条 */
  async function requery(): Promise<void> {
    if (relookup && !relookup.error) return
    const relookupId = crypto.randomUUID()
    setRelookup({ relookupId, answer: '', error: null })
    await window.api.entryRelookup(entry.id, relookupId)
  }

  const s = entry.structured
  const isZh = isZhText(entry.text)
  // 中→英查询的释义都在 equivalents（完整讲解里），意思栏可能一项都没有，此时不渲染空壳
  const hasMeaning = !!(s?.phonetic || s?.pos || s?.definitionZh || s?.translation || s?.definitionEn)

  // 标题点击编辑：修正抓取缺漏字母等（AI 能猜对但记录的文本是错的）
  const [editingText, setEditingText] = useState(false)
  const [editVal, setEditVal] = useState('')
  const editingRef = useRef(false)

  function startEditText(): void {
    setEditVal(entry.text)
    editingRef.current = true
    setEditingText(true)
  }
  function cancelEditText(): void {
    editingRef.current = false
    setEditingText(false)
  }
  async function saveEditText(): Promise<void> {
    if (!editingRef.current) return
    editingRef.current = false
    setEditingText(false)
    const t = editVal.trim()
    if (!t || t === entry.text) return
    const r = await window.api.entryUpdateText(entry.id, t)
    if (!r.ok) {
      await window.api.alert(r.message ?? '保存失败')
      return
    }
    await onChanged()
  }
  return (
    <aside
      className="entry-panel flex shrink-0 flex-col border-l border-zinc-800 bg-zinc-900"
      style={{ width, maxWidth: 'calc(100% - 248px)' }}
    >
      <div className="flex items-center gap-1 border-b border-zinc-800 px-3 py-2">
        <button className="tool" onClick={() => void toggleStar()} title={entry.isStarred ? '取消重点' : '划入重点'}>
          <Star className={entry.isStarred ? 'fill-amber-400 text-amber-400' : ''}/>
        </button>
        {!isZh && <button className="tool" onClick={() => speak(entry.text)} title="朗读"><Volume2/></button>}
        <button className="tool" onClick={() => void requery()} title="重新查询" disabled={!!relookup && !relookup.error}>
          <RefreshCw className={relookup && !relookup.error ? 'animate-spin' : ''}/>
        </button>
        <button className="tool" aria-pressed={entry.mastered} title={entry.mastered ? '取消熟记' : '标记熟记'} onClick={() => void toggleMastered()}><CheckCheck/></button>
        <button className="tool" aria-pressed={entry.suspended} title={entry.suspended ? '恢复复习' : '暂停复习'} onClick={() => void toggleSuspend()}>
          {entry.suspended ? <Play/> : <Pause/>}
        </button>
        <button className="tool danger ml-auto" title="删除词条" onClick={() => void remove()}><Trash2/></button>
        <button className="tool" title="关闭详情" onClick={onClose}><X/></button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <div>
          {editingText ? (
            <input
              autoFocus
              value={editVal}
              onChange={(e) => setEditVal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void saveEditText()
                else if (e.key === 'Escape') cancelEditText()
              }}
              onBlur={() => void saveEditText()}
              className="w-full rounded-lg border border-teal-500 bg-zinc-800/60 px-2 py-1 text-lg font-semibold text-zinc-100 outline-none"
            />
          ) : (
            <div
              onClick={startEditText}
              title="点击修正文本（抓取缺漏字母时用）；改完可点「重新查询」按新文本重讲"
              className="word-title cursor-pointer select-text text-2xl font-semibold text-zinc-100 transition hover:text-teal-300"
            >
              {entry.text}
            </div>
          )}
          <div className="mt-1 flex items-center gap-2 text-[11px] text-zinc-500">
            <span>{entry.type === 'word' ? '单词/短语' : '句子/段落'}</span>
            <span>·</span>
            <span>查询 {entry.lookupCount} 次</span>
            <span>·</span>
            <span>{fmtDateTime(entry.updatedAt)}</span>
          </div>
        </div>

        {entry.structured?.bookCredit && <div className="text-xs text-zinc-500">Ceelog · CC BY-SA 4.0 · AI 释义节选</div>}
        {entry.review && (entry.isStarred || entry.bookLearner) && !entry.mastered && !entry.suspended && (
          <div className="rounded-lg bg-zinc-800/60 px-3 py-2 text-xs text-zinc-400">
            {entry.review.lastReviewedAt ? (
              <>遗忘 {entry.review.lapses} 次 · 下次复习 {fmtDateTime(entry.review.dueAt)}</>
            ) : '尚未正式作答'}
          </div>
        )}

        {relookup && (
          <div className="rounded-xl border border-teal-500/25 bg-zinc-900/60 px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-teal-300">
                {relookup.error ? '重新查询失败' : '重新查询中…'}
              </span>
              <div className="flex-1" />
              <button
                title={relookup.error ? '关闭' : '取消'}
                onClick={() => {
                  if (!relookup.error) void window.api.entryRelookupAbort(relookup.relookupId)
                  setRelookup(null)
                }}
                className="shrink-0 text-zinc-600 transition hover:text-zinc-300"
              >
                <X size={14}/>
              </button>
            </div>
            {relookup.error ? (
              <div className="mt-1 text-[11px] leading-5 text-red-300">{relookup.error}</div>
            ) : relookup.answer ? (
              <div className="mt-1 select-text">
                <Md>{relookup.answer}</Md>
                <span className="stream-cursor text-teal-400" />
              </div>
            ) : (
              <div className="mt-1 flex items-center gap-2 text-xs text-zinc-500">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-teal-400" />
                思考中…
              </div>
            )}
          </div>
        )}

        {hasMeaning && (
          <div className="border-l-2 border-teal-600 pl-3">
            <div className="mb-1.5 text-sm text-zinc-200">
              {s.phonetic && <span className="mr-2 text-zinc-500">{s.phonetic}</span>}
              {s.pos && <span className="mr-1 font-medium text-teal-300">{s.pos}</span>}
              <span>
                <EmText text={s.definitionZh ?? ''} />
              </span>
            </div>
            {s.translation && (
              <div className="text-sm text-zinc-200">
                <EmText text={s.translation} />
              </div>
            )}
            {s.definitionEn && (
              <div className="mt-1 text-xs italic text-zinc-500">{s.definitionEn}</div>
            )}
          </div>
        )}

        {s?.examples?.length ? <div className="space-y-2">
          <SectionTitle>例句</SectionTitle>
          {s.examples.map((ex, i) => <div key={i} className="flex gap-2">
            <div className="min-w-0 flex-1 select-text text-sm leading-6 [overflow-wrap:anywhere]">
              <EmText text={ex.en} /><div className="text-[13px] text-zinc-400"><EmText text={ex.zh}/></div>
            </div>
            <button className="tool" title="朗读例句" onClick={() => speak(ex.en)}><Volume2/></button>
          </div>)}
        </div> : null}
        {(s?.bookCredit || s?.bookWord) && <BookArticle key={s.bookWord ?? entry.text} word={s.bookWord ?? entry.text} />}
        {entry.markdown && (
          <details open={!hasMeaning} className="border-y border-zinc-800 py-3">
            <summary className="text-sm font-medium text-zinc-300">完整讲解</summary>
            <div className="select-text text-[13px] leading-6 text-zinc-200">
              <Md>{entry.markdown}</Md>
            </div>
          </details>
        )}

        {entry.context && (
          <div>
            <SectionTitle>查询上下文</SectionTitle>
            <div className="select-text rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-200/80">
              {entry.context}
            </div>
          </div>
        )}

        <div>
          <SectionTitle>个人笔记</SectionTitle>
          <textarea aria-label="个人笔记" defaultValue={entry.note} maxLength={5000} rows={2}
            onBlur={async (e) => {
              const note = e.currentTarget.value
              if (note === entry.note) return
              try {
                if (!await window.api.entryNote(entry.id, note)) throw new Error('词条不存在')
              } catch (err) {
                await window.api.alert('笔记未保存', String(err))
              }
            }}
            className="w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-teal-500" />
        </div>
        <div>
          <SectionTitle>追问 AI</SectionTitle>
          <div className="space-y-2">
            {chats.length === 0 && (
              <div className="text-xs leading-5 text-zinc-600">
                还没有追问。问点细节（搭配、辨析、例句仿写……），问答会记录在这里，可单条删除。
              </div>
            )}
            {chats.map((c) => (
              <div
                key={c.id}
                className="rounded-xl border border-zinc-800 bg-zinc-900/60 px-3 py-2"
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1 select-text text-[12px] leading-5 text-teal-300">
                    问：{c.question}
                  </div>
                  <button
                    title="删除这条问答"
                    onClick={() => void delChat(c)}
                    className="shrink-0 text-zinc-600 transition hover:text-red-400"
                  >
                  <Trash2 size={14}/>
                  </button>
                </div>
                <div className="mt-1 select-text">
                  <Md>{c.answer}</Md>
                </div>
              </div>
            ))}
          </div>
          {/* 进行中的追问：点击即出现，流式填充 */}
          {pending && pending.entryId === entry.id && (
            <div className="rounded-xl border border-teal-500/25 bg-zinc-900/60 px-3 py-2">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1 select-text text-[12px] leading-5 text-teal-300">
                  问：{pending.question}
                </div>
                {pending.error ? (
                  <button
                    title="关闭"
                    onClick={() => setPending(null)}
                    className="shrink-0 text-zinc-600 transition hover:text-zinc-300"
                  >
                    <X size={14}/>
                  </button>
                ) : (
                  <button
                    title="取消"
                    onClick={() => {
                      void window.api.entryChatAbort(pending.chatId)
                      setPending(null)
                    }}
                    className="shrink-0 text-zinc-600 transition hover:text-zinc-300"
                  >
                    <X size={14}/>
                  </button>
                )}
              </div>
              {pending.error ? (
                <div className="mt-1 text-xs leading-5 text-red-300">{pending.error}</div>
              ) : pending.answer ? (
                <div className="mt-1 select-text">
                  <Md>{pending.answer}</Md>
                  <span className="stream-cursor text-teal-400" />
                </div>
              ) : (
                <div className="mt-1 flex items-center gap-2 text-xs text-zinc-500">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-teal-400" />
                  思考中…
                </div>
              )}
            </div>
          )}
          <div className="mt-2 flex items-center gap-2">
            <input
              value={chatQ}
              onChange={(e) => setChatQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void ask()
              }}
              disabled={!!pending}
              placeholder={pending ? '回答中…' : '问点细节，回车发送'}
              className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-800/40 px-3 py-1.5 text-[13px] text-zinc-200 outline-none transition placeholder:text-zinc-600 focus:border-teal-500"
            />
            <button
              onClick={() => void ask()}
              disabled={!!pending || !chatQ.trim()}
              className="shrink-0 rounded-lg bg-teal-600 px-3 py-1.5 text-[13px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-40"
            >
              提问
            </button>
          </div>
        </div>

      </div>
    </aside>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="mb-2 mt-1 text-sm font-semibold text-zinc-300">{children}</div>
}
