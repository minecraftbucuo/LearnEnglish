import { contextBridge, ipcRenderer } from 'electron'
import { CH } from '@shared/channels'
import type { Api, DialogHandler } from '@shared/api'

function subscribe(channel: string, cb: (...args: unknown[]) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, ...args: unknown[]): void => cb(...args)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

// 每个窗口独立处理提示，不再唤起系统模态窗口；界面未就绪时绝不批准危险操作。
let showDialog: DialogHandler | undefined

const api: Api = {
  isWindows: process.platform === 'win32',
  onLookupStart: (cb) => subscribe(CH.LOOKUP_START, cb as never),
  onLookupFailed: (cb) => subscribe(CH.LOOKUP_FAILED, cb as never),
  onOverlayStart: (cb) => subscribe(CH.OVERLAY_START, cb as never),
  onAiChunk: (cb) => subscribe(CH.AI_CHUNK, cb as never),
  onAiDone: (cb) => subscribe(CH.AI_DONE, cb as never),
  onAiError: (cb) => subscribe(CH.AI_ERROR, cb as never),
  onMainNavigate: (cb) => subscribe(CH.MAIN_NAVIGATE, cb as never),
  onSettingsChanged: (cb) => subscribe(CH.SETTINGS_CHANGED, cb as never),
  onEntriesChanged: (cb) => subscribe(CH.ENTRIES_CHANGED, cb as never),

  popupReady: () => ipcRenderer.send(CH.POPUP_READY),
  aiStart: (lookupId, force = false) => ipcRenderer.invoke(CH.AI_START, lookupId, force),
  nestedLookup: (text, context) => ipcRenderer.invoke(CH.AI_NESTED_LOOKUP, text, context),
  updateLookupText: (lookupId, text) => ipcRenderer.invoke(CH.AI_LOOKUP_UPDATE_TEXT, lookupId, text),
  aiFollowup: (lookupId, question) => ipcRenderer.invoke(CH.AI_FOLLOWUP, lookupId, question),
  aiAbort: (lookupId) => ipcRenderer.invoke(CH.AI_ABORT, lookupId),
  starCurrent: (lookupId, meaning) => ipcRenderer.invoke(CH.STAR_CURRENT, lookupId, meaning),

  entriesList: (filter) => ipcRenderer.invoke(CH.ENTRIES_LIST, filter),
  entryGet: (id) => ipcRenderer.invoke(CH.ENTRY_GET, id),
  entryNote: (id, note) => ipcRenderer.invoke(CH.ENTRY_NOTE, id, note),
  entryToggleStar: (id) => ipcRenderer.invoke(CH.ENTRY_TOGGLE_STAR, id),
  entryToggleSuspend: (id) => ipcRenderer.invoke(CH.ENTRY_TOGGLE_SUSPEND, id),
  entrySetMastered: (id, mastered) => ipcRenderer.invoke(CH.ENTRY_SET_MASTERED, id, mastered),
  entryDelete: (id) => ipcRenderer.invoke(CH.ENTRY_DELETE, id),
  entryUpdateText: (id, text) => ipcRenderer.invoke(CH.ENTRY_UPDATE_TEXT, id, text),
  entryChatAsk: (entryId, question, chatId) =>
    ipcRenderer.invoke(CH.ENTRY_CHAT_ASK, entryId, question, chatId),
  entryChatAbort: (chatId) => ipcRenderer.invoke(CH.ENTRY_CHAT_ABORT, chatId),
  entryChatList: (entryId) => ipcRenderer.invoke(CH.ENTRY_CHAT_LIST, entryId),
  entryChatDelete: (id) => ipcRenderer.invoke(CH.ENTRY_CHAT_DELETE, id),
  onChatChunk: (cb) => subscribe(CH.ENTRY_CHAT_CHUNK, cb as never),
  onChatDone: (cb) => subscribe(CH.ENTRY_CHAT_DONE, cb as never),
  onChatError: (cb) => subscribe(CH.ENTRY_CHAT_ERROR, cb as never),
  entryRelookup: (entryId, relookupId) =>
    ipcRenderer.invoke(CH.ENTRY_RELOOKUP, entryId, relookupId),
  entryRelookupAbort: (relookupId) => ipcRenderer.invoke(CH.ENTRY_RELOOKUP_ABORT, relookupId),
  onRelookupChunk: (cb) => subscribe(CH.ENTRY_RELOOKUP_CHUNK, cb as never),
  onRelookupDone: (cb) => subscribe(CH.ENTRY_RELOOKUP_DONE, cb as never),
  onRelookupError: (cb) => subscribe(CH.ENTRY_RELOOKUP_ERROR, cb as never),

  reviewQueue: () => ipcRenderer.invoke(CH.REVIEW_QUEUE),
  practiceQueue: (mode, errorsOnly) => ipcRenderer.invoke(CH.REVIEW_PRACTICE_QUEUE, mode, errorsOnly),
  bookList: () => ipcRenderer.invoke(CH.BOOK_LIST),
  bookWords: (id) => ipcRenderer.invoke(CH.BOOK_WORDS, id),
  bookArticle: (word) => ipcRenderer.invoke(CH.BOOK_ARTICLE, word),
  bookInstall: (id) => ipcRenderer.invoke(CH.BOOK_INSTALL, id),
  bookCancel: () => ipcRenderer.invoke(CH.BOOK_CANCEL),
  onBookTransfer: (cb) => subscribe(CH.BOOK_TRANSFER, cb as never),
  bookRemove: (id) => ipcRenderer.invoke(CH.BOOK_REMOVE, id),
  bookPreview: (text) => ipcRenderer.invoke(CH.BOOK_PREVIEW, text),
  bookCreate: (title, text) => ipcRenderer.invoke(CH.BOOK_CREATE, title, text),
  bookExport: (id) => ipcRenderer.invoke(CH.BOOK_EXPORT, id),
  bookAnswer: (id, word, rating, mastered) => ipcRenderer.invoke(CH.BOOK_ANSWER, id, word, rating, mastered),
  reviewAnswer: (entryId, rating, mode, practice, expectedText) =>
    ipcRenderer.invoke(CH.REVIEW_ANSWER, entryId, rating, mode, practice, expectedText),
  reviewUndo: (entryId) => ipcRenderer.invoke(CH.REVIEW_UNDO, entryId),
  reviewStats: () => ipcRenderer.invoke(CH.REVIEW_STATS),

  settingsGet: () => ipcRenderer.invoke(CH.SETTINGS_GET),
  settingsSet: (patch) => ipcRenderer.invoke(CH.SETTINGS_SET, patch),
  providerTest: (p, useVision = false) => ipcRenderer.invoke(CH.PROVIDER_TEST, p, useVision),
  providerModels: (connection) => ipcRenderer.invoke(CH.PROVIDER_MODELS, connection),
  storageInfo: () => ipcRenderer.invoke(CH.STORAGE_INFO),
  onStorageChanged: (cb) => subscribe(CH.STORAGE_CHANGED, cb),
  clearSpeechCache: () => ipcRenderer.invoke(CH.SPEECH_CACHE_CLEAR),
  backupDb: () => ipcRenderer.invoke(CH.STORAGE_BACKUP),
  speechVoices: () => ipcRenderer.invoke(CH.SPEECH_VOICES),
  previewSpeech: (draft) => ipcRenderer.invoke(CH.SPEECH_PREVIEW, draft),
  synthesize: (text, localOnly) => ipcRenderer.invoke(CH.SPEECH_AUDIO, text, localOnly),
  updateStatus: () => ipcRenderer.invoke(CH.UPDATE_STATUS),
  updateAction: (action) => ipcRenderer.invoke(CH.UPDATE_ACTION, action),
  onUpdateStatus: (cb) => subscribe(CH.UPDATE_STATUS, cb as never),

  screenshotConfirm: (dataUrl) => ipcRenderer.invoke(CH.SCREENSHOT_CONFIRM, dataUrl),
  screenshotCancel: () => ipcRenderer.invoke(CH.SCREENSHOT_CANCEL),

  openMain: (tab) => ipcRenderer.invoke(CH.APP_OPEN_MAIN, tab),
  hidePopup: () => ipcRenderer.invoke(CH.APP_HIDE_POPUP),
  lookupText: (text) => ipcRenderer.invoke(CH.APP_LOOKUP_TEXT, text),
  openDataDir: () => ipcRenderer.invoke(CH.APP_OPEN_DATA_DIR),
  openExternal: (url) => ipcRenderer.invoke(CH.APP_OPEN_EXTERNAL, url),

  onDialog: (handler) => {
    showDialog = handler
    return () => { if (showDialog === handler) showDialog = undefined }
  },
  confirm: (options) => showDialog?.(options, false) ?? Promise.resolve(false),
  alert: async (message, detail) => { await showDialog?.({ message, detail }, true) }
}

contextBridge.exposeInMainWorld('api', api)
