// 查询流程编排：快捷键触发 → 抓取选中文本/接收截图 → 弹窗 → AI 流式讲解 → 持久化
import { randomUUID } from 'node:crypto'
import { BrowserWindow, screen } from 'electron'
import { CH } from '@shared/channels'
import type { AiDonePayload, Entry, EntrySource, EntryType, StructuredData } from '@shared/types'
import type { NestedLookupResult } from '@shared/api'
import { getActiveProvider, getSettings, providerUnavailable } from './settings'
import { books } from './book-ipc'
import type { LocalMatch } from '@shared/books'
import { captureSelectedText } from './capture'
import { captureRegionByHwnd } from './screenshot'
import { streamChat, type ChatMessage, type ChatContentPart } from './ai'
import { buildFollowupSystem, buildLookupMessages, extractAiData, isSingleWord, isZhShort } from './prompts'
import type { LookupKind } from './prompt-kinds'
import { isZhContent } from '@shared/text'
import {
  addEntryChat,
  findEntryByText,
  findTextDuplicate,
  getEntryById,
  incrementLookupCount,
  requireCurrentEntry,
  saveBookMeaning,
  saveStructured,
  setStarred,
  updateEntryText,
  upsertLookup
} from './db'
import {
  broadcast,
  getOverlayWindow,
  getPopupWindow,
  hideOverlay,
  showOverlay,
  showPopupNearCursor
} from './windows'

interface LookupSession {
  matches: LocalMatch[]
  id: string
  text: string
  kind: LookupKind
  source: EntrySource
  entryId: number | null
  isStarred: boolean
  messages: ChatMessage[]
  controller: AbortController | null
  awaitingStart: boolean
  cachedMarkdown: string | null // 缓存命中的首答讲解：追问时补进历史，避免模型看不到已有的讲解
  context?: string // 句中释义：嵌套查询所在的原句（有值时提示词要求结合上下文讲解）
}

const sessions = new Map<string, LookupSession>()
let rootId: string | undefined
const explanations = new Map<string, AbortController>()

// 弹窗和生词本共用同一份讲解缓存，只有最后一次请求能改写它。
function beginExplanation(text: string): AbortController {
  explanations.get(text)?.abort()
  const controller = new AbortController()
  explanations.set(text, controller)
  return controller
}

function endExplanation(text: string, controller: AbortController): void {
  if (explanations.get(text) === controller) explanations.delete(text)
}

// 同一文本可能在主查询和多张嵌套卡同时打开，首次落库后都绑定到同一个 id。
export function notifyLookupEntry(id: number, entry: Entry | null): void {
  const stars: Record<string, boolean> = {}
  for (const s of sessions.values()) {
    if (s.text === entry?.text && s.entryId === null) s.entryId = id
    if (s.entryId !== id) continue
    const current = s.text === entry?.text
    if (!current) s.controller?.abort()
    s.isStarred = current && entry.isStarred
    stars[s.id] = s.isStarred
  }
  broadcast(CH.ENTRIES_CHANGED, { stars })
}

/** 句中释义的系统说明：让模型结合原句解释单词在句中的含义，而非孤立讲词 */
function contextGuide(word: string, context: string): string {
  return `用户正在阅读下面这句话，并双击选中了其中的「${word}」：
「${context}」
请结合上下文解释这个词/短语在句中的含义：它在句子里具体是什么意思、什么词性、与句中哪些词搭配，整句如何理解它；可以顺带对比它最常见的其他含义以帮助区分。无需套用完整的单词卡片结构，直接讲解即可。`
}

function popupSend(channel: string, payload: unknown): void {
  getPopupWindow()?.webContents.send(channel, payload)
}

// ---------- 触发入口 ----------

/** Alt+Q：先抓取选中文本，再弹窗聚焦并查词（避免首次 showInactive 抢焦点导致抓词失败） */
export async function triggerLookup(): Promise<void> {
  // 应用内快捷查词：焦点在自家窗口时直接读渲染层选区，不走剪贴板（模拟的 Ctrl+C 也打不进自己）
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && BrowserWindow.getAllWindows().includes(focused)) {
    let selected = ''
    try {
      selected = String(
        await focused.webContents.executeJavaScript(
          "window.getSelection ? window.getSelection().toString() : ''"
        )
      ).trim()
    } catch {
      // 渲染层不可用，忽略
    }
    if (selected) {
      if (focused === getPopupWindow()) {
        // 弹窗内查词：追加嵌套卡片，不顶掉当前内容
        const nl = createNestedLookup(selected)
        popupSend(CH.LOOKUP_START, {
          ...nl,
          source: 'selection',
          hasStructured: !!nl.cachedMarkdown,
          nested: true
        })
      } else {
        startLookup({ text: selected, source: 'selection' })
      }
      return
    }
    if (focused === getPopupWindow()) focused.hide() // 无选中：相当于关闭弹窗
    return
  }

  const settings = getSettings()
  const noProvider = !settings.providers.length || !settings.activeProviderId
  const preId = randomUUID()

  const openManualInput = (): void => {
    rootId = preId
    showPopupNearCursor(true)
    popupSend(CH.LOOKUP_START, {
      lookupId: preId,
      text: '',
      source: 'selection',
      entryId: null,
      isStarred: false,
      hasStructured: false,
      noProvider,
      capturing: true
    })
    popupSend(CH.LOOKUP_FAILED, { lookupId: preId })
  }

  if (process.platform !== 'win32') {
    // Linux 最小版：暂不做自动抓词（Windows 版靠 user32.dll 模拟 Ctrl+C，不可移植），
    // 直接弹出聚焦的查询窗，复用「未抓到 → 手动输入」链路进入手动查询模式
    openManualInput()
    return
  }

  // 先抓词再弹窗：Windows 下未显示过的 BrowserWindow 首次 showInactive() 容易短暂抢走焦点，
  // 若提前弹窗会导致模拟的 Ctrl+C 打到自家弹窗上（表现：开机第一次 Alt+Q 必然抓不到词）
  const cap = await captureSelectedText()
  if (!cap.ok) {
    openManualInput()
    return
  }
  startLookup({ text: cap.text, source: 'selection' })
}

// 覆盖层对应的显示器（确认框选时换算物理坐标用）
let overlayScaleFactor = 1

/** Alt+X：打开框选覆盖层（不预抓屏，覆盖层直接盖在活屏幕上） */
export async function triggerScreenshot(): Promise<void> {
  if (process.platform !== 'win32') return // Linux 暂不支持截图查询（GDI 抓屏不可移植）
  if (getSettings().lookupMode === 'offline') {
    const lookupId = randomUUID()
    rootId = lookupId
    showPopupNearCursor(true)
    popupSend(CH.LOOKUP_START, { lookupId, text: '', noProvider: true, capturing: true })
    popupSend(CH.LOOKUP_FAILED, { lookupId, message: '仅离线模式下无法使用截图识别。' })
    return
  }
  try {
    const cursor = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(cursor)
    overlayScaleFactor = display.scaleFactor
    await showOverlay(display, { scaleFactor: display.scaleFactor })
  } catch (err) {
    console.error('[lookup] screenshot failed:', err)
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 覆盖层确认框选结果：隐藏覆盖层 → 抓屏 → OCR 转文字 → 与普通查询完全同轨 */
export async function confirmScreenshot(rect: {
  x: number
  y: number
  w: number
  h: number
}): Promise<void> {
  hideOverlay()
  await sleep(90) // 等覆盖层从屏幕上消失，避免把自己截进去
  const preId = randomUUID()
  rootId = preId
  const settings = getSettings()
  showPopupNearCursor(false)
  popupSend(CH.LOOKUP_START, {
    lookupId: preId, text: '', source: 'selection', entryId: null, isStarred: false,
    hasStructured: false, noProvider: !settings.providers.length, capturing: true
  })
  try {
    const overlay = getOverlayWindow()
    if (!overlay) throw new Error('覆盖层窗口不存在')
    const cap = captureRegionByHwnd(overlay.getNativeWindowHandle(), overlayScaleFactor, rect)

    const text = await transcribeImage(cap.dataUrl)
    if (rootId !== preId) return
    if (!text) {
      popupSend(CH.LOOKUP_FAILED, { lookupId: preId })
      return
    }
    // 转出的文字按普通查询链路走
    startLookup({ text, source: 'selection' })
  } catch (err) {
    popupSend(CH.LOOKUP_FAILED, { lookupId: preId, message: '截图识别失败：' + String(err) })
    console.error('[lookup] 截图确认失败:', err)
  }
}

/** 截图 OCR：视觉模型把图里的文字抠出来，只返回文字本身（不讲解、不存图） */
async function transcribeImage(imageDataUrl: string): Promise<string> {
  const provider = getActiveProvider()
  if (!provider) return ''
  const parts: ChatContentPart[] = [
    { type: 'image_url', image_url: { url: imageDataUrl } },
    { type: 'text', text: '转录图中的文字。' }
  ]
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        '你是 OCR 引擎。把图片中的文字逐字转录出来：只输出文字本身，保持原有大小写、标点与换行，不要输出任何解释、标注或多余符号。图中没有文字时只输出空。'
    },
    { role: 'user', content: parts }
  ]
  const model = provider.visionModel
  if (!model) throw new Error('请先在设置中配置视觉模型。')
  let full = ''
  for await (const delta of streamChat({ provider, model, messages })) {
    full += delta
  }
  return full.trim()
}

export function cancelScreenshot(): void {
  hideOverlay()
}

// ---------- 会话 ----------

function createSession(p: {
  text: string
  source: EntrySource
}) {
  const settings = getSettings()
  const noProvider = settings.lookupMode === 'offline' || !settings.providers.length || !settings.activeProviderId

  const kind: LookupKind = isZhContent(p.text)
    ? (isZhShort(p.text) ? 'zh_word' : 'zh_sentence')
    : isSingleWord(p.text)
      ? 'word'
      : 'sentence'

  const existing = p.text ? findEntryByText(p.text) : null
  const matches = books.lookup(p.text, settings.activeBook)
  const saved = existing?.structured
  const meaning = saved?.definitionZh || saved?.translation
  if (meaning && !matches.some((w) => w.meaning === meaning || (saved?.bookCredit && w.article)) && !existing?.markdown) {
    matches.unshift({ word: p.text, meaning, source: '生词本', phonetic: saved?.phonetic,
      credited: saved?.bookCredit, example: saved?.examples?.[0] })
  }
  const session: LookupSession = {
    matches,
    id: randomUUID(),
    text: p.text,
    kind,
    source: p.source,
    entryId: existing?.id ?? null,
    isStarred: existing?.isStarred ?? false,
    messages: [],
    controller: null,
    awaitingStart: false,
    cachedMarkdown: existing?.markdown ?? null
  }
  sessions.set(session.id, session)
  // 会话数量上限，防泄漏
  if (sessions.size > 30) {
    const oldest = [...sessions.keys()].find((id) => id !== rootId)
    if (oldest) {
      sessions.get(oldest)?.controller?.abort()
      sessions.delete(oldest)
    }
  }
  return { session, existing, noProvider, manualAI: settings.lookupMode !== 'online' }
}

function startLookup(p: {
  text: string
  source: EntrySource
}): void {
  const current = rootId && sessions.get(rootId)
  // 覆盖从发出 LOOKUP_START 到渲染层调用 AI_START 的空档。
  if (current && current.text === p.text && getPopupWindow() && getSettings().lookupMode === 'online' &&
      (current.awaitingStart || (current.controller && !current.controller.signal.aborted &&
        explanations.get(p.text) === current.controller))) {
    showPopupNearCursor()
    return
  }
  const { session, existing, noProvider, manualAI } = createSession(p)
  rootId = session.id
  session.awaitingStart = !noProvider && !manualAI && !existing?.markdown
  showPopupNearCursor()
  popupSend(CH.LOOKUP_START, {
    lookupId: session.id,
    text: p.text,
    source: session.source,
    entryId: session.entryId,
    isStarred: session.isStarred,
    hasStructured: !!existing?.structured,
    manualAI, matches: session.matches,
    cachedMarkdown: existing?.markdown ?? null,
    noProvider
  })
}

/** 弹窗内嵌套查询：创建会话但不重置弹窗 UI（弹窗以卡片形式追加展示）。
 * context 为嵌套查询所在的原句（句中释义模式）：双击句中单词时由弹窗传入 */
export function createNestedLookup(
  text: string,
  context?: string
): NestedLookupResult {
  const t = text.trim()
  if (!t || t.length > 200) throw new Error('无效查询文本')
  const ctx = context?.trim()
  const { session, existing, noProvider, manualAI } = createSession({ text: t, source: 'selection' })
  if (ctx && ctx.length <= 2000) session.context = ctx
  return {
    lookupId: session.id,
    text: t,
    entryId: session.entryId,
    manualAI, matches: session.matches,
    cachedMarkdown: existing?.markdown ?? null,
    isStarred: session.isStarred,
    noProvider,
    context: session.context ?? null
  }
}

/** 开始/重查：构建消息并流式请求。force=true 时丢弃历史重新生成（弹窗「重新生成」按钮） */
export async function runAi(lookupId: string, force = false, question?: string): Promise<void> {
  const session = sessions.get(lookupId)
  if (!session) {
    popupSend(CH.AI_ERROR, { lookupId, message: '查询已过期，请重新查询。' })
    return
  }
  session.awaitingStart = false
  if (session.controller) return
  const provider = getActiveProvider()
  if (!provider) {
    popupSend(CH.AI_ERROR, { lookupId, message: providerUnavailable() })
    return
  }
  const settings = getSettings()
  const kind = session.kind
  const text = session.text
  let messages: ChatMessage[]
  if (question) {
    const history = session.messages.filter((m) => m.role !== 'system')
    if (!history.length && session.cachedMarkdown) {
      history.unshift({ role: 'user', content: session.text }, { role: 'assistant', content: session.cachedMarkdown })
    }
    if (!history.length) {
      popupSend(CH.AI_ERROR, { lookupId, message: '请先生成完整讲解。' })
      return
    }
    messages = [
      { role: 'system', content: buildFollowupSystem(kind, session.text, settings.promptCards, session.context) },
      ...history, { role: 'user', content: question }
    ]
  } else {
    messages = buildLookupMessages(kind, session.text, settings.promptCards)
    if (session.context) {
      messages.splice(1, 0, { role: 'system', content: contextGuide(session.text, session.context) })
    }
  }

  const model = provider.chatModel
  const controller = session.controller = question || session.context ? new AbortController() : beginExplanation(text)
  let full = ''
  const t0 = Date.now()
  let firstChunk = 0
  try {
    if (session.entryId !== null) requireCurrentEntry(session.entryId, text)
    for await (const delta of streamChat({
      provider,
      model,
      messages,
      signal: controller.signal
    })) {
      if (!firstChunk) {
        firstChunk = Date.now()
        console.log(`[ai] 首字延迟 ${firstChunk - t0}ms (${provider.name}/${model})`)
      }
      full += delta
      popupSend(CH.AI_CHUNK, { lookupId, delta })
    }
    controller.signal.throwIfAborted()
    if (text !== session.text) throw new Error('词条内容已更改，请重新查询。')
    const { markdown, data } = extractAiData(full)
    if (!markdown) throw new Error('模型未返回正文')
    finishStream(session, markdown, question ? null : sanitizeStructured(data), force, question)
    // 只有成功的轮次才成为下一次追问的上下文。
    session.messages = [...messages, { role: 'assistant', content: markdown }]
  } catch (err) {
    popupSend(CH.AI_ERROR, {
      lookupId,
      message: controller.signal.aborted ? '已取消' : err instanceof Error ? err.message : String(err)
    })
    return
  } finally {
    endExplanation(text, controller)
    session.controller = null
  }
  console.log(
    `[ai] 完成 总耗时 ${Date.now() - t0}ms 输出 ${full.length} 字符 (${provider.name}/${model})`
  )
}

function finishStream(
  session: LookupSession,
  markdown: string,
  structured: StructuredData | null,
  regenerate: boolean,
  question?: string
): void {
  const existing = session.entryId === null ? null : requireCurrentEntry(session.entryId, session.text)
  let finalEntry = existing
  if (question) {
    if (!existing) throw new Error('词条不存在，请重新查询。')
    addEntryChat(existing.id, question, markdown)
    broadcast(CH.ENTRIES_CHANGED, { chatEntryId: existing.id })
  } else {
    const type = structured?.type === 'word' || structured?.type === 'sentence'
      ? structured.type
      : session.kind === 'word' || session.kind === 'zh_word' ? 'word' : 'sentence'
    finalEntry ??= upsertLookup({ text: session.text, type, source: session.source, context: session.context })
    // 句中释义只属于原句，不覆盖词条的通用讲解正文。
    finalEntry = saveStructured(finalEntry.id, structured, session.context ? undefined : markdown, session.context) ?? finalEntry
    session.entryId = finalEntry.id
    if (existing && (regenerate || existing.lookupCount === 0)) incrementLookupCount(finalEntry.id)
    notifyLookupEntry(finalEntry.id, finalEntry)
  }

  const payload: AiDonePayload = {
    lookupId: session.id,
    markdown,
    structured: structured ?? finalEntry?.structured ?? null,
    entryId: session.entryId
  }
  popupSend(CH.AI_DONE, payload)
}

/** 追问 */
export async function followUp(lookupId: string, question: string): Promise<void> {
  if (question.trim()) await runAi(lookupId, false, question.trim())
}

export function abortAi(lookupId: string): void {
  sessions.get(lookupId)?.controller?.abort()
}

/** 弹窗内划重点/取消重点（toggle） */
export function starCurrent(
  lookupId: string, meaning?: string
): { starred: boolean; entryId: number | null } {
  const session = sessions.get(lookupId)
  if (!session) throw new Error('查询已过期，请重新查询。')
  const text = session.text.trim()
  if (!text) return { starred: false, entryId: session.entryId }
  let entry = session.entryId === null ? findEntryByText(text) : requireCurrentEntry(session.entryId, text)
  if (!entry) {
    entry = upsertLookup({
      text,
      type: session.kind === 'sentence' || session.kind === 'zh_sentence' ? 'sentence' : 'word',
      source: session.source
    })
  }
  session.entryId = entry.id
  const manual = meaning?.trim()
  if (manual && manual.length <= 500 && !session.matches.length) {
    session.matches.push({ word: text, meaning: manual, source: '生词本' })
  }
  const next = !!manual || !entry.isStarred
  if (next && session.matches.length) {
    const match = session.matches[0]
    const original = match.word.toLowerCase() === text.toLowerCase()
    saveBookMeaning(entry.id, original ? match : {
      word: text, meaning: match.word + ' 的变形 · ' + match.meaning, credited: match.credited
    })
  }
  const updated = setStarred(entry.id, next)
  notifyLookupEntry(entry.id, updated)
  return { starred: next, entryId: entry.id }
}

/** 弹窗手动输入查询（未抓到选中文本时的手动模式） */
export function lookupTextFromRenderer(text: string): void {
  const t = text.trim()
  if (!t || t.length > 500) return
  startLookup({ text: t, source: 'manual' })
}

/** 重名时不能直接修改主键所指的记录，也不能把历史静默合并到另一条。 */
export function updateLookupText(
  lookupId: string,
  text: string
): { ok: boolean; entryId: number | null; message?: string } {
  const t = text.trim()
  if (!t || t.length > 2000) return { ok: false, entryId: null, message: '文本为空或过长' }
  const session = sessions.get(lookupId)
  if (!session) return { ok: false, entryId: null, message: '会话不存在' }
  if (t === session.text) return { ok: true, entryId: session.entryId }
  if (session.entryId !== null && getEntryById(session.entryId)?.text !== session.text) {
    return { ok: false, entryId: null, message: '原词条已删除或更改，请重新查询。' }
  }
  if (findTextDuplicate(t, session.entryId ?? -1)) {
    return { ok: false, entryId: session.entryId, message: '已有同名词条，未修改任何记录。' }
  }
  session.controller?.abort()
  session.text = t
  session.matches = books.lookup(t, getSettings().activeBook)
  session.kind = isZhContent(t)
    ? isZhShort(t)
      ? 'zh_word'
      : 'zh_sentence'
    : isSingleWord(t)
      ? 'word'
      : 'sentence'
  if (session.entryId) {
    notifyLookupEntry(session.entryId, updateEntryText(session.entryId, t))
  }
  return { ok: true, entryId: session.entryId }
}

// ---------- 生词本重新查询 ----------

// 进行中的重新查询流（relookupId → 状态），增量推送到主窗口
const relookupStreams = new Map<string, { controller: AbortController; sender: Electron.WebContents }>()

function relookupSend(sender: Electron.WebContents, channel: string, payload: unknown): void {
  if (!sender.isDestroyed()) sender.send(channel, payload)
}

/** 生词本详情「重新查询」：按词条内容重建提示词，流式回主窗口，完成后覆盖讲解缓存 */
export async function relookupEntry(
  entryId: number,
  relookupId: string,
  sender: Electron.WebContents
): Promise<void> {
  const entry = getEntryById(entryId)
  if (!entry) {
    relookupSend(sender, CH.ENTRY_RELOOKUP_ERROR, { relookupId, message: '词条不存在' })
    return
  }
  const provider = getActiveProvider()
  if (!provider) {
    relookupSend(sender, CH.ENTRY_RELOOKUP_ERROR, {
      relookupId,
      message: providerUnavailable()
    })
    return
  }

  // 重建查询类型：按词条语言与类型（截图词条落库就是普通文本词条，不再有原图）
  const zh = isZhContent(entry.text)
  const kind: LookupKind =
    entry.type === 'word' ? (zh ? 'zh_word' : 'word') : zh ? 'zh_sentence' : 'sentence'

  const settings = getSettings()
  const model = provider.chatModel
  const controller = beginExplanation(entry.text)
  relookupStreams.set(relookupId, { controller, sender })
  let full = ''
  let firstChunk = 0
  const t0 = Date.now()
  try {
    for await (const delta of streamChat({
      provider,
      model,
      messages: buildLookupMessages(kind, entry.text, settings.promptCards),
      signal: controller.signal
    })) {
      if (!firstChunk) {
        firstChunk = Date.now()
        console.log(`[ai] 首字延迟 ${firstChunk - t0}ms (${provider.name}/${model})`)
      }
      full += delta
      relookupSend(sender, CH.ENTRY_RELOOKUP_CHUNK, { relookupId, delta })
    }
    controller.signal.throwIfAborted()
    requireCurrentEntry(entryId, entry.text)
    const { markdown, data } = extractAiData(full)
    if (!markdown) throw new Error('模型未返回正文')
    saveStructured(entryId, sanitizeStructured(data), markdown)
    const refreshed = incrementLookupCount(entryId)
    broadcast(CH.ENTRIES_CHANGED)
    relookupSend(sender, CH.ENTRY_RELOOKUP_DONE, { relookupId, entry: refreshed, markdown })
  } catch (err) {
    relookupSend(sender, CH.ENTRY_RELOOKUP_ERROR, {
      relookupId,
      message:
        err instanceof Error && err.name === 'AbortError'
          ? '已取消'
          : err instanceof Error
            ? err.message
            : String(err)
    })
    return
  } finally {
    endExplanation(entry.text, controller)
    relookupStreams.delete(relookupId)
  }
  console.log(
    `[ai] 完成 总耗时 ${Date.now() - t0}ms 输出 ${full.length} 字符 (${provider.name}/${model})`
  )
}

export function abortRelookup(relookupId: string): void {
  relookupStreams.get(relookupId)?.controller.abort()
}

function sanitizeStructured(data: Record<string, unknown> | null): StructuredData | null {
  if (!data || typeof data !== 'object') return null
  const s: StructuredData = {}
  if (typeof data.type === 'string') s.type = data.type as EntryType
  if (data.lang === 'zh' || data.lang === 'en') s.lang = data.lang
  for (const k of ['phonetic', 'pos', 'definitionZh', 'definitionEn', 'translation', 'grammar', 'sourceText'] as const) {
    if (typeof data[k] === 'string') s[k] = data[k] as string
  }
  if (Array.isArray(data.equivalents)) {
    s.equivalents = (data.equivalents as unknown[])
      .filter(
        (e): e is { en: string; phonetic?: string; pos?: string; note?: string } =>
          !!e && typeof e === 'object' && typeof (e as { en?: unknown }).en === 'string'
      )
      .map((e) => ({
        en: String(e.en),
        phonetic: typeof e.phonetic === 'string' ? e.phonetic : undefined,
        pos: typeof e.pos === 'string' ? e.pos : undefined,
        note: typeof e.note === 'string' ? e.note : undefined
      }))
      .slice(0, 5)
  }
  if (Array.isArray(data.examples)) {
    s.examples = (data.examples as unknown[])
      .filter(
        (e): e is { en: string; zh: string } =>
          !!e && typeof e === 'object' && typeof (e as { en?: unknown }).en === 'string'
      )
      .map((e) => ({ en: String(e.en), zh: typeof e.zh === 'string' ? e.zh : '' }))
      .slice(0, 5)
  }
  if (Array.isArray(data.keyPoints)) {
    s.keyPoints = (data.keyPoints as unknown[])
      .filter(
        (k): k is { term: string; explanation: string } =>
          !!k && typeof k === 'object' && typeof (k as { term?: unknown }).term === 'string'
      )
      .map((k) => ({
        term: String(k.term),
        explanation: typeof k.explanation === 'string' ? k.explanation : ''
      }))
      .slice(0, 8)
  }
  return Object.keys(s).length ? s : null
}
