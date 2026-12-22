import type { ProviderConfig, ThinkingMode } from './types'

type Format = Exclude<ThinkingMode, 'auto'> | 'routerLow'
type Provider = Pick<ProviderConfig, 'baseURL' | 'thinkingMode' | 'disableThinking'>

// 同一模型经百炼或 OpenRouter 调用时，不能照搬原厂的 Chat Completions 参数。
function service(baseURL: string): string {
  const host = URL.parse(baseURL)?.hostname.toLowerCase() ?? ''
  if (host === 'api.openai.com') return 'OpenAI'
  if (host === 'api.deepseek.com') return 'DeepSeek'
  if (['api.moonshot.cn', 'api.moonshot.ai', 'api.kimi.com'].includes(host)) return 'Kimi'
  if (['open.bigmodel.cn', 'api.z.ai'].includes(host)) return '智谱'
  if (/^ark[.][a-z0-9-]+[.]volces[.]com$/.test(host)) return '火山方舟'
  if (/^dashscope(?:-intl|-us)?[.]aliyuncs[.]com$/.test(host)) return '百炼'
  if (['api.siliconflow.cn', 'api.siliconflow.com'].includes(host)) return '硅基流动'
  if (host === 'openrouter.ai') return 'OpenRouter'
  if (host === 'generativelanguage.googleapis.com') return 'Gemini'
  return ''
}

export function thinkingMode(provider: Provider): ThinkingMode {
  if (provider.thinkingMode) return provider.thinkingMode
  if (provider.disableThinking === false) return 'default'
  // 老版自建网关显式启用过的字段继续生效。
  if (provider.disableThinking && !service(provider.baseURL)) return 'thinking'
  return 'auto'
}

// 仅对已知的 Chat Completions 型号匹配，不能从主版本号推断能力（如 GPT-6 Sol 和 Astra）。
const supportsNone = new Set([
  'gpt-5.1', 'gpt-5.2', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.5',
  'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-6-sol', 'gpt-6-luna', 'gpt-6.1-terra'
])
const supportsLow = new Set([
  'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.3-astra',
  'gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'o1', 'o3', 'o3-mini', 'o4-mini'
])

function autoFormat(host: string, model: string): Format {
  const id = model.split('/').at(-1)!.split(':')[0]
  const glmFixed = /^glm-5[.-][34](?:-|$)/.test(id)
  const glm = !glmFixed && /^glm-(?:4[.-][567]v?|5(?:[.-][12]|v)?)(?:-|$)/.test(id)
  const deepseek = /^deepseek-(?:flash|v4(?:[.-]1)?-(?:flash|pro)|v3[.]2)(?:-|$)/.test(id)
  const kimi = /^kimi-k2[.][56](?:-|$)/.test(id)
  const kimiFixed = /^kimi-k3(?:[.]1)?(?:-|$)/.test(id)
  const seed = /^(?:doubao-seed-(?:1[.-][68]|2[.-][0-2]|evolving|character)|coze-2-2-turbo)(?:-|$)/.test(id)
  const qwen = /^qwen(?:3(?:[.][5-8])?|4|-(?:plus|flash|turbo))(-|$)/.test(id) &&
    !/(?:thinking|instruct|omni|coder|embedding|reranker|3[.]8-2[.]4t|3[.]7-max-(?:preview|2026-05-17))/.test(id)
  const gpt = id.replace(/-[0-9]{4}-[0-9]{2}-[0-9]{2}$/, '')
  const gptOff = supportsNone.has(gpt)
  const gptLow = supportsLow.has(gpt)
  switch (host) {
    case 'OpenAI': return gptOff ? 'reasoning_effort' : gptLow ? 'low' : 'default'
    case 'DeepSeek': return deepseek ? 'thinking' : 'default'
    case 'Kimi': return kimi ? 'thinking' : kimiFixed ? 'low' : 'default'
    case '智谱': return glmFixed ? 'low' : glm ? 'thinking' : 'default'
    case '火山方舟': return seed || glm || deepseek ? 'thinking' : 'default'
    case '百炼':
      if (model.startsWith('kimi/') && kimiFixed) return 'default'
      if (glmFixed) return 'low'
      return qwen || glm || deepseek || kimi || kimiFixed ? 'enable_thinking' : 'default'
    case '硅基流动': return qwen || glm || deepseek || kimi ? 'enable_thinking' : 'default'
    case 'OpenRouter':
      if (gptLow || kimiFixed || glmFixed) return 'routerLow'
      return gptOff || qwen || seed || glm || deepseek || kimi ? 'reasoning' : 'default'
    case 'Gemini':
      if (/^gemini-2[.]5-flash(?:-|$)/.test(id)) return 'reasoning_effort'
      return /^gemini-(?:3(?:[.]1)?-|4-|helium)/.test(id) ? 'low' : 'default'
    default: return 'default'
  }
}

const fields = {
  default: {},
  thinking: { thinking: { type: 'disabled' } },
  enable_thinking: { enable_thinking: false },
  reasoning_effort: { reasoning_effort: 'none' },
  low: { reasoning_effort: 'low' },
  reasoning: { reasoning: { effort: 'none' } },
  routerLow: { reasoning: { effort: 'low' } }
} as const

export function thinkingPlan(provider: Provider, model: string) {
  const host = service(provider.baseURL)
  const id = model.trim().toLowerCase()
  const mode = thinkingMode(provider)
  const format = mode === 'auto' ? autoFormat(host, id) : mode
  const openaiReasoner = host === 'OpenAI' && /^(?:gpt-[56]|o[134])(?:[.-]|$)/.test(id)
  const fixedTemperature = openaiReasoner || (host === 'Kimi' && /^kimi-k(?:2[.][567]|3)/.test(id))
  return {
    host, format, params: fields[format] ?? fields.default, fixedTemperature,
    tokenField: openaiReasoner ? 'max_completion_tokens' : 'max_tokens'
  }
}
