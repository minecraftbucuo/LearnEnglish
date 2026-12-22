import { randomUUID } from 'node:crypto'
import type { SpeechDraft, SpeechPreview, SpeechService } from '@shared/types'

export type SavedSpeechService = SpeechService & { apiKey: string }

class SpeechServiceError extends Error {}

export function validSpeechService(service: SavedSpeechService | null): SavedSpeechService | null {
  if (!service || !service.id || !service.model || !service.voice || !speechURL(service.url)) return null
  return service
}

export function publicSpeechService({ id, url, model, voice }: SavedSpeechService): SpeechService {
  return { id, url, model, voice }
}

function speechURL(address: string): URL | null {
  const url = URL.parse(address)
  if (!url || url.username || url.password || url.search || url.hash) return null
  if (url.protocol === 'https:') return url
  if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url
  return null
}

const maxBytes = 8 * 1024 * 1024

export async function requestSpeech(service: SavedSpeechService, input: string): Promise<Uint8Array> {
  const { apiKey, model, voice } = service
  const url = speechURL(service.url)
  if (!url || !model || !voice) throw new SpeechServiceError('请检查语音接口地址、模型和音色。')
  const result = await fetch(url, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(6000),
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}) },
    body: JSON.stringify({ model, input, voice, response_format: 'mp3' })
  })
  const type = result.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (!result.ok || !result.body || !['audio/mpeg', 'audio/mp3', 'application/octet-stream'].includes(type ?? '')) {
    void result.body?.cancel().catch(() => {})
    if ([401, 403].includes(result.status)) throw new SpeechServiceError('请检查语音服务的 API Key 和权限。')
    if (!result.ok) throw new SpeechServiceError(`语音接口请求失败（HTTP ${result.status}）。`)
    throw new SpeechServiceError('语音接口没有返回 MP3 音频。')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of result.body) {
    size += chunk.length
    if (size > maxBytes) throw new SpeechServiceError('语音响应过大。')
    chunks.push(chunk)
  }
  const audio = Buffer.concat(chunks)
  // 有些网关即使返回错误页也会标注为音频。实际解码和播放由 Chromium 试听确认。
  if (size < 10 || (audio.toString('ascii', 0, 3) !== 'ID3' && !(audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0))) {
    throw new SpeechServiceError('语音接口返回的音频格式不正确。')
  }
  return audio
}

// 试听只使用固定文本；主进程保留待启用的配置，设置页只拿到不含密钥的引用。
let preview: SavedSpeechService | undefined
let expiry: NodeJS.Timeout | undefined
let sequence = 0

function resetPreview(): void {
  sequence++
  clearTimeout(expiry)
  preview = undefined
}

export async function previewSpeech(draft: SpeechDraft): Promise<SpeechPreview> {
  resetPreview()
  const request = sequence
  const url = speechURL(draft.url.trim())
  if (!url) return { ok: false, message: '请填写不含账号和参数的 HTTPS 地址。本机服务可使用 HTTP。' }
  const service = {
    id: randomUUID(), url: url.href, apiKey: draft.apiKey.trim(), model: draft.model.trim(), voice: draft.voice.trim()
  }
  try {
    const audio = await requestSpeech(service, 'Every day is a fresh start.')
    if (request !== sequence) return { ok: false, message: '本次试听已取消。' }
    preview = service
    expiry = setTimeout(resetPreview, 5 * 60_000).unref()
    return { ok: true, service: publicSpeechService(service), audio }
  } catch (error) {
    const message = error instanceof SpeechServiceError ? error.message : '无法连接语音接口，请检查地址和网络。'
    return { ok: false, message }
  }
}

export function takeSpeechPreview(request: SpeechService | null): SavedSpeechService | null {
  const service = preview
  if (request && (!service || request.id !== service.id || request.url !== service.url ||
      request.voice !== service.voice || request.model !== service.model)) {
    throw new Error('语音配置已变更或试听已过期，请重新试听。')
  }
  resetPreview()
  return request ? service! : null
}
