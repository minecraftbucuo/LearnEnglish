import { LOOKUP_MODES, type LookupMode } from '@shared/books'

export const lookupLabels: Record<LookupMode, { short: string; label: string }> = {
  online: { short: '自动 AI', label: '自动 AI 讲解' },
  fallback: { short: '本地优先', label: '本地优先，未命中自动 AI' },
  local: { short: '手动 AI', label: '本地优先，手动 AI' },
  offline: { short: '仅离线', label: '仅离线' }
}

export const lookupChoices = LOOKUP_MODES.map((value) => ({ value, label: lookupLabels[value].label }))
