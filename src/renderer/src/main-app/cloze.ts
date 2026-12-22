/** 优先取查询原句，只保留空格两边的文本，避免选中或复制时泄露答案。 */
export function clozeParts(word: string, examples: (string | null)[]): string[] | null {
  const w = word.trim()
  if (!w || w.length > 40) return null
  const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const target = new RegExp(`\\b${esc}(?:s|es|ed|d|ing)?\\b`, 'i')
  for (const example of examples) {
    if (!example || example.length >= 350) continue
    const plain = example.replace(/\*\*/g, '').replace(/__([^_]+)__/g, '$1')
    const parts = plain.split(target)
    if (parts.length > 1) return parts
  }
  return null
}
