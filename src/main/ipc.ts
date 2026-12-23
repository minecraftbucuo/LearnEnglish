import { ipcMain, app, net, shell } from 'electron'
import { CH } from '@shared/channels'
import { LOOKUP_MODES } from '@shared/books'
import type {
  AppSettings,
  EntriesFilter,
  ProviderConnection,
  ProviderConfig,
  Rating,
  ReviewMode
} from '@shared/types'
import {
  answer,
  backupDb,
  addEntryChat,
  deleteEntry,
  deleteEntryChat,
  findTextDuplicate,
  getPracticeQueue,
  getEntryById,
  getReviewQueue,
  getReviewStats,
  listEntries,
  listEntryChats,
  requireCurrentEntry,
  setMastered,
  setNote,
  setSuspended,
  setStarred,
  undoAnswer,
  updateEntryText
} from './db'
import { getActiveProvider, getSettings, getSpeechSettings, providerUnavailable, setSettings } from './settings'
import { books, registerBooks } from './book-ipc'
import { listProviderModels, streamChat, testProvider, type ChatMessage } from './ai'
import { getStorageInfo } from './storage'
import { desktopVoices, stopSpeechWorker, synthesize } from './speech'
import { previewSpeech } from './speech-service'
import { closeEdgeSpeech } from './edge-speech'
import { SpeechCache } from './speech-cache'

// 进行中的追问流（chatId → 状态），用于推送增量与取消
const chatStreams = new Map<
  string,
  { entryId: number; question: string; controller: AbortController; sender: Electron.WebContents }
>()
import { registerShortcuts } from './shortcuts'
import { rebuildTrayMenu } from './tray'
import { broadcast, hidePopup, markPopupReady, showMainWindow } from './windows'
import {
  abortAi,
  abortRelookup,
  cancelScreenshot,
  confirmScreenshot,
  createNestedLookup,
  followUp,
  lookupTextFromRenderer,
  notifyLookupEntry,
  relookupEntry,
  runAi,
  starCurrent,
  updateLookupText
} from './lookup'

export function registerIpc(): void {
  const dataDir = app.getPath('userData')
  registerBooks(dataDir)
  const storageChanged = () => broadcast(CH.STORAGE_CHANGED)
  const disk = new SpeechCache(dataDir, getSettings().speechCacheMB, storageChanged)
  ipcMain.handle(CH.SPEECH_VOICES, () => desktopVoices())
  ipcMain.handle(CH.SPEECH_PREVIEW, (_e, draft) => getSettings().lookupMode === 'offline'
    ? { ok: false, message: providerUnavailable() } : previewSpeech(draft))
  ipcMain.handle(CH.SPEECH_AUDIO, (_e, text: string, localOnly?: boolean) => {
    const prefs = getSpeechSettings()
    return synthesize(text, { ...prefs, disk, offline: prefs.offline || !net.isOnline() }, localOnly)
  })
  ipcMain.handle(CH.SPEECH_CACHE_CLEAR, () => {
    if (!disk.clear()) throw new Error('无法删除 edge-speech.db，请检查文件是否被占用或数据目录是否可写。')
  })
  app.once('will-quit', () => { stopSpeechWorker(); disk.close() })
  // ---- AI 查询 ----
  ipcMain.on(CH.POPUP_READY, (event) => markPopupReady(event.sender))
  ipcMain.handle(CH.AI_START, (_e, lookupId: string, force?: boolean) => runAi(lookupId, force))
  ipcMain.handle(CH.AI_FOLLOWUP, (_e, lookupId: string, question: string) =>
    followUp(lookupId, question)
  )
  ipcMain.handle(CH.AI_ABORT, (_e, lookupId: string) => abortAi(lookupId))
  ipcMain.handle(CH.AI_NESTED_LOOKUP, (_e, text: string, context?: string) =>
    createNestedLookup(text, context)
  )
  ipcMain.handle(CH.AI_LOOKUP_UPDATE_TEXT, (_e, lookupId: string, text: string) =>
    updateLookupText(lookupId, text)
  )
  ipcMain.handle(CH.STAR_CURRENT, (_e, lookupId: string, meaning?: string) => starCurrent(lookupId, meaning))

  // ---- 生词本 ----
  ipcMain.handle(CH.ENTRIES_LIST, (_e, filter: EntriesFilter) => listEntries(filter))
  ipcMain.handle(CH.ENTRY_GET, (_e, id: number) => getEntryById(id))
  ipcMain.handle(CH.ENTRY_NOTE, (_e, id: number, note: string) => {
    const ok = setNote(id, note)
    if (ok) broadcast(CH.ENTRIES_CHANGED)
    return ok
  })
  ipcMain.handle(CH.ENTRY_TOGGLE_STAR, (_e, id: number) => {
    const entry = getEntryById(id)
    if (!entry) return null
    const updated = setStarred(id, !entry.isStarred)
    notifyLookupEntry(id, updated)
    return updated
  })
  ipcMain.handle(CH.ENTRY_TOGGLE_SUSPEND, (_e, id: number) => {
    const entry = getEntryById(id)
    if (!entry) return null
    const updated = setSuspended(id, !entry.suspended)
    broadcast(CH.ENTRIES_CHANGED)
    return updated
  })
  ipcMain.handle(CH.ENTRY_DELETE, (_e, id: number) => {
    deleteEntry(id)
    notifyLookupEntry(id, null)
  })
  ipcMain.handle(CH.ENTRY_UPDATE_TEXT, (_e, id: number, text: string) => {
    const t = String(text ?? '').trim()
    if (!t || t.length > 2000) return { ok: false as const, message: '文本为空或过长' }
    if (findTextDuplicate(t, id)) return { ok: false as const, message: '已有同名词条，未修改任何记录。' }
    const entry = updateEntryText(id, t)
    if (!entry) return { ok: false as const, message: '词条不存在' }
    notifyLookupEntry(id, entry)
    return { ok: true as const, entry }
  })
  ipcMain.handle(CH.ENTRY_SET_MASTERED, (_e, id: number, mastered: boolean) => {
    const entry = setMastered(id, !!mastered)
    if (entry) broadcast(CH.ENTRIES_CHANGED)
    return entry
  })

  // ---- 追问（流式，边生成边推送） ----
  ipcMain.handle(
    CH.ENTRY_CHAT_ASK,
    async (e, entryId: number, question: string, chatId: string) => {
      const q = question.trim()
      if (!q) throw new Error('问题不能为空')
      const entry = getEntryById(entryId)
      if (!entry) throw new Error('词条不存在')
      const provider = getActiveProvider()
      if (!provider) {
        e.sender.send(CH.ENTRY_CHAT_ERROR, { chatId, message: providerUnavailable() })
        return
      }
      // 讲解正文优先（用户看到的就是它），没有正文时退回结构化要点
      const context = entry.markdown
        ? entry.markdown.slice(0, 1200)
        : entry.structured
          ? JSON.stringify(entry.structured).slice(0, 900)
          : '（无）'
      // 带上此前的追问问答（最近 3 轮），否则同一窗口里每次提问都是孤立的一问一答
      const history = listEntryChats(entryId)
        .slice(-6)
        .flatMap((c): ChatMessage[] => [
          { role: 'user', content: c.question },
          { role: 'assistant', content: c.answer }
        ])
      const controller = new AbortController()
      chatStreams.set(chatId, { entryId, question: q, controller, sender: e.sender })
      let full = ''
      try {
        for await (const delta of streamChat({
          provider,
          model: provider.chatModel,
          messages: [
            {
              role: 'system',
              content:
                `你是一位耐心的英语老师，正在和学生聊词条「${entry.text}」。已有的完整讲解如下：\n${context}\n` +
                '上下文里还有你们之前的追问问答，回答时要接着上文说：沿用已讲过的释义、词根、例句或结论，' +
                '学生问到相关词、近义词时主动和这个词对照，不要无视上文重新从头讲一遍。' +
                '请针对用户的追问给出简短、准确的中文回答（不超过 150 字），直接回答，绝不反问。'
            },
            ...history,
            { role: 'user', content: q }
          ],
          signal: controller.signal
        })) {
          full += delta
          if (!e.sender.isDestroyed()) e.sender.send(CH.ENTRY_CHAT_CHUNK, { chatId, delta })
        }
        controller.signal.throwIfAborted()
        requireCurrentEntry(entryId, entry.text)
        if (!full.trim()) throw new Error('模型未返回正文')
        const pair = addEntryChat(entryId, q, full.trim())
        if (!e.sender.isDestroyed()) e.sender.send(CH.ENTRY_CHAT_DONE, { chatId, chat: pair })
      } catch (err) {
        const msg =
          err instanceof Error && err.name === 'AbortError'
            ? '已取消'
            : err instanceof Error
              ? err.message
              : String(err)
        if (!e.sender.isDestroyed()) e.sender.send(CH.ENTRY_CHAT_ERROR, { chatId, message: msg })
      } finally {
        chatStreams.delete(chatId)
      }
    }
  )
  ipcMain.handle(CH.ENTRY_CHAT_ABORT, (_e, chatId: string) => {
    chatStreams.get(chatId)?.controller.abort()
  })
  ipcMain.handle(CH.ENTRY_CHAT_LIST, (_e, entryId: number) => listEntryChats(entryId))
  ipcMain.handle(CH.ENTRY_CHAT_DELETE, (_e, id: number) => deleteEntryChat(id))

  // ---- 重新查询（生词本详情，流式推送回主窗口） ----
  ipcMain.handle(CH.ENTRY_RELOOKUP, (e, entryId: number, relookupId: string) =>
    relookupEntry(entryId, relookupId, e.sender)
  )
  ipcMain.handle(CH.ENTRY_RELOOKUP_ABORT, (_e, relookupId: string) => abortRelookup(relookupId))

  // ---- 复习 ----
  ipcMain.handle(CH.REVIEW_QUEUE, () => {
    const { dailyNew, activeBook } = getSettings()
    return getReviewQueue(dailyNew, books.get(activeBook))
  })
  ipcMain.handle(CH.REVIEW_PRACTICE_QUEUE, (_e, mode: ReviewMode, errorsOnly?: boolean) => getPracticeQueue(mode, errorsOnly))
  ipcMain.handle(
    CH.REVIEW_ANSWER,
    (_e, entryId: number, rating: Rating, mode: ReviewMode, practice: boolean, expectedText: string) => {
      const result = answer(entryId, rating, mode, practice, getSettings().dailyNew, expectedText)
      // 学习状态变化影响生词本的状态筛选与徽标
      if (result) broadcast(CH.ENTRIES_CHANGED)
      return result
    }
  )
  ipcMain.handle(CH.REVIEW_UNDO, (_e, entryId: number) => {
    const ok = undoAnswer(entryId)
    if (ok) broadcast(CH.ENTRIES_CHANGED)
    return ok
  })
  ipcMain.handle(CH.REVIEW_STATS, () => getReviewStats())

  // ---- 设置 ----
  ipcMain.handle(CH.SETTINGS_GET, () => getSettings())
  ipcMain.handle(CH.SETTINGS_SET, (_e, patch: Partial<AppSettings>) => {
    if (patch.activeBook && !books.get(patch.activeBook)) throw new Error('请先安装这本词书')
    if (patch.lookupMode !== undefined && !LOOKUP_MODES.includes(patch.lookupMode)) throw new Error('查词模式无效')
    if (patch.hotkeys) {
      const failed = registerShortcuts({ ...getSettings().hotkeys, ...patch.hotkeys })
      if (failed.length) {
        registerShortcuts()
        throw new Error('快捷键无效或已被占用，保留原设置：' + failed.join('、'))
      }
    }
    const next = setSettings(patch)
    if (patch.speechCacheMB !== undefined) disk.resize(next.speechCacheMB)
    if (patch.speechSource !== undefined || patch.edgeVoice !== undefined || patch.lookupMode === 'offline') closeEdgeSpeech()
    if (patch.hotkeys) rebuildTrayMenu()
    broadcast(CH.SETTINGS_CHANGED, next)
    return next
  })
  ipcMain.handle(CH.PROVIDER_TEST, (_e, provider: ProviderConfig, useVision: boolean) =>
    getSettings().lookupMode === 'offline' ? { ok: false, message: providerUnavailable() } : testProvider(provider, useVision)
  )
  ipcMain.handle(CH.PROVIDER_MODELS, (_e, connection: ProviderConnection) => getSettings().lookupMode === 'offline'
    ? { ok: false, message: providerUnavailable() } : listProviderModels(connection))
  ipcMain.handle(CH.STORAGE_INFO, () => getStorageInfo(dataDir, disk))
  ipcMain.handle(CH.STORAGE_BACKUP, async () => {
    const file = await backupDb()
    storageChanged()
    shell.showItemInFolder(file)
    return file
  })

  // ---- 截图 ----
  ipcMain.handle(
    CH.SCREENSHOT_CONFIRM,
    (_e, rect: { x: number; y: number; w: number; h: number }) => confirmScreenshot(rect)
  )
  ipcMain.handle(CH.SCREENSHOT_CANCEL, () => cancelScreenshot())

  // ---- 窗口 / 应用 ----
  ipcMain.handle(CH.APP_OPEN_MAIN, (_e, tab?: string) => showMainWindow(tab))
  ipcMain.handle(CH.APP_HIDE_POPUP, () => hidePopup())
  ipcMain.handle(CH.APP_LOOKUP_TEXT, (_e, text: string) => lookupTextFromRenderer(text))
  ipcMain.handle(CH.APP_OPEN_DATA_DIR, () => void shell.openPath(app.getPath('userData')))
  // 用系统浏览器打开外部链接；只放行 GitHub，防止渲染层被注入后随意唤起 URL
  ipcMain.handle(CH.APP_OPEN_EXTERNAL, (_e, url: string) => {
    if (typeof url === 'string' && url.startsWith('https://github.com/')) {
      return void shell.openExternal(url)
    }
  })
}
