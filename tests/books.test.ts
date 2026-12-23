import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Books } from '../src/main/books'
import { exportCsv, extractWords, previewImport } from '../src/main/book-data'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'le-books-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('初始不下载；重启后精确词优先，变形、歧义候选与卸载独立', async (t) => {
  const dir = fixture(t)
  let books = new Books(dir)
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(books.lookup('study', '').length, 0)
  await books.install('starter', () => { throw Error('不应联网') })
  books = new Books(dir)
  assert.equal(books.get('starter')?.index.size, 50)
  assert.equal(books.list()[0].bytes, statSync(join(dir, 'packs/starter.json')).size)
  assert.equal(books.lookup('STUDIED', '')[0].word, 'study')
  assert.deepEqual(books.lookup('saw', '').map((w) => w.word), ['saw', 'see'])
  const id = books.create('测试', [{ word: 'study', meaning: '研究' }])
  assert.equal(books.lookup('study', id)[0].meaning, '研究')
  assert.throws(() => books.remove('../x'))
  await assert.rejects(books.install('../x'))
  books.remove('starter')
  assert.equal(new Books(dir).lookup('study', '').length, 1)
  books.remove(id)
  assert.deepEqual(readdirSync(join(dir, 'packs')), [])
})

test('校验失败或取消不会写入半包；损坏的包可以重新安装', async (t) => {
  const dir = fixture(t)
  const books = new Books(dir)
  await books.install('starter')
  await assert.rejects(books.install('ceelog', async () => new Response('incomplete')), /校验/)
  const cancelled = await books.install('ceelog', async () => {
    books.cancel()
    return new Response('cancelled')
  })
  assert.equal(cancelled, false)
  assert.equal(books.transfer, null)
  assert.deepEqual(readdirSync(join(dir, 'packs')), ['starter.json'])
  writeFileSync(join(dir, 'packs/starter.json'), '{}')
  writeFileSync(join(dir, 'packs/starter.json.tmp'), 'incomplete')
  const loaded = new Books(dir)
  assert.equal(loaded.list()[0].damaged, true)
  assert.equal(loaded.get('starter'), undefined)
  await loaded.install('starter')
  assert.equal(loaded.get('starter')?.words.length, 50)
})

test('个人词表预览查重补义、保留引号和逗号，导出防表格公式', () => {
  const result = previewImport('word,meaning\nword,单词\napple,"水果,苹果"\nApple\ntest\nbook\n??\nrun v. 奔跑',
    (word) => word === 'test' ? { word, meaning: '测试' } : undefined)
  assert.deepEqual(result.words.map((w) => w.meaning), ['单词', '水果,苹果', '测试', 'v. 奔跑'])
  assert.equal(result.duplicates, 1)
  assert.equal(result.filled, 1)
  assert.equal(result.invalid, 1)
  assert.deepEqual(result.missing, ['book'])
  const exported = exportCsv([...result.words, { word: 'unsafe', meaning: '=123' }])
  assert.match(exported, /'=123/)
  assert.equal(previewImport(exported, () => undefined).words.length, 5)
  assert.throws(() => previewImport('123'.repeat(400000), () => undefined))
})

test('空间不足时不发起下载、不覆盖旧文件；可选目录异常不阻止启动', async (t) => {
  const dir = fixture(t)
  await new Books(dir).install('starter')
  const full = new Books(dir, undefined, () => ({ bavail: 0, bsize: 4096 }))
  const fetcher = t.mock.fn(async () => new Response(''))
  await assert.rejects(full.install('ceelog', fetcher), /空间不足/)
  await assert.rejects(full.install('starter'), /空间不足/)
  assert.equal(fetcher.mock.callCount(), 0)
  assert.equal(new Books(dir).get('starter')?.words.length, 50)
  const blocked = fixture(t)
  writeFileSync(join(blocked, 'packs'), 'keep')
  const broken = new Books(blocked)
  await assert.rejects(broken.install('starter'), /词书目录异常/)
  assert.equal(broken.get('starter'), undefined)
})

test('仅保留可识别的释义段，跳过重复和未知格式', () => {
  const row = JSON.stringify({ word: 'apple', content: '### 分析词义\nApple 指苹果。\n### 例句\n示例' })
  assert.deepEqual(extractWords(Buffer.from(row + '\n' + row + '\n{"word":"test","content":"?"}')),
    [{ word: 'apple', meaning: 'Apple 指苹果。' }])
})
