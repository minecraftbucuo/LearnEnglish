import { useEffect, useRef, useState } from 'react'
import type {
  AppSettings,
  PromptCard,
  PromptCardSet,
  PromptKindKey,
  ProviderConfig,
  ProviderTestResult,
  SpeechDraft,
  SpeechService,
  StorageInfo,
  ThinkingMode
} from '@shared/types'
import { thinkingMode, thinkingPlan } from '@shared/thinking'
import { EDGE_VOICES } from '@shared/speech'
import { DEFAULT_PROMPT_CARDS, PROMPT_KIND_LABELS } from '@shared/prompt-cards'
import { fmtBytes } from '../../utils'
import { chooseTheme, useTheme } from '../../motion'
import { Updates, useUpdates } from '../Updates'
import { Check, Cloud, FolderOpen, HardDrive, Moon, RefreshCw, Settings2, Sun, Trash2, Volume2 } from 'lucide-react'
import { Choice, ModelField } from '../../components/Choice'
import { playSpeechPreview, speak, stopSpeech } from '../../speech'

const PRESETS: {
  name: string
  baseURL: string
  chatModel: string
  visionModel: string
}[] = [
  {
    name: '智谱 GLM',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    chatModel: 'glm-5.2',
    visionModel: 'glm-4.5v'
  },
  {
    name: '火山方舟',
    baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
    chatModel: 'doubao-seed-2.0-mini',
    visionModel: ''
  },
  {
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    chatModel: 'deepseek-flash',
    visionModel: ''
  },
  {
    name: 'Moonshot Kimi',
    baseURL: 'https://api.moonshot.cn/v1',
    chatModel: 'kimi-k3.1-pro',
    visionModel: 'kimi-k3.1-pro'
  },
  {
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    chatModel: 'gpt-6-astra',
    visionModel: 'gpt-6-astra'
  },
  {
    name: '阿里云百炼',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    chatModel: 'qwen-plus',
    visionModel: ''
  },
  {
    name: '硅基流动',
    baseURL: 'https://api.siliconflow.cn/v1',
    chatModel: '',
    visionModel: ''
  },
  {
    name: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    chatModel: '',
    visionModel: ''
  },
  {
    name: 'Gemini',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    chatModel: '',
    visionModel: ''
  }
]

const PROMPT_KINDS = Object.keys(PROMPT_KIND_LABELS) as PromptKindKey[]

export function SettingsPage(): React.JSX.Element {
  const updates = useUpdates()
  const theme = useTheme()
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [saved, setSaved] = useState(false)
  const [storage, setStorage] = useState<StorageInfo | null>(null)
  const [backingUp, setBackingUp] = useState(false)

  useEffect(() => {
    void window.api.settingsGet().then(setSettings)
    void window.api.storageInfo().then(setStorage)
  }, [])

  if (!settings)
    return <div className="flex h-full items-center justify-center text-sm text-zinc-500">加载中…</div>

  async function save(patch: Partial<AppSettings>): Promise<void> {
    try {
      const next = await window.api.settingsSet(patch)
      setSettings(next)
      setSaved(true)
      setTimeout(() => setSaved(false), 1500)
    } catch (err) {
      setSaved(false)
      await window.api.alert('设置未保存', String(err))
    }
  }

  return (
    <div className="settings h-full overflow-y-auto px-8 py-7">
      <div className="mx-auto max-w-4xl">
        <div className="mb-2 flex items-center gap-3">
          <h1 className="text-xl font-semibold text-zinc-100">设置</h1>
          {saved && (
            <span className="rise-in flex items-center gap-1 text-xs text-teal-300" role="status">
              <Check size={14} /> 已保存
            </span>
          )}
        </div>

        {/* 单列居中，标准设置页布局 */}
        <div className="divide-y divide-zinc-800">
        {/* AI 供应商 */}
        <Section
          title="AI 供应商"
          desc="支持 OpenAI 兼容接口。"
        >
          <ProviderList
            providers={settings.providers}
            activeId={settings.activeProviderId}
            onChange={(providers, activeProviderId) => void save({ providers, activeProviderId })}
          />
        </Section>

        <Section title="英文发音">
          <VoiceSettings key={settings.speechService?.id} settings={settings} save={save} />
        </Section>

        {/* 快捷键 */}
        <Section
          title="全局快捷键"
        >
          <div className="grid grid-cols-2 gap-3">
            {(
              [
                ['lookup', '查词（抓取选中文本）'],
                ['screenshot', '截图查询'],
                ['main', '打开生词本'],
                ['recover', '找回查词弹窗']
              ] as const
            ).map(([key, label]) => (
              <HotkeyInput
                key={key}
                label={label}
                value={settings.hotkeys[key]}
                onChange={(combo) => void save({ hotkeys: { ...settings.hotkeys, [key]: combo } })}
              />
            ))}
          </div>
        </Section>

        {/* 数据与存储 */}
        <Section title="数据与存储" desc="全部数据仅保存在本机：SQLite 数据库 + 配置文件。">
          <div className="space-y-1.5 text-sm text-zinc-300">
            <StorageRow
              label="数据库"
              detail="词条 / 复习进度 / 追问记录"
              value={fmtBytes((storage?.dbBytes ?? 0) + (storage?.dbWalBytes ?? 0))}
            />
            <StorageRow
              label="配置文件"
              detail="AI 配置 / 快捷键 / 主题"
              value={fmtBytes(storage?.configBytes ?? 0)}
            />
            <div className="mt-2 flex items-center justify-between border-t border-zinc-800 pt-2.5">
              <span className="text-xs text-zinc-500">合计</span>
              <span className="text-sm font-semibold text-zinc-100">
                {fmtBytes(
                  (storage?.dbBytes ?? 0) +
                    (storage?.dbWalBytes ?? 0) +
                    (storage?.configBytes ?? 0)
                )}
              </span>
            </div>
          </div>
          <button
            onClick={() => void window.api.openDataDir()}
            className="mt-3 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 transition hover:border-teal-500 hover:text-teal-300"
          >
            <FolderOpen size={15} className="mr-1 inline"/> 打开数据文件夹
          </button>
          <button
            disabled={backingUp}
            className="ml-2 mt-3 rounded-lg bg-teal-700 px-3 py-1.5 text-xs text-white hover:bg-teal-600 disabled:opacity-50"
            onClick={async () => {
              setBackingUp(true)
              try {
                await window.api.backupDb()
              } catch (err) {
                await window.api.alert('备份失败', String(err))
              } finally {
                setBackingUp(false)
              }
            }}
          >
            {backingUp ? '备份中…' : '备份词库'}
          </button>
        </Section>

        {/* 外观 */}
        <Section title="外观">
          <div className="theme-tabs" data-theme={theme}>
            {(
              [
                ['dark', '深色'],
                ['light', '浅色']
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                aria-pressed={theme === value}
                onClick={(e) => void chooseTheme(e, value)}
                className="relative flex items-center justify-center gap-2 rounded-md text-sm text-zinc-400 hover:text-zinc-100 aria-pressed:font-semibold aria-pressed:text-teal-300"
              >
                {value === 'dark' ? <Moon size={15} /> : <Sun size={15} />}{label}
              </button>
            ))}
          </div>
          {window.api.isWindows && (
            <label className="mt-4 flex items-center gap-2 text-sm text-zinc-300">
              <input type="checkbox" checked={settings.hardwareAcceleration}
                onChange={(e) => void save({ hardwareAcceleration: e.target.checked })} />
              硬件加速 <span className="text-xs text-zinc-500">重启后生效</span>
            </label>
          )}
        </Section>

        {/* 复习偏好 */}
        <Section title="复习偏好">
          <label className="flex items-center gap-3 text-sm text-zinc-300">
            每日新卡上限
            <input
              type="number"
              min={0}
              max={200}
              value={settings.dailyNew}
              onChange={(e) => void save({ dailyNew: Math.max(0, Math.min(200, Math.trunc(Number(e.target.value)))) })}
              className="w-20 rounded-lg border border-zinc-800 bg-zinc-800/60 px-2 py-1 text-sm text-zinc-100 outline-none focus:border-teal-500"
            />
          </label>
          <label className="mt-3 flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={settings.hideOnBlur}
              onChange={(e) => void save({ hideOnBlur: e.target.checked })}
              className="h-4 w-4 accent-teal-500"
            />
            查词弹窗失焦后自动隐藏
          </label>
          <label className="mt-3 flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={settings.autostart}
              onChange={(e) => void save({ autostart: e.target.checked })}
              className="h-4 w-4 accent-teal-500"
            />
            开机自启（仅安装版生效）
          </label>
        </Section>

        <Section title="版本与更新">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="accent-teal-600" checked={settings.autoCheckUpdates}
                onChange={(e) => void save({ autoCheckUpdates: e.target.checked })} />
              自动检查更新 · v{__APP_VERSION__}
            </label>
            <Updates status={updates} />
          </div>
        </Section>

        {/* 提示词组装 */}
        <PromptCardsSection settings={settings} save={save} />
        </div>
      </div>
    </div>
  )
}

function VoiceSettings({ settings: s, save }: {
  settings: AppSettings
  save: (patch: Partial<AppSettings>) => Promise<void>
}): React.JSX.Element {
  const [local, setLocal] = useState<string[]>([])
  const [warning, setWarning] = useState(false)
  const [editing, setEditing] = useState(false)
  const service = s.speechService
  const custom = service && s.speechSource === 'custom'
  const edge = s.speechSource === 'edge'

  async function selectSource(speechSource: AppSettings['speechSource']): Promise<void> {
    if (speechSource === 'edge' && !await window.api.confirm({
      message: '启用 Edge 在线朗读？',
      detail: '未缓存的朗读文本会发送至微软，包括已开启的自动朗读。网络不可用时尝试系统语音。',
      okLabel: '启用'
    })) return
    setWarning(false)
    await save({ speechSource })
  }
  useEffect(() => {
    const onFallback = () => setWarning(true)
    window.addEventListener('speech-fallback', onFallback)
    const getVoices = async () => {
      const names = await window.api.speechVoices()
      setLocal(names.length ? names : (window.speechSynthesis?.getVoices() ?? [])
        .filter((v) => v.localService && /^en[-_]/i.test(v.lang)).map((v) => v.name))
    }
    void getVoices()
    window.speechSynthesis?.addEventListener('voiceschanged', getVoices)
    return () => {
      stopSpeech()
      window.removeEventListener('speech-fallback', onFallback)
      window.speechSynthesis?.removeEventListener('voiceschanged', getVoices)
    }
  }, [])
  return (
    <div className="@container space-y-3 text-sm">
      <div className="flex items-center gap-2">
        <Choice<AppSettings['speechSource']> label="发音来源" className="w-44 @min-[720px]:w-52" value={s.speechSource}
          onChange={(source) => void selectSource(source)}
          options={[
            { value: 'local', label: '系统离线语音', icon: HardDrive },
            { value: 'edge', label: 'Edge TTS · 在线', icon: Cloud },
            ...(service ? [{ value: 'custom' as const, label: '自定义 · ' + new URL(service.url).host, icon: Cloud }] : [])
          ]} />
        {edge ? <Choice label="Edge 音色" className="w-60" value={s.edgeVoice} options={[...EDGE_VOICES]}
          onChange={(edgeVoice) => { setWarning(false); void save({ edgeVoice }) }} />
        : custom ? <span className="max-w-64 truncate px-1 text-zinc-300" title={service.model + ' · ' + service.voice}>
          {service.model} · {service.voice}
        </span> : <Choice label="英文音色" className="w-72" value={local.includes(s.speechVoice) ? s.speechVoice : ''}
          onChange={(voice) => void save({ speechVoice: voice })}
          options={[
            { value: '', label: local.length ? '自动 · ' + local[0] : '未找到英文语音' },
            ...local.map((name) => ({ value: name, label: name }))
          ]} />}
        <button disabled={s.speechSource === 'local' && !local.length} onClick={() => { setWarning(false); speak('Every day is a fresh start.') }}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-teal-700 px-3 text-white disabled:opacity-50"><Volume2 size={16} />试听</button>
        <button aria-label="配置在线语音" title="配置在线语音" aria-expanded={editing}
          onClick={() => { stopSpeech(); setWarning(false); setEditing(!editing) }}
          className="ml-auto flex h-9 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-teal-300 aria-expanded:text-teal-300">
          <Settings2 size={16} /><span className="hidden @min-[720px]:inline">配置在线语音</span>
        </button>
      </div>
      {custom && <p className="text-xs text-zinc-400">朗读文本将发送至所选语音服务，可能产生费用。</p>}
      {edge && <p className="text-xs text-zinc-400">未缓存的朗读文本会发送至微软。Edge TTS 为非官方接入。</p>}
      {warning && <p className="text-xs text-amber-500">在线语音不可用，已尝试系统语音。</p>}
      {editing && <SpeechSetup service={service} rate={s.speechRate} onCancel={() => setEditing(false)}
        onSave={(speechService) => save({ speechService, speechSource: speechService ? 'custom' : edge ? 'edge' : 'local' })} />}
      <label className="flex items-center gap-4">语速
        <input type="range" min="0.75" max="1.5" step="0.05" className="speed-slider w-44" value={s.speechRate}
          style={{ '--played': ((s.speechRate - 0.75) / 0.75) * 100 + '%' } as React.CSSProperties}
          onChange={(e) => void save({ speechRate: Number(e.target.value) })} />
        <span className="tabular-nums">{s.speechRate.toFixed(2)}×</span>
      </label>
      <div className="flex flex-wrap gap-5">
        <label className="flex items-center gap-2"><input type="checkbox" checked={s.speakOnLookup}
          onChange={(e) => void save({ speakOnLookup: e.target.checked })} />查词时自动朗读</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={s.speakOnReview}
          onChange={(e) => void save({ speakOnReview: e.target.checked })} />识记时自动朗读</label>
      </div>
    </div>
  )
}

function SpeechSetup({ service, rate, onCancel, onSave }: {
  service: SpeechService | null
  rate: number
  onCancel: () => void
  onSave: (next: SpeechService | null) => Promise<void>
}): React.JSX.Element {
  const [draft, setDraft] = useState<SpeechDraft>({
    url: service?.url ?? '', apiKey: '', model: service?.model ?? '', voice: service?.voice ?? ''
  })
  const [verified, setVerified] = useState<SpeechService | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sequence = useRef(0)
  useEffect(() => () => { sequence.current++; stopSpeech() }, [])

  function change(field: keyof SpeechDraft, value: string): void {
    sequence.current++
    stopSpeech()
    setBusy(false)
    setVerified(null)
    setError('')
    setDraft({ ...draft, [field]: value, ...(field === 'url' ? { apiKey: '' } : {}) })
  }

  async function test(): Promise<void> {
    const id = ++sequence.current
    stopSpeech()
    setVerified(null)
    setBusy(true)
    setError('')
    try {
      const result = await window.api.previewSpeech(draft)
      if (id !== sequence.current) return
      if (!result.ok) return setError(result.message)
      await playSpeechPreview(result.audio, rate)
      if (id === sequence.current) setVerified(result.service)
    } catch {
      if (id === sequence.current) setError('无法播放语音接口返回的音频。')
    } finally {
      if (id === sequence.current) setBusy(false)
    }
  }

  async function remove(): Promise<void> {
    if (!service || !await window.api.confirm({ kind: 'delete', message: '移除在线语音？',
      subject: new URL(service.url).host, detail: '将删除此自定义服务的配置和密钥。正在使用它时，会切回系统离线语音。', okLabel: '移除' })) return
    await onSave(null)
  }

  return (
    <div className="rise-in space-y-3 border-y border-zinc-800 py-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="语音接口地址（OpenAI 兼容）">
          <input className={inputCls} value={draft.url} onChange={(e) => change('url', e.target.value)}
            placeholder="https://…/v1/audio/speech" spellCheck={false} />
        </Field>
        <Field label="语音 API Key">
          <input className={inputCls} type="password" autoComplete="off" value={draft.apiKey}
            placeholder={service ? '更改配置需重新填写密钥' : '无需鉴权时可留空'} onChange={(e) => change('apiKey', e.target.value)} />
        </Field>
        <Field label="语音模型">
          <input className={inputCls} value={draft.model} onChange={(e) => change('model', e.target.value)} placeholder="模型 ID" spellCheck={false} />
        </Field>
        <Field label="在线音色">
          <input className={inputCls} value={draft.voice} onChange={(e) => change('voice', e.target.value)} placeholder="音色 ID" spellCheck={false} />
        </Field>
      </div>
      <p className="text-xs leading-5 text-zinc-400">试听只发送“Every day is a fresh start.”，启用后会发送朗读文本，均可能收费。</p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {service && <button className="flex items-center gap-1 text-xs text-red-400" onClick={() => void remove()}>
          <Trash2 size={14} />移除在线语音
        </button>}
        <span role="status" className="mr-auto text-xs text-teal-300">{verified && '试听通过'}</span>
        <MiniBtn onClick={onCancel}>取消</MiniBtn>
        <button className="flex h-8 w-28 items-center justify-center gap-1.5 rounded-md border border-zinc-700 text-xs hover:border-teal-500 disabled:opacity-50"
          onClick={() => void test()} disabled={busy || !draft.url.trim() || !draft.model.trim() || !draft.voice.trim()}>
          {busy ? <RefreshCw className="animate-spin" size={14} /> : <Volume2 size={14} />}{busy ? '验证中…' : '验证并试听'}
        </button>
        <button className="flex h-8 items-center gap-1.5 rounded-md bg-teal-700 px-3 text-xs text-white disabled:opacity-50"
          onClick={() => { if (verified) void onSave(verified) }} disabled={!verified}><Check size={14} />保存并启用</button>
      </div>
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
    </div>
  )
}

function Section({
  title,
  desc,
  children
}: {
  title: string
  desc?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="py-5">
      <h2 className="text-[15px] font-semibold text-zinc-100">{title}</h2>
      {desc && <p className="mb-3 mt-1 text-xs leading-5 text-zinc-500">{desc}</p>}
      <div className={desc ? '' : 'mt-3'}>{children}</div>
    </section>
  )
}

// ---------- 供应商管理 ----------

function ProviderList({
  providers,
  activeId,
  onChange
}: {
  providers: ProviderConfig[]
  activeId: string
  onChange: (providers: ProviderConfig[], activeId: string) => void
}): React.JSX.Element {
  const [editing, setEditing] = useState<ProviderConfig | null>(null)
  const [testResult, setTestResult] = useState<Record<string, ProviderTestResult>>({})

  function commit(p: ProviderConfig): void {
    const exists = providers.some((x) => x.id === p.id)
    const next = exists ? providers.map((x) => (x.id === p.id ? p : x)) : [...providers, p]
    const nextActive = activeId || (next.length ? next[0].id : '')
    onChange(next, nextActive)
    setTestResult((old) => {
      const copy = { ...old }
      delete copy[p.id]
      delete copy[`${p.id}_v`]
      return copy
    })
    setEditing(null)
  }

  function activate(id: string): void {
    onChange(providers, id)
  }

  async function remove({ id, name }: ProviderConfig): Promise<void> {
    if (!await window.api.confirm({
      kind: 'delete', message: '删除供应商？', subject: name,
      detail: '将移除这项服务的本地配置和 API Key，已保存的查词记录不受影响。', okLabel: '删除'
    })) return
    if (editing?.id === id) setEditing(null)
    const next = providers.filter((x) => x.id !== id)
    onChange(next, activeId === id ? (next[0]?.id ?? '') : activeId)
  }

  async function test(p: ProviderConfig, useVision: boolean): Promise<void> {
    const key = p.id + (useVision ? '_v' : '')
    setTestResult((m) => ({ ...m, [key]: { ok: true, message: '测试中…' } }))
    const result = await window.api.providerTest(p, useVision)
    setTestResult((m) => m[key] ? { ...m, [key]: result } : m)
  }

  return (
    <div className="space-y-2.5">
      {providers.length === 0 && !editing && (
        <p className="text-sm text-zinc-400">尚未配置服务</p>
      )}

      {providers.map((p) => {
        const active = p.id === activeId
        return (
          <div
            key={p.id}
            className={`rounded-xl border px-4 py-3 transition ${
              active ? 'border-teal-500/50 bg-teal-500/5' : 'border-zinc-800 bg-zinc-900'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
              <button
                onClick={() => activate(p.id)}
                className={`h-4 w-4 shrink-0 rounded-full border-2 transition ${
                  active ? 'border-teal-400 bg-teal-400' : 'border-zinc-600 hover:border-teal-400'
                }`}
                title={active ? '当前使用' : '设为默认'}
              />
              <span className="text-sm font-medium text-zinc-100">{p.name}</span>
              <span className="text-xs text-zinc-500">{p.chatModel}</span>
              {p.visionModel && (
                <span className="rounded bg-violet-500/15 px-1.5 text-[10px] text-violet-300">
                  {p.visionModel}
                </span>
              )}
              <div className="flex-1" />
              <MiniBtn onClick={() => void test(p, false)}>测试文字</MiniBtn>
              {p.visionModel && <MiniBtn onClick={() => void test(p, true)}>测试视觉</MiniBtn>}
              <MiniBtn onClick={() => setEditing({ ...p })}>编辑</MiniBtn>
              <MiniBtn danger onClick={() => void remove(p)}>
                删除
              </MiniBtn>
            </div>
            {(testResult[p.id] || testResult[`${p.id}_v`]) && (
              <div
                className={`mt-2 rounded-md px-2.5 py-1 text-xs ${
                  testResult[p.id]?.ok !== false && testResult[`${p.id}_v`]?.ok !== false
                    ? 'bg-teal-500/10 text-teal-300'
                    : 'bg-red-500/10 text-red-300'
                }`}
              >
                {testResult[p.id] && <span>文字：{testResult[p.id].message} </span>}
                {testResult[`${p.id}_v`] && <span>视觉：{testResult[`${p.id}_v`].message}</span>}
              </div>
            )}
          </div>
        )
      })}

      {editing ? (
        <ProviderForm
          key={editing.id}
          initial={editing}
          onCancel={() => setEditing(null)}
          onCommit={commit}
        />
      ) : (
        <button
          onClick={() =>
            setEditing({
              id: `p_${Date.now().toString(36)}`,
              name: '',
              baseURL: '',
              apiKey: '',
              chatModel: '',
              visionModel: ''
            })
          }
          className="rounded-lg border border-dashed border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 transition hover:border-teal-500 hover:text-teal-300"
        >
          ＋ 添加供应商
        </button>
      )}
    </div>
  )
}

const THINKING_OPTIONS: { value: ThinkingMode; label: string }[] = [
  { value: 'auto', label: '智能适配 · 优先快速回答' },
  { value: 'default', label: '跟随服务默认' },
  { value: 'thinking', label: '关闭 · thinking.type' },
  { value: 'enable_thinking', label: '关闭 · enable_thinking' },
  { value: 'reasoning_effort', label: '关闭 · reasoning_effort' },
  { value: 'low', label: '低强度 · reasoning_effort' },
  { value: 'reasoning', label: '关闭 · reasoning.effort' }
]

function ThinkingPreview({ provider, model, label }: {
  provider: ProviderConfig
  model: string
  label: string
}): React.JSX.Element | null {
  if (!model.trim()) return null
  const { format, params, host } = thinkingPlan(provider, model)
  const auto = thinkingMode(provider) === 'auto'
  const text = format === 'default' ? '服务默认' : format === 'low' || format === 'routerLow' ? '低强度' : '请求关闭'
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
      <span>{label} · {host || '自定义接口'}</span>
      <span className={format === 'default' ? 'text-zinc-500' : 'text-teal-300'}>{text}</span>
      <code className="select-text break-all text-[11px] text-zinc-500">
        {format === 'default' ? auto ? '未匹配规则，不附加参数' : '不附加参数' : JSON.stringify(params)}
      </code>
    </div>
  )
}

function ProviderForm({
  initial,
  onCommit,
  onCancel
}: {
  initial: ProviderConfig
  onCommit: (p: ProviderConfig) => void
  onCancel: () => void
}): React.JSX.Element {
  const [p, setP] = useState<ProviderConfig>(initial)
  const [models, setModels] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(0)
  const keyOrigin = useRef(URL.parse(initial.baseURL)?.origin)
  const connected = !!(p.baseURL.trim() && p.apiKey.trim())
  const valid = connected && p.name.trim() && p.chatModel.trim()

  function set(patch: Partial<ProviderConfig>): void {
    if (patch.apiKey !== undefined || patch.baseURL !== undefined) {
      request.current++
      setModels([])
      setError('')
      setLoading(false)
    }
    // 允许新表单先填密钥再逐字输入地址，已有密钥则不带到不同站点。
    if (patch.apiKey !== undefined) keyOrigin.current = URL.parse(p.baseURL)?.origin
    if (patch.baseURL !== undefined && keyOrigin.current && keyOrigin.current !== URL.parse(patch.baseURL)?.origin) {
      patch.apiKey = ''
      keyOrigin.current = undefined
    }
    setP((x) => ({ ...x, ...patch }))
  }

  async function fetchModels(): Promise<void> {
    if (!connected || loading) return
    const token = ++request.current
    setLoading(true)
    setError('')
    try {
      const result = await window.api.providerModels({ baseURL: p.baseURL, apiKey: p.apiKey })
      if (request.current !== token) return
      if (result.ok) setModels(result.models)
      else setError(result.message)
    } catch {
      if (request.current === token) setError('获取模型失败，请重试或手动填写。')
    } finally {
      if (request.current === token) setLoading(false)
    }
  }

  return (
    <div className="rise-in space-y-4 rounded-lg border border-zinc-700 bg-zinc-900 p-4">
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((pre) => (
          <button
            key={pre.name}
            onClick={() => set({ thinkingMode: 'auto', ...pre })}
            aria-pressed={pre.baseURL === p.baseURL}
            className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 transition hover:border-teal-500 hover:text-teal-300 aria-pressed:border-teal-600 aria-pressed:bg-teal-500/10 aria-pressed:text-teal-300"
          >
            {pre.name}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="名称">
          <input
            value={p.name}
            onChange={(e) => set({ name: e.target.value })}
            className={inputCls}
            placeholder="如：智谱"
          />
        </Field>
        <Field label="API Key">
          <input
            type="password"
            value={p.apiKey}
            onChange={(e) => set({ apiKey: e.target.value })}
            className={inputCls}
            placeholder="sk-…"
          />
        </Field>
        <div className="col-span-2 flex items-end gap-3">
          <div className="min-w-0 flex-1">
            <Field label="Base URL">
              <input
                value={p.baseURL}
                onChange={(e) => set({ baseURL: e.target.value })}
                onBlur={() => { if (p.apiKey) keyOrigin.current = URL.parse(p.baseURL)?.origin }}
                className={inputCls}
                placeholder="https://…/v1"
                spellCheck={false}
              />
            </Field>
          </div>
          <button disabled={!connected || loading} onClick={() => void fetchModels()}
            className="flex h-9 min-w-28 items-center justify-center gap-2 rounded-md border border-teal-600/50 bg-teal-500/10 px-3 text-[13px] font-medium text-teal-300 transition enabled:hover:bg-teal-500/20 disabled:opacity-50">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            {loading ? '获取中…' : models.length ? '刷新模型' : '获取模型'}
          </button>
        </div>
        {(error || models.length > 0) && <div role="status" className="col-span-2 flex items-center gap-1.5 text-xs text-teal-300">
          {error ? <span className="text-red-400">{error}</span> : <><Check size={14} />已获取 {models.length} 个模型</>}
        </div>}
        <ModelField label="对话模型（查词）" models={models} value={p.chatModel} onChange={(chatModel) => set({ chatModel })} />
        <ModelField label="视觉模型（截图查询，可留空）" models={models} value={p.visionModel ?? ''}
          onChange={(visionModel) => set({ visionModel })} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-800 pt-3">
        <div className="space-y-1">
          <span className="block text-xs text-zinc-500">深度思考</span>
          <Choice<ThinkingMode> label="深度思考" className="w-60" value={thinkingMode(p)}
            options={THINKING_OPTIONS} onChange={(thinkingMode) => set({ thinkingMode })} />
        </div>
        <div className="min-w-0 grow space-y-1.5" aria-live="polite">
          <ThinkingPreview provider={p} model={p.chatModel} label="对话" />
          <ThinkingPreview provider={p} model={p.visionModel ?? ''} label="视觉" />
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <button
          onClick={onCancel}
          className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800"
        >
          取消
        </button>
        <button
          disabled={!valid}
          onClick={() => onCommit({ ...p, name: p.name.trim(), baseURL: p.baseURL.trim(), apiKey: p.apiKey.trim(),
            chatModel: p.chatModel.trim(), visionModel: p.visionModel?.trim() })}
          className="rounded-lg bg-teal-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-teal-500 disabled:opacity-40"
        >
          保存
        </button>
      </div>
    </div>
  )
}

// ---------- 快捷键录入 ----------

function HotkeyInput({
  label,
  value,
  onChange
}: {
  label: string
  value: string
  onChange: (combo: string) => void
}): React.JSX.Element {
  const [capturing, setCapturing] = useState(false)

  function onKeyDown(e: React.KeyboardEvent): void {
    if (!capturing) return
    e.preventDefault()
    if (e.key === 'Escape') {
      setCapturing(false)
      return
    }
    if (e.key === 'Backspace') {
      onChange('')
      setCapturing(false)
      return
    }
    const key = e.key
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return
    const parts: string[] = []
    if (e.ctrlKey) parts.push('CommandOrControl')
    if (e.altKey) parts.push('Alt')
    if (e.shiftKey) parts.push('Shift')
    if (e.metaKey) parts.push('Super')
    let main = key.length === 1 ? key.toUpperCase() : key
    if (main === ' ') main = 'Space'
    if (parts.length === 0) return // 必须带修饰键
    onChange([...parts, main].join('+'))
    setCapturing(false)
  }

  return (
    <label className="block">
      <span className="mb-1 block text-xs text-zinc-500">{label}</span>
      <input
        readOnly
        value={capturing ? '按下组合键… (Esc 取消)' : value || '未设置'}
        onFocus={() => setCapturing(true)}
        onBlur={() => setCapturing(false)}
        onKeyDown={onKeyDown}
        className={`w-full cursor-pointer rounded-lg border px-3 py-1.5 text-sm outline-none transition ${
          capturing
            ? 'border-teal-500 bg-teal-500/10 text-teal-300'
            : 'border-zinc-800 bg-zinc-800/60 text-zinc-200'
        }`}
      />
    </label>
  )
}

// ---------- 提示词要求卡编辑器 ----------

function PromptCardsSection({
  settings,
  save
}: {
  settings: AppSettings
  save: (patch: Partial<AppSettings>) => Promise<void>
}): React.JSX.Element {
  const [kind, setKind] = useState<PromptKindKey>('word')
  // 文本输入先改本地草稿、失焦才落库，避免每个键都写盘/广播导致卡顿丢字
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const customized = !!settings.promptCards?.[kind]
  const cards = settings.promptCards?.[kind] ?? DEFAULT_PROMPT_CARDS[kind]
  const defaultIds = new Set(DEFAULT_PROMPT_CARDS[kind].map((c) => c.id))

  const draftKey = (cardId: string, field: 'title' | 'content'): string => `${kind}:${cardId}:${field}`
  const draftOf = (card: PromptCard, field: 'title' | 'content'): string =>
    drafts[draftKey(card.id, field)] ?? card[field]
  const setDraft = (cardId: string, field: 'title' | 'content', value: string): void =>
    setDrafts((d) => ({ ...d, [draftKey(cardId, field)]: value }))
  const commit = (card: PromptCard, field: 'title' | 'content'): void => {
    const value = draftOf(card, field)
    if (value !== card[field]) {
      setCardsLocal(cards.map((c) => (c.id === card.id ? { ...c, [field]: value } : c)))
    }
  }

  function setCardsLocal(next: PromptCard[]): void {
    void save({ promptCards: { ...(settings.promptCards ?? {}), [kind]: next } })
  }

  function updateCard(id: string, patch: Partial<PromptCard>): void {
    setCardsLocal(cards.map((c) => (c.id === id ? { ...c, ...patch } : c)))
  }

  async function removeCard(card: PromptCard): Promise<void> {
    if (!await window.api.confirm({
      kind: 'delete', message: '删除要求卡？', subject: draftOf(card, 'title'),
      detail: '这张自定义要求卡的内容将无法恢复。', okLabel: '删除'
    })) return
    setCardsLocal(cards.filter((c) => c.id !== card.id))
  }

  function addCard(): void {
    setCardsLocal([
      ...cards,
      { id: `c_${Date.now().toString(36)}`, title: '新要求', content: '', enabled: true }
    ])
  }

  async function resetCards(all: boolean): Promise<void> {
    if (!await window.api.confirm({
      kind: 'reset', message: all ? '还原全部提示词？' : `还原「${PROMPT_KIND_LABELS[kind]}」提示词？`,
      detail: '自定义内容和启用状态将恢复为默认值，此操作无法撤销。', okLabel: '还原默认'
    })) return
    setDrafts({})
    const next: PromptCardSet = { ...(settings.promptCards ?? {}) }
    delete next[kind]
    void save({ promptCards: all ? {} : next })
  }

  return (
    <Section
      title="提示词组装"
      desc="勾选要包含的要求卡，内容用大白话写即可，程序会自动排版成完整提示词并附加输出格式约定，随便改不会弄坏划重点和复习功能。"
    >
      {/* 类型标签页 */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {PROMPT_KINDS.map((k) => (
          <button
            key={k}
            onClick={() => setKind(k)}
            className={`rounded-full px-3 py-1 text-xs transition border ${
              kind === k
                ? 'border-teal-500 bg-teal-500/15 text-teal-300'
                : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
            }`}
          >
            {PROMPT_KIND_LABELS[k]}
          </button>
        ))}
        <span className="flex-1" />
        {customized && <MiniBtn onClick={() => void resetCards(false)}>还原本组默认</MiniBtn>}
        {settings.promptCards && Object.keys(settings.promptCards).length > 0 && (
          <MiniBtn danger onClick={() => void resetCards(true)}>
            一键全部还原默认
          </MiniBtn>
        )}
      </div>

      {/* 卡片列表 */}
      <div className="space-y-2.5">
        {cards.map((card) => {
          const isCustom = !defaultIds.has(card.id)
          return (
            <div
              key={card.id}
              className={`rounded-xl border px-3.5 py-2.5 transition ${
                card.enabled
                  ? 'border-zinc-800 bg-zinc-900'
                  : 'border-zinc-800/60 bg-zinc-900/50 opacity-55'
              }`}
            >
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={card.enabled}
                  disabled={card.locked}
                  onChange={(e) => updateCard(card.id, { enabled: e.target.checked })}
                  className="h-4 w-4 accent-teal-500"
                />
                {isCustom ? (
                  <input
                    value={draftOf(card, 'title')}
                    onChange={(e) => setDraft(card.id, 'title', e.target.value)}
                    onBlur={() => commit(card, 'title')}
                    placeholder="要求标题"
                    className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-800/60 px-2 py-1 text-xs font-medium text-zinc-200 outline-none focus:border-teal-500"
                  />
                ) : (
                  <span className="text-xs font-medium text-zinc-200">{card.title}</span>
                )}
                {card.locked && (
                  <span className="text-[10px] text-zinc-600" title="角色设定始终生效">
                    🔒 始终生效
                  </span>
                )}
                <span className="flex-1" />
                {isCustom && (
                  <MiniBtn danger onClick={() => void removeCard(card)}>
                    删除
                  </MiniBtn>
                )}
              </div>
              <textarea
                value={draftOf(card, 'content')}
                onChange={(e) => setDraft(card.id, 'content', e.target.value)}
                onBlur={() => commit(card, 'content')}
                rows={2}
                placeholder="用大白话描述这个要求，例如：给出美式音标，标明词性和中文释义"
                spellCheck={false}
                className="mt-2 w-full resize-y rounded-lg border border-zinc-800 bg-zinc-800/40 px-2.5 py-1.5 text-xs leading-5 text-zinc-300 outline-none transition placeholder:text-zinc-600 focus:border-teal-500"
              />
            </div>
          )
        })}
        <button
          onClick={addCard}
          className="rounded-lg border border-dashed border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 transition hover:border-teal-500 hover:text-teal-300"
        >
          ＋ 添加要求卡
        </button>
      </div>
    </Section>
  )
}

function StorageRow({
  label,
  detail,
  value
}: {
  label: string
  detail: string
  value: string
}): React.JSX.Element {
  return (
    <div className="flex items-center justify-between">
      <div>
        <div className="text-sm text-zinc-200">{label}</div>
        <div className="text-[11px] text-zinc-500">{detail}</div>
      </div>
      <div className="text-sm tabular-nums text-zinc-400">{value}</div>
    </div>
  )
}

// ---------- 通用小组件 ----------

const inputCls =
  'w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-sm text-zinc-100 outline-none transition placeholder:text-zinc-600 focus:border-teal-500'

function Field({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-zinc-500">{label}</span>
      {children}
    </label>
  )
}

function MiniBtn({
  children,
  onClick,
  danger
}: {
  children: React.ReactNode
  onClick: () => void
  danger?: boolean
}): React.JSX.Element {
  return (
    <button
      onClick={onClick}
      className={`rounded-md px-2 py-1 text-xs transition ${
        danger ? 'text-red-400 hover:bg-red-500/10' : 'text-zinc-400 hover:bg-zinc-800'
      }`}
    >
      {children}
    </button>
  )
}
