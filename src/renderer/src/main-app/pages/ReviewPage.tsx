import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, BookMarked, CheckCircle2, ChevronLeft, ChevronRight, Flame, Headphones, Keyboard, Layers, Undo2, Volume2 } from 'lucide-react'
import type {
  Entry,
  Rating,
  ReviewCard,
  ReviewMode,
  ReviewQueue,
  ReviewStats,
  ReviewWordStatus
} from '@shared/types'
import { fmtDateTime, isZhText, speak } from '../../utils'
import { prepareSpeech, stopSpeech } from '../../speech'
import { EmText } from '../../components/EmText'
import { Md } from '../../components/Md'
import { BookArticle } from '../../components/BookArticle'
import { clozeParts } from '../cloze'

type Phase = 'idle' | 'session' | 'done'

type SessionCard = ReviewCard & { relearn?: boolean; preview?: boolean }

function studyCards(cards: ReviewCard[]): SessionCard[] {
  const result: SessionCard[] = cards.filter((c) => !c.isNew)
  const fresh = cards.filter((c) => c.isNew)
  for (let i = 0; i < fresh.length; i += 4) {
    const group = fresh.slice(i, i + 4)
    result.push(...group.map((c) => ({ ...c, preview: true })), ...group)
  }
  return result
}
interface AnswerRecord {
  cardIndex: number
  entryId: number
  rating: Rating
  mastered: boolean
  inserted: number | null
}

export function ReviewPage({
  active,
  onOpenWords
}: {
  active: boolean
  onOpenWords: (status?: ReviewWordStatus, id?: number) => void
}): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('idle')
  const [mode, setMode] = useState<ReviewMode>('recall')
  // 专项练习和同轮巩固只写日志，不改排期。
  const [practice, setPractice] = useState(false)
  const [queue, setQueue] = useState<SessionCard[]>([])
  const [idx, setIdx] = useState(0)
  const [history, setHistory] = useState<AnswerRecord[]>([])
  const [redo, setRedo] = useState<AnswerRecord | null>(null)
  const [loading, setLoading] = useState(true)
  const [queueInfo, setQueueInfo] = useState<ReviewQueue | null>(null)
  const [stats, setStats] = useState<ReviewStats | null>(null)
  const busy = useRef(false)
  const batchLimit = useRef(0)
  const [recent, setRecent] = useState<Entry[]>([])
  const [error, setError] = useState('')
  const version = useRef(0)

  const load = useCallback(async () => {
    const request = ++version.current
    try {
      const [q, s, words] = await Promise.all([
        window.api.reviewQueue(), window.api.reviewStats(), window.api.entriesList({ limit: 5, queriedOnly: true })
      ])
      if (request !== version.current) return
      setRecent(words.slice(0, 5))
      setQueueInfo(q)
      setStats(s)
      setError('')
    } catch (err) {
      setError(String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!active || phase === 'session') return
    const refresh = () => void load()
    refresh()
    const timer = window.setInterval(refresh, 60_000)
    const off = window.api.onEntriesChanged(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      off()
    }
  }, [active, phase, load])

  useEffect(() => window.api.onSettingsChanged((s) => {
    if (phase !== 'session') return
    const remaining = queue.slice(idx)
    if (remaining.some((card) => card.bookId && card.bookId !== s.activeBook) ||
        (s.dailyNew < batchLimit.current && remaining.some((card) => card.isNew))) {
      setPhase('idle')
    }
  }), [queue, phase, idx])

  async function start(kind: 'daily' | 'new' | ReviewMode, errorsOnly = false): Promise<void> {
    if (busy.current) return
    busy.current = true
    try {
      const isPractice = kind !== 'new' && kind !== 'daily'
      let cards: ReviewCard[]
      if (isPractice) {
        cards = await window.api.practiceQueue(kind, errorsOnly)
      } else {
        const q = await window.api.reviewQueue()
        batchLimit.current = q.dailyNew
        cards = kind === 'daily' ? [...q.due, ...q.newCards] : q.newCards
      }
      if (!cards.length) {
        if (isPractice) await window.api.alert(kind === 'spelling' ? '没有可拼写的英文词条' : '暂无可练习的词条')
        await load()
        return
      }
      setMode(isPractice ? kind : 'recall')
      setPractice(isPractice)
      const batch = cards.slice(0, 20)
      setQueue(isPractice ? batch : studyCards(batch))
      setIdx(0)
      setHistory([])
      setRedo(null)
      setPhase('session')
    } catch (err) {
      await window.api.alert('无法开始本轮', String(err))
    } finally {
      busy.current = false
    }
  }

  async function handleAnswer(rating: Rating, answerMode: ReviewMode, mastered = false): Promise<void> {
    const card = queue[idx]
    if (!active || phase !== 'session' || !card || card.preview || busy.current) return
    busy.current = true
    try {
      const bookEntry = card.bookId ? await window.api.bookAnswer(card.bookId, card.entry.text, rating, mastered) : null
      const entryId = bookEntry?.id ?? card.entry.id
      const saved = card.bookId ? bookEntry : mastered
        ? await window.api.entrySetMastered(entryId, true)
        : await window.api.reviewAnswer(entryId, rating, answerMode, practice || !!card.relearn, card.entry.text)
      if (!saved) {
        setPhase('idle')
        await window.api.alert('词条或学习计划已更改，请重新开始本轮。')
        return
      }
      // 一轮至多额外巩固一次，原排期仍由首次作答决定。避免尾卡原地循环。
      const inserted = !mastered && !card.relearn && rating !== 3 && idx + 1 < queue.length
        ? Math.min(idx + 4, queue.length) : null
      if (inserted !== null) {
        const next = [...queue]
        // 撤销后原卡仍按词书重新验证；只有额外巩固使用已落库的词条。
        next.splice(inserted, 0, { ...card, bookId: undefined, entry: bookEntry ?? card.entry, isNew: false, relearn: true })
        setQueue(next)
      }
      setHistory((h) => [...h, { cardIndex: idx, entryId, rating, inserted, mastered }])
      setRedo(null)
      if (idx + 1 >= queue.length) setPhase('done')
      else setIdx(idx + 1)
    } catch (err) {
      await window.api.alert('作答未保存', String(err))
    } finally {
      busy.current = false
    }
  }

  async function handleBack(): Promise<void> {
    const h = history.at(-1)
    if (!h || busy.current) return
    busy.current = true
    try {
      const ok = h.mastered ? await window.api.entrySetMastered(h.entryId, false) : await window.api.reviewUndo(h.entryId)
      if (!ok) {
        await window.api.alert('该条记录已无法撤销。')
        return
      }
      if (h.inserted !== null) setQueue((qs) => qs.filter((_, i) => i !== h.inserted))
      setRedo(h)
      setHistory((hs) => hs.slice(0, -1))
      setIdx(h.cardIndex)
      setPhase('session')
    } catch (err) {
      await window.api.alert('撤销失败', String(err))
    } finally {
      busy.current = false
    }
  }

  function handleForward(): void {
    if (redo?.cardIndex === idx) void handleAnswer(redo.rating, mode, redo.mastered)
  }

  if (loading) return <Centered>加载中…</Centered>

  if (phase === 'idle' || phase === 'done') {
    const newRemaining = queueInfo?.newRemaining ?? 0
    const dailyNew = queueInfo?.dailyNew ?? 20
    const due = queueInfo?.dueCount ?? 0
    const learned = stats?.learned ?? 0
    const completed = stats?.reviewedToday ?? 0
    const left = due + newRemaining
    const progress = completed ? Math.round(100 * completed / (completed + left)) : 0
    const today = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })
    return (
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-5xl px-8 py-7">
          <header className="flex items-center justify-between gap-3">
            <div className="flex items-baseline gap-4">
              <h1 className="text-xl font-semibold">今日学习</h1>
              <span className="text-sm text-zinc-500">{today}</span>
            </div>
            <span className="flex items-center gap-2 text-sm text-zinc-400"><Flame size={17} className="text-orange-400"/>连续 {stats?.streakDays ?? 0} 天</span>
          </header>
          {error && <button className="mt-3 text-red-400" onClick={() => void load()}>读取失败，重试</button>}
          {phase === 'done' && (
            <div role="status" className="rise-in mt-4 flex items-center gap-2 bg-teal-500/10 px-4 py-3 text-sm text-teal-300">
              <CheckCircle2 size={18} />本轮完成 · {new Set(history.map((h) => h.entryId)).size} 张 · 作答 {history.length} 次
              <button onClick={() => void handleBack()} className="ml-auto flex items-center gap-2"><Undo2 size={15}/>重评上一张</button>
            </div>
          )}
          <section className="mt-6 border-y border-zinc-800 py-6">
            <div className="grid grid-cols-3 divide-x divide-zinc-800">
              {([['due', '待复习', due, 'text-teal-300'], ['new', '可学新词', newRemaining, 'text-sky-400'], ['today', '今日新学', stats?.newToday ?? 0, 'text-zinc-100']] as const).map(([key, label, value, color]) => (
                <button key={key} onClick={() => key === 'new' && queueInfo?.bookNew ? void window.api.openMain('books') : onOpenWords(key)} className="group text-left not-first:pl-7">
                  <span className="flex items-center gap-2 text-sm text-zinc-400">{label}<ChevronRight size={14} className="transition group-hover:translate-x-1" /></span>
                  <span className={`mt-1 block text-3xl font-semibold tabular-nums ${color}`}>{value}</span>
                </button>
              ))}
            </div>
            <div className="mt-6 flex items-center gap-6">
              <div className="min-w-0 flex-1">
                <div className="mb-2 flex justify-between gap-2 text-xs text-zinc-400">
                  <span>今日已学 {completed} 张</span><span>{progress}%</span>
                </div>
                <progress max="100" value={progress} className="study-progress" />
              </div>
              <button onClick={() => left ? void start('daily') : onOpenWords()} className="study-start flex h-11 items-center gap-4 rounded-md bg-teal-700 px-5 text-sm font-medium text-white hover:bg-teal-600">
                {left ? '开始今日学习' : '打开生词本'}<ArrowRight size={17}/>
              </button>
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
              <button className="flex min-w-0 items-center gap-2 hover:text-teal-300" onClick={() => void window.api.openMain('books')}>
                <BookMarked size={15} className="shrink-0 text-teal-300"/>
                <span className="truncate">{queueInfo?.bookTitle || '管理词书'}</span><ChevronRight size={13} className="shrink-0"/>
              </button>
              {newRemaining > 0 && <span>星标学习 {newRemaining - (queueInfo?.bookNew ?? 0)} · 词书新词 {queueInfo?.bookNew ?? 0}</span>}
              {!left && <span>{queueInfo?.nextDue ? '下次复习 · ' + fmtDateTime(queueInfo.nextDue) : '当前没有待学词条'}</span>}
              <label className="flex items-center gap-2">每日上限
                <input aria-label="每日新卡上限" type="number" min={0} max={200} key={dailyNew} defaultValue={dailyNew}
                  className="h-7 w-16 rounded-md border border-zinc-700 bg-zinc-900 px-2 tabular-nums text-zinc-200 outline-none focus:border-teal-500"
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                  onBlur={async (e) => {
                    const value = e.currentTarget.value
                    const next = value ? Math.max(0, Math.min(200, Math.trunc(Number(value)))) : dailyNew
                    e.currentTarget.value = String(next)
                    if (next === dailyNew) return
                    try { await window.api.settingsSet({ dailyNew: next }); await load() }
                    catch (err) { await window.api.alert('未能保存上限', String(err)) }
                  }} />
              </label>
            </div>
          </section>
          <div className="mb-3 mt-6 flex items-center justify-between">
            <h2 className="font-semibold">专项练习</h2>
            {newRemaining > 0 && <button onClick={() => void start('new')} className="ml-auto mr-4 text-xs text-teal-300">只学习新词</button>}
            <button onClick={() => onOpenWords('learned')} className="flex items-center gap-1 text-xs text-zinc-500 hover:text-teal-300">已学 {learned} 张 <ChevronRight size={14}/></button>
          </div>
          <div className="grid grid-cols-3 gap-3">
            {([
              ['recall', '识记练习', Layers, 'text-teal-300'], ['spelling', '拼写练习', Keyboard, 'text-sky-400'],
              ['dictation', '听写练习', Headphones, 'text-orange-400']
            ] as const).map(([kind, label, Icon, color]) => (
              <button key={kind} onClick={() => void start(kind)} disabled={!learned}
                className="practice-action flex items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-4 text-sm font-medium transition enabled:hover:border-teal-500 disabled:opacity-50">
                <Icon size={20} className={color} />{label}<ArrowUpRight size={15} className="ml-auto text-zinc-500" />
              </button>
            ))}
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-zinc-800 pb-5">
            <h2 className="text-sm font-medium">错词本 <span className="ml-1 text-xs font-normal text-zinc-500">近 30 天</span></h2>
            <div className="ml-auto flex flex-wrap gap-2">
              {([['recall', '识记'], ['spelling', '拼写'], ['dictation', '听写']] as const).map(([kind, label]) => {
                const count = queueInfo?.mistakes[kind] ?? 0
                return <button key={kind} disabled={!count} onClick={() => void start(kind, true)}
                  title={label + '错词重练 · 连续答对两次移出'}
                  className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[13px] text-teal-300 enabled:hover:bg-teal-500/10 disabled:text-zinc-500">
                  {label} {count}<ChevronRight size={13} />
                </button>
              })}
            </div>
          </div>
          <div className="mb-2 mt-6 flex items-center justify-between">
            <h2 className="font-semibold">最近查询</h2>
            <button onClick={() => onOpenWords()} className="flex items-center gap-1 text-xs text-zinc-500 hover:text-teal-300">查看全部 <ChevronRight size={14}/></button>
          </div>
          {!recent.length && <div className="py-6 text-sm text-zinc-500">还没有查询记录</div>}
          {recent.map((entry) => (
            <div key={entry.id} className="flex items-center gap-3 border-b border-zinc-800 py-1.5">
              <button className="tool" title="朗读" disabled={isZhText(entry.text)} onClick={() => speak(entry.text)}><Volume2 /></button>
              <button onClick={() => onOpenWords(undefined, entry.id)} className="grid min-w-0 flex-1 grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-3 py-1 text-left text-sm">
                <span className={isZhText(entry.text) ? 'truncate font-medium' : 'exam-text truncate text-[17px]'}>{entry.text}</span>
                <span className="truncate text-zinc-500">{entry.structured?.definitionZh || entry.structured?.translation || entry.structured?.equivalents?.[0]?.en}</span>
                <span className="text-xs text-zinc-500">{fmtDateTime(entry.updatedAt).slice(5)}</span>
              </button>
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <ReviewSession
      key={idx}
      active={active}
      cards={queue}
      index={idx}
      mode={mode}
      practice={practice}
      canBack={history.length > 0}
      onBack={handleBack}
      canForward={!!redo && redo.cardIndex === idx}
      onForward={handleForward}
      onAnswer={handleAnswer}
      onContinue={() => { if (!busy.current) setIdx(idx + 1) }}
      onExit={() => { if (!busy.current) setPhase('idle') }}
    />
  )
}

// ---------- 复习会话 ----------

// 自评三档（默默背单词式）：认识 / 模糊 / 不认识，展示顺序与按键一致
const SELF_RATINGS: { rating: Rating; label: string; color: string; key: string }[] = [
  { rating: 3, label: '认识', color: 'bg-teal-700 hover:bg-teal-600', key: '1' },
  { rating: 2, label: '模糊', color: 'bg-amber-500/10 text-amber-300 hover:bg-amber-500/20', key: '2' },
  { rating: 1, label: '不认识', color: 'bg-red-500/10 text-red-300 hover:bg-red-500/20', key: '3' }
]

function ClozeExample({ entry }: { entry: Entry }): React.JSX.Element | null {
  const parts = clozeParts(entry.text, [entry.context, ...(entry.structured?.examples ?? []).map((ex) => ex.en)])
  if (!parts) return null
  return (
    <p className="exam-text mx-auto mt-5 max-w-lg select-text text-center text-[19px] leading-8 text-balance text-zinc-300">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="cloze-line" role="img" aria-label="填空" />}
          {part}
        </Fragment>
      ))}
    </p>
  )
}

function ReviewSession({
  active,
  cards,
  index,
  mode,
  practice,
  canBack,
  onBack,
  canForward,
  onForward,
  onAnswer,
  onContinue,
  onExit
}: {
  active: boolean
  cards: SessionCard[]
  index: number
  mode: ReviewMode
  practice: boolean
  canBack: boolean
  onBack: () => void
  canForward: boolean
  onForward: () => void
  onAnswer: (rating: Rating, mode: ReviewMode, mastered?: boolean) => Promise<void>
  onContinue: () => void
  onExit: () => void
}): React.JSX.Element {
  const card = cards[index]
  const [flipped, setFlipped] = useState(!!card.preview)
  const [spellingInput, setSpellingInput] = useState('')
  const retried = useRef(false)
  const [spellingStatus, setSpellingStatus] = useState<'typing' | 'correct' | 'wrong' | 'revealed'>(
    'typing'
  )
  const inputRef = useRef<HTMLInputElement>(null)

  const entry = card.entry
  const s = entry.structured
  const isZh = isZhText(entry.text)
  const answerText = s?.definitionZh || s?.translation || ''
  // 拼写只对「有释义的英文单词」生效；句子/中文词/无释义卡自动按识记翻面处理（否则无法作答会卡死）
  const dictation = mode === 'dictation'
  const spelling = mode !== 'recall' && entry.type === 'word' && !isZh && (!!answerText || dictation)
  const recallLike = !spelling

  useEffect(() => {
    if (!active) return
    if (dictation) speak(entry.text)
    else if (!spelling) prepareSpeech(entry.text, 'review')
    const next = cards[index + 1]
    if (next) prepareSpeech(next.entry.text, 'next')
    return stopSpeech
  }, [active, spelling, dictation, entry.text, cards, index])

  // 拼写输入框：换卡后自动聚焦
  useEffect(() => {
    if (active && spelling && spellingStatus === 'typing') inputRef.current?.focus()
  }, [active, spelling, spellingStatus])

  // 卡片切换会卸载当前会话视图；切页时暂停，避免旧定时器跳过下一张。
  useEffect(() => {
    if (!active || spellingStatus !== 'correct') return
    const timer = window.setTimeout(() => void onAnswer(retried.current ? 2 : 3, mode), 650)
    return () => window.clearTimeout(timer)
  }, [active, spellingStatus, mode, onAnswer])

  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return
      if (e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest('input, textarea, [role="combobox"], [role="dialog"], [role="search"], [role="listbox"]'))) return
      // 点击当前学习页返回会话后，空格仍用于翻卡；其他导航按钮保留键盘激活行为。
      if (e.key === ' ' && e.target instanceof HTMLElement &&
          e.target.closest('nav button:not([aria-current]), footer, summary')) return
      // ← 回到上一张重新评分；→ 保持上一次的选择进入下一张
      //（拼写输入框内由输入框拦截按键，不会到这里）
      if (e.key === 'ArrowLeft') {
        if (canBack) {
          e.preventDefault()
          onBack()
        }
        return
      }
      if (e.key === 'ArrowRight') {
        if (canForward) {
          e.preventDefault()
          onForward()
        }
        return
      }
      // 空格翻面仅识记类卡片（拼写模式的空格是输入内容）
      if (e.key === ' ' && recallLike) {
        e.preventDefault()
        if (card.preview) onContinue()
        else setFlipped((f) => !f)
        return
      }
      if (card.preview) return
      // 识记类：翻面后数字键自评（认识/模糊/不认识/熟记）
      if (recallLike) {
        const choice = SELF_RATINGS.find((r) => r.key === e.key)
        if (flipped && (choice || e.key === '4')) {
          e.preventDefault()
          if (choice) void onAnswer(choice.rating, mode)
          else void onAnswer(3, mode, true)
        }
        return
      }
      // 拼写：已放弃（显示讲解）时，回车 记「不认识」并进入下一个
      if (spellingStatus === 'revealed') {
        if (e.key === 'Enter') {
          e.preventDefault()
          void onAnswer(1, mode)
        }
        return
      }
      // 拼写：未放弃时 Esc 同「不会拼」按钮（输入框聚焦时由输入框处理）
      if (e.key === 'Escape') {
        e.preventDefault()
        giveUp()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, recallLike, mode, flipped, spellingStatus, canBack, onBack, canForward, onForward, onAnswer, card.preview, onContinue])

  /** 忽略大小写、连续空白与末尾标点后比较 */
  function normalize(text: string): string {
    return text
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[.,!?;:、。！？；：，]+$/g, '')
  }

  function submitSpelling(): void {
    if (spellingStatus !== 'typing' && spellingStatus !== 'wrong') return
    const ok = normalize(spellingInput) === normalize(entry.text) && spellingInput.trim() !== ''
    if (ok) {
      setSpellingStatus('correct')
    } else {
      retried.current = true
      setSpellingStatus('wrong')
      // 保留内容并全选，方便直接改
      inputRef.current?.select()
    }
  }

  /** 不会拼：显示答案与讲解，按「下一个」时才记不认识。 */
  function giveUp(): void {
    if (spellingStatus !== 'typing' && spellingStatus !== 'wrong') return
    setSpellingStatus('revealed')
  }

  const showBack = recallLike ? flipped : spellingStatus === 'revealed'
  const grading = showBack && !card.preview
  const showInput = spelling && (spellingStatus === 'typing' || spellingStatus === 'wrong')
  const hasExplanation = s && (answerText || s.equivalents?.length)
  const longTitle = entry.text.length > 30
  const titleStyle = isZh
    ? 'word-title font-semibold ' + (longTitle ? 'text-xl' : 'text-4xl')
    : 'exam-text ' + (longTitle || entry.type === 'sentence' ? 'text-2xl leading-relaxed text-balance' : 'text-[40px] font-bold leading-tight')

  return (
    <div className="flex h-full flex-col px-6 py-5">
      {/* 顶部进度 */}
      <div className="mx-auto mb-4 flex w-full max-w-2xl items-center gap-3">
        <button
          onClick={onExit}
          className="shrink-0 rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-400 transition hover:border-zinc-500 hover:text-zinc-100"
          title="退出本轮"
        >
          <ArrowLeft size={17} />
        </button>
        <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-zinc-800">
          <div
            className="h-full rounded-full bg-teal-500 transition-all"
            style={{ width: `${(index / cards.length) * 100}%` }}
          />
        </div>
        <span className="shrink-0 text-xs text-zinc-500">
          {index + 1} / {cards.length}
        </span>
        {card.isNew && (
          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-xs text-sky-300">{card.preview ? '初识' : '回忆'}</span>
        )}
        {card.relearn && (
          <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] text-red-300">重学</span>
        )}
        {isZh && (
          <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-300">中→英</span>
        )}
      </div>

      {/* 卡片行：←/→ 占卡片两侧空隙，垂直居中 */}
      <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 gap-3">
        <button
          onClick={onBack}
          disabled={!canBack}
          title="回到上一张重新评分（撤销刚才的评分与排期；键盘 ← 同）"
          className="w-12 shrink-0 self-center rounded-xl border border-zinc-800 py-4 text-lg text-zinc-500 transition enabled:hover:border-zinc-600 enabled:hover:bg-zinc-900 enabled:hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-25"
        >
          <ChevronLeft className="mx-auto" size={20} />
        </button>
        {/* 卡片 */}
        <div
          data-revealed={(showBack && !card.preview) || undefined}
          className={`study-card flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-900 [overflow-wrap:anywhere] ${!showBack ? 'justify-safe-center' : ''} ${recallLike && !flipped ? 'cursor-pointer' : ''}`}
          onClick={(e) => {
            if (recallLike && !flipped && !(e.target as HTMLElement).closest('button') && !window.getSelection()?.toString()) setFlipped(true)
          }}
        >
        <div className={`flex shrink-0 flex-col items-center px-6 pb-4 pt-8 ${showBack ? '' : 'my-auto'}`}>
          {spelling && !showBack ? (
            <>
              {dictation ? (
                <button className="rounded-full bg-teal-500/10 p-5 text-teal-300 hover:bg-teal-500/20" title="再听一次" onClick={() => speak(entry.text)}><Volume2 size={28} /></button>
              ) : <>
              <div className="mt-3 select-text text-center text-xl font-medium text-zinc-100">
                {s?.pos && <span className="exam-text mr-1.5 italic text-teal-300">{s.pos}</span>}
                {answerText.replace(new RegExp(entry.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), '____')}
              </div>
              <ClozeExample entry={entry} />
              </>}
              {showInput && (
                <div
                  className="mt-7 flex w-full max-w-sm flex-col items-center gap-2.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className={`flex w-full items-center gap-2 ${spellingStatus === 'wrong' ? 'retry-input' : ''}`}>
                    <input
                      ref={inputRef}
                      autoFocus
                      autoComplete="off"
                      spellCheck={false}
                      aria-label={dictation ? '听写答案' : '拼写答案'}
                      value={spellingInput}
                      onChange={(e) => {
                        setSpellingInput(e.target.value)
                        if (spellingStatus === 'wrong') setSpellingStatus('typing')
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return
                        if (e.key === 'Enter') submitSpelling()
                        if (e.key === 'Escape') giveUp()
                        e.stopPropagation()
                      }}
                      placeholder="输入英文后回车"
                      className={`exam-text h-12 min-w-0 flex-1 rounded-lg border bg-zinc-800 px-3 text-center text-[22px] text-zinc-100 outline-none transition ${
                        spellingStatus === 'wrong'
                          ? 'border-red-500/60'
                          : 'border-zinc-700 focus:border-teal-500'
                      }`}
                    />
                    <button
                      onClick={submitSpelling}
                      className="h-12 rounded-lg bg-teal-700 px-5 text-sm text-white hover:bg-teal-600"
                    >
                      检查
                    </button>
                  </div>
                  <button
                    onClick={giveUp}
                    className="text-xs text-zinc-500 transition hover:text-zinc-200"
                  >
                    不会拼，直接看答案
                  </button>
                </div>
              )}
              {spellingStatus === 'wrong' && (
                <div className="mt-3 text-center text-sm text-red-400">不对，再想想（回车重试）</div>
              )}
              {spellingStatus === 'correct' && (
                <div className="rise-in mt-3 flex items-center gap-2 text-sm text-teal-300"><CheckCircle2 size={16}/>拼写正确</div>
              )}
            </>
          ) : (
            <>
              <div className={`max-w-full select-text text-center text-zinc-100 ${titleStyle}`}>
                {entry.text}
                {!isZh && <button className="tool ml-2 align-middle" title="朗读" onClick={() => speak(entry.text)}><Volume2 /></button>}
              </div>
              {(!showBack || !hasExplanation) && (s?.phonetic || s?.pos) && (
                <div className="exam-text mt-2 select-text text-[17px] text-zinc-400">
                  {s.phonetic && <span className="mr-2">{s.phonetic}</span>}
                  {s.pos && <span className="italic text-teal-300">{s.pos}</span>}
                </div>
              )}
              {recallLike && !flipped && <ClozeExample entry={entry} />}
            </>
          )}

          {recallLike && !flipped && (
            <button className="mt-8 rounded-md bg-teal-700 px-8 py-2.5 text-sm font-medium text-white hover:bg-teal-600" onClick={() => setFlipped(true)}>显示答案</button>
          )}
        </div>

        {/* 背面内容 */}
        {showBack && (
          <div className="rise-in border-t border-zinc-800 px-6 py-5">
            {hasExplanation && s ? (
              <div className="space-y-3">
                {s.equivalents?.map((v) => <div key={v.en} className="exam-text select-text text-center text-xl">{v.en} <button className="tool align-middle" title="朗读" onClick={() => speak(v.en)}><Volume2 /></button></div>)}
                {(s.phonetic || s.pos || s.definitionZh) && (
                  <div className="text-center">
                    {s.phonetic && <span className="exam-text mr-2 text-[17px] text-zinc-400">{s.phonetic}</span>}
                    {s.pos && <span className="exam-text mr-1 text-[17px] italic text-teal-300">{s.pos}</span>}
                    <span className="text-zinc-200">
                      <EmText text={s.definitionZh ?? ''} />
                    </span>
                  </div>
                )}
                {s.translation && (
                  <div className="select-text text-center text-[15px] text-zinc-200">
                    <EmText text={s.translation} />
                  </div>
                )}
                {s.bookCredit && <p className="text-center text-xs text-zinc-500">Ceelog · CC BY-SA 4.0 · AI 释义节选</p>}
                {entry.context && <p className="exam-text select-text text-lg leading-7 text-zinc-300"><EmText text={entry.context} /></p>}
                {s.examples && s.examples.length > 0 && (
                  <div className="border-l-2 border-teal-600 px-4 py-1">
                    {s.examples.slice(0, 2).map((ex, i) => (
                      <div key={i} className="mb-1.5 last:mb-0">
                        <div className="exam-text select-text text-lg leading-7 text-zinc-300">
                          <EmText text={ex.en} />
                          <button className="tool ml-1 align-middle" title="朗读例句" onClick={() => speak(ex.en)}><Volume2 /></button>
                        </div>
                        <div className="text-xs text-zinc-500">
                          <EmText text={ex.zh} boldClass="font-medium" />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {s.keyPoints && s.keyPoints.length > 0 && (
                  <div>
                    {s.keyPoints.map((k, i) => (
                      <div key={i} className="text-[13px] leading-6">
                        <span className="exam-text text-[17px] text-teal-300">
                          <EmText text={k.term} boldClass="font-medium" />
                        </span>
                        <span className="select-text text-zinc-400">
                          ：<EmText text={k.explanation} boldClass="font-medium text-zinc-200" />
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {entry.markdown && <details className="border-t border-zinc-800 pt-3">
                  <summary className="mb-3 text-sm text-zinc-400">完整讲解</summary>
                  <Md>{entry.markdown}</Md>
                </details>}
              </div>
            ) : entry.markdown ? <Md>{entry.markdown}</Md> : (
              <div className="py-6 text-center text-sm text-zinc-600">
                这条重点还没有讲解，去生词本查看详情或重新查询。
              </div>
            )}
            {(s?.bookCredit || s?.bookWord) && <BookArticle word={s.bookWord ?? entry.text} />}
            {entry.note && (
              <div className="mt-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-200/80">
                {entry.note}
              </div>
            )}
          </div>
        )}
        </div>
        <button
          onClick={onForward}
          disabled={!canForward}
          title="保持上一次的选择，进入下一张（键盘 → 同）"
          className="w-12 shrink-0 self-center rounded-xl border border-zinc-800 py-4 text-lg text-zinc-500 transition enabled:hover:border-zinc-600 enabled:hover:bg-zinc-900 enabled:hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-25"
        >
          <ChevronRight className="mx-auto" size={20} />
        </button>
      </div>

      {/* 自评区：识记类三档 + 熟记；拼写不会拼后不追问，直接「下一个」（记不认识回队尾）或熟记 */}
      {card.preview && (
        <button onClick={onContinue} className="mx-auto mt-4 flex h-12 items-center gap-4 rounded-md bg-teal-700 px-8 text-sm text-white hover:bg-teal-600">
          {cards[index + 1]?.preview ? '下一个新词' : '开始回忆'} <ArrowRight size={16}/>
        </button>
      )}
      {grading && recallLike && (
        <div className="rating-actions mx-auto mt-4 grid w-full max-w-2xl grid-cols-4 gap-2.5">
          {SELF_RATINGS.map((r) => (
            <button
              key={r.rating}
              onClick={() => void onAnswer(r.rating, mode)}
              className={`flex h-14 flex-col items-center justify-center rounded-md text-sm font-medium transition ${r.color} ${r.rating === 3 ? 'text-white' : ''}`}
            >
              <span>{r.label}</span>
              {!practice && !card.relearn && card.intervals && (
                <small>{intervalLabel(card.intervals[r.rating])}</small>
              )}
            </button>
          ))}
          <button
            onClick={() => void onAnswer(3, mode, true)}
            title="标记熟记：这个词条以后不再进入任何复习"
            className="rounded-md border border-zinc-700 text-sm font-medium text-zinc-300 hover:bg-zinc-800"
          >
            熟记
          </button>
        </div>
      )}
      {grading && !recallLike && (
        <div className="rating-actions mt-4 flex justify-center gap-2.5">
          <button
            onClick={() => void onAnswer(1, mode)}
            className="flex items-center gap-2 rounded-xl bg-violet-600 px-8 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-violet-500"
          >
            下一个 <span className="rounded bg-white/25 px-1.5 text-xs">回车</span>
          </button>
          <button
            onClick={() => void onAnswer(3, mode, true)}
            title="标记熟记：这个词条以后不再进入任何复习"
            className="flex items-center gap-2 rounded-xl bg-zinc-600 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-zinc-500"
          >
            熟记
          </button>
        </div>
      )}
    </div>
  )
}

function intervalLabel(minutes: number): string {
  if (minutes >= 1440) return Math.round(minutes / 1440) + '天'
  if (minutes >= 60) return Math.round(minutes / 60) + '小时'
  return minutes + '分钟'
}

function Centered({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="flex h-full items-center justify-center text-sm text-zinc-500">{children}</div>
}
