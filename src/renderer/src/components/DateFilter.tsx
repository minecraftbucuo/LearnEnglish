import { useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'
import { DayPicker } from 'react-day-picker'
import { zhCN } from 'react-day-picker/locale/zh-CN'

const periods = [
  { days: 0, label: '全部时间' }, { days: 1, label: '今天' },
  { days: 7, label: '近 7 天' }, { days: 30, label: '近 30 天' }
] as const

export type DateFilterValue = { from: Date; to: Date; label: string } | null

export function localDay(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function DateFilter({ value, onChange }: {
  value: DateFilterValue
  onChange: (value: DateFilterValue) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => new Date())
  const label = value?.label ?? periods[0].label
  const single = value && localDay(value.from) === localDay(value.to)

  function apply(next: DateFilterValue): void {
    onChange(next)
    setOpen(false)
  }

  function move(offset: number): void {
    setMonth((current) => new Date(current.getFullYear(), current.getMonth() + offset, 1))
  }

  return (
    <Popover.Root open={open} onOpenChange={(next) => {
      if (next) setMonth(value?.to ?? new Date())
      setOpen(next)
    }}>
      <Popover.Trigger className="choice-trigger choice-compact date-trigger" data-active={!!value || undefined}
        aria-label={`添加日期：${label}`} title="添加日期">
        <CalendarDays className="choice-icon" size={14} />
        <span className="flex-1 text-center tabular-nums">{label}</span>
        <ChevronDown className="choice-arrow" size={14} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="start" sideOffset={6} collisionPadding={10} className="choice-position">
          <Popover.Popup aria-label="选择添加日期" initialFocus={false} className="choice-menu date-menu">
            <div className="flex items-center justify-between">
              <button className="tool" title="上一年" onClick={() => move(-12)}><ChevronsLeft /></button>
              <button className="tool" title="上个月" onClick={() => move(-1)}><ChevronLeft /></button>
              <span className="flex-1 text-center text-sm font-semibold tabular-nums" aria-live="polite">
                {month.getFullYear()} 年 {month.getMonth() + 1} 月
              </span>
              <button className="tool" title="下个月" onClick={() => move(1)}><ChevronRight /></button>
              <button className="tool" title="下一年" onClick={() => move(12)}><ChevronsRight /></button>
            </div>
            <DayPicker mode="single" required locale={zhCN} weekStartsOn={1} fixedWeeks showOutsideDays autoFocus
              hideNavigation classNames={{ month_caption: 'hidden' }}
              month={month} onMonthChange={setMonth} selected={single ? value.from : undefined}
              modifiers={value && !single ? { period: { from: value.from, to: value.to } } : undefined}
              modifiersClassNames={{ period: 'date-in-period' }}
              onSelect={(day) => apply({ from: day, to: day, label: localDay(day) })} />
            <div className="date-presets" role="group" aria-label="快捷日期">
              {periods.map((p) => (
                <button key={p.days} aria-pressed={label === p.label} onClick={() => {
                  if (!p.days) return apply(null)
                  const to = new Date()
                  const from = new Date(to)
                  from.setDate(to.getDate() - p.days + 1)
                  apply({ from, to, label: p.label })
                }}>{p.label}</button>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
