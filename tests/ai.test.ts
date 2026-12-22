import test from 'node:test'
import assert from 'node:assert/strict'
import { streamChat } from '../src/main/ai'

const opts = {
  model: 'mock', messages: [],
  provider: { id: 'mock', name: 'mock', apiKey: '', baseURL: 'https://example.invalid', chatModel: 'mock' }
}

async function collect(): Promise<string> {
  let value = ''
  for await (const chunk of streamChat(opts)) value += chunk
  return value
}

const line = 'data: {"choices":[{"delta":{"content":"测试"}}]}\n'

test('流式回答能跨 UTF-8 字符分块拼接，兼容末尾没有换行', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(ctrl) {
      for (const byte of Buffer.from(line + 'data: [DONE]')) ctrl.enqueue(Uint8Array.of(byte))
      ctrl.close()
    }
  })))
  assert.equal(await collect(), '测试')
})

test('异常断流、模型截断不会作为成功返回；没有 DONE 但有 stop 仍兼容', async (t) => {
  let tail = ''
  t.mock.method(globalThis, 'fetch', async () => new Response(line + tail))
  await assert.rejects(collect, /意外中断/)
  tail = 'data: {"choices":[{"finish_reason":"length"}]}\ndata: [DONE]'
  await assert.rejects(collect, /未完成/)
  tail = 'data: {"choices":[{"finish_reason":"stop"}]}'
  assert.equal(await collect(), '测试')
})
