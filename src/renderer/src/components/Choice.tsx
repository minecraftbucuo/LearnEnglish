import { useRef } from 'react'
import { Select } from '@base-ui/react/select'
import { Combobox } from '@base-ui/react/combobox'
import { Check, ChevronDown, Search, type LucideIcon } from 'lucide-react'

type Option<T> = { value: T; label: string; icon?: LucideIcon }

export function Choice<T extends string>({
  label, value, options, onChange, className = '', compact = false, ref
}: {
  ref?: React.Ref<HTMLButtonElement>
  label: string
  value: T
  options: Option<T>[]
  onChange: (value: T) => void
  className?: string
  compact?: boolean
}): React.JSX.Element {
  const current = options.find((o) => o.value === value)
  const Icon = current?.icon
  return (
    <Select.Root<T> items={options} value={value} modal={false}
      onValueChange={(v) => { if (v !== null && v !== value) onChange(v) }}>
      <Select.Trigger ref={ref} aria-label={label} title={current?.label}
        className={`choice-trigger ${compact ? 'choice-compact' : ''} ${className}`}>
        {Icon && <Icon size={15} className="choice-icon" />}
        <Select.Value className="min-w-0 flex-1 truncate" />
        <ChevronDown className="choice-arrow" size={15} />
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner alignItemWithTrigger={false} align="start" sideOffset={6} collisionPadding={10} className="choice-position">
          <Select.Popup className="choice-menu">
            <Select.List className="choice-list" aria-label={label}>
              {options.map(({ value: id, label: text, icon: ItemIcon }) => (
                <Select.Item key={id} className="choice-item" value={id} label={text}>
                  {ItemIcon && <ItemIcon size={15} className="choice-icon" />}
                  <Select.ItemText className="min-w-0 flex-1 [overflow-wrap:anywhere]">{text}</Select.ItemText>
                  <Select.ItemIndicator className="shrink-0"><Check size={15} strokeWidth={2.5} /></Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  )
}

// 搜索和手动输入分开：查看候选或按 Esc 退出不会改掉原先的模型 ID。
export function ModelField({ label, value, models, onChange }: {
  label: string
  value: string
  models: string[]
  onChange: (id: string) => void
}): React.JSX.Element {
  const anchor = useRef<HTMLDivElement>(null)
  return (
    <div className="min-w-0">
      <span className="mb-1 block text-xs text-zinc-500">{label}</span>
      <div ref={anchor} className="choice-trigger w-full">
        <input className="min-w-0 flex-1 outline-none placeholder:text-zinc-600" value={value}
          aria-label={label} placeholder="模型 ID" spellCheck={false} onChange={(e) => onChange(e.target.value)} />
        {models.length > 0 && (
          <Combobox.Root items={models} autoHighlight value={value || null}
            onValueChange={(v) => { if (v !== null) onChange(v) }}>
            <Combobox.Trigger title={'选择' + label} aria-label={'选择' + label} className="model-trigger">
              <ChevronDown className="choice-arrow" size={16} />
            </Combobox.Trigger>
            <Combobox.Portal>
              <Combobox.Positioner className="choice-position" anchor={anchor} sideOffset={6} collisionPadding={10}>
                <Combobox.Popup className="choice-menu model-menu">
                  <div className="flex items-center gap-2 border-b border-zinc-800 px-3 text-zinc-400">
                    <Search size={15} />
                    <Combobox.Input className="h-10 min-w-0 flex-1 text-sm text-zinc-100 outline-none"
                      placeholder="搜索模型" aria-label="搜索模型" spellCheck={false} />
                    <span className="text-xs tabular-nums">共 {models.length} 个</span>
                  </div>
                  <Combobox.Empty className="px-3 text-sm text-zinc-500 not-empty:pt-3">没有匹配的模型</Combobox.Empty>
                  <Combobox.List className="choice-list" aria-label={label}>
                    {(id: string) => (
                      <Combobox.Item key={id} value={id} className="choice-item">
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{id}</span>
                        <Combobox.ItemIndicator><Check size={15} strokeWidth={2.5}/></Combobox.ItemIndicator>
                      </Combobox.Item>
                    )}
                  </Combobox.List>
                </Combobox.Popup>
              </Combobox.Positioner>
            </Combobox.Portal>
          </Combobox.Root>
        )}
      </div>
    </div>
  )
}
