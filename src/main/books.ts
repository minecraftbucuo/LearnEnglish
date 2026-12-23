import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BookArticle, BookInfo, BookTransfer, BookWord, LocalMatch, WordBook } from '@shared/books'
import { articleCard, credit, indexArticles, origin, readArticles, type ArticleIndex } from './book-data'

const starterHash = 'e1dc9e14597ffaf8a2911b68806079788fbd61ec66d5a2042eca90cdc511e807'
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const commit = '8c9b050b653108145a94a559c816e0e499ef1627'
const downloadUrl = `https://raw.githubusercontent.com/Ceelog/DictionaryByGPT4/${commit}/gptwords.json`
const downloadHash = '51bc73affec742690d9683f282f8944e7a191e94592ca9c7c2a317e5f92fb5d0'
const compactHash = 'cbfb2174be022c1938e4c0a55e4f387a7d11056fed78b7b575ec593311ca4dfc'
const remote: BookInfo = {
  id: 'ceelog', title: '英语常用词详解', kind: 'download', source: credit, url: origin + '/tree/' + commit,
  count: 7954, download: 17077970, bytes: 17077970, version: '2026-02-27', installed: false,
  samples: ['abandon', 'apple', 'account', 'study']
}
const legacy: BookInfo = {
  id: 'starter', title: '旧版练习样本', kind: 'legacy', source: '已下架',
  count: 50, download: 0, bytes: 10460, version: '1', installed: false, samples: []
}
const validFile = /^(starter|ceelog|personal-[a-f0-9-]{36})\.json(\.tmp)?$/

export async function downloadWords(fetcher: typeof fetch, signal: AbortSignal, update: (n: number) => void): Promise<Buffer> {
  const response = await fetcher(downloadUrl, { signal, redirect: 'error', credentials: 'omit', cache: 'no-store' })
  if (!response.ok || !response.body) throw new Error('无法下载词书：' + response.status)
  const data = Buffer.alloc(remote.download)
  let total = 0
  let percent = 0
  for await (const chunk of response.body) {
    signal.throwIfAborted()
    if (total + chunk.length > data.length) throw new Error('下载大小超出预期')
    data.set(chunk, total)
    total += chunk.length
    const next = Math.floor(total * 99 / data.length)
    if (next !== percent) update(percent = next)
  }
  if (total !== data.length) throw new Error('词书校验失败，请重新下载')
  return data
}

function decode(id: string, data: Buffer): { info: BookInfo; words: BookWord[]; articles?: ArticleIndex } {
  if (id === legacy.id || id === remote.id) {
    const digest = sha(data)
    if (id === remote.id && digest === downloadHash) {
      const { words, articles } = indexArticles(data)
      if (words.length !== remote.count) throw new Error('词书索引不完整')
      return { info: { ...remote, installed: true }, words, articles }
    }
    // 兼容旧的精简文件和体验包，未确认下载前继续沿用原文件。
    if (digest !== (id === legacy.id ? starterHash : compactHash)) throw new Error('词书内容校验失败')
    const words: BookWord[] = JSON.parse(data.toString())
    if (id === remote.id) for (const word of words) word.credited = true
    const info = id === legacy.id ? legacy : { ...remote, compact: true, count: words.length, bytes: data.length }
    return { info: { ...info, installed: true }, words }
  }
  const { title, words, version } = JSON.parse(data.toString())
  if (typeof title !== 'string' || !title || title.length > 40 || typeof version !== 'string' ||
      !Array.isArray(words) || !words.length || words.length > 10000 || words.some((w) =>
        typeof w.word !== 'string' || !w.word || typeof w.meaning !== 'string' || !w.meaning ||
        (w.phonetic !== undefined && typeof w.phonetic !== 'string'))) throw new Error('个人词表格式异常')
  const clean: BookWord[] = words.map(({ word, meaning, phonetic, credited }) => ({ word, meaning, phonetic, credited: !!credited }))
  const attributed = clean.some((w) => w.credited)
  return { words: clean, info: {
    id, title, kind: 'personal', count: clean.length, installed: true, download: 0, bytes: data.length, version,
    source: attributed ? '个人词表 · 部分来自 ' + credit : '个人词表', url: attributed ? origin : undefined,
    samples: clean.slice(0, 4).map((w) => w.word)
  } }
}

interface Indexed extends WordBook {
  articles?: ArticleIndex
  index: Map<string, BookWord>
  forms: Map<string, BookWord[]>
}

export class Books {
  private dir: string
  private catalog = new Map<string, BookInfo>([[remote.id, remote]])
  private installed = new Map<string, Indexed>()
  private controller?: AbortController
  transfer: BookTransfer | null = null

  constructor(dataDir: string, private notify: (status: BookTransfer | null) => void = () => {},
    private diskSpace: (dir: string) => { bavail: number; bsize: number } = statfsSync) {
    this.dir = join(dataDir, 'packs')
    if (!existsSync(this.dir)) return
    let files
    try {
      this.checkDir()
      files = readdirSync(this.dir, { withFileTypes: true })
    } catch {
      // 可选资源不可用时仍需正常打开个人词库。
      return
    }
    for (const file of files) {
      const match = validFile.exec(file.name)
      if (!file.isFile() || !match) continue
      const path = join(this.dir, file.name)
      if (match[2]) {
        try { unlinkSync(path) } catch { /* 无法清理的临时文件仍计入存储 */ }
        continue
      }
      const id = match[1]
      let bytes = 0
      try {
        bytes = lstatSync(path).size
        if (bytes > 20 * 1024 * 1024) throw new Error('文件过大')
        this.index(decode(id, readFileSync(path)))
      } catch {
        const base: BookInfo = this.catalog.get(id) ?? (id === legacy.id ? legacy : {
          ...legacy, id, kind: 'personal', title: '个人词表', count: 0, source: file.name
        })
        this.catalog.set(id, { ...base, damaged: true, bytes })
      }
    }
  }

  private checkDir(): void {
    if (!lstatSync(this.dir).isDirectory()) throw new Error('词书目录异常，请检查 packs')
  }

  private index({ info, words, articles }: ReturnType<typeof decode>): void {
    const index = new Map<string, BookWord>()
    const forms = new Map<string, BookWord[]>()
    for (const word of words) {
      index.set(word.word.toLowerCase(), word)
      for (const form of word.forms ?? []) forms.set(form, [...(forms.get(form) ?? []), word])
    }
    this.installed.set(info.id, { id: info.id, title: info.title, words, articles, index, forms })
    this.catalog.set(info.id, info)
  }

  list(): BookInfo[] { return [...this.catalog.values()] }
  get(id: string): Indexed | undefined { return this.installed.get(id) }

  article(word: string): BookArticle[] {
    const book = this.installed.get(remote.id)
    if (!book?.articles) return []
    const key = word.toLowerCase()
    // 旧收藏没有词头字段。原拼写优先，只有原形唯一时才回退。
    if (!book.articles.has(key)) {
      const hits = book.forms.get(key)
      if (hits?.length !== 1) return []
      word = hits[0].word
    }
    this.checkDir()
    const path = join(this.dir, remote.id + '.json')
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.size !== remote.bytes) throw new Error('词书已变化，请重新安装')
    return readArticles(path, book.articles, word)
  }

  lookup(text: string, active: string): LocalMatch[] {
    const key = text.trim().toLowerCase()
    const books = [...this.installed.values()].sort((a, b) => Number(b.id === active) - Number(a.id === active))
    const matches: LocalMatch[] = []
    for (const book of books) {
      let exact = book.index.get(key)
      if (exact && exact.word !== text && book.articles?.get(key)?.some((ref) => ref.word === text)) {
        try { exact = articleCard(this.article(text)[0]) } catch { /* 文件在外部变动时仍可使用简释 */ }
      }
      const hits = book.forms.get(key) ?? []
      for (const w of exact ? [exact, ...hits] : hits) {
        const duplicate = matches.find((m) => m.word === w.word && m.meaning === w.meaning)
        if (!duplicate) matches.push({ ...w, source: book.title })
        else if (w.article) Object.assign(duplicate, w)
      }
    }
    const rank = (w: BookWord) => w.word === text ? 0 : w.word.toLowerCase() === key ? 1 : 2
    return matches.sort((a, b) => rank(a) - rank(b))
  }

  private reserve(bytes: number): void {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true })
    this.checkDir()
    const { bavail, bsize } = this.diskSpace(this.dir)
    if (bavail * bsize < bytes) throw new Error('磁盘空间不足')
  }

  private store(id: string, data: Buffer): void {
    const book = decode(id, data)
    this.reserve(data.length)
    const path = join(this.dir, id + '.json')
    const tmp = path + '.tmp'
    try {
      writeFileSync(tmp, data, { flag: 'wx', flush: true })
      renameSync(tmp, path)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' && existsSync(tmp)) unlinkSync(tmp)
      throw err
    }
    this.index(book)
  }

  create(title: string, words: BookWord[]): string {
    title = title.trim()
    if (!title || title.length > 40 || !words.length) throw new Error('请填写词书名称和有效词条')
    if (words.some((w) => w.meaning.length > 500 || (w.phonetic?.length ?? 0) > 100)) throw new Error('词表中的释义或音标过长')
    if (this.list().some((b) => b.title === title)) throw new Error('已有同名词书')
    const id = 'personal-' + randomUUID()
    this.store(id, Buffer.from(JSON.stringify({ title, words, version: new Date().toISOString().slice(0, 10) })))
    return id
  }

  async install(id: string, fetcher: typeof fetch = fetch): Promise<boolean> {
    if (id !== remote.id || this.controller) throw new Error('无效或重复的下载任务')
    this.reserve(remote.bytes)
    const controller = this.controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)])
    const update = (percent: number) => this.notify(this.transfer = { id, percent })
    try {
      update(0)
      const data = await downloadWords(fetcher, signal, update)
      signal.throwIfAborted()
      this.store(id, data)
      return true
    } catch (err) {
      if (controller.signal.aborted) return false
      throw err
    } finally {
      this.controller = undefined
      this.notify(this.transfer = null)
    }
  }

  cancel(): void { this.controller?.abort() }

  remove(id: string): void {
    const info = this.catalog.get(id)
    if (!info || (!info.installed && !info.damaged) || this.transfer?.id === id) throw new Error('无法删除该词书')
    this.checkDir()
    unlinkSync(join(this.dir, id + '.json'))
    this.installed.delete(id)
    if (info.kind === 'download') this.catalog.set(id, remote)
    else this.catalog.delete(id)
  }
}
