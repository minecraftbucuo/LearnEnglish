import test from 'node:test'
import assert from 'node:assert/strict'
import { thinkingMode, thinkingPlan } from '../src/shared/thinking'
import { chatOnce, streamChat, testProvider } from '../src/main/ai'
import type { ProviderConfig } from '../src/shared/types'

const provider: ProviderConfig = {
  id: 'test', name: '任意名称', baseURL: 'https://open.bigmodel.cn/api/paas/v4',
  chatModel: 'glm-5.2', visionModel: 'glm-5.4', apiKey: 'dummy', thinkingMode: 'auto'
}

test('同一模型区分直连、百炼、OpenRouter 和未知网关，不根据显示名或 URL 子串猜测', () => {
  const model = 'glm-5.2'
  const params = (baseURL: string) => thinkingPlan({ baseURL }, model).params
  assert.deepEqual(params(provider.baseURL), { thinking: { type: 'disabled' } })
  assert.deepEqual(params('https://dashscope.aliyuncs.com/compatible-mode/v1'), { enable_thinking: false })
  assert.deepEqual(params('https://openrouter.ai/api/v1'), { reasoning: { effort: 'none' } })
  assert.deepEqual(params('https://open.bigmodel.cn.example.invalid/v1'), {})
  assert.deepEqual(params('https://example.invalid/api.openai.com/'), {})
  assert.deepEqual(params(''), {})
})

test('识别可关闭、低强度和只支持默认模式的模型', () => {
  const cases = [
    ['api.deepseek.com', 'deepseek-flash', 'thinking'],
    ['api.deepseek.com', 'deepseek-reasoner', 'default'],
    ['api.moonshot.cn', 'kimi-k2.6', 'thinking'],
    ['api.moonshot.cn', 'kimi-k2.7-code', 'default'],
    ['api.moonshot.ai', 'kimi-k3.1-pro', 'low'],
    ['api.openai.com', 'gpt-5.4-2026-03-05', 'reasoning_effort'],
    ['api.openai.com', 'gpt-6-astra', 'low'],
    ['api.openai.com', 'gpt-6-sol', 'reasoning_effort'],
    ['api.openai.com', 'gpt-4o', 'default'],
    ['api.openai.com', 'gpt-5.2-pro', 'default'],
    ['api.z.ai', 'glm-5.3-flash', 'low'],
    ['open.bigmodel.cn', 'glm-4.5v', 'thinking'],
    ['ark.cn-beijing.volces.com', 'doubao-seed-2-0-mini-260428', 'thinking'],
    ['ark.cn-beijing.volces.com', 'glm-5-4-261123', 'default'],
    ['ark.cn-beijing.volces.com', 'ep-20260101-abc', 'default'],
    ['dashscope-intl.aliyuncs.com', 'qwen3.5-plus', 'enable_thinking'],
    ['dashscope.aliyuncs.com', 'kimi/kimi-k3.1-pro', 'default'],
    ['api.siliconflow.cn', 'Qwen/Qwen3-32B', 'enable_thinking'],
    ['api.siliconflow.cn', 'Qwen/Qwen3-235B-A22B-Thinking-2507', 'default'],
    ['generativelanguage.googleapis.com', 'gemini-2.5-flash', 'reasoning_effort'],
    ['openrouter.ai', 'openai/gpt-6-astra', 'routerLow']
  ]
  for (const [site, model, expected] of cases) {
    assert.equal(thinkingPlan({ baseURL: 'https://' + site + '/v1' }, model).format, expected, model)
  }
})

test('迁移旧开关；手动指定和跟随默认都优先于自动识别', () => {
  assert.equal(thinkingMode({ baseURL: provider.baseURL, disableThinking: false }), 'default')
  assert.equal(thinkingMode({ baseURL: provider.baseURL, disableThinking: true }), 'auto')
  assert.equal(thinkingMode({ baseURL: 'http://localhost:8080', disableThinking: true }), 'thinking')
  assert.deepEqual(thinkingPlan({ ...provider, thinkingMode: 'default' }, provider.chatModel).params, {})
  assert.deepEqual(thinkingPlan({ ...provider, thinkingMode: 'enable_thinking' }, 'unknown').params, { enable_thinking: false })
})

const ok = () => Response.json({ choices: [{ message: { content: '成功' } }] })
const sse = () => new Response('data: {"choices":[{"delta":{"content":"成功"}}]}\ndata: [DONE]\n')
const read = async (config: ProviderConfig) => {
  let text = ''
  for await (const delta of streamChat({ provider: config, model: config.chatModel, messages: [] })) text += delta
  return text
}

test('按实际调用模型选择参数，不给固定温度的模型强传 temperature', async (t) => {
  const bodies: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    bodies.push(body)
    return body.stream ? sse() : ok()
  })
  assert.equal(await read(provider), '成功')
  assert.equal((await testProvider(provider, true)).ok, true)
  await chatOnce({ ...provider, baseURL: 'https://api.openai.com/v1' }, 'gpt-5.4', [])
  await chatOnce({ ...provider, baseURL: 'https://api.moonshot.cn/v1' }, 'kimi-k3', [])
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' })
  assert.equal(bodies[1].reasoning_effort, 'low')
  assert.equal(bodies[1].thinking, undefined)
  assert.equal(bodies[2].reasoning_effort, 'none')
  assert.equal(bodies[2].max_completion_tokens, 400)
  assert.equal(bodies[2].max_tokens, undefined)
  assert.equal(bodies[2].temperature, undefined)
  assert.equal(bodies[3].temperature, undefined)
  assert.equal(bodies[3].reasoning_effort, 'low')
})

test('流式、非流式与连通性测试在推理参数被拒时各回退一次', async (t) => {
  const bodies: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    bodies.push(body)
    if (body.thinking) return Response.json({ error: { param: 'thinking.type', message: '不允许' } }, { status: 400 })
    return body.stream ? sse() : ok()
  })
  assert.equal(await read(provider), '成功')
  assert.equal(await chatOnce(provider, provider.chatModel, []), '成功')
  assert.match((await testProvider(provider)).message, /回退/)
  assert.equal(bodies.length, 6)
  for (let i = 0; i < bodies.length; i += 2) {
    const { thinking, ...common } = bodies[i]
    assert.deepEqual(thinking, { type: 'disabled' })
    assert.deepEqual(bodies[i + 1], common)
  }
})

test('权限、限流、服务错误或模型错误不重发；明确参数错误最多重试一次', async (t) => {
  let status = 400
  let message = 'unknown model thinking-2026'
  const post = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message } }, { status }))
  await assert.rejects(read(provider))
  message = 'unsupported parameter: thinking'
  for (status of [401, 403, 429, 500]) await assert.rejects(read(provider))
  assert.equal(post.mock.callCount(), 5)
  status = 422
  await assert.rejects(read(provider))
  assert.equal(post.mock.callCount(), 7)
})

test('仅移除被拒的字段，取消和跟随服务默认时均不重发', async (t) => {
  const ctrl = new AbortController()
  const post = t.mock.method(globalThis, 'fetch', async () => {
    ctrl.abort()
    return Response.json({ error: { message: 'unsupported parameter thinking' } }, { status: 400 })
  })
  const stream = streamChat({ provider, model: provider.chatModel, messages: [], signal: ctrl.signal })
  await assert.rejects(stream.next(), { name: 'AbortError' })
  await assert.rejects(read({ ...provider, thinkingMode: 'default' }))
  assert.equal(post.mock.callCount(), 2)
})
