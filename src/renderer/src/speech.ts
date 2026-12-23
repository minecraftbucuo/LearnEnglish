import type { AppSettings } from '@shared/types'
import { isZhContent } from '@shared/text'

let prefs: AppSettings | undefined
let current: HTMLAudioElement | null = null
let currentText = ''
let generation = 0

export function initSpeech(): void {
  void window.api.settingsGet().then((s) => { prefs ??= s })
  window.api.onSettingsChanged((s) => {
    if (prefs && (prefs.lookupMode !== s.lookupMode || prefs.speechVoice !== s.speechVoice || prefs.speechSource !== s.speechSource || prefs.edgeVoice !== s.edgeVoice ||
        prefs.speechService?.id !== s.speechService?.id || prefs.speechRate !== s.speechRate)) stopSpeech()
    prefs = s
  })
  void window.api.speechVoices()
  window.speechSynthesis?.getVoices()
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopSpeech() })
}

export function stopSpeech(): void {
  generation++
  if (current) {
    current.pause()
    URL.revokeObjectURL(current.src)
    current = null
    currentText = ''
  }
  window.speechSynthesis?.cancel()
}

export function prepareSpeech(text: string, source: 'lookup' | 'review' | 'next'): void {
  if (!text || isZhContent(text)) return
  if ((source === 'lookup' && prefs?.speakOnLookup) || (source === 'review' && prefs?.speakOnReview)) {
    speak(text)
  } else if (text.length <= 120 && prefs?.speechSource === 'local') {
    void window.api.synthesize(text, true).catch(() => {})
  }
}

async function playAudio(audio: Uint8Array, mime: string, rate: number, text: string): Promise<void> {
  const url = URL.createObjectURL(new Blob([new Uint8Array(audio)], { type: mime }))
  const player = new Audio(url)
  current = player
  currentText = text
  player.playbackRate = rate
  try {
    await player.play()
  } catch (error) {
    if (current === player) current = null
    URL.revokeObjectURL(url)
    throw error
  }
}

// 验证新接口时只播放本次返回的音频，绝不走缓存或系统兜底。
export async function playSpeechPreview(audio: Uint8Array, rate: number): Promise<void> {
  stopSpeech()
  await playAudio(audio, 'audio/mpeg', rate, '')
}

export function speak(text: string, rate = prefs?.speechRate ?? 1.1): void {
  if (!text.trim()) return
  if (current && currentText === text && !current.error) {
    current.currentTime = 0
    current.playbackRate = rate
    void current.play().catch(() => {})
    return
  }
  stopSpeech()
  const id = generation
  void play().catch(() => {
    if (id === generation) void window.api.alert('朗读失败', '请检查系统的英文语音或在线发音设置。')
  })
  async function play(localOnly = false): Promise<void> {
    const { audio, mime, fallback } = await window.api.synthesize(text, localOnly)
    if (id !== generation) return
    if (fallback) window.dispatchEvent(new Event('speech-fallback'))
    if (audio) {
      // 同一词条重播时复用已解码的播放器，切词、切页或隐藏时释放。
      try {
        await playAudio(audio, mime ?? '', rate, fallback || localOnly ? '' : text)
        return
      } catch {
        if (generation !== id) return
        if (!localOnly && mime === 'audio/mpeg') {
          window.dispatchEvent(new Event('speech-fallback'))
          return play(true)
        }
      }
    }
    const engine = window.speechSynthesis
    const voices = engine.getVoices().filter((v) => v.localService && /^en[-_]/i.test(v.lang))
    const voice = voices.find((v) => v.name === prefs?.speechVoice) ?? voices[0]
    if (!voice) throw new Error('无本地英文语音')
    const u = new SpeechSynthesisUtterance(text.replace(/\*\*/g, ''))
    u.voice = voice
    u.lang = voice.lang
    u.rate = rate
    engine.speak(u)
  }
}
