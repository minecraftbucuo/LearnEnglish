// OpenAI 兼容 Chat Completions 客户端（SSE 流式）
import type { ModelListResult, ProviderConfig, ProviderConnection } from '@shared/types'
import { thinkingPlan } from '@shared/thinking'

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

/** 仅请求用户给定的接口，不跟随重定向，也不把上游的原始错误或凭据返回界面。 */
export async function listProviderModels({ baseURL, apiKey }: ProviderConnection): Promise<ModelListResult> {
  const fail = (message: string): ModelListResult => ({ ok: false, message })
  if (!apiKey.trim()) return fail('请填写 API Key。')
  const url = URL.parse(baseURL.trim())
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    return fail('请填写不含账号、参数和片段的 HTTP 或 HTTPS 接口地址。')
  }
  url.pathname = trimBaseURL(url.pathname) + '/models'
  const signal = AbortSignal.timeout(12_000)
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey.trim()}` },
      redirect: 'manual', signal
    })
    if (!res.ok) {
      void res.body?.cancel().catch(() => {})
      if (res.status === 401 || res.status === 403) return fail('无法访问模型列表，请检查 API Key 和权限。')
      if (res.status === 404 || res.status === 405) return fail('接口地址不正确或服务不支持 /models，可手动填写。')
      if (res.status === 429) return fail('请求过于频繁，请稍后重试。')
      if (res.status >= 300 && res.status < 400) return fail('接口发生重定向，请直接填写目标地址。')
      return fail(`获取模型失败（HTTP ${res.status}），请稍后重试。`)
    }
    const json = await res.json() as { data?: unknown; models?: unknown } | null
    const rows: unknown = Array.isArray(json) ? json : json?.data ?? json?.models
    if (!Array.isArray(rows)) return fail('无法识别返回的模型列表，可手动填写。')
    const ids = new Set<string>()
    for (const item of rows) {
      const id = typeof item === 'string' ? item : item?.id ?? item?.name
      if (typeof id === 'string' && id.trim()) ids.add(id.trim())
    }
    if (!ids.size) return fail('未获取到可用模型，可手动填写。')
    return { ok: true, models: Array.from(ids).sort() }
  } catch (error) {
    if (signal.aborted) return fail('获取模型超时，请重试。')
    if (error instanceof SyntaxError) return fail('接口未返回有效的 JSON，请检查 Base URL。')
    return fail('无法连接服务，请检查网络和 Base URL。')
  }
}

// 只有明确拒绝请求字段才回退，不能把模型名、历史消息里的 thinking 误当成参数错误。
function rejectsParameter(text: string, field: string): boolean {
  let message = text
  try {
    const json = JSON.parse(text)
    const err = json?.error ?? json
    if (err?.param && typeof err.param === 'string') return err.param.split('.')[0] === field
    if (Array.isArray(err?.detail)) {
      return err.detail.some((item: { loc?: string[] }) => item?.loc?.[0] === 'body' && item.loc[1] === field)
    }
    message = [err?.message, err?.detail, typeof err === 'string' && err].join(' ')
  } catch { /* 有些网关只返回纯文本 */ }
  return new RegExp(`(?:^|[^a-z0-9_/-])${field}(?:$|[^a-z0-9_/-])`, 'i').test(message) &&
    /unsupported|not (?:supported|allowed|permitted)|does not support|unknown|unexpected|unrecognized|invalid (?:parameter|value|field)|extra inputs|only supports|must be|不支持|不允许|无效|非法|未知参数|只能为|不能关闭/i.test(message)
}

interface ChatRequest {
  provider: ProviderConfig
  model: string
  messages: ChatMessage[]
  signal: AbortSignal
  temperature: number
  stream?: boolean
  maxTokens?: number
}

async function postChat({ provider, model, messages, signal, temperature, stream, maxTokens }: ChatRequest) {
  const plan = thinkingPlan(provider, model)
  const common = {
    model, messages,
    ...(stream ? { stream: true } : {}),
    ...(plan.fixedTemperature ? {} : { temperature }),
    ...(maxTokens === undefined ? {} : { [plan.tokenField]: maxTokens })
  }
  const send = (params: object) => fetch(`${trimBaseURL(provider.baseURL)}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}` },
    body: JSON.stringify({ ...common, ...params }), signal
  })
  const field = Object.keys(plan.params)[0]
  const res = await send(plan.params)
  if (field && (res.status === 400 || res.status === 422)) {
    const error = await res.text()
    if (rejectsParameter(error, field)) {
      signal.throwIfAborted()
      console.log(`[ai] 服务拒绝 ${field}，改用服务默认参数重试`)
      return { res: await send({}), fallback: true }
    }
    return { res: new Response(error, { status: res.status }), fallback: false }
  }
  return { res, fallback: false }
}

/** 流式对话，逐段 yield 增量文本 */
export async function* streamChat(opts: StreamOptions): AsyncGenerator<string> {
  const timeout = AbortSignal.timeout(90_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  const t0 = Date.now()
  const { res } = await postChat({ ...opts, signal, temperature: opts.temperature ?? 0.2, stream: true })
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
  const { res } = await postChat({
    provider, model, messages, temperature: 0.3, maxTokens, signal: AbortSignal.timeout(60_000)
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
  const started = Date.now()
  try {
    const { res, fallback } = await postChat({
      provider, model, messages: [{ role: 'user', content: '请只回复两个字：成功' }],
      temperature: 0, maxTokens: 256, signal: AbortSignal.timeout(20_000)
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
    const result = content.trim().slice(0, 20)
    const message = result ? `连接成功（${result}）` : '连接成功，未返回正文'
    return { ok: true, message: message + (fallback ? '，推理参数被拒绝，已回退服务默认' : ''), latencyMs }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}
