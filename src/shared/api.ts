// preload 暴露给渲染进程的 window.api 类型定义
import type {
  AiDonePayload,
  AppSettings,
  EntriesFilter,
  Entry,
  EntryChat,
  LookupStartPayload,
  ProviderConfig,
  ProviderTestResult,
  Rating,
  StorageInfo,
  ReviewCard,
  ReviewMode,
  ReviewQueue,
  ReviewState,
  ReviewStats
} from './types'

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
  onEntriesChanged(cb: () => void): Unsubscribe

  // ---- AI 查询 ----
  aiStart(lookupId: string, force?: boolean): Promise<void>
  nestedLookup(text: string, context?: string): Promise<NestedLookupResult>
  /** 弹窗标题修正查询文本。duplicate=true 表示存在同文本词条且未保存（重试时传 force） */
  updateLookupText(
    lookupId: string,
    text: string,
    force?: boolean
  ): Promise<{ ok: boolean; duplicate?: boolean; entryId: number | null; message?: string }>
  aiFollowup(lookupId: string, question: string): Promise<void>
  aiAbort(lookupId: string): Promise<void>
  starCurrent(lookupId: string): Promise<{ starred: boolean; entryId: number | null }>

  // ---- 生词本 ----
  entriesList(filter?: EntriesFilter): Promise<Entry[]>
  entryGet(id: number): Promise<Entry | null>
  entryToggleStar(id: number): Promise<Entry | null>
  entryToggleSuspend(id: number): Promise<Entry | null>
  /** 标记/取消熟记：熟记的词条退出所有复习队列 */
  entrySetMastered(id: number, mastered: boolean): Promise<Entry | null>
  entryDelete(id: number): Promise<void>
  /** 修正词条文本。duplicate=true 表示存在同文本的其他词条且未保存（重试时传 force） */
  entryUpdateText(
    id: number,
    text: string,
    force?: boolean
  ): Promise<{ ok: boolean; duplicate?: boolean; message?: string }>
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
  practiceQueue(): Promise<ReviewCard[]>
  reviewAnswer(entryId: number, rating: Rating, mode: ReviewMode): Promise<ReviewState | null>
  /** 撤销该词条最近一次复习作答（复习会话回到上一张重评），无可撤销记录时返回 false */
  reviewUndo(entryId: number): Promise<boolean>
  reviewIntroduced(entryId: number): Promise<void>
  reviewStats(): Promise<ReviewStats>

  // ---- 设置 ----
  settingsGet(): Promise<AppSettings>
  settingsSet(patch: Partial<AppSettings>): Promise<AppSettings>
  providerTest(p: ProviderConfig, useVision?: boolean): Promise<ProviderTestResult>
  storageInfo(): Promise<StorageInfo>
  backupDb(): Promise<string>

  // ---- 截图 ----
  screenshotConfirm(rect: SelectionRect): Promise<void>
  screenshotCancel(): Promise<void>

  // ---- 系统对话框 ----
  /** 二次确认（替代 window.confirm：渲染层原生模态会让输入框失去聚焦） */
  confirm(opts: {
    message: string
    detail?: string
    okLabel?: string
    cancelLabel?: string
  }): Promise<boolean>
  /** 提示框（替代 window.alert） */
  alert(message: string, detail?: string): Promise<void>

  // ---- 窗口 ----
  openMain(tab?: string): Promise<void>
  hidePopup(): Promise<void>
  lookupText(text: string): Promise<void>
  openDataDir(): Promise<void>
  /** 用系统浏览器打开外部链接（主进程只放行 GitHub） */
  openExternal(url: string): Promise<void>
}
