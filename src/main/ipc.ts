import { ipcMain, app, shell, BrowserWindow, dialog, type MessageBoxOptions } from 'electron'
import { CH } from '@shared/channels'
import type {
  AppSettings,
  EntriesFilter,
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
  setMastered,
  setNote,
  setSuspended,
  setStarred,
  undoAnswer,
  updateEntryText
} from './db'
import { getActiveProvider, getSettings, setSettings } from './settings'
import { streamChat, testProvider, type ChatMessage } from './ai'
import { getStorageInfo } from './storage'
import { desktopVoices, stopSpeechWorker, synthesize } from './speech'

// 进行中的追问流（chatId → 状态），用于推送增量与取消
const chatStreams = new Map<
  string,
  { entryId: number; question: string; controller: AbortController; sender: Electron.WebContents }
>()
import { registerShortcuts } from './shortcuts'
import { rebuildTrayMenu } from './tray'
import { beginModalDialog, broadcast, endModalDialog, hidePopup, showMainWindow } from './windows'
import {
  abortAi,
  abortRelookup,
  cancelScreenshot,
  confirmScreenshot,
  createNestedLookup,
  followUp,
  lookupTextFromRenderer,
  relookupEntry,
  runAi,
  starCurrent,
  updateLookupText
} from './lookup'

export function registerIpc(): void {
  ipcMain.handle(CH.SPEECH_VOICES, () => desktopVoices())
  ipcMain.handle(CH.SPEECH_AUDIO, (_e, text: string, localOnly?: boolean) => synthesize(text, getSettings(), localOnly))
  app.once('will-quit', stopSpeechWorker)
  // ---- AI 查询 ----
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
  ipcMain.handle(CH.STAR_CURRENT, (_e, lookupId: string) => starCurrent(lookupId))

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
    broadcast(CH.ENTRIES_CHANGED)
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
    const result = deleteEntry(id)
    broadcast(CH.ENTRIES_CHANGED)
    return result
  })
  ipcMain.handle(CH.ENTRY_UPDATE_TEXT, (_e, id: number, text: string) => {
    const t = String(text ?? '').trim()
    if (!t || t.length > 2000) return { ok: false as const, message: '文本为空或过长' }
    if (findTextDuplicate(t, id)) return { ok: false as const, message: '已有同名词条，未修改任何记录。' }
    const entry = updateEntryText(id, t)
    if (!entry) return { ok: false as const, message: '词条不存在' }
    broadcast(CH.ENTRIES_CHANGED)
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
      if (!provider) throw new Error('尚未配置 AI 供应商，请打开设置页配置。')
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
        const pair = addEntryChat(entryId, q, full.trim() || '（模型未返回内容）')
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
  ipcMain.handle(CH.REVIEW_QUEUE, () => getReviewQueue(getSettings().dailyNew))
  ipcMain.handle(CH.REVIEW_PRACTICE_QUEUE, (_e, mode: ReviewMode) => getPracticeQueue(mode))
  ipcMain.handle(
    CH.REVIEW_ANSWER,
    (_e, entryId: number, rating: Rating, mode: ReviewMode, practice: boolean) => {
      const result = answer(entryId, rating, mode, practice)
      // 学习状态变化影响生词本的状态筛选与徽标
      broadcast(CH.ENTRIES_CHANGED)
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
    if (patch.hotkeys) {
      const failed = registerShortcuts({ ...getSettings().hotkeys, ...patch.hotkeys })
      if (failed.length) {
        registerShortcuts()
        throw new Error('快捷键无效或已被占用，保留原设置：' + failed.join('、'))
      }
    }
    const next = setSettings(patch)
    if (patch.hotkeys) rebuildTrayMenu()
    broadcast(CH.SETTINGS_CHANGED, next)
    return next
  })
  ipcMain.handle(CH.PROVIDER_TEST, (_e, provider: ProviderConfig, useVision: boolean) =>
    testProvider(provider, useVision)
  )
  ipcMain.handle(CH.STORAGE_INFO, () => getStorageInfo())
  ipcMain.handle(CH.STORAGE_BACKUP, async () => {
    const file = await backupDb()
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

  // ---- 系统对话框 ----
  // 渲染层用 window.confirm/alert 时，Electron 的原生模态弹完后同窗口输入框会失去聚焦
  // （表现为搜索框等打不了字，只能重开窗口），所以统一走主进程 dialog，并挂到发起请求的窗口上。
  ipcMain.handle(
    CH.UI_CONFIRM,
    async (
      e,
      opts: { message?: string; detail?: string; okLabel?: string; cancelLabel?: string } = {}
    ) => {
      const parent = BrowserWindow.fromWebContents(e.sender)
      const wasVisible = !!parent && !parent.isDestroyed() && parent.isVisible()
      const options: MessageBoxOptions = {
        type: 'warning',
        noLink: true,
        buttons: [opts.cancelLabel?.trim() || '取消', opts.okLabel?.trim() || '确定'],
        defaultId: 0, // 危险操作默认停在「取消」，回车不会误删
        cancelId: 0,
        message: opts.message?.trim() || '确定继续吗？',
        detail: opts.detail ?? ''
      }
      let response = 0
      beginModalDialog()
      try {
        const r = parent
          ? await dialog.showMessageBox(parent, options)
          : await dialog.showMessageBox(options)
        response = r.response
      } finally {
        endModalDialog()
        // 模态期间可能被系统/窗口规则藏起来：关闭后还原到打开前的可见状态
        if (wasVisible && parent && !parent.isDestroyed() && !parent.isVisible()) parent.show()
      }
      return response === 1
    }
  )
  ipcMain.handle(CH.UI_ALERT, async (e, message: string, detail?: string) => {
    const parent = BrowserWindow.fromWebContents(e.sender)
    const wasVisible = !!parent && !parent.isDestroyed() && parent.isVisible()
    const options: MessageBoxOptions = {
      type: 'warning',
      noLink: true,
      buttons: ['知道了'],
      defaultId: 0,
      message: String(message || '出错了'),
      detail: detail ?? ''
    }
    beginModalDialog()
    try {
      if (parent) await dialog.showMessageBox(parent, options)
      else await dialog.showMessageBox(options)
    } finally {
      endModalDialog()
      if (wasVisible && parent && !parent.isDestroyed() && !parent.isVisible()) parent.show()
    }
  })
}
