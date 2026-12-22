import test from 'node:test'
import assert from 'node:assert/strict'
import { listProviderModels, streamChat } from '../src/main/ai'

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

const connection = { baseURL: ' https://example.invalid/service/v1/// ', apiKey: ' mock-key ' }

test('按当前供应商的地址获取模型，去重、保留完整模型 ID，兼容网关列表', async (t) => {
  const bodies = [
    { data: [{ id: 'vendor/chat' }, { id: 'a' }, null, { id: 'a ' }, { id: 1 }, { id: '' }] },
    { models: [{ name: 'a' }, { name: 'vendor/chat' }] }, ['vendor/chat', 'a']
  ]
  const get = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.href, 'https://example.invalid/service/v1/models')
    assert.equal(init.method ?? 'GET', 'GET')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer mock-key')
    assert.equal(init.redirect, 'manual')
    return Response.json(bodies.shift())
  })
  while (bodies.length) {
    assert.deepEqual(await listProviderModels(connection), { ok: true, models: ['a', 'vendor/chat'] })
  }
  for (const baseURL of ['file:///api', 'https://user@example.invalid/api', 'not a URL']) {
    assert.equal((await listProviderModels({ ...connection, baseURL })).ok, false)
  }
  assert.equal(get.mock.callCount(), 3)
})

test('模型列表请求失败时给出可用提示，不透传服务端返回的凭据', async (t) => {
  const responses = [new Response('mock-key', { status: 401 }), new Response('', { status: 404 }),
    new Response('<html>mock-key</html>'), Response.json({ data: [] }), new Response('', { status: 307 })]
  t.mock.method(globalThis, 'fetch', async () => responses.shift())
  for (const pattern of [/权限/, /不支持/, /JSON/, /未获取/, /重定向/]) {
    const result = await listProviderModels(connection)
    assert.equal(result.ok, false)
    assert.match(result.message, pattern)
    assert.doesNotMatch(result.message, /mock-key/)
  }
})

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
