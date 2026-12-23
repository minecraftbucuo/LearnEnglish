import path from 'node:path'
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync } from 'node:fs'
import Database from 'better-sqlite3'
import type {
  EntriesFilter,
  Entry,
  EntryChat,
  EntrySource,
  EntryType,
  Rating,
  ReviewCard,
  ReviewMode,
  ReviewQueue,
  ReviewState,
  ReviewStats,
  StructuredData
} from '@shared/types'
import { preview, schedule } from '@shared/srs'
import { isZhContent } from '@shared/text'
import { isSingleWord, isZhShort } from './prompts'
import type { BookInfo, BookWord, CollectionCounts, WordBook } from '@shared/books'

let db: Database.Database

interface EntryRow {
  id: number
  type: EntryType
  text: string
  context: string | null
  source: EntrySource | 'image'
  structured: string | null
  markdown: string | null
  note: string
  is_starred: number
  book_learner: number
  suspended: number
  mastered: number
  lookup_count: number
  created_at: string
  updated_at: string
}

interface ReviewRow {
  entry_id: number
  ease: number
  interval_days: number
  due_at: string
  reps: number
  lapses: number
  introduced_at: string | null
  last_reviewed_at: string | null
  fsrs_json: string | null
}

const nowIso = (): string => new Date().toISOString()

const REVIEW_STATE_SQL = `
    CREATE TABLE IF NOT EXISTS review_state (
      entry_id INTEGER PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
      ease REAL NOT NULL DEFAULT 2.5,
      interval_days REAL NOT NULL DEFAULT 0,
      due_at TEXT NOT NULL,
      reps INTEGER NOT NULL DEFAULT 0,
      lapses INTEGER NOT NULL DEFAULT 0,
      introduced_at TEXT,
      last_reviewed_at TEXT
    );
  `

export async function backupDb(automatic = false): Promise<string> {
  if (db.memory) throw new Error('无法备份内存数据库')
  const dir = path.join(path.dirname(db.name), 'backups')
  mkdirSync(dir, { recursive: true })
  const stamp = nowIso().replace(/:/g, '-')
  const filename = automatic ? 'daily-' + localDateStr(new Date()) + '.db' : 'manual-' + stamp + '.db'
  const dest = path.join(dir, filename)
  if (automatic && existsSync(dest)) return dest
  const temp = dest + '.tmp'
  try {
    await db.backup(temp)
    renameSync(temp, dest)
  } catch (err) {
    rmSync(temp, { force: true })
    throw err
  }
  if (automatic) {
    const daily = readdirSync(dir).filter((f) => /^daily-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort()
    for (const name of daily.slice(0, -7)) unlinkSync(path.join(dir, name))
  }
  return dest
}

export async function initDb(filename: string): Promise<Database.Database> {
  db = new Database(filename)
  answerUndoStack.length = 0
  db.pragma('journal_mode = WAL')
  if (!db.memory && db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'entries'").get()) {
    await backupDb(true)
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK(type IN ('word','sentence')),
      text TEXT NOT NULL,
      context TEXT,
      source TEXT NOT NULL DEFAULT 'selection',
      image_path TEXT,
      structured TEXT,
      markdown TEXT,
      note TEXT NOT NULL DEFAULT '',
      is_starred INTEGER NOT NULL DEFAULT 0,
      suspended INTEGER NOT NULL DEFAULT 0,
      mastered INTEGER NOT NULL DEFAULT 0,
      lookup_count INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_entries_text ON entries(text) WHERE source != 'image';
    CREATE INDEX IF NOT EXISTS idx_entries_created ON entries(created_at DESC);
    ${REVIEW_STATE_SQL}
    CREATE TABLE IF NOT EXISTS review_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      rating INTEGER NOT NULL,
      mode TEXT NOT NULL DEFAULT 'recall',
      interval_before REAL,
      interval_after REAL,
      ease_after REAL,
      reviewed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_logs_reviewed ON review_logs(reviewed_at);
    CREATE TABLE IF NOT EXISTS entry_chats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chats_entry ON entry_chats(entry_id, created_at);
  `)
  // 老库迁移：撤销双轨表，回到单轨（拼写只是复习的一种出题形式，不再单独记账）
  const rCols = (
    db.prepare('PRAGMA table_info(review_state)').all() as { name: string }[]
  ).map((c) => c.name)
  if (rCols.includes('track')) {
    db.exec(`
      ALTER TABLE review_state RENAME TO review_state_old;
      ${REVIEW_STATE_SQL.replace('IF NOT EXISTS ', '')}
      INSERT INTO review_state (entry_id, ease, interval_days, due_at, reps, lapses, introduced_at, last_reviewed_at)
        SELECT entry_id, ease, interval_days, due_at, reps, lapses, introduced_at, last_reviewed_at
        FROM review_state_old WHERE track = 'recall';
      DROP TABLE review_state_old;
    `)
    console.log('[db] review_state 已迁移回单轨表（拼写轨数据弃用）')
  }
  // 保留老库的到期日和日志；只在下一次正式作答时建立 FSRS 记忆状态。
  db.transaction(() => {
    if (!rCols.includes('fsrs_json')) db.exec('ALTER TABLE review_state ADD COLUMN fsrs_json TEXT')
    const logCols = db.prepare('PRAGMA table_info(review_logs)').all() as { name: string }[]
    if (!logCols.some((c) => c.name === 'practice')) {
      db.exec('ALTER TABLE review_logs ADD COLUMN practice INTEGER NOT NULL DEFAULT 0')
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_review_due ON review_state(due_at)')
  })()
  // 老库迁移：补 markdown 缓存列
  const cols = (db.prepare('PRAGMA table_info(entries)').all() as { name: string }[]).map(
    (c) => c.name
  )
  if (!cols.includes('markdown')) {
    db.exec('ALTER TABLE entries ADD COLUMN markdown TEXT')
  }
  // 老库迁移：补熟记标记列
  if (!cols.includes('mastered')) {
    db.exec('ALTER TABLE entries ADD COLUMN mastered INTEGER NOT NULL DEFAULT 0')
  }
  if (!cols.includes('book_learner')) {
    db.exec('ALTER TABLE entries ADD COLUMN book_learner INTEGER NOT NULL DEFAULT 0')
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_entries_word ON entries(text COLLATE NOCASE)')
  // 老截图允许重名。冲突行留在唯一索引之外，保留原文、id 及各自的学习记录。
  const files = db.prepare("SELECT image_path FROM entries WHERE source = 'image' AND image_path IS NOT NULL")
    .pluck().all() as string[]
  db.transaction(() => {
    if (files.length) db.exec("UPDATE entries SET image_path = NULL WHERE source = 'image' AND image_path IS NOT NULL")
    db.exec("UPDATE OR IGNORE entries SET source = 'selection' WHERE source = 'image'")
  })()
  if (!db.memory && files.length) {
    const dir = path.resolve(path.dirname(filename), 'images')
    for (const file of files) {
      // 仅清理当前词库对应的旧版时间戳截图，恢复其他机器的备份时不能按旧路径删除。
      try {
        if (path.dirname(file) === dir && /^\d+\.png$/.test(path.basename(file)) &&
            lstatSync(dir).isDirectory() && lstatSync(file).isFile()) unlinkSync(file)
      } catch { /* 旧文件不可用不影响迁移 */ }
    }
  }
  const shotRows = db
    .prepare("SELECT COUNT(*) c FROM entries WHERE source = 'screenshot'")
    .get() as { c: number }
  if (shotRows.c > 0) {
    db.prepare("UPDATE entries SET source = 'selection' WHERE source = 'screenshot'").run()
    console.log(`[db] 已把 ${shotRows.c} 条 screenshot 来源词条并入 selection`)
  }
  return db
}

// ---------- 行映射 ----------

function rowToReview(r: ReviewRow | undefined): ReviewState | null {
  if (!r) return null
  return {
    entryId: r.entry_id,
    ease: r.ease,
    intervalDays: r.interval_days,
    dueAt: r.due_at,
    reps: r.reps,
    lapses: r.lapses,
    introducedAt: r.introduced_at,
    lastReviewedAt: r.last_reviewed_at
  }
}

function rowToEntry(r: EntryRow, joinedReview?: ReviewState | null): Entry {
  let structured: StructuredData | null = null
  if (r.structured) {
    try {
      structured = JSON.parse(r.structured) as StructuredData
    } catch {
      structured = null
    }
  }
  const review = joinedReview !== undefined ? joinedReview : rowToReview(
    db.prepare('SELECT * FROM review_state WHERE entry_id = ?').get(r.id) as ReviewRow | undefined
  )
  return {
    id: r.id,
    type: r.type,
    text: r.text,
    context: r.context,
    source: r.source === 'image' ? 'selection' : r.source,
    structured,
    markdown: r.markdown ?? null,
    note: r.note,
    isStarred: !!r.is_starred,
    bookLearner: !!r.book_learner,
    suspended: !!r.suspended,
    mastered: !!r.mastered,
    lookupCount: r.lookup_count,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    review
  }
}

// ---------- 查询历史 / 词条 ----------

/** 记录一次查询：已存在则 lookup_count+1，否则新建。 */
export function upsertLookup(p: {
  text: string
  type: EntryType
  source: EntrySource
  context?: string | null
}): Entry {
  const t = nowIso()
  const existing = findEntryByText(p.text)
  if (existing) {
    db.prepare(
      `UPDATE entries SET lookup_count = lookup_count + 1, context = COALESCE(?, context),
       updated_at = ? WHERE id = ?`
    ).run(p.context ?? null, t, existing.id)
    return getEntryById(existing.id)!
  }
  const info = db
    .prepare(
      `INSERT INTO entries (type, text, context, source, image_path, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?)`
    )
    .run(p.type, p.text, p.context ?? null, p.source, t, t)
  return getEntryById(Number(info.lastInsertRowid))!
}

export function getEntryById(id: number): Entry | null {
  const r = db.prepare('SELECT * FROM entries WHERE id = ?').get(id) as EntryRow | undefined
  return r ? rowToEntry(r) : null
}

/** 异步查询只允许回写原记录。删除后重新添加同名词条，也不是同一条。 */
export function requireCurrentEntry(id: number, text: string): Entry {
  const entry = getEntryById(id)
  if (!entry) throw new Error('词条已被删除，请重新查询。')
  if (entry.text !== text) throw new Error('词条内容已更改，请重新查询。')
  return entry
}

export function findEntryByText(text: string): Entry | null {
  const r = db
    .prepare("SELECT * FROM entries WHERE text = ? ORDER BY source = 'image', id LIMIT 1")
    .get(text) as EntryRow | undefined
  return r ? rowToEntry(r) : null
}

/** 只在补义时复用大小写变体，原来的查词缓存仍按原文匹配。 */
export function personalDefinitions(): (word: string) => BookWord | undefined {
  const query = db.prepare(`SELECT structured FROM entries WHERE text = ? COLLATE NOCASE
    AND structured IS NOT NULL ORDER BY text = ? DESC, updated_at DESC`).pluck()
  return (word) => {
    for (const data of query.iterate(word, word) as Iterable<string>) {
      let saved: StructuredData
      try { saved = JSON.parse(data) } catch { continue }
      const meaning = saved?.definitionZh || saved?.translation
      if (meaning) return { word, meaning, phonetic: saved.phonetic, credited: saved.bookCredit }
    }
    return undefined
  }
}

/** 是否存在与 text 相同文本的其他词条（修正文本前提示用户） */
export function findTextDuplicate(text: string, excludeId: number): Entry | null {
  const t = text.trim()
  if (!t) return null
  const r = db
    .prepare('SELECT * FROM entries WHERE text = ? AND id != ?')
    .get(t, excludeId) as EntryRow | undefined
  return r ? rowToEntry(r) : null
}

/** 修改词条文本（修正抓取缺漏字母等）：按新文本重算词/句类型。
 *  讲解内容不变，保存后可在详情页「重新查询」按正确文本重新生成。 */
export function updateEntryText(id: number, text: string): Entry | null {
  const t = text.trim()
  if (!t) return getEntryById(id)
  const cur = getEntryById(id)
  if (!cur || cur.text === t) return cur
  if (findTextDuplicate(t, id)) return null
  const type: EntryType = isZhContent(t)
    ? isZhShort(t)
      ? 'word'
      : 'sentence'
    : isSingleWord(t)
      ? 'word'
      : 'sentence'
  db.prepare('UPDATE entries SET text = ?, type = ?, source = ? WHERE id = ?').run(t, type, cur.source, id)
  return getEntryById(id)
}

/** 程序化给例句里的目标词加粗（含常见屈折变化；幂等：先剥离旧加粗再统一加）。
 *  模型经常在 markdown 全文里加粗了、在结构化例句里忘了，保存时统一自动补齐。 */
function withTargetsBold(structured: StructuredData, word: string): StructuredData {
  if (!structured.examples?.length || !word || word.length > 40) return structured
  const esc = word.replace(/[.*+?${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`\\b(${esc}(?:s|es|ed|d|ing)?)\\b`, 'gi')
  const next: StructuredData = {
    ...structured,
    examples: structured.examples.map((ex) => ({
      ...ex,
      en: ex.en.replace(/\*\*/g, '').replace(re, '**$1**')
    }))
  }
  return JSON.stringify(next) === JSON.stringify(structured) ? structured : next
}

export function saveStructured(
  id: number,
  structured: StructuredData | null,
  markdown?: string,
  context?: string
): Entry | null {
  if (context) db.prepare('UPDATE entries SET context = ? WHERE id = ?').run(context, id)
  if (structured) {
    const entry = getEntryById(id)
    const saved = entry?.structured
    const bookWord = saved?.bookWord ?? (saved?.bookCredit ? entry?.text : undefined)
    // 更换为 AI 讲解后仍可打开原词书，但不再把 AI 释义标成词书节选。
    if (bookWord && !structured.bookWord) structured = { ...structured, bookWord }
    // 每次保存都自动补粗（本地正则，无 API 开销），保证结构化例句与全文讲解的加粗一致
    const bolded = withTargetsBold(structured, entry?.text.trim() ?? '')
    db.prepare('UPDATE entries SET structured = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(bolded),
      nowIso(),
      id
    )
  }
  if (markdown !== undefined) {
    db.prepare('UPDATE entries SET markdown = ?, updated_at = ? WHERE id = ?').run(
      markdown,
      nowIso(),
      id
    )
  }
  return getEntryById(id)
}

/** 重新查询成功后补计一次查词次数（首次查询已由 upsertLookup 计过） */
export function incrementLookupCount(id: number): Entry | null {
  db.prepare('UPDATE entries SET lookup_count = lookup_count + 1 WHERE id = ?').run(id)
  return getEntryById(id)
}

/** 本地日期(YYYY-MM-DD)当天的起始/结束时刻，转成 UTC ISO 便于和 created_at 直接比较 */
function localDayStartIso(day: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d).toISOString()
}

function localDayEndIso(day: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  dt.setDate(dt.getDate() + 1)
  return dt.toISOString()
}

function todayRange(): [string, string] {
  const day = localDateStr(new Date())
  return [localDayStartIso(day)!, localDayEndIso(day)!]
}

// 下载、初识和仅因词书学习保存的卡不属于个人查询历史。
const UNSTARRED_QUERIES = 'is_starred = 0 AND lookup_count > 0'

export function collectionCounts(): CollectionCounts {
  return db.prepare(`SELECT
    COUNT(*) FILTER (WHERE is_starred = 1) AS starred,
    COUNT(*) FILTER (WHERE ${UNSTARRED_QUERIES}) AS unstarred,
    COUNT(*) FILTER (WHERE is_starred AND NOT suspended AND NOT mastered AND NOT ${SEEN}) AS fresh,
    COUNT(*) FILTER (WHERE is_starred AND NOT suspended AND NOT mastered AND ${SEEN} AND r.due_at <= ?) AS due
    FROM entries LEFT JOIN review_state r ON entries.id = r.entry_id`).get(nowIso()) as CollectionCounts
}

export function listEntries(filter: EntriesFilter = {}): Entry[] {
  const {
    query,
    type,
    starredOnly,
    masteredOnly,
    reviewStatus,
    createdFrom,
    createdTo,
    limit = 200,
    offset = 0
  } = filter
  const conds: string[] = []
  const params: unknown[] = []
  if (query) {
    conds.push('(text LIKE ? OR note LIKE ? OR context LIKE ?)')
    params.push(`%${query}%`, `%${query}%`, `%${query}%`)
  }
  if (type && type !== 'all') {
    conds.push('type = ?')
    params.push(type)
  }
  if (starredOnly || filter.collection === 'starred') conds.push('is_starred = 1')
  if (filter.collection === 'unstarred') conds.push(UNSTARRED_QUERIES)
  if (filter.queriedOnly) conds.push('lookup_count > 0')
  if (masteredOnly) conds.push('mastered = 1')
  const fromIso = createdFrom ? localDayStartIso(createdFrom) : null
  if (fromIso) {
    conds.push('created_at >= ?')
    params.push(fromIso)
  }
  const toIso = createdTo ? localDayEndIso(createdTo) : null
  if (toIso) {
    conds.push('created_at < ?')
    params.push(toIso)
  }
  if (reviewStatus === 'today') {
    // 今日新学是历史事实，取消星标、暂停或标熟记都不退还已用名额。
    conds.push('rs.introduced_at >= ? AND rs.introduced_at < ?')
    params.push(...todayRange())
  } else if (reviewStatus) {
    conds.push('(entries.is_starred = 1 OR entries.book_learner = 1) AND entries.suspended = 0 AND entries.mastered = 0')
    if (reviewStatus === 'new') {
      conds.push('(rs.entry_id IS NULL OR (rs.reps = 0 AND rs.lapses = 0 AND rs.introduced_at IS NULL))')
    } else if (reviewStatus === 'due') {
      conds.push('(rs.reps > 0 OR rs.lapses > 0 OR rs.introduced_at IS NOT NULL) AND rs.due_at <= ?')
      params.push(nowIso())
    } else {
      conds.push('(rs.reps > 0 OR rs.lapses > 0 OR rs.introduced_at IS NOT NULL)')
    }
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const sort = new Map([
    ['count', 'entries.lookup_count DESC'], ['created', 'entries.created_at DESC'],
    ['lapses', 'rs.lapses DESC'], ['due', 'rs.last_reviewed_at IS NULL, rs.due_at ASC']
  ]).get(filter.sort ?? '') ?? 'entries.updated_at DESC'
  const rows = db.prepare(`SELECT entries.*, rs.* FROM entries
    LEFT JOIN review_state rs ON rs.entry_id = entries.id ${where}
    ORDER BY ${sort}, entries.id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as (EntryRow & ReviewRow)[]
  return rows.map((r) => rowToEntry(r, r.entry_id == null ? null : rowToReview(r)))
}

export function setNote(id: number, note: string): boolean {
  if (typeof note !== 'string' || note.length > 5000) return false
  return !!db.prepare('UPDATE entries SET note = ? WHERE id = ?').run(note, id).changes
}

export function setStarred(id: number, starred: boolean): Entry | null {
  db.prepare('UPDATE entries SET is_starred = ? WHERE id = ?').run(starred ? 1 : 0, id)
  if (starred) ensureReviewState(id)
  return getEntryById(id)
}

export function setSuspended(id: number, suspended: boolean): Entry | null {
  db.prepare('UPDATE entries SET suspended = ? WHERE id = ?').run(suspended ? 1 : 0, id)
  return getEntryById(id)
}

/** 标记/取消熟记：熟记的词条退出所有复习队列与统计范围（不改动 updated_at） */
export function setMastered(id: number, mastered: boolean): Entry | null {
  db.prepare('UPDATE entries SET mastered = ? WHERE id = ?').run(mastered ? 1 : 0, id)
  return getEntryById(id)
}

export function deleteEntry(id: number): void {
  db.prepare('DELETE FROM review_logs WHERE entry_id = ?').run(id)
  db.prepare('DELETE FROM review_state WHERE entry_id = ?').run(id)
  db.prepare('DELETE FROM entries WHERE id = ?').run(id)
}

// ---------- 复习 ----------

function ensureReviewState(entryId: number): void {
  db.prepare(
    'INSERT INTO review_state (entry_id, due_at) VALUES (?, ?) ON CONFLICT(entry_id) DO NOTHING'
  ).run(entryId, nowIso())
}

interface AnswerSnapshot {
  before: ReviewRow
  logId: number
  practice: boolean
  firstBook?: boolean
}
const answerUndoStack: AnswerSnapshot[] = []
const ANSWER_UNDO_LIMIT = 200

export function answer(entryId: number, rating: Rating, mode: ReviewMode, practice = false,
  dailyNew = 200, expectedText?: string): ReviewState | null {
  const entry = getEntryById(entryId)
  if (!entry || !(entry.isStarred || entry.bookLearner) || entry.mastered || entry.suspended || !entry.review) return null
  if (expectedText !== undefined && entry.text !== expectedText) return null
  if (![1, 2, 3].includes(rating) || !['recall', 'spelling', 'dictation'].includes(mode)) return null
  const row = db.prepare('SELECT * FROM review_state WHERE entry_id = ?').get(entryId) as ReviewRow
  const now = new Date()
  const iso = now.toISOString()
  // 已打开的会话可能过期：新卡以作答时上限为准，正式复习不能重复提交。
  const seen = row.reps > 0 || row.lapses > 0 || row.introduced_at !== null
  if (!seen && (practice || introducedToday() >= Math.trunc(dailyNew))) return null
  if (seen && !practice && row.due_at > iso) return null
  const next = practice ? null : schedule(entry.review, row.fsrs_json, rating, now)
  const logId = db.transaction(() => {
    if (next) {
      db.prepare(`UPDATE review_state SET interval_days = ?, due_at = ?, reps = ?, lapses = ?,
        last_reviewed_at = ?, introduced_at = COALESCE(introduced_at, ?), fsrs_json = ? WHERE entry_id = ?`)
        .run(next.intervalDays, next.dueAt, next.reps, next.lapses, iso, seen ? null : iso, next.fsrs, entryId)
    }
    return db.prepare(`INSERT INTO review_logs
      (entry_id, rating, mode, interval_before, interval_after, ease_after, reviewed_at, practice)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(entryId, rating, mode, row.interval_days, next?.intervalDays ?? row.interval_days,
        row.ease, iso, Number(practice)).lastInsertRowid
  })()
  answerUndoStack.push({ before: row, logId: Number(logId), practice, firstBook: entry.bookLearner && !seen && !practice })
  if (answerUndoStack.length > ANSWER_UNDO_LIMIT) answerUndoStack.shift()
  return getEntryById(entryId)?.review ?? null
}

export function undoAnswer(entryId: number): boolean {
  const snap = answerUndoStack.at(-1)
  if (!snap || snap.before.entry_id !== entryId) return false
  const ok = db.transaction(() => {
    if (!db.prepare('DELETE FROM review_logs WHERE id = ?').run(snap.logId).changes) return false
    if (!snap.practice) {
      db.prepare(`UPDATE review_state SET interval_days = @interval_days, due_at = @due_at,
        reps = @reps, lapses = @lapses, last_reviewed_at = @last_reviewed_at,
        introduced_at = @introduced_at, fsrs_json = @fsrs_json WHERE entry_id = @entry_id`)
        .run(snap.before)
      if (snap.firstBook) db.prepare('UPDATE entries SET book_learner = 0 WHERE id = ?').run(entryId)
    }
    return true
  })()
  if (ok) answerUndoStack.pop()
  return ok
}

const ACTIVE_CARDS = `FROM review_state r JOIN entries e ON e.id = r.entry_id
  WHERE (e.is_starred = 1 OR e.book_learner = 1) AND e.suspended = 0 AND e.mastered = 0`
const SEEN = '(r.reps > 0 OR r.lapses > 0 OR r.introduced_at IS NOT NULL)'
const BATCH_SIZE = 20

function toCard(row: EntryRow & ReviewRow, isNew: boolean, now?: Date): ReviewCard {
  const state = rowToReview(row)!
  return {
    entry: rowToEntry(row, state), state, isNew,
    intervals: now ? preview(state, row.fsrs_json, now) : undefined
  }
}

function definition(word: BookWord, saved?: StructuredData | null): StructuredData {
  if (saved?.definitionZh || saved?.translation) return saved
  return { type: 'word', ...saved, definitionZh: word.meaning, phonetic: saved?.phonetic || word.phonetic,
    bookWord: word.credited ? word.word : undefined,
    examples: saved?.examples?.length ? saved.examples : word.example ? [word.example] : undefined, bookCredit: word.credited }
}

export function saveBookMeaning(id: number, word: BookWord): void {
  const entry = getEntryById(id)
  if (!entry || entry.structured?.definitionZh || entry.structured?.translation) return
  const saved = definition(word, entry.structured)
  if (entry.text.toLowerCase() !== word.word.toLowerCase()) {
    saved.definitionZh = word.word + ' 的变形 · ' + word.meaning
  }
  db.prepare('UPDATE entries SET structured = ? WHERE id = ?').run(JSON.stringify(saved), id)
}

export function bookHistory() {
  // 只取轻量字段，多个词书共用一次扫描；兼容早期区分大小写的重复条目。
  const rows = db.prepare(`SELECT lower(e.text) AS key, MAX(e.is_starred) AS starred,
    MAX(e.suspended) AS paused, MAX(e.mastered) AS mastered, MAX(COALESCE(${SEEN}, 0)) AS learned
    FROM entries e LEFT JOIN review_state r ON r.entry_id = e.id GROUP BY e.text COLLATE NOCASE`).all() as
    { key: string; starred: number; paused: number; mastered: number; learned: number }[]
  return new Map(rows.map((r) => [r.key, r]))
}

export function bookProgress(book: WordBook, history: ReturnType<typeof bookHistory>): BookInfo['progress'] {
  const result = { learned: 0, mastered: 0, paused: 0, overlap: 0 }
  for (const word of book.words) {
    const row = history.get(word.word.toLowerCase())
    if (!row) continue
    result.overlap++
    if (row.mastered) result.mastered++
    else if (row.paused) result.paused++
    else if (row.learned) result.learned++
  }
  return result
}

function bookCard(book: WordBook, word: BookWord, id: number, now: Date): ReviewCard {
  const iso = now.toISOString()
  const state: ReviewState = { entryId: id, ease: 2.5, intervalDays: 0, dueAt: iso, reps: 0,
    lapses: 0, introducedAt: null, lastReviewedAt: null }
  return { bookId: book.id, isNew: true, state, intervals: preview(state, null, now), entry: {
    id, text: word.word, type: 'word', context: null, source: 'manual', structured: definition(word),
    markdown: null, note: '', isStarred: false, suspended: false, mastered: false,
    lookupCount: 0, createdAt: iso, updatedAt: iso, review: state
  } }
}

/** 词书预览不落库。答题时重新检查同词是否已在其他窗口加入、暂停或熟记。 */
export function answerBook(word: BookWord, rating: Rating, mastered: boolean, dailyNew: number): Entry | null {
  return db.transaction(() => {
    const rows = db.prepare('SELECT id FROM entries WHERE text = ? COLLATE NOCASE').all(word.word) as { id: number }[]
    let entry: Entry | null = null
    for (const row of rows) {
      const other = getEntryById(row.id)!
      if (other.mastered || other.suspended || other.isStarred || other.bookLearner || other.review?.introducedAt ||
          other.review?.lapses || other.review?.reps) return null
      if (!entry || other.text === word.word) entry = other
    }
    if (!mastered && introducedToday() >= Math.trunc(dailyNew)) return null
    const now = nowIso()
    const id = entry?.id ?? Number(db.prepare(`INSERT INTO entries
      (text, type, source, lookup_count, created_at, updated_at) VALUES (?, 'word', 'manual', 0, ?, ?)`)
      .run(word.word, now, now).lastInsertRowid)
    saveBookMeaning(id, word)
    if (mastered) return setMastered(id, true)
    db.prepare('UPDATE entries SET book_learner = 1 WHERE id = ?').run(id)
    ensureReviewState(id)
    if (!answer(id, rating, 'recall', false, dailyNew)) throw new Error('词书卡状态已更改')
    return getEntryById(id)
  })()
}

function introducedToday(): number {
  return db.prepare('SELECT count(*) FROM review_state WHERE introduced_at >= ? AND introduced_at < ?').pluck()
    .get(...todayRange()) as number
}

// 同一模式下连续两次答对后移出错词本；按近 30 天出错次数、最近一次错误排序。
function mistakes(): Record<ReviewMode, number[]> {
  const since = new Date()
  since.setDate(since.getDate() - 29)
  since.setHours(0, 0, 0, 0)
  const rows = db.prepare(`WITH attempts AS (
    SELECT l.entry_id, l.mode, l.rating, l.reviewed_at,
      ROW_NUMBER() OVER (PARTITION BY l.entry_id, l.mode ORDER BY l.id DESC) AS pos
    FROM review_logs l JOIN entries e ON e.id = l.entry_id JOIN review_state r ON r.entry_id = e.id
    WHERE l.reviewed_at >= ? AND (e.is_starred OR e.book_learner) AND NOT e.suspended AND NOT e.mastered
      AND ${SEEN} AND (l.mode = 'recall' OR e.type = 'word')
  ) SELECT entry_id, mode FROM attempts WHERE rating < 3 GROUP BY entry_id, mode
    HAVING MIN(pos) <= 2 ORDER BY COUNT(*) DESC, MAX(reviewed_at) DESC`).all(since.toISOString()) as
    { entry_id: number; mode: ReviewMode }[]
  const ids: Record<ReviewMode, number[]> = { recall: [], spelling: [], dictation: [] }
  for (const r of rows) if (Object.hasOwn(ids, r.mode)) ids[r.mode].push(r.entry_id)
  return ids
}

export function getReviewQueue(dailyNew: number, book?: WordBook): ReviewQueue {
  const now = new Date()
  const iso = now.toISOString()
  const counts = db.prepare(`SELECT
    COUNT(*) FILTER (WHERE ${SEEN} AND r.due_at <= ?) AS dueCount,
    MIN(r.due_at) FILTER (WHERE ${SEEN} AND r.due_at > ?) AS nextDue,
    COUNT(*) FILTER (WHERE NOT ${SEEN}) AS available
    ${ACTIVE_CARDS}`).get(iso, iso) as {
      dueCount: number; nextDue: string | null; available: number
    }
  const quota = Math.max(0, Math.trunc(dailyNew) - introducedToday())
  const personal = Math.min(counts.available, quota)
  const due = db.prepare(`SELECT e.*, r.* ${ACTIVE_CARDS} AND ${SEEN} AND r.due_at <= ?
    ORDER BY r.due_at, e.id LIMIT ?`).all(iso, BATCH_SIZE) as (EntryRow & ReviewRow)[]
  const fresh = db.prepare(`SELECT e.*, r.* ${ACTIVE_CARDS} AND NOT ${SEEN}
    ORDER BY e.lookup_count DESC, e.created_at DESC, e.id LIMIT ?`)
    .all(Math.min(BATCH_SIZE, personal)) as (EntryRow & ReviewRow)[]
  const newCards = fresh.map((r) => toCard(r, true, now))
  let bookNew = 0
  if (book && quota > personal) {
    const history = bookHistory()
    for (const word of book.words) {
      const row = history.get(word.word.toLowerCase())
      if (row && (row.starred || row.paused || row.mastered || row.learned)) continue
      bookNew++
      if (newCards.length < BATCH_SIZE) newCards.push(bookCard(book, word, -bookNew, now))
      if (bookNew + personal >= quota) break
    }
  }
  const errors = mistakes()
  return {
    due: due.map((r) => toCard(r, false, now)), dueCount: counts.dueCount, nextDue: counts.nextDue,
    newCards, dailyNew, newRemaining: personal + bookNew, bookTitle: book?.title, bookNew,
    mistakes: { recall: errors.recall.length, spelling: errors.spelling.length, dictation: errors.dictation.length }
  }
}

export function getPracticeQueue(mode: ReviewMode = 'recall', errorsOnly = false): ReviewCard[] {
  // 先只打乱 id，避免把全部长篇讲解带进排序和 IPC；筛选后再截取一轮。
  const candidates = errorsOnly ? mistakes()[mode].map((id) => ({ id })) : db.prepare(`SELECT e.id ${ACTIVE_CARDS} AND ${SEEN}
    ${mode === 'recall' ? '' : "AND e.type = 'word'"} ORDER BY RANDOM()`).iterate() as Iterable<{ id: number }>
  const select = db.prepare(`SELECT e.*, r.* ${ACTIVE_CARDS} AND e.id = ?`)
  const result: ReviewCard[] = []
  for (const { id } of candidates) {
    const card = toCard(select.get(id) as EntryRow & ReviewRow, false)
    const text = card.entry.text
    if (mode !== 'recall' && (isZhContent(text) || !/[A-Za-z]/.test(text))) continue
    const meaning = card.entry.structured
    if (mode === 'spelling' && !(meaning?.definitionZh || meaning?.translation)) continue
    result.push(card)
    if (result.length === BATCH_SIZE) break
  }
  return result
}

export function getReviewStats(): ReviewStats {
  const totalEntries = (db.prepare('SELECT COUNT(*) c FROM entries').get() as { c: number }).c
  const starred = (
    db.prepare('SELECT COUNT(*) c FROM entries WHERE is_starred = 1').get() as { c: number }
  ).c
  const reviewRows = db
    .prepare(
      `SELECT r.ease, r.interval_days, r.due_at, r.reps, r.lapses, r.introduced_at
       ${ACTIVE_CARDS}`
    )
    .all() as ReviewRow[]

  // 已接触过的卡（巩固轮的可选范围）
  const learned = reviewRows.filter(
    (r) => r.reps > 0 || r.lapses > 0 || r.introduced_at != null
  ).length

  const newToday = introducedToday()

  const { reviewedToday, practiceToday } = db.prepare(`SELECT
    COUNT(DISTINCT entry_id) FILTER (WHERE practice = 0) AS reviewedToday,
    COUNT(*) FILTER (WHERE practice = 1) AS practiceToday
    FROM review_logs WHERE reviewed_at >= ? AND reviewed_at < ?`)
    .get(...todayRange()) as { reviewedToday: number; practiceToday: number }

  // FSRS 第一次作答就会增加 reps，分钟级间隔不能算进 1 至 20 天。
  const mastered = reviewRows.filter((r) => r.reps > 0 && r.interval_days >= 21).length
  const learningCount = reviewRows.filter((r) => r.reps > 0 && r.interval_days >= 1 && r.interval_days < 21).length
  const freshCount = learned - mastered - learningCount

  // 近一年答题记录：热力图（52 周）与近 30 天柱状图共用一份数据
  const since = new Date()
  since.setDate(since.getDate() - 364)
  since.setHours(0, 0, 0, 0)
  const logs = db
    .prepare('SELECT rating, reviewed_at FROM review_logs WHERE reviewed_at >= ?')
    .all(since.toISOString()) as { rating: number; reviewed_at: string }[]
  const byDay = new Map<string, { total: number; known: number; fuzzy: number; forgot: number }>()
  for (const l of logs) {
    const ds = localDateStr(l.reviewed_at)
    const rec = byDay.get(ds) ?? { total: 0, known: 0, fuzzy: 0, forgot: 0 }
    rec.total++
    if (l.rating === 3) rec.known++
    else if (l.rating === 2) rec.fuzzy++
    else rec.forgot++
    byDay.set(ds, rec)
  }
  const daily = [] as import('@shared/types').DailyActivity[]
  const heatmap = [] as { date: string; count: number }[]
  for (let i = 364; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    const ds = localDateStr(d)
    const rec = byDay.get(ds) ?? { total: 0, known: 0, fuzzy: 0, forgot: 0 }
    heatmap.push({ date: ds, count: rec.total })
    if (i < 30) daily.push({ date: ds, ...rec })
  }

  // 连续打卡：从今天（或昨天）往前数连续有复习记录的天数
  const days = new Set(
    (
      db.prepare('SELECT DISTINCT reviewed_at FROM review_logs').all() as {
        reviewed_at: string
      }[]
    ).map((r) => localDateStr(r.reviewed_at))
  )
  let streak = 0
  const cursor = new Date()
  if (!days.has(localDateStr(cursor))) cursor.setDate(cursor.getDate() - 1)
  while (days.has(localDateStr(cursor))) {
    streak++
    cursor.setDate(cursor.getDate() - 1)
  }

  // 未来 7 天到期分布（含今天）
  const upcoming: { date: string; count: number }[] = []
  for (let i = 0; i < 7; i++) {
    const d = new Date()
    d.setDate(d.getDate() + i)
    const ds = localDateStr(d)
    const start = new Date(d)
    start.setHours(0, 0, 0, 0)
    const end = new Date(start)
    end.setDate(end.getDate() + 1)
    const count = reviewRows.filter((r) => {
      if (r.reps === 0 && r.lapses === 0 && !r.introduced_at) return false // 未学的新卡不计入
      const t = new Date(r.due_at).getTime()
      return (i === 0 || t >= start.getTime()) && t < end.getTime()
    }).length
    upcoming.push({ date: ds, count })
  }

  return {
    totalEntries,
    starred,
    reviewedToday,
    practiceToday,
    newToday,
    streakDays: streak,
    mastered,
    learned,
    daily,
    heatmap,
    buckets: { mastered, learning: learningCount, fresh: freshCount },
    upcoming
  }
}

// ---------- 追问（即笔记） ----------

export function addEntryChat(entryId: number, question: string, answer: string): EntryChat {
  const info = db
    .prepare('INSERT INTO entry_chats (entry_id, question, answer, created_at) VALUES (?, ?, ?, ?)')
    .run(entryId, question, answer, nowIso())
  return {
    id: Number(info.lastInsertRowid),
    entryId,
    question,
    answer,
    createdAt: nowIso()
  }
}

export function listEntryChats(entryId: number): EntryChat[] {
  return db
    .prepare('SELECT id, entry_id AS entryId, question, answer, created_at AS createdAt FROM entry_chats WHERE entry_id = ? ORDER BY created_at, id')
    .all(entryId) as EntryChat[]
}

export function deleteEntryChat(id: number): void {
  db.prepare('DELETE FROM entry_chats WHERE id = ?').run(id)
}

// ---------- 工具 ----------

function localDateStr(input: string | number | Date): string {
  const d = new Date(input)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}
