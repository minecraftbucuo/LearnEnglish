import { parse } from 'csv-parse/sync'
import { stringify } from 'csv-stringify/sync'
import { closeSync, openSync, readSync } from 'node:fs'
import type { BookArticle, BookWord, ImportPreview } from '@shared/books'

const validWord = /^[a-zA-Z]+(?:[ '-][a-zA-Z]+)*$/
export const IMPORT_LIMIT = 1024 * 1024
export const credit = 'Ceelog / DictionaryByGPT4 · CC BY-SA 4.0 · AI 生成'
export const origin = 'https://github.com/Ceelog/DictionaryByGPT4'

interface ArticleRef { word: string; offset: number; length: number }
export type ArticleIndex = Map<string, ArticleRef[]>

// V8 的子串可能持有整段原文；只让短释义和例句进入常驻索引。
const detached = (text: string) => Buffer.from(text).toString()

function firstExample(text: string): BookWord['example'] {
  const examples = text.split(/例句|举例|造句/)[1]
  if (!examples) return
  for (const line of examples.split('\n').slice(0, 16)) {
    const pair = line.trim().match(/^(?:\d+[.、)]\s*)?["“]?([A-Za-z][^一-龥]{4,200}?[.?!])["”]?\s*[-—:(（]*\s*([一-龥].{1,150}?)[)）]?$/)
    if (pair) return { en: detached(pair[1]), zh: detached(pair[2]) }
  }
}

// 上游变形段常混入派生词和短语。不规则变化仅在明确核对词对且原文出现时采用。
const irregular = new Map([
  ['see', ['saw', 'seen']], ['rise', ['rose', 'risen']], ['take', ['took', 'taken']],
  ['go', ['went', 'gone']], ['run', ['ran']], ['learn', ['learnt']], ['write', ['wrote', 'written']],
  ['do', ['did', 'done']], ['make', ['made']], ['give', ['gave', 'given']], ['have', ['had', 'has']],
  ['come', ['came']], ['get', ['got', 'gotten']], ['be', ['was', 'were', 'been', 'am', 'is', 'are']]
])

function listedForms(word: string, text: string): string[] | undefined {
  if (!/^[a-z]{2,}$/.test(word)) return
  const section = text.split(/单词变形|词形变化/)[1]?.split(/固定搭配|例句|记忆|小故事/)[0]
  if (!section) return
  const base = word.toLowerCase()
  const stem = base.replace(/([^aeiou])y$/, '$1i')
  const allowed = new Set([base + 's', base + 'es', stem + 'es', stem + 'ed', base + 'd',
    base.replace(/e$/, '') + 'ing', base + 'ing', base + base.at(-1) + 'ing', base + base.at(-1) + 'ed',
    ...(irregular.get(base) ?? [])])
  const tokens = section.toLowerCase().match(/[a-z]+/g) ?? []
  const forms = [...new Set(tokens.filter((t) => allowed.has(t)))]
  return forms.length ? forms : undefined
}

export function articleCard({ word, content }: BookArticle): BookWord {
  const text = content.replace(/[\\*#_`]/g, '')
  const start = text.match(/(?:分析词义|词义分析|单词释义|词义解释|单词含义|单词意思|词义解析)[:：\s]*/)
  const body = start ? text.slice(start.index! + start[0].length) : text
  const part = body.split(/(?:列举|提供|使用|英文|双语)?例句|举例|词根|词缀|单词变形|造句/)[0]
  const summary = part.replace(/\s+/g, ' ').replace(/(?:\d+[.、]|[-:：])+\s*$/, '').trim()
  const clean = summary.length >= 6 && /[一-龥]/.test(summary) ? summary : body.replace(/\s+/g, ' ').trim() || text.trim()
  const meaning = clean.length > 300 ? clean.slice(0, 299) + '…' : clean
  return { word, meaning: detached(meaning), credited: true, article: true, example: firstExample(text), forms: listedForms(word, text) }
}

// 按字节定位 JSON 行，内存只保留卡片和位置；大小写异义共用排期但可分别阅读。
export function indexArticles(data: Buffer): { words: BookWord[]; articles: ArticleIndex } {
  const words = new Map<string, BookWord>()
  const articles: ArticleIndex = new Map()
  for (let offset = 0; offset < data.length;) {
    const nl = data.indexOf(10, offset)
    const end = nl < 0 ? data.length : nl
    const from = offset
    offset = end + 1
    if (end === from) continue
    const line = data.subarray(from, end)
    const { word, content } = JSON.parse(line.toString())
    if (!word.trim() || !content.trim()) continue
    const key = word.toLowerCase()
    const refs = articles.get(key) ?? []
    if (refs.some((r) => r.word === word && data.subarray(r.offset, r.offset + r.length).equals(line))) continue
    refs.push({ word, offset: from, length: line.length })
    articles.set(key, refs)
    if (!words.has(key) || (word === key && words.get(key)?.word !== key)) {
      words.set(key, articleCard({ word, content }))
    }
  }
  // 原文前几百条多为专名和缩写，优先学习普通小写词。
  const rank = (w: BookWord) => /^[a-z]{2,32}$/.test(w.word) ? 0 : 1
  return { words: [...words.values()].sort((a, b) => rank(a) - rank(b)), articles }
}

export function readArticles(path: string, index: ArticleIndex, word: string): BookArticle[] {
  const refs = index.get(word.toLowerCase())
  if (!refs) return []
  const fd = openSync(path, 'r')
  try {
    return refs.map(({ word: spelling, offset, length }) => {
      const line = Buffer.alloc(length)
      if (readSync(fd, line, 0, length, offset) !== length) throw new Error('词书读取不完整')
      const article = JSON.parse(line.toString())
      if (article.word !== spelling || typeof article.content !== 'string') throw new Error('词书内容已变化')
      return { word: spelling, content: article.content }
    }).sort((a, b) => Number(b.word === word) - Number(a.word === word))
  } finally { closeSync(fd) }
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
    const pair = fields.length === 1 && fields[0].trim().match(/^(.+?)\s+((?:[^a-zA-Z\s]|[a-z]+\.).*)$/i)
    const [raw, meaning = '', phonetic = '', attribution = ''] = pair ? pair.slice(1) : fields.map((s) => s.trim())
    const word = raw.replace(/ +/g, ' ')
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
        result.words.push({ word: item.word, meaning: local.meaning, phonetic: item.phonetic || local.phonetic, credited: local.credited })
      }
    }
  }
  return result
}

export function exportCsv(words: BookWord[]): string {
  return stringify([['word', 'meaning', 'phonetic', 'source'], ...words.map((w) => [
    w.word, w.meaning, w.phonetic || '', w.credited ? credit + '，节选 ' + origin : ''
  ])], { bom: true, escape_formulas: true })
}
