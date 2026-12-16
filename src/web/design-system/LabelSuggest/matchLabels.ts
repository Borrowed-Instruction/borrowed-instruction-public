/** Existing labels for a typed fragment: labels whose first word, or any later word, starts with it. */
export function matchLabels(labels: string[], typed: string, exclude: string[] = [], max = 8) {
  const q = typed.trim().toLowerCase()
  if (!q) return []
  const starts: string[] = []
  const inner: string[] = []
  labels.forEach((l) => {
    if (exclude.includes(l)) return
    const s = l.toLowerCase()
    if (s.startsWith(q)) starts.push(l)
    else if (s.split(/\s+/).some((w) => w.startsWith(q))) inner.push(l)
  })
  return [...starts, ...inner].slice(0, max)
}
