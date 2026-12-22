import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { MsEdgeTTS } from 'msedge-tts'
import { edgeVoice } from '../src/shared/speech'
import { desktopVoices, stopSpeechWorker, synthesize } from '../src/main/speech'
import { previewSpeech, takeSpeechPreview } from '../src/main/speech-service'

const draft = { url: 'https://voice.example.invalid/v1/audio/speech', model: 'test-tts', voice: 'voice-id', apiKey: 'test-key' }
const service = { ...draft, id: 'test' }
const mp3 = () => new Response('ID3-mock-audio', { headers: { 'Content-Type': 'audio/mpeg' } })

test('Edge 仅朗读明文，区分英美音色，不在本地预加载时联网', async (t) => {
  t.after(stopSpeechWorker)
  const setup = t.mock.method(MsEdgeTTS.prototype, 'setMetadata', async () => {})
  const stream = t.mock.method(MsEdgeTTS.prototype, 'toStream', () => ({
    audioStream: Readable.from([Buffer.from([0xff, 0xf3, 0x64, 0xc4]), Buffer.alloc(140)]), metadataStream: null
  }))
  t.mock.method(MsEdgeTTS.prototype, 'close', () => {})
  const settings = { speechVoice: '', edgeVoice: edgeVoice('unknown') }
  await synthesize('local', settings, true)
  assert.equal(setup.mock.callCount(), 0)
  const first = await synthesize('A & <B>', settings)
  assert.equal(first.mime, 'audio/mpeg')
  assert.equal(stream.mock.calls[0].arguments[0], 'A &amp; &lt;B&gt;')
  assert.equal(setup.mock.calls[0].arguments[0], 'en-US-AriaNeural')
  assert.equal(await synthesize('A & <B>', settings), first)
  await synthesize('A & <B>', { ...settings, edgeVoice: 'en-GB-HollieNeural' })
  assert.equal(setup.mock.calls[1].arguments[0], 'en-GB-HollieNeural')
  assert.equal(stream.mock.callCount(), 2)
})

test('Edge 断网或空响应时退回离线语音，不将失败记为成功', async (t) => {
  t.after(stopSpeechWorker)
  const setup = t.mock.method(MsEdgeTTS.prototype, 'setMetadata', async () => {})
  setup.mock.mockImplementationOnce(async () => { throw new Error('offline') })
  t.mock.method(MsEdgeTTS.prototype, 'toStream', () => ({ audioStream: Readable.from([]), metadataStream: null }))
  t.mock.method(MsEdgeTTS.prototype, 'close', () => {})
  const settings = { speechVoice: '', edgeVoice: edgeVoice('en-US-GuyNeural') }
  assert.equal((await synthesize('fallback', settings)).fallback, true)
  assert.equal((await synthesize('fallback', settings)).fallback, true)
  assert.equal(setup.mock.callCount(), 2)
})

test('Windows 本地英文音色可生成和复用 WAV', { skip: process.platform !== 'win32' }, async (t) => {
  t.after(stopSpeechWorker)
  const voices = await desktopVoices()
  if (!voices.length) return t.skip('没有已安装的英文桌面语音')
  const settings = { speechVoice: voices[0] }
  const first = await synthesize('meticulous', settings)
  assert.ok(first.audio)
  assert.equal(Buffer.from(first.audio).toString('ascii', 0, 4), 'RIFF')
  assert.equal(await synthesize('meticulous', settings), first)
})

test('旧聊天配置及本地预加载均不会把词条发往上游', async (t) => {
  t.after(stopSpeechWorker)
  const legacy = { providers: [{ id: 'tts', baseURL: 'https://example.invalid', apiKey: 'chat-key' }],
    speechProviderId: 'tts', speechVoice: 'nova', speechModel: 'tts-1' }
  const mock = t.mock.method(globalThis, 'fetch', async () => mp3())
  await synthesize('privacy', legacy)
  await synthesize('another', { speechVoice: '', service }, true)
  assert.equal(mock.mock.callCount(), 0)
})

test('试听只发固定样句且不回传密钥，修改服务后必须重新试听', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => mp3())
  const result = await previewSpeech(draft)
  assert.equal(result.ok, true)
  assert.equal('apiKey' in result.service, false)
  const [url, init] = mock.mock.calls[0].arguments
  assert.equal(String(url), draft.url)
  assert.equal(init?.redirect, 'manual')
  assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-key')
  assert.deepEqual(JSON.parse(String(init?.body)), {
    model: draft.model, input: 'Every day is a fresh start.', voice: draft.voice, response_format: 'mp3'
  })
  for (const field of ['id', 'url', 'model', 'voice']) {
    assert.throws(() => takeSpeechPreview({ ...result.service, [field]: 'changed' }), /重新试听/)
  }
  assert.deepEqual(takeSpeechPreview(result.service), { ...draft, id: result.service.id })
  assert.throws(() => takeSpeechPreview(result.service), /重新试听/)
})

test('连续更改配置试听，旧响应晚到不能覆盖新结果', async (t) => {
  const slow = Promise.withResolvers<Response>()
  const mock = t.mock.method(globalThis, 'fetch', async () => mp3())
  mock.mock.mockImplementationOnce(() => slow.promise)
  const first = previewSpeech(draft)
  const latest = await previewSpeech({ ...draft, voice: 'another' })
  slow.resolve(mp3())
  assert.equal((await first).ok, false)
  assert.equal(latest.ok, true)
  assert.equal(takeSpeechPreview(latest.service)?.voice, 'another')
})

test('试听拒绝不安全地址、网页、伪音频和鉴权错误，不播放本机兜底', async (t) => {
  const replies = [
    new Response('<html>error</html>', { headers: { 'Content-Type': 'text/html' } }),
    new Response('<html>error</html>', { headers: { 'Content-Type': 'audio/mpeg' } }),
    new Response('private error', { status: 401 }),
    new Response(null, { status: 302, headers: { location: 'https://example.invalid' } })
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => replies.shift()!)
  for (const url of ['http://voice.example.invalid', 'https://user:pwd@example.invalid', 'https://example.invalid/?key=secret']) {
    assert.equal((await previewSpeech({ ...draft, url })).ok, false)
  }
  assert.equal(mock.mock.callCount(), 0)
  for (let i = 0; i < 4; i++) {
    const result = await previewSpeech(draft)
    assert.equal(result.ok, false)
    assert.doesNotMatch(result.message, /private error|test-key/)
  }
  assert.equal(mock.mock.callCount(), 4)
  assert.throws(() => takeSpeechPreview(service), /重新试听/)
})

test('明确启用独立语音服务后，同一词条并发朗读复用请求', async (t) => {
  const settings = { speechVoice: '', service }
  const mock = t.mock.method(globalThis, 'fetch', async () => mp3())
  await Promise.all([synthesize('test', settings), synthesize('**test**', settings)])
  assert.equal(mock.mock.callCount(), 1)
})

test('线上失败时尝试系统语音，恢复后可重试，离线结果不冒充线上缓存', async (t) => {
  t.after(stopSpeechWorker)
  const settings = { speechVoice: '', service }
  const mock = t.mock.method(globalThis, 'fetch', async () => mp3())
  mock.mock.mockImplementationOnce(async () => new Response('unavailable', { status: 503 }))
  assert.equal((await synthesize('retry', settings)).fallback, true)
  assert.equal((await synthesize('retry', settings)).mime, 'audio/mpeg')
  assert.equal(mock.mock.callCount(), 2)
})
