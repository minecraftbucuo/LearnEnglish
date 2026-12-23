import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Books } from '../src/main/books'
import { articleCard, exportCsv, indexArticles, previewImport, readArticles } from '../src/main/book-data'
import { LOOKUP_MODES, lookupOptions, shouldAutoExplain, type LookupContent } from '../src/shared/books'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'le-books-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('本地优先自动模式仅在词书、个人词表和生词本都没有释义时请求 AI', (t) => {
  const books = new Books(fixture(t))
  const base: LookupContent = { lookupMode: 'fallback', noProvider: false, matches: [], cachedMarkdown: null }
  const lookup = (text: string) => shouldAutoExplain({ ...base, matches: books.lookup(text, '') })
  assert.equal(lookup('study'), true)
  const id = books.create('我的词表', [{ word: 'study', meaning: '学习' }, { word: 'look for', meaning: '寻找' }])
  assert.equal(lookup('STUDY'), false)
  assert.equal(lookup('look for'), false)
  assert.equal(lookup('How do I study?'), true)
  assert.equal(shouldAutoExplain({ ...base, matches: [{ word: 'study', meaning: '学习', source: '生词本' }] }), false)
  assert.equal(shouldAutoExplain({ ...base, matches: [{ word: 'study', meaning: '学习', source: '词书', forms: ['studied'] }] }), false)
  books.remove(id)
  assert.equal(lookup('study'), true)
})

test('查词模式区分自动与手动，已有讲解或缺少可用供应商时均不自动请求', () => {
  const provider = { id: 'test', name: 'test', baseURL: 'https://example.invalid', apiKey: '', chatModel: 'mock' }
  for (const lookupMode of LOOKUP_MODES) {
    const prefs = { lookupMode, providers: [provider], activeProviderId: provider.id }
    const empty = { ...lookupOptions(prefs), matches: [], cachedMarkdown: null }
    assert.equal(empty.noProvider, lookupMode === 'offline')
    assert.equal(shouldAutoExplain(empty), lookupMode === 'online' || lookupMode === 'fallback')
    assert.equal(shouldAutoExplain({ ...empty, matches: [{ word: 'go', meaning: '去', source: '词书' }] }), lookupMode === 'online')
    assert.equal(shouldAutoExplain({ ...empty, cachedMarkdown: '既有讲解' }), false)
    assert.equal(shouldAutoExplain({ ...empty, ...lookupOptions({ ...prefs, providers: [] }) }), false)
    assert.equal(shouldAutoExplain({ ...empty, ...lookupOptions({ ...prefs, activeProviderId: 'deleted' }) }), false)
  }
})

test('默认只提供一本可选词书，不自动下载；重启后个人词表可查可卸载', async (t) => {
  const dir = fixture(t)
  let books = new Books(dir)
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(books.lookup('study', '').length, 0)
  assert.deepEqual(books.list().map((b) => b.id), ['ceelog'])
  assert.equal(books.list()[0].bytes, books.list()[0].download)
  await assert.rejects(books.install('starter'), /无效/)
  const first = books.create('我的词表', [{ word: 'study', meaning: '学习' }])
  books = new Books(dir)
  assert.equal(books.list()[1].bytes, statSync(join(dir, 'packs', first + '.json')).size)
  assert.equal(books.lookup('STUDY', '')[0].word, 'study')
  const id = books.create('测试', [{ word: 'study', meaning: '研究' }])
  assert.equal(books.lookup('study', id)[0].meaning, '研究')
  assert.throws(() => books.remove('../x'))
  await assert.rejects(books.install('../x'))
  books.remove(first)
  assert.equal(new Books(dir).lookup('study', '').length, 1)
  books.remove(id)
  assert.deepEqual(readdirSync(join(dir, 'packs')), [])
})

test('校验失败或取消不会写入半包；损坏的包可移除并重新下载', async (t) => {
  const dir = fixture(t)
  const books = new Books(dir)
  const own = books.create('保留', [{ word: 'test', meaning: '测验' }])
  await assert.rejects(books.install('ceelog', async () => new Response('incomplete')), /校验/)
  const cancelled = await books.install('ceelog', async () => {
    books.cancel()
    return new Response('cancelled')
  })
  assert.equal(cancelled, false)
  assert.equal(books.transfer, null)
  assert.deepEqual(readdirSync(join(dir, 'packs')), [own + '.json'])
  writeFileSync(join(dir, 'packs/ceelog.json'), '{}')
  writeFileSync(join(dir, 'packs/ceelog.json.tmp'), 'incomplete')
  const loaded = new Books(dir)
  assert.equal(loaded.list()[0].damaged, true)
  assert.equal(loaded.get('ceelog'), undefined)
  loaded.remove('ceelog')
  assert.equal(loaded.list()[0].installed, false)
  assert.deepEqual(readdirSync(join(dir, 'packs')), [own + '.json'])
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

test('导入短语时连续空格不截断原词，本地补义不覆盖手写音标', () => {
  const preview = previewImport('look  for\nlook for  寻找\nnext   week\ntest,,/test/\ncome    up,提出',
    (word) => word === 'test' ? { word, meaning: '测试', phonetic: '/other/' } : undefined)
  assert.equal(preview.duplicates, 1)
  assert.deepEqual(preview.missing, ['next week'])
  assert.deepEqual(preview.words.map((w) => [w.word, w.meaning]), [['look for', '寻找'], ['test', '测试'], ['come up', '提出']])
  assert.equal(preview.words[1].phonetic, '/test/')
})

test('空间不足时不发起下载、不覆盖旧文件；可选目录异常不阻止启动', async (t) => {
  const dir = fixture(t)
  const id = new Books(dir).create('测验', [{ word: 'abc', meaning: '字母' }])
  const full = new Books(dir, undefined, () => ({ bavail: 0, bsize: 4096 }))
  const fetcher = t.mock.fn(async () => new Response(''))
  await assert.rejects(full.install('ceelog', fetcher), /空间不足/)
  assert.throws(() => full.create('测试', [{ word: 'xyz', meaning: '字母' }]), /空间不足/)
  assert.equal(fetcher.mock.callCount(), 0)
  assert.equal(new Books(dir).get(id)?.words.length, 1)
  const blocked = fixture(t)
  writeFileSync(join(blocked, 'packs'), 'keep')
  const broken = new Books(blocked)
  await assert.rejects(broken.install('ceelog'), /词书目录异常/)
  assert.equal(broken.get('ceelog'), undefined)
})

test('按字节索引多字节原文，保留例句、词源和未识别格式，区分大小写异义而不重复出卡', (t) => {
  const dir = fixture(t)
  const path = join(dir, 'words.json')
  const row = { word: 'father', content: '### 分析词义\nFather 指父亲。\n### 例句\n1. My father is a doctor. (我的父亲是医生。)\n### 词根分析\n词源' }
  const input = [row, row, { word: 'AD', content: '纪年' }, { word: 'ad', content: '广告' },
    { word: 'up-to-date', content: '最新的' }, { word: 'empty', content: '' }]
  const data = Buffer.from(input.map((x) => JSON.stringify(x)).join('\r\n'))
  writeFileSync(path, data)
  const { words, articles } = indexArticles(data)
  assert.equal(words.length, 3)
  assert.equal(words[0].meaning, 'Father 指父亲。')
  assert.deepEqual(words[0].example, { en: 'My father is a doctor.', zh: '我的父亲是医生。' })
  assert.equal(JSON.stringify(words).includes('词根分析'), false)
  assert.deepEqual(readArticles(path, articles, 'father'), [row])
  assert.equal(readArticles(path, articles, 'ad')[0].content, '广告')
  assert.equal(readArticles(path, articles, 'AD')[0].content, '纪年')
  assert.equal(readArticles(path, articles, 'up-to-date')[0].content, '最新的')
  assert.deepEqual(readArticles(path, articles, 'empty'), [])
})

test('只采用变形段有依据的词形，不收录派生词和固定搭配', () => {
  const see = articleCard({ word: 'see', content: '看见\n单词变形\n过去式和过去分词：Saw, Seen\n固定搭配：see off' })
  assert.deepEqual(see.forms, ['saw', 'seen'])
  const study = articleCard({ word: 'study', content: '学习\n单词变形：\n动词：Studied, Studying\n名词：Studies, Studiousness' })
  assert.deepEqual(study.forms, ['studied', 'studying', 'studies'])
  assert.equal(articleCard({ word: 'study', content: '释义中提到 studies' }).forms, undefined)
  assert.equal(articleCard({ word: 'beautiful', content: '美丽的\n单词变形\n比较级：more beautiful' }).forms, undefined)
  assert.equal(articleCard({ word: 'runner', content: '跑步者\n单词变形\n过去式：ran' }).forms, undefined)
  assert.equal(articleCard({ word: 'I', content: '我\n单词变形\nI am, he is' }).forms, undefined)
})
