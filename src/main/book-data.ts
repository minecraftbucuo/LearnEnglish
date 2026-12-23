import { parse } from 'csv-parse/sync'
import { stringify } from 'csv-stringify/sync'
import type { BookWord, ImportPreview } from '@shared/books'

const validWord = /^[a-zA-Z]+(?:[ '-][a-zA-Z]+)*$/
export const IMPORT_LIMIT = 1024 * 1024
export const credit = 'Ceelog / DictionaryByGPT4 · CC BY-SA 4.0 · AI 生成，节选'
export const origin = 'https://github.com/Ceelog/DictionaryByGPT4'

// 上游是逐行 JSON，释义段以外的故事、词源等不进入卡片，也不执行原文 Markdown。
export function extractWords(data: Buffer): BookWord[] {
  const words = new Map<string, BookWord>()
  for (const line of data.toString().trim().split(/\r?\n/)) {
    const { word, content } = JSON.parse(line)
    if (!/^[a-z]{2,32}$/.test(word) || words.has(word)) continue
    const text = content.replace(/[\\*#_`]/g, '')
    const start = text.match(/(?:分析词义|词义分析|单词释义|词义解释|单词含义|单词意思|词义解析)[:：\s]*/)
    if (!start) continue
    const part = text.slice(start.index! + start[0].length).split(/(?:列举|提供|使用|英文|双语)?例句|举例|词根|词缀|单词变形|造句/)[0]
    const meaning = part.replace(/\s+/g, ' ').replace(/(?:\d+[.、]|[-:：])+\s*$/, '').trim()
    if (!/[一-龥]{2}/.test(meaning) || meaning.length < 6 || meaning.length > 260) continue
    words.set(word, { word, meaning })
  }
  return [...words.values()]
}

export function previewImport(text: string, find: (key: string) => BookWord | undefined): ImportPreview {
  if (typeof text !== 'string' || Buffer.byteLength(text) > IMPORT_LIMIT) throw new Error('词表不能超过 1 MB')
  const result: ImportPreview = { words: [], missing: [], duplicates: 0, invalid: 0, filled: 0 }
  const items = new Map<string, BookWord>()
  const delimiter = text.includes('\t') ? '\t' : ','
  let lines: string[][]
  try {
    lines = parse(text, { delimiter, bom: true, trim: true, skip_empty_lines: true,
      relax_column_count: true, max_record_size: 4096, to: 10002 })
  } catch {
    throw new Error('词表格式有误，请检查引号和过长的行')
  }
  if (/^(word|单词|英文)$/i.test(lines[0]?.[0] ?? '') && /^(meaning|definition|中文|释义|中文释义)$/i.test(lines[0][1])) lines.shift()
  if (lines.length > 10000) throw new Error('每本最多 10,000 行')
  for (const fields of lines) {
    const pair = fields.length === 1 && fields[0].trim().match(/^(.+?)\s+((?:[^a-zA-Z]|[a-z]+\.).*)$/i)
    const [word, meaning = '', phonetic = '', attribution = ''] = pair ? pair.slice(1) : fields.map((s) => s.trim())
    if (!validWord.test(word) || word.length > 64 || meaning.length > 500 || phonetic.length > 100 ||
        fields.length > 4 || /[\u0000-\u001f\ufffd]/.test(meaning + phonetic)) {
      result.invalid++
      continue
    }
    const key = word.toLowerCase()
    const prev = items.get(key)
    if (prev) {
      result.duplicates++
      if (prev.meaning || !meaning) continue
    }
    items.set(key, { word, meaning, phonetic: phonetic || undefined, credited: attribution.includes(origin) || undefined })
  }
  for (const item of items.values()) {
    if (item.meaning) result.words.push(item)
    else {
      const local = find(item.word)
      if (!local?.meaning || local.meaning.length > 500 || (local.phonetic?.length ?? 0) > 100) result.missing.push(item.word)
      else {
        result.filled++
        result.words.push({ word: item.word, meaning: local.meaning, phonetic: local.phonetic, credited: local.credited })
      }
    }
  }
  return result
}

export function exportCsv(words: BookWord[]): string {
  return stringify([['word', 'meaning', 'phonetic', 'source'], ...words.map((w) => [
    w.word, w.meaning, w.phonetic || '', w.credited ? credit + ' ' + origin : ''
  ])], { bom: true, escape_formulas: true })
}
