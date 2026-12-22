import test from 'node:test'
import assert from 'node:assert/strict'
import { getEntryById, initDb, listEntries, setNote, upsertLookup } from '../src/main/db'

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
