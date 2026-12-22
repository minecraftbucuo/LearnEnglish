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
