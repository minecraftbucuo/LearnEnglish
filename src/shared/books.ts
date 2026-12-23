import type { AppSettings } from './types'

export interface BookWord {
  word: string
  meaning: string
  phonetic?: string
  credited?: boolean
  article?: boolean
  forms?: string[]
  example?: { en: string; zh: string }
}

export interface WordBook {
  id: string
  title: string
  words: BookWord[]
}

export interface LocalMatch extends BookWord {
  source: string
}

export interface BookArticle { word: string; content: string }

export interface BookInfo {
  id: string
  title: string
  kind: 'legacy' | 'download' | 'personal'
  compact?: boolean
  count: number
  installed: boolean
  damaged?: boolean
  bytes: number
  download: number
  version: string
  source: string
  url?: string
  samples: string[]
  progress?: { learned: number; mastered: number; overlap: number; paused: number }
}

export interface ImportPreview {
  words: BookWord[]
  duplicates: number
  filled: number
  invalid: number
  missing: string[]
}

export interface BookTransfer { id: string; percent: number }
export type Collection = 'starred' | 'unstarred'
export interface CollectionCounts { starred: number; unstarred: number; fresh: number; due: number }
export const LOOKUP_MODES = ['online', 'fallback', 'local', 'offline'] as const
export type LookupMode = typeof LOOKUP_MODES[number]

export interface LookupContent {
  lookupMode: LookupMode
  noProvider: boolean
  matches: LocalMatch[]
  cachedMarkdown: string | null
}

export function lookupOptions({ lookupMode, providers, activeProviderId }: Pick<AppSettings, 'lookupMode' | 'providers' | 'activeProviderId'>) {
  const noProvider = lookupMode === 'offline' || !activeProviderId || !providers.some((p) => p.id === activeProviderId)
  return { lookupMode, noProvider }
}

export function shouldAutoExplain({ lookupMode, noProvider, matches, cachedMarkdown }: LookupContent): boolean {
  if (noProvider || cachedMarkdown) return false
  return lookupMode === 'online' || (lookupMode === 'fallback' && matches.length === 0)
}
