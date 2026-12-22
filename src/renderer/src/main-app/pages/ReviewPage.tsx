import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  Rating,
  ReviewCard,
  ReviewMode,
  ReviewQueue,
  ReviewStats,
  ReviewWordStatus
} from '@shared/types'
import { isZhText, speak } from '../../utils'
import { prepareSpeech, stopSpeech } from '../../speech'
import { EmText } from '../../components/EmText'
import { Md } from '../../components/Md'

type Phase = 'idle' | 'session' | 'done'

type SessionCard = ReviewCard & { relearn?: boolean }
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
  onOpenWords: (status: ReviewWordStatus) => void
}): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('idle')
  const [mode, setMode] = useState<ReviewMode>('recall')
  // 复习/巩固不写排期（学过就练，随时可练）
  const [practice, setPractice] = useState(false)
  const [queue, setQueue] = useState<SessionCard[]>([])
  const [idx, setIdx] = useState(0)
  const [history, setHistory] = useState<AnswerRecord[]>([])
  const [redo, setRedo] = useState<AnswerRecord | null>(null)
  const [loading, setLoading] = useState(true)
  const [queueInfo, setQueueInfo] = useState<ReviewQueue | null>(null)
  const [stats, setStats] = useState<ReviewStats | null>(null)
  const busy = useRef(false)
  const [error, setError] = useState('')
  const version = useRef(0)

  const load = useCallback(async () => {
    const request = ++version.current
    try {
      const [q, s] = await Promise.all([window.api.reviewQueue(), window.api.reviewStats()])
      if (request !== version.current) return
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

  async function start(kind: 'daily' | 'new' | ReviewMode): Promise<void> {
    if (busy.current) return
    busy.current = true
    try {
      const isPractice = kind === 'recall' || kind === 'spelling'
      let cards: ReviewCard[]
      if (isPractice) {
        cards = await window.api.practiceQueue()
        if (kind === 'spelling') {
          cards = cards.filter(({ entry: e }) => e.type === 'word' && !isZhText(e.text) &&
            (e.structured?.definitionZh || e.structured?.translation))
        }
      } else {
        const q = await window.api.reviewQueue()
        cards = kind === 'daily' ? [...q.due, ...q.newCards] : q.newCards
      }
      if (!cards.length) {
        if (isPractice) await window.api.alert(kind === 'spelling' ? '没有可拼写的英文词条' : '暂无可练习的词条')
        await load()
        return
      }
      setMode(isPractice ? kind : 'recall')
      setPractice(isPractice)
      setQueue(cards.slice(0, 20))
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
    if (!active || phase !== 'session' || !card || busy.current) return
    busy.current = true
    try {
      const entryId = card.entry.id
      const saved = mastered
        ? await window.api.entrySetMastered(entryId, true)
        : await window.api.reviewAnswer(entryId, rating, answerMode, practice || !!card.relearn)
      if (!saved) {
        setPhase('idle')
        await window.api.alert('词条状态已更改，请重新开始本轮。')
        return
      }
      // 一轮至多额外巩固一次，原排期仍由首次作答决定。避免尾卡原地循环。
      const inserted = !mastered && !card.relearn && rating !== 3 && idx + 1 < queue.length
        ? Math.min(idx + 4, queue.length) : null
      if (inserted !== null) {
        const next = [...queue]
        next.splice(inserted, 0, { ...card, isNew: false, relearn: true })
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
    const due = queueInfo?.dueCount ?? 0
    const learned = stats?.learned ?? 0
    return (
      <div className="flex h-full flex-col items-center justify-center gap-8 px-6">
        {error && <button className="text-red-400" onClick={() => void load()}>读取失败，重试</button>}
        {phase === 'done' && (
          <div className="text-center text-sm">
            本轮完成 · {new Set(history.map((h) => h.entryId)).size} 张 · 作答 {history.length} 次
            <button onClick={() => void handleBack()} className="ml-4 text-teal-500">重评上一张</button>
          </div>
        )}
        <div className="flex gap-4">
          <button
            onClick={() => onOpenWords('new')}
            title="查看未学的新词"
            className="w-36 cursor-pointer rounded-2xl border border-zinc-800 bg-zinc-900 px-4 py-5 text-center shadow-sm shadow-black/30 transition hover:border-sky-500/60 hover:bg-zinc-800/60"
          >
            <div className="text-3xl font-bold text-sky-400">{newRemaining}</div>
            <div className="mt-1 text-xs text-zinc-500">可学新词</div>
          </button>
          <button
            onClick={() => onOpenWords('due')}
            className="w-36 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-5 text-center"
          >
            <div className="text-3xl font-bold text-zinc-200">{due}</div>
            <div className="mt-1 text-xs text-zinc-500">待复习</div>
          </button>
          <button
            onClick={() => onOpenWords('learned')}
            title="查看所有已学的词"
            className="w-36 cursor-pointer rounded-2xl border border-zinc-800 bg-zinc-900 px-4 py-5 text-center shadow-sm shadow-black/30 transition hover:border-teal-500/60 hover:bg-zinc-800/60"
          >
            <div className="text-3xl font-bold text-teal-400">{learned}</div>
            <div className="mt-1 text-xs text-zinc-500">已学单词</div>
          </button>
        </div>
        <div className="flex flex-col items-center gap-8">
          <button onClick={() => void start('daily')} disabled={newRemaining + due === 0}
            className="rounded-lg bg-teal-700 px-10 py-3 text-white disabled:opacity-50">
            {newRemaining + due > 0 ? '开始今日学习' : '当前无待学任务'}
          </button>
          <div className="flex gap-4 text-sm text-zinc-300">
            {newRemaining > 0 && <button onClick={() => void start('new')}>学习新词</button>}
            {learned > 0 && <>
              <button onClick={() => void start('recall')}>识记练习</button>
              <button onClick={() => void start('spelling')}>拼写练习</button>
            </>}
          </div>
        </div>
        {learned === 0 && (stats?.starred ?? 0) === 0 && (
          <div className="max-w-md text-center text-xs leading-6 text-zinc-500">
            去查几个词并按 ⭐ 划入重点，就能开始积累单词。
          </div>
        )}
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
      onExit={() => { if (!busy.current) setPhase('idle') }}
    />
  )
}

// ---------- 复习会话 ----------

// 自评三档（默默背单词式）：认识 / 模糊 / 不认识，展示顺序与按键一致
const SELF_RATINGS: { rating: Rating; label: string; color: string; key: string }[] = [
  { rating: 3, label: '认识', color: 'bg-teal-600 hover:bg-teal-500', key: '1' },
  { rating: 2, label: '模糊', color: 'bg-orange-600 hover:bg-orange-500', key: '2' },
  { rating: 1, label: '不认识', color: 'bg-red-600 hover:bg-red-500', key: '3' }
]

/** 把例句里的目标词（含常见屈折变化）挖空成 ＿＿＿；找不到目标词时返回原文不挖 */
function blankExample(exEn: string, word: string): { text: string; blanked: boolean } {
  const plain = exEn.replace(/\*\*/g, '')
  const w = word.trim()
  if (!w || w.length > 40) return { text: plain, blanked: false }
  const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`\\b(${esc}(?:s|es|ed|d|ing)?)\\b`, 'i')
  if (!re.test(plain)) return { text: plain, blanked: false }
  const text = plain.replace(new RegExp(`\\b(${esc}(?:s|es|ed|d|ing)?)\\b`, 'gi'), '＿＿＿')
  return { text, blanked: true }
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
  onExit: () => void
}): React.JSX.Element {
  const card = cards[index]
  const [flipped, setFlipped] = useState(false)
  const [spellingInput, setSpellingInput] = useState('')
  const [spellingStatus, setSpellingStatus] = useState<'typing' | 'correct' | 'wrong' | 'revealed'>(
    'typing'
  )
  const inputRef = useRef<HTMLInputElement>(null)

  const entry = card.entry
  const s = entry.structured
  const isZh = isZhText(entry.text)
  const answerText = s?.definitionZh || s?.translation || ''
  // 默默背单词式提示：例句挖空目标词
  const blank = [entry.context, ...(s?.examples ?? []).map((ex) => ex.en)]
    .filter((v): v is string => !!v && v.length < 350)
    .map((v) => blankExample(v, entry.text)).find((v) => v.blanked)
  // 拼写只对「有释义的英文单词」生效；句子/中文词/无释义卡自动按识记翻面处理（否则无法作答会卡死）
  const spellingEligible = entry.type === 'word' && !isZh && !!answerText
  const spelling = mode === 'spelling' && spellingEligible
  const recallLike = mode === 'recall' || !spellingEligible

  useEffect(() => {
    if (!active) return
    if (!spelling) prepareSpeech(entry.text, 'review')
    const next = cards[index + 1]
    if (next) prepareSpeech(next.entry.text, 'next')
    return stopSpeech
  }, [active, spelling, entry.text, cards, index])

  // 拼写输入框：换卡后自动聚焦
  useEffect(() => {
    if (active && spelling && spellingStatus === 'typing') inputRef.current?.focus()
  }, [active, spelling, spellingStatus])

  // 卡片切换会卸载当前会话视图；切页时暂停，避免旧定时器跳过下一张。
  useEffect(() => {
    if (!active || spellingStatus !== 'correct') return
    const timer = window.setTimeout(() => void onAnswer(3, 'spelling'), 650)
    return () => window.clearTimeout(timer)
  }, [active, spellingStatus, onAnswer])

  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return
      if (e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest('input, textarea, select, [role="dialog"]'))) return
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
        setFlipped((f) => !f)
        return
      }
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
  }, [active, recallLike, mode, flipped, spellingStatus, canBack, onBack, canForward, onForward, onAnswer])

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
      setSpellingStatus('wrong')
      // 保留内容并全选，方便直接改
      inputRef.current?.select()
    }
  }

  /** 不会拼：直接显示答案与讲解，此处不记分；按「下一个」时按「不认识」记分并回队尾 */
  function giveUp(): void {
    if (spellingStatus !== 'typing' && spellingStatus !== 'wrong') return
    setSpellingStatus('revealed')
  }

  const showBack = recallLike ? flipped : spellingStatus === 'revealed'
  const grading = recallLike ? flipped : spellingStatus === 'revealed'
  const showInput = spelling && (spellingStatus === 'typing' || spellingStatus === 'wrong')

  return (
    <div className="flex h-full flex-col px-6 py-5">
      {/* 顶部进度 */}
      <div className="mx-auto mb-4 flex w-full max-w-2xl items-center gap-3">
        <button
          onClick={onExit}
          className="shrink-0 rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-400 transition hover:border-zinc-500 hover:text-zinc-100"
          title="退出本轮"
        >
          ← 返回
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
          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">新卡</span>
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
          ⏪
        </button>
        {/* 卡片 */}
        <div
          className="flex min-h-0 flex-1 cursor-pointer flex-col rounded-2xl border border-zinc-800 bg-zinc-900 shadow-lg shadow-black/30"
          onClick={() => {
            if (recallLike) setFlipped((f) => !f)
          }}
        >
        <div className="flex flex-col items-center px-6 pb-4 pt-8">
          {spelling && !showBack ? (
            <>
              <div className="text-center text-xs text-zinc-500">看释义，默写英文</div>
              <div className="mt-3 select-text text-center text-xl font-medium text-zinc-100">
                {s?.pos && <span className="mr-1.5 text-teal-300">{s.pos}</span>}
                {answerText}
              </div>
              {blank?.blanked && (
                <div className="mx-auto mt-4 max-w-md select-text text-center text-[13px] leading-6 text-zinc-400">
                  {blank.text}
                </div>
              )}
              {showInput && (
                <div
                  className="mt-7 flex w-full max-w-sm flex-col items-center gap-2.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex w-full items-center gap-2">
                    <input
                      ref={inputRef}
                      autoFocus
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
                      className={`min-w-0 flex-1 rounded-lg border bg-zinc-800 px-3 py-2.5 text-center text-lg text-zinc-100 outline-none transition ${
                        spellingStatus === 'wrong'
                          ? 'border-red-500/60'
                          : 'border-zinc-700 focus:border-violet-500'
                      }`}
                    />
                    <button
                      onClick={submitSpelling}
                      className="rounded-lg bg-violet-600 px-5 py-2.5 text-sm text-white hover:bg-violet-500"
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
                <div className="mt-3 text-sm text-teal-400">✅ 拼写正确</div>
              )}
            </>
          ) : (
            <>
              <div className="select-text text-center text-2xl font-semibold text-zinc-100">
                {entry.text}
              </div>
              {showBack && spelling && (s?.phonetic || s?.pos) && (
                <div className="mt-2 select-text text-sm text-zinc-500">
                  {s?.phonetic && <span className="mr-2">{s.phonetic}</span>}
                  {s?.pos && <span className="text-teal-500">{s.pos}</span>}
                </div>
              )}
              {recallLike && !flipped && (
                <>
                  {(s?.phonetic || s?.pos) && (
                    <div className="mt-2 select-text text-sm text-zinc-500">
                      {s?.phonetic && <span className="mr-2">{s.phonetic}</span>}
                      {s?.pos && <span className="text-teal-500">{s.pos}</span>}
                    </div>
                  )}
                  {blank?.blanked && (
                    <div className="mx-auto mt-5 max-w-md select-text text-center text-[13px] leading-6 text-zinc-400">
                      {blank.text}
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {recallLike && !flipped && (
            <div className="mt-5 text-xs text-zinc-600">点击卡片或按空格显示答案</div>
          )}
        </div>

        {/* 背面内容 */}
        {showBack && (
          <div className="min-h-0 flex-1 overflow-y-auto border-t border-zinc-800 px-6 py-4">
            <div className="mb-3 flex justify-center gap-2">
              {!isZh && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    speak(entry.text)
                  }}
                  className="rounded-md bg-zinc-800 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-700"
                >
                  🔊 朗读
                </button>
              )}
            </div>
            {entry.markdown ? (
              /* 和查询弹窗同一份完整讲解 */
              <Md>{entry.markdown}</Md>
            ) : s ? (
              <div className="space-y-3">
                {(s.phonetic || s.pos || s.definitionZh) && (
                  <div className="text-center">
                    {s.phonetic && <span className="mr-2 text-zinc-500">{s.phonetic}</span>}
                    {s.pos && <span className="mr-1 font-medium text-teal-300">{s.pos}</span>}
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
                {s.examples && s.examples.length > 0 && (
                  <div className="rounded-xl bg-zinc-800/60 px-4 py-3">
                    {s.examples.slice(0, 2).map((ex, i) => (
                      <div key={i} className="mb-1.5 last:mb-0">
                        <div className="select-text text-[13px] text-zinc-300">
                          <EmText text={ex.en} />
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
                        <span className="font-medium text-teal-300">
                          <EmText text={k.term} boldClass="font-medium" />
                        </span>
                        <span className="select-text text-zinc-400">
                          ：<EmText text={k.explanation} boldClass="font-medium text-zinc-200" />
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="py-6 text-center text-sm text-zinc-600">
                这条重点还没有讲解，去生词本查看详情或重新查询。
              </div>
            )}
            {entry.note && (
              <div className="mt-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-200/80">
                📝 {entry.note}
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
          ⏩
        </button>
      </div>

      {/* 自评区：识记类三档 + 熟记；拼写不会拼后不追问，直接「下一个」（记不认识回队尾）或熟记 */}
      {grading && recallLike && (
        <div className="mt-4 flex justify-center gap-2.5">
          {SELF_RATINGS.map((r) => (
            <button
              key={r.rating}
              onClick={() => void onAnswer(r.rating, mode)}
              className={`flex items-center gap-2 rounded-xl px-6 py-2.5 text-sm font-medium text-white shadow-sm transition ${r.color}`}
            >
              <span className="rounded bg-white/25 px-1.5 text-xs">{r.key}</span>
              {r.label}
              {!practice && !card.relearn && card.intervals && (
                <small>{intervalLabel(card.intervals[r.rating])}</small>
              )}
            </button>
          ))}
          <button
            onClick={() => void onAnswer(3, mode, true)}
            title="标记熟记：这个词条以后不再进入任何复习"
            className="flex items-center gap-2 rounded-xl bg-zinc-600 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-zinc-500"
          >
            <span className="rounded bg-white/25 px-1.5 text-xs">4</span>
            熟记
          </button>
        </div>
      )}
      {grading && !recallLike && (
        <div className="mt-4 flex justify-center gap-2.5">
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
