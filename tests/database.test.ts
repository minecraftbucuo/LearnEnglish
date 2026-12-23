import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { addEntryChat, answer, backupDb, deleteEntry, findEntryByText, getEntryById, initDb, listEntryChats,
  requireCurrentEntry, saveStructured, setStarred, updateEntryText, upsertLookup } from '../src/main/db'

test('异步回答只允许写回原词条，改名、删除或同名重建后拒绝旧请求', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const initial = upsertLookup({ text: 'father', type: 'word', source: 'manual' })
  setStarred(initial.id, true)
  assert.equal(requireCurrentEntry(initial.id, initial.text).isStarred, true)
  updateEntryText(initial.id, 'mother')
  assert.throws(() => requireCurrentEntry(initial.id, initial.text), /已更改/)
  deleteEntry(initial.id)
  const next = upsertLookup({ text: initial.text, type: 'word', source: 'manual' })
  assert.throws(() => requireCurrentEntry(initial.id, initial.text), /已被删除/)
  assert.equal(requireCurrentEntry(next.id, initial.text).id, next.id)
})

test('升级旧库时同名截图不阻塞启动，不合并历史或误删其他文件', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'le-db-'))
  const file = join(dir, 'learn-english.db')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = await initDb(file)
  const plain = upsertLookup({ text: 'study', type: 'word', source: 'manual' })
  mkdirSync(join(dir, 'images'))
  const old = join(dir, 'images', '123456.png')
  const keep = [join(dir, 'images', 'other.png'), join(dir, '987654.png')]
  for (const path of [old, ...keep]) writeFileSync(path, 'fixture')
  const insert = db.prepare(`INSERT INTO entries(text, type, source, image_path, note, created_at, updated_at)
    VALUES (?, 'word', 'image', ?, '截图笔记', '2024', '2024')`)
  const id = Number(insert.run('study', old).lastInsertRowid)
  insert.run('another', keep[1])
  insert.run('another', null)
  addEntryChat(id, '问', '答')
  setStarred(id, true)
  const before = answer(id, 2, 'recall')
  db.close()
  for (let i = 0; i < 2; i++) {
    const reopened = await initDb(file)
    try {
      assert.equal(reopened.prepare('SELECT count(*) FROM entries').pluck().get(), 4)
      assert.equal(reopened.prepare('SELECT count(image_path) FROM entries').pluck().get(), 0)
      assert.equal(findEntryByText('study')?.id, plain.id)
      assert.equal(getEntryById(id)?.note, '截图笔记')
      assert.deepEqual(getEntryById(id)?.review, before)
      assert.equal(listEntryChats(id)[0].answer, '答')
      if (i === 1) {
        deleteEntry(plain.id)
        assert.equal(upsertLookup({ text: 'study', type: 'word', source: 'manual' }).id, id)
        assert.equal(updateEntryText(id, 'learn')?.source, 'selection')
        assert.equal(findEntryByText('learn')?.id, id)
      }
    } finally { reopened.close() }
  }
  assert.equal(existsSync(old), false)
  assert.ok(keep.every(existsSync))
})

test('重名不覆盖已有条目；原句及追问重新读取后仍关联原词条', async (t) => {
  const db = await initDb(':memory:')
  t.after(() => db.close())
  const a = upsertLookup({ text: 'bank', type: 'word', source: 'selection' })
  const b = upsertLookup({ text: 'banks', type: 'word', source: 'selection' })
  assert.equal(updateEntryText(b.id, 'bank'), null)
  assert.deepEqual(getEntryById(b.id), b)
  saveStructured(a.id, null, '银行')
  saveStructured(a.id, null, undefined, 'The bank closed.')
  assert.equal(getEntryById(a.id)?.context, 'The bank closed.')
  assert.equal(getEntryById(a.id)?.markdown, '银行')
  addEntryChat(a.id, '还有别的意思吗？', '河岸')
  assert.equal(listEntryChats(a.id)[0].entryId, a.id)
})

test('手动备份包含 WAL 里的词条，自动备份每天只保留一份', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'le-db-'))
  const file = join(dir, 'learn-english.db')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = await initDb(file)
  upsertLookup({ text: 'memo', type: 'word', source: 'manual' })
  const snapshot = new Database(await backupDb(), { readonly: true })
  assert.deepEqual(snapshot.prepare('SELECT text FROM entries').get(), { text: 'memo' })
  snapshot.close()
  db.close()
  for (let i = 0; i < 2; i++) (await initDb(file)).close()
  const files = readdirSync(join(dir, 'backups')).filter((f) => f.endsWith('.db'))
  assert.equal(files.filter((f) => f.startsWith('daily-')).length, 1)
  assert.equal(files.filter((f) => f.startsWith('manual-')).length, 1)
})
