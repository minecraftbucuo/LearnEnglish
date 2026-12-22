import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { backupDb, initDb, upsertLookup } from '../src/main/db'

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
