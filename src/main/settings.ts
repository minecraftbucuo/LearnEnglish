import Store from 'electron-store'
import { app } from 'electron'
import type { AppSettings } from '@shared/types'
import { thinkingMode } from '@shared/thinking'
import { publicSpeechService, takeSpeechPreview, validSpeechService, type SavedSpeechService } from './speech-service'

type StoredSettings = Omit<AppSettings, 'speechService'> & {
  speechService: SavedSpeechService | null
  speechProviderId?: string
  speechModel?: string
}

const DEFAULTS: StoredSettings = {
  hardwareAcceleration: true,
  autoCheckUpdates: true,
  speechRate: 1.1,
  speechVoice: '',
  speechService: null,
  useOnlineSpeech: false,
  speakOnLookup: false,
  speakOnReview: false,
  providers: [],
  activeProviderId: '',
  hotkeys: { lookup: 'Alt+Q', screenshot: 'Alt+X', main: 'Alt+E', recover: 'Alt+W' },
  dailyNew: 20,
  hideOnBlur: true,
  autostart: false,
  theme: 'dark',
  promptCards: {}
}

const store = new Store<StoredSettings>({ defaults: DEFAULTS })

export function getSpeechSettings() {
  const { speechProviderId, speechVoice, speechService, useOnlineSpeech } = store.store
  return { speechVoice: speechProviderId ? '' : speechVoice, service: useOnlineSpeech ? validSpeechService(speechService) : null }
}

export function getSettings(): AppSettings {
  // 旧版的聊天供应商选择从未验证过朗读能力，不能继承为语音服务。
  const { speechProviderId, speechModel: _oldModel, speechService: storedService, ...s } = store.store
  const speechService = validSpeechService(storedService)
  const providers = Array.isArray(s.providers) ? s.providers : []
  // 旧开关迁移为策略；只在用户保存设置时持久化。
  for (const p of providers) {
    p.thinkingMode = thinkingMode(p)
    delete p.disableThinking
  }
  // 兼容旧配置：单词卡的「音标与释义」拆分为「音标」「释义」两张独立卡（不就地变异 store 缓存）
  let promptCards = s.promptCards ?? {}
  const wordCards = promptCards.word
  if (wordCards) {
    const idx = wordCards.findIndex((c) => c.id === 'phonetic' && c.title !== '音标')
    if (idx >= 0) {
      const old = wordCards[idx]
      const split: typeof wordCards = [
        { id: 'phonetic', title: '音标', content: '给出美式音标。', enabled: old.enabled },
        {
          id: 'definition',
          title: '释义',
          content: '标明词性并给简明中文释义（多个常用词性可并列）。',
          enabled: old.enabled
        }
      ]
      promptCards = { ...promptCards, word: [...wordCards.slice(0, idx), ...split, ...wordCards.slice(idx + 1)] }
    }
  }
  return {
    ...DEFAULTS,
    ...s,
    speechService: speechService ? publicSpeechService(speechService) : null,
    useOnlineSpeech: !!speechService && s.useOnlineSpeech,
    speechVoice: speechProviderId ? '' : s.speechVoice,
    hotkeys: { ...DEFAULTS.hotkeys, ...(s.hotkeys ?? {}) },
    promptCards,
    providers
  }
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  const current = getSettings()
  const next: AppSettings = {
    ...current,
    ...patch,
    hotkeys: { ...current.hotkeys, ...(patch.hotkeys ?? {}) },
    promptCards: patch.promptCards ?? current.promptCards,
    providers: patch.providers ?? current.providers
  }
  const service = patch.speechService === undefined
    ? validSpeechService(store.get('speechService')) : takeSpeechPreview(patch.speechService)
  next.speechService = service ? publicSpeechService(service) : null
  next.useOnlineSpeech = !!service && next.useOnlineSpeech
  store.store = { ...next, speechService: service }
  if (current.autostart !== next.autostart) applyAutostart(next)
  return next
}

export function applyAutostart(s: AppSettings = getSettings()): void {
  // 开发模式下不注册开机自启，避免影响日常系统状态
  if (app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: s.autostart })
  }
}

export function getActiveProvider(): AppSettings['providers'][number] | null {
  const s = getSettings()
  return s.providers.find((p) => p.id === s.activeProviderId) ?? s.providers[0] ?? null
}
