// preload 暴露给渲染进程的 window.api 类型定义
import type { BookArticle, BookInfo, BookTransfer, BookWord, CollectionCounts, ImportPreview, LocalMatch } from './books'
import type {
  AiDonePayload,
  AppSettings,
  EntriesFilter,
  Entry,
  EntryChat,
  LookupStartPayload,
  ModelListResult,
  ProviderConnection,
  ProviderConfig,
  ProviderTestResult,
  Rating,
  StorageInfo,
  UpdateStatus,
  SpeechDraft,
  SpeechPreview,
  SpeechResult,
  ReviewCard,
  ReviewMode,
  ReviewQueue,
  ReviewState,
  ReviewStats
} from './types'

export interface DialogOptions {
  message: string
  detail?: string
  subject?: string
  okLabel?: string
  kind?: 'delete' | 'reset'
}

export type DialogHandler = (options: DialogOptions, alertOnly: boolean) => Promise<boolean>

export interface AiChunkPayload {
  lookupId: string
  delta: string
}

export interface AiErrorPayload {
  lookupId: string
  message: string
}

export interface LookupFailedPayload {
  lookupId: string
  message?: string
}

export interface OverlayStartPayload {
  scaleFactor: number
}

export interface SelectionRect {
  x: number
  y: number
  w: number
  h: number
}

/** 弹窗内双击查词：创建嵌套会话的结果 */
export interface NestedLookupResult {
  matches?: LocalMatch[]
  manualAI?: boolean
  lookupId: string
  text: string
  entryId: number | null
  cachedMarkdown: string | null
  isStarred: boolean
  noProvider: boolean
  context: string | null // 句中释义模式的句子上下文
}

/** 生词本详情重新查询：事件负载 */
export interface RelookupChunkPayload {
  relookupId: string
  delta: string
}
export interface RelookupDonePayload {
  relookupId: string
  entry: Entry // 已保存的词条（截图合并时 id 可能变化）
  markdown: string // 最终正文
}
export interface RelookupErrorPayload {
  relookupId: string
  message: string
}

type Unsubscribe = () => void

export interface Api {
  readonly isWindows: boolean
  // ---- 事件订阅 ----
  onLookupStart(cb: (p: LookupStartPayload) => void): Unsubscribe
  onLookupFailed(cb: (p: LookupFailedPayload) => void): Unsubscribe
  onOverlayStart(cb: (p: OverlayStartPayload) => void): Unsubscribe
  onAiChunk(cb: (p: AiChunkPayload) => void): Unsubscribe
  onAiDone(cb: (p: AiDonePayload) => void): Unsubscribe
  onAiError(cb: (p: AiErrorPayload) => void): Unsubscribe
  onMainNavigate(cb: (tab: string) => void): Unsubscribe
  onSettingsChanged(cb: (s: AppSettings) => void): Unsubscribe
  /** 词条有增删改（查询落库/划重点/手动操作等） */
  onEntriesChanged(cb: (change?: { stars?: Record<string, boolean>; chatEntryId?: number }) => void): Unsubscribe

  // ---- AI 查询 ----
  popupReady(): void
  aiStart(lookupId: string, force?: boolean): Promise<void>
  nestedLookup(text: string, context?: string): Promise<NestedLookupResult>
  /** 词条重名时保留两侧记录，不做隐式合并。 */
  updateLookupText(lookupId: string, text: string): Promise<{ ok: boolean; entryId: number | null; message?: string }>
  aiFollowup(lookupId: string, question: string): Promise<void>
  aiAbort(lookupId: string): Promise<void>
  starCurrent(lookupId: string, meaning?: string): Promise<{ starred: boolean; entryId: number | null }>

  // ---- 生词本 ----
  entriesList(filter?: EntriesFilter): Promise<Entry[]>
  entryGet(id: number): Promise<Entry | null>
  entryNote(id: number, note: string): Promise<boolean>
  entryToggleStar(id: number): Promise<Entry | null>
  entryToggleSuspend(id: number): Promise<Entry | null>
  /** 标记/取消熟记：熟记的词条退出所有复习队列 */
  entrySetMastered(id: number, mastered: boolean): Promise<Entry | null>
  entryDelete(id: number): Promise<void>
  entryUpdateText(id: number, text: string): Promise<{ ok: boolean; message?: string }>
  entryChatAsk(entryId: number, question: string, chatId: string): Promise<void>
  entryChatAbort(chatId: string): Promise<void>
  entryChatList(entryId: number): Promise<EntryChat[]>
  entryChatDelete(id: number): Promise<void>
  onChatChunk(cb: (p: { chatId: string; delta: string }) => void): Unsubscribe
  onChatDone(cb: (p: { chatId: string; chat: EntryChat }) => void): Unsubscribe
  onChatError(cb: (p: { chatId: string; message: string }) => void): Unsubscribe
  entryRelookup(entryId: number, relookupId: string): Promise<void>
  entryRelookupAbort(relookupId: string): Promise<void>
  onRelookupChunk(cb: (p: RelookupChunkPayload) => void): Unsubscribe
  onRelookupDone(cb: (p: RelookupDonePayload) => void): Unsubscribe
  onRelookupError(cb: (p: RelookupErrorPayload) => void): Unsubscribe

  // ---- 复习 ----
  reviewQueue(): Promise<ReviewQueue>
  practiceQueue(mode: ReviewMode, errorsOnly?: boolean): Promise<ReviewCard[]>
  bookList(): Promise<{ books: BookInfo[]; collections: CollectionCounts; transfer: BookTransfer | null }>
  bookWords(id: string): Promise<BookWord[]>
  bookArticle(word: string): Promise<BookArticle[]>
  bookInstall(id: string): Promise<boolean>
  bookCancel(): Promise<void>
  onBookTransfer(cb: (active: BookTransfer | null) => void): Unsubscribe
  bookRemove(id: string): Promise<void>
  bookPreview(text: string): Promise<ImportPreview>
  bookCreate(title: string, text: string): Promise<string>
  bookExport(id: string): Promise<void>
  bookAnswer(id: string, word: string, rating: Rating, mastered: boolean): Promise<Entry | null>
  reviewAnswer(entryId: number, rating: Rating, mode: ReviewMode, practice: boolean, expectedText: string): Promise<ReviewState | null>
  /** 撤销该词条最近一次复习作答（复习会话回到上一张重评），无可撤销记录时返回 false */
  reviewUndo(entryId: number): Promise<boolean>
  reviewStats(): Promise<ReviewStats>

  // ---- 设置 ----
  settingsGet(): Promise<AppSettings>
  settingsSet(patch: Partial<AppSettings>): Promise<AppSettings>
  providerTest(p: ProviderConfig, useVision?: boolean): Promise<ProviderTestResult>
  providerModels(connection: ProviderConnection): Promise<ModelListResult>
  storageInfo(): Promise<StorageInfo>
  onStorageChanged(cb: () => void): Unsubscribe
  clearSpeechCache(): Promise<void>
  backupDb(): Promise<string>
  speechVoices(): Promise<string[]>
  previewSpeech(draft: SpeechDraft): Promise<SpeechPreview>
  synthesize(text: string, localOnly?: boolean): Promise<SpeechResult>
  updateStatus(): Promise<UpdateStatus>
  updateAction(action: 'check' | 'download' | 'install'): Promise<void>
  onUpdateStatus(cb: (status: UpdateStatus) => void): Unsubscribe

  // ---- 截图 ----
  screenshotConfirm(rect: SelectionRect): Promise<void>
  screenshotCancel(): Promise<void>

  // ---- 当前窗口内的对话框 ----
  onDialog(handler: DialogHandler): Unsubscribe
  confirm(opts: DialogOptions): Promise<boolean>
  alert(message: string, detail?: string): Promise<void>

  // ---- 窗口 ----
  openMain(tab?: string): Promise<void>
  hidePopup(): Promise<void>
  lookupText(text: string): Promise<void>
  openDataDir(): Promise<void>
  /** 用系统浏览器打开外部链接（主进程只放行 GitHub） */
  openExternal(url: string): Promise<void>
}
