import type { AppSettings } from '@shared/types'
import { isZhContent } from '@shared/text'

let prefs: AppSettings | undefined
let current: HTMLAudioElement | null = null
let currentText = ''
let generation = 0

export function initSpeech(): void {
  void window.api.settingsGet().then((s) => { prefs ??= s })
  window.api.onSettingsChanged((s) => {
    const previous = prefs?.providers.find((p) => p.id === prefs?.speechProviderId)
    const next = s.providers.find((p) => p.id === s.speechProviderId)
    if (prefs && (prefs.speechVoice !== s.speechVoice || prefs.speechProviderId !== s.speechProviderId ||
        prefs.speechModel !== s.speechModel || prefs.speechRate !== s.speechRate ||
        previous?.baseURL !== next?.baseURL || previous?.apiKey !== next?.apiKey)) stopSpeech()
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
  } else if (text.length <= 120 && !prefs?.speechProviderId) {
    void window.api.synthesize(text, true).catch(() => {})
  }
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
  async function play(): Promise<void> {
    const { audio, mime, fallback } = await window.api.synthesize(text)
    if (id !== generation) return
    if (fallback) window.dispatchEvent(new Event('speech-fallback'))
    if (audio) {
      const url = URL.createObjectURL(new Blob([new Uint8Array(audio)], { type: mime }))
      const player = new Audio(url)
      current = player
      currentText = text
      player.playbackRate = rate
      const release = () => {
        if (current === player) current = null
        URL.revokeObjectURL(url)
      }
      // 同一词条重播时复用已解码的播放器，切词、切页或隐藏时释放。
      try {
        await player.play()
        return
      } catch {
        release()
        if (generation !== id) return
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
