import test from 'node:test'
import assert from 'node:assert/strict'
import type { AppSettings } from '../src/shared/types'
import { desktopVoices, stopSpeechWorker, synthesize } from '../src/main/speech'

test('Windows 本地英文音色可生成和复用 WAV', { skip: process.platform !== 'win32' }, async (t) => {
  t.after(stopSpeechWorker)
  const voices = await desktopVoices()
  if (!voices.length) return t.skip('没有已安装的英文桌面语音')
  const settings = { providers: [], speechVoice: voices[0] } as unknown as AppSettings
  const first = await synthesize('meticulous', settings)
  assert.ok(first.audio)
  assert.equal(Buffer.from(first.audio).toString('ascii', 0, 4), 'RIFF')
  assert.equal(await synthesize('meticulous', settings), first)
})

test('已明确选择在线音色时，同一词条并发朗读复用请求', async (t) => {
  const settings = { providers: [{ id: 'tts', baseURL: 'https://example.invalid' }], speechProviderId: 'tts',
    speechVoice: 'nova', speechModel: 'tts-1' } as AppSettings
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response('mp3'))
  await Promise.all([synthesize('test', settings), synthesize('**test**', settings)])
  assert.equal(mock.mock.callCount(), 1)
})
