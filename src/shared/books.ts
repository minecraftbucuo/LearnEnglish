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
export type LookupMode = 'online' | 'local' | 'offline'
