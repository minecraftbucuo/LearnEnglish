import type { MsEdgeTTS } from 'msedge-tts'
import type { EdgeVoice } from '@shared/speech'

// 仅复用已完成上次朗读的连接，避免切换音色或并发请求时串音。
let idle: { client: MsEdgeTTS; voice: EdgeVoice; timer: NodeJS.Timeout } | undefined
const active = new Set<MsEdgeTTS>()

export function closeEdgeSpeech(): void {
  if (idle) {
    clearTimeout(idle.timer)
    idle.client.close()
    idle = undefined
  }
  for (const client of active) client.close()
  active.clear()
}

export async function requestEdgeSpeech(input: string, voice: EdgeVoice): Promise<Buffer> {
  const { MsEdgeTTS, OUTPUT_FORMAT } = await import('msedge-tts')
  const reuse = idle?.voice === voice ? idle : undefined
  if (reuse) {
    clearTimeout(reuse.timer)
    idle = undefined
  }
  const client = reuse?.client ?? new MsEdgeTTS({ connectionTimeoutMs: 4500, synthesisTimeoutMs: 5000 })
  active.add(client)
  try {
    await client.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
    // 库允许传入 SSML，查词文本只应作为普通文本朗读。
    const text = input.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ')
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    const { audioStream } = client.toStream(text)
    const chunks: Buffer[] = []
    let size = 0
    const timeout = setTimeout(() => audioStream.destroy(new Error('语音合成超时')), 10_000)
    try {
      for await (const chunk of audioStream) {
        size += chunk.length
        if (size > 8 * 1024 * 1024) throw new Error('语音响应过大')
        chunks.push(chunk)
      }
    } finally {
      clearTimeout(timeout)
    }
    const audio = Buffer.concat(chunks)
    if (!isEdgeAudio(audio)) throw new Error('无效的语音响应')
    if (!idle && active.has(client)) {
      const timer = setTimeout(() => { client.close(); idle = undefined }, 45_000).unref()
      idle = { client, voice, timer }
    }
    return audio
  } finally {
    active.delete(client)
    if (idle?.client !== client) client.close()
  }
}

export function isEdgeAudio(audio: Uint8Array): boolean {
  // 所选 MPEG-2 Layer III 格式为 24 kHz、48 kbps，每帧 144 字节。截断的音频不能永久复用。
  if (!audio.length || audio.length % 144) return false
  for (let i = 0; i < audio.length; i += 144) {
    if (audio[i] !== 0xff || (audio[i + 1] & 0xfe) !== 0xf2 || (audio[i + 2] & 0xfe) !== 0x64) return false
  }
  return true
}
