export const EDGE_VOICES = [
  { value: 'en-US-AriaNeural', label: '美式 · Aria · 女声' },
  { value: 'en-US-GuyNeural', label: '美式 · Guy · 男声' },
  { value: 'en-GB-HollieNeural', label: '英式 · Hollie · 女声' },
  { value: 'en-GB-OliverNeural', label: '英式 · Oliver · 男声' }
] as const

export type EdgeVoice = typeof EDGE_VOICES[number]['value']

export function edgeVoice(value: unknown): EdgeVoice {
  return EDGE_VOICES.find((v) => v.value === value)?.value ?? EDGE_VOICES[0].value
}

export const SPEECH_LIMITS = [0, 10, 25, 50, 100, 200] as const
export const DEFAULT_SPEECH_LIMIT = 50

export function speechLimit(value: unknown): number {
  return SPEECH_LIMITS.find((n) => n === value) ?? DEFAULT_SPEECH_LIMIT
}
