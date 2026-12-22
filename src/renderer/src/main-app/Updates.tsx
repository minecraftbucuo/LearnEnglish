import { useEffect, useState } from 'react'
import { Download, ExternalLink, RefreshCw, RotateCw } from 'lucide-react'
import type { UpdateStatus } from '@shared/types'
import { fmtBytes } from '../utils'

export function useUpdates(): UpdateStatus {
  const [status, setStatus] = useState<UpdateStatus>({ phase: 'idle' })
  useEffect(() => {
    let stale = false
    const off = window.api.onUpdateStatus((s) => { stale = true; setStatus(s) })
    void window.api.updateStatus().then((s) => { if (!stale) setStatus(s) })
    return () => { stale = true; off() }
  }, [])
  return status
}

export function Updates({ status }: { status: UpdateStatus }): React.JSX.Element {
  const { phase, version, size, percent } = status
  const busy = phase === 'checking' || phase === 'downloading'
  const labels = {
    idle: '检查更新', unsupported: '仅支持安装版或 AppImage', checking: '检查中…',
    current: '已是最新版本', available: '下载更新', downloading: '下载中 ' + percent + '%',
    ready: '重启并安装', error: '重新检查'
  }
  async function run(): Promise<void> {
    if (phase === 'ready' && !await window.api.confirm({
      message: '现在重启并安装更新？', detail: '已保存的学习进度会保留，当前会话将结束。', okLabel: '重启安装'
    })) return
    await window.api.updateAction(phase === 'available' ? 'download' : phase === 'ready' ? 'install' : 'check')
  }
  const Icon = phase === 'available' ? Download : phase === 'ready' ? RotateCw : RefreshCw
  return (
    <div className="space-y-2 text-xs" aria-live="polite">
      {version && <p>新版本 v{version} {size ? ' · ' + fmtBytes(size) : ''}</p>}
      {status.message && <p className="break-all text-red-400">{status.message}</p>}
      {phase === 'downloading' && <progress className="w-full accent-teal-600" value={percent} max="100" />}
      <div className="flex flex-wrap items-center justify-center gap-3">
        <button disabled={busy || phase === 'unsupported'} onClick={() => void run()}
          className="flex items-center gap-2 rounded-md bg-teal-700 px-3 py-2 text-white disabled:opacity-60">
          <Icon size={14} className={busy ? 'animate-spin' : ''} />{labels[phase]}
        </button>
        <button className="flex items-center gap-1 text-zinc-400" onClick={() =>
          void window.api.openExternal('https://github.com/minecraftbucuo/LearnEnglish/releases/latest')}>
          更新日志 <ExternalLink size={13} />
        </button>
      </div>
    </div>
  )
}
