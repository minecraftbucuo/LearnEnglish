import test from 'node:test'
import assert from 'node:assert/strict'
import { getEntryById, initDb, listEntries, setNote, upsertLookup } from '../src/main/db'

test('添加日期按本地日界线筛选，含闰日首尾、不含相邻日期', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const start = new Date(2024, 1, 29).getTime()
  const end = new Date(2024, 2, 1).getTime()
  for (const time of [start - 1, start, end - 1, end]) {
    const entry = upsertLookup({ text: 'word' + time, type: 'word', source: 'manual' })
    db.prepare('UPDATE entries SET created_at=? WHERE id=?').run(new Date(time).toISOString(), entry.id)
  }
  const day = listEntries({ createdFrom: '2024-02-29', createdTo: '2024-02-29', sort: 'created' })
  assert.deepEqual(day.map((e) => e.createdAt), [new Date(end - 1).toISOString(), new Date(start).toISOString()])
  assert.equal(listEntries({ createdFrom: '2024-02-24', createdTo: '2024-03-01' }).length, 4)
})

test('生词本可翻过第 300 条，修改个人笔记可以搜索且不改变查询时间', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const first = upsertLookup({ text: 'word', type: 'word', source: 'manual' })
  for (let i = 0; i < 300; i++) upsertLookup({ text: 'sample' + i, type: 'word', source: 'manual' })
  assert.equal(listEntries({ offset: 300 })[0].id, first.id)
  assert.equal(setNote(first.id, '提醒自己注意搭配'), true)
  assert.equal(listEntries({ query: '搭配' })[0].id, first.id)
  assert.equal(getEntryById(first.id)?.updatedAt, first.updatedAt)
  assert.equal(listEntries({ sort: 'lapses', limit: 1 })[0].review, null)
})
