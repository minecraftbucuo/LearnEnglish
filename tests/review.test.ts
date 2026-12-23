import test from 'node:test'
import assert from 'node:assert/strict'
import { answer, getEntryById, getPracticeQueue, getReviewQueue, getReviewStats, initDb,
  listEntries, saveStructured, setMastered, setStarred, setSuspended, undoAnswer, upsertLookup } from '../src/main/db'

function add(text: string) {
  const entry = upsertLookup({ text, type: 'word', source: 'manual' })
  return setStarred(entry.id, true)!.id
}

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
