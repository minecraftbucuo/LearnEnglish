// OpenAI 兼容 Chat Completions 客户端（SSE 流式）
import type { ProviderConfig } from '@shared/types'

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ChatContentPart[]
}

export interface StreamOptions {
  provider: ProviderConfig
  model: string
  messages: ChatMessage[]
  signal?: AbortSignal
  temperature?: number
}

function trimBaseURL(baseURL: string): string {
  return baseURL.replace(/\/+$/, '')
}

function buildBody(opts: StreamOptions, withThinking: boolean): string {
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    stream: true,
    temperature: opts.temperature ?? 0.2
  }
  if (withThinking && opts.provider.disableThinking) {
    // 火山方舟 / 智谱：关闭深度思考，大幅降低首字延迟
    body.thinking = { type: 'disabled' }
  }
  return JSON.stringify(body)
}

/** 流式对话，逐段 yield 增量文本 */
export async function* streamChat(opts: StreamOptions): AsyncGenerator<string> {
  const url = `${trimBaseURL(opts.provider.baseURL)}/chat/completions`
  const timeout = AbortSignal.timeout(90_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  const t0 = Date.now()
  let res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.provider.apiKey}`
    },
    body: buildBody(opts, true),
    signal
  })
  // 个别供应商不认识 thinking 参数会返回 4xx：自动去掉该参数重试一次
  if (!res.ok && opts.provider.disableThinking) {
    const errBody = await res.text().catch(() => '')
    if (/thinking/i.test(errBody)) {
      console.log('[ai] 服务商不支持 thinking 参数，去掉后重试')
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opts.provider.apiKey}`
        },
        body: buildBody(opts, false),
        signal
      })
    } else {
      res = new Response(errBody, { status: res.status, statusText: res.statusText })
    }
  }
  console.log(`[ai] HTTP ${res.status} 建连+响应头 ${Date.now() - t0}ms (${opts.model})`)

  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 500)
    let msg = `API 返回 ${res.status}`
    try {
      const j = JSON.parse(body)
      if (j.error?.message) msg += `：${j.error.message}`
      else if (j.message) msg += `：${j.message}`
      else msg += `：${body}`
    } catch {
      if (body) msg += `：${body}`
    }
    throw new Error(msg)
  }
  if (!res.body) throw new Error('API 未返回数据流')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let finished = false
  while (true) {
    const { done, value } = await reader.read()
    // 兼容末条事件没有换行、只返回 finish_reason 的服务，但拒绝无结束标志的残缺回复。
    buf += done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') {
        await reader.cancel().catch(() => {})
        return
      }
      if (!payload) continue
      const j = JSON.parse(payload)
      if (j.error) throw new Error(j.error.message ?? 'API 流式返回错误')
      const choice = j.choices?.[0]
      if (choice?.finish_reason === 'length' || choice?.finish_reason === 'content_filter') {
        throw new Error('模型未完成回答，原讲解已保留。')
      }
      if (choice?.finish_reason === 'stop') finished = true
      const delta = choice?.delta?.content
      if (typeof delta === 'string' && delta) yield delta
    }
    if (done) break
  }
  if (!finished) throw new Error('回答意外中断，原讲解已保留，请重试。')
}

/** 非流式单轮问答（生词本追问等短交互用） */
export async function chatOnce(
  provider: ProviderConfig,
  model: string,
  messages: ChatMessage[],
  maxTokens = 400
): Promise<string> {
  const url = `${trimBaseURL(provider.baseURL)}/chat/completions`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${provider.apiKey}`
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.3,
      max_tokens: maxTokens,
      ...(provider.disableThinking ? { thinking: { type: 'disabled' } } : {})
    }),
    signal: AbortSignal.timeout(60_000)
  })
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 300)
    throw new Error(`API ${res.status}：${body || '请求失败'}`)
  }
  const j = (await res.json()) as {
    choices?: { message?: { content?: string } }[]
    error?: { message?: string }
  }
  if (j.error) throw new Error(j.error.message ?? 'API 错误')
  return j.choices?.[0]?.message?.content ?? ''
}

/** 非流式连通性测试 */
export async function testProvider(
  provider: ProviderConfig,
  useVision = false
): Promise<{ ok: boolean; message: string; latencyMs?: number }> {
  const model = useVision ? provider.visionModel : provider.chatModel
  if (!model) return { ok: false, message: '未填写模型名' }
  const url = `${trimBaseURL(provider.baseURL)}/chat/completions`
  const started = Date.now()
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: '请只回复两个字：成功' }],
        max_tokens: 16,
        temperature: 0,
        ...(provider.disableThinking ? { thinking: { type: 'disabled' } } : {})
      }),
      signal: AbortSignal.timeout(20_000)
    })
    const latencyMs = Date.now() - started
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 300)
      return { ok: false, message: `HTTP ${res.status}: ${body}` }
    }
    const j = (await res.json()) as {
      choices?: { message?: { content?: string } }[]
      error?: { message?: string }
    }
    if (j.error) return { ok: false, message: j.error.message ?? 'API 错误' }
    const content = j.choices?.[0]?.message?.content ?? ''
    return { ok: true, message: `连接成功（${content.trim().slice(0, 20)}）`, latencyMs }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}
