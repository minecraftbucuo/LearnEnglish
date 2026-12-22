import { useEffect, useRef, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { CircleAlert, RefreshCw, RotateCcw, Trash2, X } from 'lucide-react'
import type { DialogOptions } from '@shared/api'

interface Request extends DialogOptions {
  alertOnly: boolean
  resolve: (approved: boolean) => void
}

export function Dialogs(): React.JSX.Element {
  const [queue, setQueue] = useState<Request[]>([])
  const [closing, setClosing] = useState(false)
  const result = useRef<boolean | null>(null)
  const safeButton = useRef<HTMLButtonElement>(null)
  const current = queue[0]

  useEffect(() => window.api.onDialog((options, alertOnly) => new Promise((resolve) => {
    setQueue((q) => [...q, { ...options, alertOnly, resolve }])
  })), [])

  function dismiss(yes: boolean): void {
    if (result.current !== null) return
    result.current = yes
    setClosing(true)
  }

  // 等退场和焦点归还后再执行操作；异步报错和连续确认不会覆盖彼此。
  function afterTransition(open: boolean): void {
    if (open || !current || result.current === null) return
    current.resolve(result.current)
    result.current = null
    setQueue((q) => q.slice(1))
    setClosing(false)
  }

  const Icon = current?.kind === 'delete' ? Trash2 : current?.kind === 'reset' ? RotateCcw
    : current?.alertOnly ? CircleAlert : RefreshCw
  return (
    <Dialog.Root open={!!current && !closing} onOpenChange={(open) => { if (!open) dismiss(false) }}
      onOpenChangeComplete={afterTransition}>
      {current && <Dialog.Portal>
        <Dialog.Backdrop className="modal-shade" />
        <Dialog.Popup className="modal-panel" initialFocus={safeButton} data-danger={!!current.kind || undefined}>
          <div className="flex items-center gap-3">
            <div className="modal-icon"><Icon size={20} /></div>
            <Dialog.Title className="min-w-0 flex-1 text-[17px] font-semibold [overflow-wrap:anywhere]">
              {current.message}
            </Dialog.Title>
            <Dialog.Close title="关闭" aria-label="关闭" className="tool"><X /></Dialog.Close>
          </div>
          <Dialog.Description render={<div />} className="modal-detail">
            {current.subject && <div className="modal-subject">{current.subject}</div>}
            {current.detail}
          </Dialog.Description>
          <div className="mt-5 flex items-center justify-end gap-2.5">
            <Dialog.Close className="modal-action" ref={safeButton}>{current.alertOnly ? '知道了' : '取消'}</Dialog.Close>
            {!current.alertOnly && <button className="modal-action confirm-action" onClick={() => dismiss(true)}>
              {current.okLabel ?? '确定'}
            </button>}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>}
    </Dialog.Root>
  )
}
