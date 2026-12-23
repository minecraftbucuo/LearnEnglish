import { useCallback, useEffect, useRef, useState } from 'react'
import { BookMarked, ChevronRight, DatabaseBackup, FolderOpen, RefreshCw, Trash2, Volume2 } from 'lucide-react'
import { SPEECH_LIMITS } from '@shared/speech'
import type { StorageInfo } from '@shared/types'
import { Choice } from '../components/Choice'
import { fmtBytes } from '../utils'
import { stopSpeech } from '../speech'

export function StorageSettings({ limit, saveLimit }: {
  limit: number
  saveLimit: (value: number) => Promise<void>
}): React.JSX.Element {
  const [info, setInfo] = useState<StorageInfo>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<'clear' | 'backup' | null>(null)
  const seq = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++seq.current
    try {
      const next = await window.api.storageInfo()
      if (seq.current !== request) return
      setInfo(next)
      setFailed(false)
    } catch {
      if (seq.current === request) setFailed(true)
    }
  }, [])

  useEffect(() => {
    let timer: number | undefined
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(refresh, 180)
    }
    void refresh()
    const offStorage = window.api.onStorageChanged(schedule)
    const offEntries = window.api.onEntriesChanged(schedule)
    const offSettings = window.api.onSettingsChanged(schedule)
    window.addEventListener('focus', schedule)
    return () => {
      seq.current++
      window.clearTimeout(timer)
      window.removeEventListener('focus', schedule)
      offStorage()
      offEntries()
      offSettings()
    }
  }, [refresh])

  async function resize(mb: number): Promise<void> {
    if (info && (!mb || info.speechBytes > mb * 1024 * 1024)) {
      if (!await window.api.confirm({
        kind: 'delete', message: mb ? '降低语音缓存上限？' : '关闭并清空语音缓存？',
        subject: `当前占用 ${fmtBytes(info.speechBytes)}`,
        detail: mb ? `将先移除最久未使用的音频，直到占用不超过 ${mb} MB。` : '本机已存的 Edge 音频将被移除，之后不再写入磁盘。词库和备份不受影响。',
        okLabel: mb ? '降低上限' : '关闭并清空'
      })) return
    }
    if (!mb) stopSpeech()
    await saveLimit(mb)
  }

  async function run(action: 'backup' | 'clear'): Promise<void> {
    if (busy || !info) return
    if (action === 'clear' && !await window.api.confirm({
      kind: 'delete', message: '清空 Edge 语音缓存？',
      subject: `${info.speechCount} 条音频 · ${fmtBytes(info.speechBytes)}`,
      detail: '只移除本机 Edge 语音缓存。词库、学习进度和备份不受影响。下次朗读需重新联网获取音频。',
      okLabel: '清空缓存'
    })) return
    setBusy(action)
    try {
      if (action === 'backup') await window.api.backupDb()
      else {
        stopSpeech()
        await window.api.clearSpeechCache()
      }
      await refresh()
    } catch (err) {
      await window.api.alert(action === 'backup' ? '备份失败' : '清理失败', String(err))
    } finally {
      setBusy(null)
    }
  }

  const residual = !limit && !!(info?.speechBytes || info?.speechError)
  return (
    <div className="space-y-3 text-sm text-zinc-300">
      <div className="flex items-center gap-3">
        <span className="text-zinc-400">数据目录合计</span>
        <strong className="text-base font-semibold tabular-nums text-zinc-100">{info ? fmtBytes(info.totalBytes) : '…'}</strong>
        <button className="tool ml-auto" title="刷新占用" aria-label="刷新占用" onClick={() => void refresh()}><RefreshCw /></button>
      </div>
      {failed && <p role="alert" className="text-xs text-amber-300">读取存储占用失败，请重试。</p>}
      {info && <>
        <div className="border-y border-zinc-800 py-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="flex items-center gap-2 text-zinc-100"><Volume2 size={16} className="text-teal-300" />Edge 语音缓存</span>
            <span role="status" className="text-[13px] tabular-nums text-zinc-400">{!residual && !info.speechError && `${info.speechCount} 条 · `}{fmtBytes(info.speechBytes)}</span>
            <span className="ml-auto text-xs text-zinc-500">上限</span>
            <Choice label="语音缓存上限" compact value={String(limit)} onChange={(v) => void resize(Number(v))}
              options={SPEECH_LIMITS.map((mb) => ({ value: String(mb), label: mb ? mb + ' MB' : '关闭' }))} />
            <button className="tool danger" aria-label="清空语音缓存" title="清空语音缓存" disabled={!!busy || (!info.speechBytes && !info.speechError)}
              onClick={() => void run('clear')}><Trash2 /></button>
          </div>
          {!!limit && <progress className="study-progress mt-2.5" aria-label="Edge 语音磁盘占用" max={limit * 1024 * 1024} value={info.speechBytes} />}
          <p className="mt-2 text-xs text-zinc-500">{limit ? 'edge-speech.db · 达到上限时，自动移除最久未使用的音频。' : '不保存新的 Edge 语音文件。'}</p>
          {(residual || info.speechError) && <p role="alert" className="mt-1 text-xs text-amber-300">
            {residual ? '已停止写入，但缓存未能清空。请检查 edge-speech.db 后重试。' : '语音缓存不可用，可清空后重试。'}
          </p>}
        </div>
        <button onClick={() => void window.api.openMain('books')} className="flex w-full flex-wrap items-center gap-2 text-sm hover:text-teal-300">
          <BookMarked size={16} className="text-teal-300" />离线词书
          <span className="text-xs text-zinc-500">packs · 临时文件 {fmtBytes(info.bookTempBytes)}</span>
          <span className="ml-auto tabular-nums">{fmtBytes(info.bookBytes)}</span><ChevronRight size={14} />
        </button>
        <dl className="space-y-2">
          {([
            ['词库与学习记录', '含数据库日志', info.dbBytes + info.dbWalBytes],
            ['自动备份', `${info.autoBackupCount} 份 · 最多 7 份`, info.autoBackupBytes],
            ['手动备份', `${info.manualBackupCount} 份 · 不自动删除`, info.manualBackupBytes],
            ['配置文件', '服务、快捷键、界面偏好', info.configBytes],
            ['其他应用数据', '含界面缓存、日志等', info.otherBytes]
          ] as const).map(([label, detail, size]) => (
            <div key={label} className="flex items-center justify-between gap-3">
              <dt className="flex flex-wrap items-baseline gap-x-3">{label}<span className="text-xs text-zinc-500">{detail}</span></dt>
              <dd className="shrink-0 text-[13px] tabular-nums text-zinc-300">{fmtBytes(size)}</dd>
            </div>
          ))}
        </dl>
        {info.incomplete && <p className="text-xs text-amber-300">部分文件无法读取，未计入合计。</p>}
        <div className="flex flex-wrap items-center gap-3 border-t border-zinc-800 pt-3">
          <span title={info.dataDir} className="min-w-32 flex-1 select-text break-all text-xs text-zinc-400">{info.dataDir}</span>
          <button className="tool" title="打开数据文件夹" aria-label="打开数据文件夹" onClick={() => void window.api.openDataDir()}><FolderOpen /></button>
          <button className="flex h-8 items-center gap-1.5 rounded-md bg-teal-700 px-3 text-xs text-white hover:bg-teal-600 disabled:opacity-50"
            disabled={!!busy} onClick={() => void run('backup')}><DatabaseBackup size={15} />{busy === 'backup' ? '备份中…' : '备份词库'}</button>
        </div>
      </>}
    </div>
  )
}
