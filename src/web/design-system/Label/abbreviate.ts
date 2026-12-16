const CJK = /[㐀-䶿一-鿿぀-ヿ豈-﫿]/

/** How a label is written when space is short. Phrases become lowercase initials ("what is behind the door" → "wibtd"),
    CJK longer than four characters is truncated ("我真的很愛你" → "我真的很..."), and single words are left alone. */
export function abbreviate(label: string) {
  const raw = label.trim()
  if (CJK.test(raw)) {
    const chars = Array.from(raw.replace(/\s+/g, ''))
    return chars.length > 4 ? chars.slice(0, 4).join('') + '...' : chars.join('')
  }
  const words = raw.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length < 2) return raw.toLowerCase()
  return words.map((w) => (w.match(/[\p{L}\p{N}]/u) ?? [''])[0]).join('')
}
