import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { MsEdgeTTS } from 'msedge-tts'
import { edgeVoice, speechLimit } from '../src/shared/speech'
import { audioKey, CACHE_FILE, SpeechCache } from '../src/main/speech-cache'
import { stopSpeechWorker, synthesize } from '../src/main/speech'
import { getStorageInfo } from '../src/main/storage'

const voice = edgeVoice('en-US-AriaNeural')
const frame = Buffer.alloc(144)
frame.set([0xff, 0xf3, 0x64, 0xc4])

function fixture(t: TestContext, limit = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'le-speech-'))
  const disk = new SpeechCache(dir, limit)
  t.after(() => {
    stopSpeechWorker()
    disk.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, file: join(dir, CACHE_FILE), disk }
}

function mockEdge(t: TestContext, audioStream: Readable) {
  t.mock.method(MsEdgeTTS.prototype, 'setMetadata', async () => {})
  t.mock.method(MsEdgeTTS.prototype, 'close', () => {})
  return t.mock.method(MsEdgeTTS.prototype, 'toStream', () => ({ audioStream, metadataStream: null }))
}

test('仅 Edge 按需建库，重开后同音色可离线命中，不保留明文或把本机兜底写入缓存', async (t) => {
  const { dir, file, disk } = fixture(t)
  const stream = mockEdge(t, Readable.from([frame]))
  t.mock.method(globalThis, 'fetch', async () => new Response('ID3-mock-audio', { headers: { 'Content-Type': 'audio/mpeg' } }))
  const service = { id: 'test', url: 'https://example.invalid/audio', model: 'tts', voice: 'voice', apiKey: '' }
  const settings = { speechVoice: '', edgeVoice: voice, disk }
  const text = 'This sentence should not be stored in plain text.'
  await synthesize(text, settings, true)
  await synthesize(text, { speechVoice: '', service, disk })
  assert.equal(existsSync(file), false)
  const result = await synthesize(text, settings)
  assert.deepEqual(result.audio, frame)
  disk.close()
  assert.equal(readFileSync(file).includes(text), false)
  const reopened = new SpeechCache(dir, 1)
  try {
    const offline = { ...settings, disk: reopened, offline: true }
    assert.deepEqual(await synthesize(text, offline), result)
    assert.equal((await synthesize(text, { ...offline, edgeVoice: 'en-GB-HollieNeural' })).fallback, true)
    assert.equal(stream.mock.callCount(), 1)
    assert.deepEqual(reopened.stats(), { speechCount: 1, speechError: false })
  } finally { reopened.close() }
})

test('Edge 达到上限时保留最近访问的音频，缩小上限会实际释放磁盘', (t) => {
  const { disk, file } = fixture(t, 2)
  let now = Date.now()
  t.mock.method(Date, 'now', () => ++now)
  const mb = 1024 * 1024
  const audio = Buffer.alloc(frame.length * 500, frame)
  const id = (i: number) => audioKey(voice, String(i))
  for (let i = 0; i < 26; i++) disk.put(id(i), audio, disk.generation)
  assert.ok(statSync(file).size > mb)
  assert.deepEqual(disk.get(id(0)), audio)
  disk.resize(1)
  assert.ok(statSync(file).size <= mb)
  assert.equal(disk.get(id(1)), undefined)
  for (let i = 26; i < 75; i++) {
    assert.ok(disk.get(id(0)))
    disk.put(id(i), audio, disk.generation)
    assert.ok(statSync(file).size <= mb)
    assert.ok(disk.get(id(i)))
  }
  assert.equal(disk.stats().speechError, false)
  assert.equal(disk.get(id(25)), undefined)
  assert.deepEqual(disk.get(id(0)), audio)
})

test('清空或关闭 Edge 缓存后，未完成的请求不会把文件重新写回来', async (t) => {
  const { disk, file } = fixture(t)
  const audio = new Readable({ read() {} })
  const stream = mockEdge(t, audio)
  const settings = { speechVoice: '', edgeVoice: voice, disk }
  const first = synthesize('pending', settings)
  const second = synthesize('pending', settings)
  assert.ok(disk.clear())
  audio.push(frame)
  audio.push(null)
  assert.deepEqual((await first).audio, frame)
  assert.deepEqual((await second).audio, frame)
  assert.equal(stream.mock.callCount(), 1)
  assert.equal(existsSync(file), false)
  disk.put('stored', frame, disk.generation)
  assert.ok(existsSync(file))
  disk.resize(0)
  const disabled = disk.generation
  disk.put('disabled', frame, disabled)
  assert.equal(existsSync(file), false)
  disk.resize(10)
  disk.put('late', frame, disabled)
  assert.equal(existsSync(file), false)
  disk.put('new', frame, disk.generation)
  assert.equal(disk.stats().speechCount, 1)
  assert.equal(speechLimit(0), 0)
  assert.equal(speechLimit(-1), 50)
})

test('损坏的 Edge 缓存不影响在线朗读，清空后能重新写入，截断帧不保存', async (t) => {
  const { disk, file } = fixture(t)
  writeFileSync(file, 'not a database')
  mockEdge(t, Readable.from([frame]))
  const result = await synthesize('test corruption', { speechVoice: '', edgeVoice: voice, disk })
  assert.deepEqual(result.audio, frame)
  assert.equal(disk.stats().speechError, true)
  assert.ok(disk.clear())
  disk.put('truncated', Buffer.concat([frame, frame.subarray(0, 100)]), disk.generation)
  assert.equal(existsSync(file), false)
  disk.put('recovered', frame, disk.generation)
  assert.deepEqual(disk.stats(), { speechCount: 1, speechError: false })
})

test('语音缓存路径异常时关闭仍能停写，不删除同名目录或里面的文件', (t) => {
  const { disk, file } = fixture(t)
  mkdirSync(file)
  writeFileSync(join(file, 'keep'), 'keep')
  disk.resize(0)
  assert.equal(disk.enabled, false)
  assert.equal(disk.stats().speechError, true)
  assert.equal(disk.clear(), false)
  assert.equal(readFileSync(join(file, 'keep'), 'utf8'), 'keep')
})

test('存储合计包含日志、配置、两类备份和子目录，清空语音不影响其他数据', async (t) => {
  const { disk, dir, file } = fixture(t)
  mkdirSync(join(dir, 'backups'))
  mkdirSync(join(dir, 'Cache', 'data'), { recursive: true })
  mkdirSync(join(dir, 'packs'))
  for (const [name, size] of Object.entries({
    'packs/starter.json': 20, 'packs/ceelog.json.tmp': 30,
    'learn-english.db': 11, 'learn-english.db-shm': 2, 'learn-english.db-wal': 3,
    'config.json': 4, 'ui-prefs.json': 5, 'backups/daily-2026-12-22.db': 6,
    'backups/manual-1.db': 7, 'backups/manual-2.db': 8, 'Cache/data/other': 9
  })) writeFileSync(join(dir, name), Buffer.alloc(size))
  disk.put('speech', frame, disk.generation)
  const bytes = statSync(file).size
  assert.deepEqual(await getStorageInfo(dir, disk), {
    dataDir: dir, totalBytes: 105 + bytes, dbBytes: 11, dbWalBytes: 5, configBytes: 9,
    bookBytes: 20, bookTempBytes: 30,
    autoBackupBytes: 6, autoBackupCount: 1, manualBackupBytes: 15, manualBackupCount: 2,
    speechCount: 1, speechBytes: bytes, speechError: false, otherBytes: 9, incomplete: false
  })
  assert.ok(disk.clear())
  assert.equal(existsSync(file), false)
  assert.equal((await getStorageInfo(dir, disk)).totalBytes, 105)
})
