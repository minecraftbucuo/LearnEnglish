import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { SpeechResult } from '@shared/types'
import type { EdgeVoice } from '@shared/speech'
import { closeEdgeSpeech, requestEdgeSpeech } from './edge-speech'
import { audioKey, type SpeechCache } from './speech-cache'
import { requestSpeech, type SavedSpeechService } from './speech-service'

// Windows 桌面英文音色不一定能被 Chromium 枚举到。复用一个隐藏的合成器，
// 固定脚本只通过标准输入读取数据，词条、音色名不拼进命令行。
const worker = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voices = @($voice.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'en' } | ForEach-Object { $_.VoiceInfo.Name })
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
    if (!$request.text) {
      [Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -InputObject $voices))))
      continue
    }
    if (!$voices.Count) { throw 'no voice' }
    $name = if ($voices -contains $request.voice) { $request.voice } else { $voices[0] }
    $voice.SelectVoice($name)
    $stream = New-Object System.IO.MemoryStream
    try {
      $voice.SetOutputToWaveStream($stream)
      $voice.Speak([string]$request.text)
      $voice.SetOutputToNull()
      [Console]::WriteLine([Convert]::ToBase64String($stream.ToArray()))
    } finally { $stream.Dispose() }
  } catch { [Console]::WriteLine('') }
}
$voice.Dispose()
`

let processVoice: ReturnType<typeof startWorker> | undefined
function startWorker() {
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', worker], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
  })
  const pending: ((data: Buffer | null) => void)[] = []
  const close = () => {
    if (processVoice?.child === child) processVoice = undefined
    for (const done of pending.splice(0)) done(null)
  }
  child.on('error', close)
  child.stdin.on('error', close)
  child.on('close', close)
  createInterface({ input: child.stdout }).on('line', (line) => {
    pending.shift()?.(line ? Buffer.from(line, 'base64') : null)
  })
  function request(text: string, voice: string) {
    return new Promise<Buffer | null>((resolve) => {
      const timeout = setTimeout(() => { child.kill(); close() }, 10_000)
      pending.push((data) => { clearTimeout(timeout); resolve(data) })
      child.stdin.write(Buffer.from(JSON.stringify({ text, voice })).toString('base64') + '\n')
    })
  }
  return { child, request }
}

export function stopSpeechWorker(): void {
  closeEdgeSpeech()
  processVoice?.child.stdin.end()
  processVoice = undefined
}

export async function desktopVoices(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  const data = await (processVoice ??= startWorker()).request('', '')
  return data ? JSON.parse(data.toString()) : []
}

const cache = new Map<string, SpeechResult>()
const pending = new Map<string, Promise<SpeechResult>>()
let bytes = 0

export async function synthesize(text: string, settings: {
  speechVoice: string
  service?: SavedSpeechService | null
  edgeVoice?: EdgeVoice
  disk?: SpeechCache
  offline?: boolean
}, localOnly = false): Promise<SpeechResult> {
  const input = text.trim().replace(/\*\*/g, '')
  if (!input || input.length > 2000) return { audio: null }
  const voice = settings.speechVoice
  const service = localOnly ? null : settings.service
  const edge = localOnly ? undefined : settings.edgeVoice
  const disk = edge ? settings.disk : undefined
  const revision = disk?.generation ?? 0
  const id = edge ? audioKey(edge, input) : ''
  const key = edge ? `edge:${revision}:${id}` : JSON.stringify([service?.id, service?.voice ?? voice, input])
  // 磁盘命中会刷新最近使用时间，避免两层缓存各自淘汰导致清理后仍读到旧数据。
  const cached = disk?.get(id)
  if (cached) return { audio: cached, mime: 'audio/mpeg' }
  if (!disk && cache.has(key)) return cache.get(key)!
  if (pending.has(key)) return pending.get(key)!
  const generate = async (): Promise<SpeechResult> => {
    if (edge || service) {
      try {
        if (edge && settings.offline) throw new Error('已离线')
        const audio = edge ? await requestEdgeSpeech(input, edge) : await requestSpeech(service!, input)
        disk?.put(id, audio, revision)
        return { audio, mime: 'audio/mpeg' }
      } catch {
        const local = await synthesize(input, settings, true)
        return { ...local, fallback: true }
      }
    }
    if (process.platform !== 'win32' || input.length > 500) return { audio: null }
    const audio = await (processVoice ??= startWorker()).request(input, voice)
    return { audio, mime: 'audio/wav' }
  }
  const task = generate()
  pending.set(key, task)
  try {
    const result = await task
    if (!disk && result.audio && !result.fallback) {
      bytes += result.audio.length
      cache.set(key, result)
      while (bytes > 16 * 1024 * 1024) {
        const oldest = cache.keys().next().value!
        bytes -= cache.get(oldest)!.audio!.length
        cache.delete(oldest)
      }
    }
    return result
  } finally {
    pending.delete(key)
  }
}
