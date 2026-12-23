import test from 'node:test'
import assert from 'node:assert/strict'
import { answer, answerBook, bookHistory, bookProgress, getEntryById, getPracticeQueue, getReviewQueue, getReviewStats, initDb, personalDefinitions,
  collectionCounts, listEntries, saveBookMeaning, saveStructured, setMastered, setStarred, setSuspended, undoAnswer, upsertLookup } from '../src/main/db'

function add(text: string) {
  const entry = upsertLookup({ text, type: 'word', source: 'manual' })
  return setStarred(entry.id, true)!.id
}

const book = { id: 'one', title: '试学', words: [{ word: 'review', meaning: '复习' }, { word: 'test', meaning: '测试' }] }

test('收藏变形词保留原拼写、词头和例句，AI 更新后仍可查原文', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const id = add('studied')
  const example = { en: 'I studied English.', zh: '我学过英语。' }
  saveBookMeaning(id, { word: 'study', meaning: '学习', credited: true, article: true, example })
  const { entry } = getReviewQueue(1).newCards[0]
  assert.equal(entry.text, 'studied')
  assert.equal(entry.structured?.definitionZh, 'study 的变形 · 学习')
  assert.equal(entry.structured?.bookWord, 'study')
  assert.deepEqual(entry.structured?.examples, [example])
  const updated = saveStructured(id, { definitionZh: '研究过' }, '讲解')!
  assert.equal(updated.structured?.bookWord, 'study')
  assert.equal(updated.structured?.bookCredit, undefined)
  assert.equal(updated.structured?.definitionZh, '研究过')
})

test('旧队列不能突破最新额度、错词提交或重复评分，练习不会提前引入新卡', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const a = add('one')
  const b = add('two')
  assert.equal(getReviewQueue(2).newCards.length, 2)
  assert.equal(answer(a, 1, 'recall', false, 0), null)
  assert.equal(answer(a, 3, 'recall', false, 1, 'old'), null)
  assert.equal(answer(a, 3, 'recall', true), null)
  const state = answer(a, 1, 'recall', false, 1, 'one')!
  assert.equal(state.reps, 1)
  assert.equal(answer(a, 3, 'recall', false, 1), null)
  assert.equal(answer(b, 3, 'recall', false, 1), null)
  assert.equal(answerBook(book.words[0], 3, false, 1), null)
  assert.equal(db.prepare('SELECT count(*) FROM review_logs').pluck().get(), 1)
  assert.deepEqual(getEntryById(a)?.review, state)
  assert.ok(undoAnswer(a))
  assert.ok(answer(b, 3, 'recall', false, 1))
})

test('今日新学、筛选和额度在取消星标、暂停、熟记和本地跨日时保持一致', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 1, 1, 23, 59, 50) })
  const ids = [add('one'), add('two'), add('three')]
  for (const id of ids) answer(id, 3, 'recall')
  add('four')
  setStarred(ids[0], false)
  setSuspended(ids[1], true)
  setMastered(ids[2], true)
  assert.equal(getReviewStats().newToday, 3)
  assert.deepEqual(listEntries({ reviewStatus: 'today' }).map((e) => e.id).sort(), ids)
  assert.equal(getReviewQueue(3).newRemaining, 0)
  t.mock.timers.tick(10_000)
  assert.equal(getReviewStats().newToday, 0)
  assert.equal(listEntries({ reviewStatus: 'today' }).length, 0)
  assert.equal(getReviewQueue(3).newRemaining, 1)
})

test('分钟级 FSRS 卡与天级卡正确分组，旧卡缺首次日期也不占今日新词额度', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const legacy = add('legacy')
  db.prepare("UPDATE review_state SET reps=2, due_at='2020-01-01' WHERE entry_id=?").run(legacy)
  assert.ok(answer(legacy, 3, 'recall', false, 0))
  assert.equal(getReviewStats().newToday, 0)
  assert.equal(getReviewQueue(0).newRemaining, 0)
  answer(add('forgot'), 1, 'recall')
  answer(add('fuzzy'), 2, 'recall')
  add('not started')
  assert.deepEqual(getReviewStats().buckets, { fresh: 2, learning: 1, mastered: 0 })
})

test('个人词库自动分类词句，加星切换不复制讲解、计次或改变暂停状态', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const s = upsertLookup({ text: 'My father is here.', type: 'sentence', source: 'manual' })
  saveStructured(s.id, { translation: '我的父亲在这里。' }, '句子讲解')
  const id = add('father')
  answerBook(book.words[0], 3, false, 10)
  assert.deepEqual(collectionCounts(), { starred: 1, unstarred: 1, fresh: 1, due: 0 })
  assert.deepEqual(listEntries({ collection: 'unstarred' }).map((e) => e.id), [s.id])
  assert.deepEqual(listEntries({ collection: 'starred' }).map((e) => e.id), [id])
  setStarred(s.id, true)
  setSuspended(id, true)
  assert.equal(getReviewQueue(10).newCards[0].entry.id, s.id)
  assert.deepEqual(collectionCounts(), { starred: 2, unstarred: 0, fresh: 1, due: 0 })
  setStarred(s.id, false)
  const [restored] = listEntries({ collection: 'unstarred', type: 'sentence' })
  assert.equal(restored.markdown, '句子讲解')
  assert.equal(restored.lookupCount, 1)
  assert.equal(getReviewQueue(10).newRemaining, 0)
  assert.equal(listEntries().length, 3)
})

test('个人重点优先，词书卡不伪造查询，跨书共享进度，暂停不会退还名额', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const personal = add('Review')
  const q = getReviewQueue(2, book)
  assert.equal(q.bookNew, 1)
  assert.equal(q.newCards[0].entry.id, personal)
  assert.equal(q.newCards[1].entry.text, 'test')
  assert.equal(listEntries().length, 1)
  assert.equal(answerBook(book.words[0], 3, false, 2), null)
  answer(personal, 3, 'recall')
  setSuspended(personal, true)
  assert.equal(getReviewQueue(1, book).newRemaining, 0)
  const entry = answerBook(book.words[1], 1, false, 2)!
  assert.equal(entry.lookupCount, 0)
  assert.equal(entry.isStarred, false)
  assert.equal(entry.structured?.definitionZh, '测试')
  assert.equal(getReviewQueue(10, { ...book, id: 'two' }).bookNew, 0)
  assert.deepEqual(bookProgress(book, bookHistory()), { learned: 1, overlap: 2, paused: 1, mastered: 0 })
  assert.equal(getPracticeQueue()[0].entry.id, entry.id)
  db.prepare('UPDATE review_state SET due_at = ? WHERE entry_id = ?').run('2000-01-01', entry.id)
  assert.equal(getReviewQueue(0).due[0].entry.id, entry.id)
  assert.equal(listEntries({ queriedOnly: true }).length, 1)
  assert.equal(listEntries({ reviewStatus: 'learned' })[0].id, entry.id)
  assert.equal(undoAnswer(entry.id), true)
  assert.equal(getReviewQueue(2).newRemaining, 0)
  assert.equal(getReviewQueue(2, book).bookNew, 1)
  assert.equal(answerBook(book.words[1], 3, true, 2)?.mastered, true)
  assert.equal(getReviewQueue(2, book).bookNew, 0)
})

test('复用历史词条，保护原句、释义、笔记、缓存与时间戳', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const prev = upsertLookup({ text: 'Test', type: 'word', source: 'selection', context: 'A test.' })
  saveStructured(prev.id, { definitionZh: '测验' }, '已有讲解')
  assert.equal(personalDefinitions()('test')?.meaning, '测验')
  assert.equal(personalDefinitions()('TEST')?.meaning, '测验')
  db.prepare("UPDATE entries SET note='我的笔记', updated_at='2025' WHERE id=?").run(prev.id)
  const saved = answerBook(book.words[1], 3, false, 1)!
  assert.equal(saved.id, prev.id)
  assert.equal(saved.note, '我的笔记')
  assert.equal(saved.updatedAt, '2025')
  assert.equal(saved.structured?.definitionZh, '测验')
  assert.equal(saved.markdown, '已有讲解')
  assert.equal(saved.lookupCount, 1)
  assert.equal(saved.context, 'A test.')
})

test('错词按模式统计，连续答对两次退出，撤销可恢复，超过 30 天不入选', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const entry = answerBook(book.words[1], 2, false, 1)!
  answer(entry.id, 2, 'spelling', true)
  assert.deepEqual(getReviewQueue(1).mistakes, { recall: 1, spelling: 1, dictation: 0 })
  assert.equal(getPracticeQueue('dictation', true).length, 0)
  for (let i = 0; i < 2; i++) answer(entry.id, 3, 'spelling', true)
  assert.equal(getPracticeQueue('spelling', true).length, 0)
  undoAnswer(entry.id)
  assert.equal(getPracticeQueue('spelling', true).length, 1)
  assert.deepEqual(getEntryById(entry.id)?.review, entry.review)
  db.prepare("UPDATE review_logs SET reviewed_at='2000-01-01'").run()
  assert.equal(getPracticeQueue('recall', true).length, 0)
})

test('热力图按本地日期连续返回 365 天，含闰日、零答题日和专项练习', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2024, 2, 1, 12) })
  const id = add('calendar')
  const log = db.prepare('INSERT INTO review_logs(entry_id, rating, reviewed_at, practice) VALUES (?, 3, ?, ?)')
  for (const offset of [-365, -364, -1, 0]) {
    log.run(id, new Date(2024, 2, 1 + offset, 0, 5).toISOString(), 0)
  }
  log.run(id, new Date(2024, 1, 29, 23, 59).toISOString(), 1)
  const { heatmap, daily } = getReviewStats()
  assert.equal(heatmap.length, 365)
  assert.equal(new Set(heatmap.map((d) => d.date)).size, 365)
  assert.deepEqual(heatmap[0], { date: '2023-03-03', count: 1 })
  assert.deepEqual(heatmap.slice(-3), [
    { date: '2024-02-28', count: 0 }, { date: '2024-02-29', count: 2 }, { date: '2024-03-01', count: 1 }
  ])
  assert.equal(heatmap.reduce((sum, d) => sum + d.count, 0), 4)
  assert.deepEqual(heatmap.slice(-30), daily.map(({ date, total }) => ({ date, count: total })))
})

test('专项练习先筛选再截取一轮，听写不依赖中文释义', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  for (let i = 0; i < 30; i++) answer(add('中文' + i), 3, 'recall')
  const word = add('subtle')
  answer(word, 3, 'recall')
  assert.equal(getPracticeQueue().length, 20)
  assert.equal(getPracticeQueue('dictation')[0].entry.id, word)
  assert.equal(getPracticeQueue('spelling').length, 0)
  saveStructured(word, { definitionZh: '微妙的' })
  assert.equal(getPracticeQueue('spelling')[0].entry.id, word)
})

test('预览不扣额度，正式作答写入 FSRS，撤销还原全部状态', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const id = add('review')
  const initial = getEntryById(id)!.review
  assert.equal(getReviewQueue(1).newCards[0].state.entryId, id)
  assert.equal(getReviewStats().newToday, 0)
  assert.ok(answer(id, 1, 'recall')!.introducedAt)
  assert.equal(getReviewQueue(1).newRemaining, 0)
  assert.equal(getReviewQueue(1).dueCount, 0)
  assert.equal(getReviewStats().newToday, 1)
  assert.ok(undoAnswer(id))
  assert.deepEqual(getEntryById(id)!.review, initial)
  assert.equal(getReviewStats().reviewedToday, 0)
  assert.equal(getReviewQueue(1).newRemaining, 1)
  assert.equal(db.prepare('SELECT fsrs_json FROM review_state').pluck().get(), null)
})

test('旧版逾期卡在零新词额度下仍可复习，练习只写日志', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const id = add('legacy')
  db.exec(`UPDATE review_state SET due_at='2024-03-04T12:00:00.000Z', reps=1, interval_days=1,
    introduced_at='2024-03-03T12:00:00.000Z', last_reviewed_at='2024-03-03T12:00:00.000Z'`)
  assert.equal(getReviewQueue(0).due[0].entry.id, id)
  assert.equal(getReviewStats().upcoming[0].count, 1)
  const scheduled = answer(id, 3, 'recall')
  assert.equal(getReviewQueue(0).dueCount, 0)
  assert.equal(getPracticeQueue()[0].state.entryId, id)
  assert.deepEqual(answer(id, 1, 'spelling', true), scheduled)
  assert.equal(getReviewStats().practiceToday, 1)
  assert.ok(undoAnswer(id))
  assert.equal(getReviewStats().practiceToday, 0)
  assert.deepEqual(getEntryById(id)!.review, scheduled)
  assert.ok(undoAnswer(id))
  assert.equal(getReviewQueue(0).dueCount, 1)
})

test('已熟记、暂停、取消重点均不参与排期、练习和学习状态筛选', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  for (const set of [setStarred, setSuspended, setMastered]) {
    const id = add(set.name)
    answer(id, 3, 'recall')
    set(id, set !== setStarred)
    assert.equal(answer(id, 1, 'recall'), null)
  }
  assert.equal(listEntries({ reviewStatus: 'learned' }).length, 0)
  assert.equal(getPracticeQueue().length, 0)
  assert.equal(getReviewStats().learned, 0)
})
