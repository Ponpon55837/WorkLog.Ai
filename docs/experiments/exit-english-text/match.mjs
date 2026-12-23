// output → source line. Synthetic data is ASCII, so the fixed texts must cover every Han character of an output:
// the longest texts are placed first, each on characters not yet explained, and what is left over is reported.
import { HAN } from './literals.mjs'

const RUN = /\p{Script=Han}/gu
const count = (text) => text.match(RUN)?.length ?? 0
// The same words in a catalog and in a source that always writes them: an English user met the second.
const FALLBACK = /\/locales\/zh-TW\.json$|\/shell\/[\w-]*i18n\.ts$|\/agent-usage\/report\.ts$/

export function matcher(literals) {
  const texts = new Map()
  for (const literal of literals) {
    if (literal.form === 'regex') continue
    // A line of a catalog or document is stored with its key or indent; its text is what the output shows.
    const parts = literal.form === 'json' ? [literal.parts[0].replace(/^"[^"]*":\s*"|",?$/g, '')] : literal.parts
    const wanted = parts.flatMap((part) => part.split(/\{\w+\}/)).filter((part) => HAN.test(part))
    if (wanted.length === 0) continue
    const key = JSON.stringify(wanted)
    const entry = texts.get(key) ?? { wanted, size: count(wanted.join('')), places: [], fallback: true }
    const fallback = FALLBACK.test(literal.file)
    if (entry.fallback && !fallback) entry.places = []
    if (entry.fallback || !fallback) entry.places.push(literal)
    entry.fallback &&= fallback
    texts.set(key, entry)
  }
  const ordered = [...texts.values()].sort((a, b) => b.size - a.size || a.fallback - b.fallback)

  return function attribute(output) {
    let left = output
    const places = []
    if (!HAN.test(left)) return { places, left: '' }
    for (const entry of ordered) {
      for (let again = true; again; ) {
        const spans = []
        let from = 0
        for (const part of entry.wanted) {
          const start = left.indexOf(part, from)
          if (start < 0) break
          spans.push([start, start + part.length])
          from = start + part.length
        }
        again = spans.length === entry.wanted.length
        if (!again) continue
        for (const [start, end] of spans) left = left.slice(0, start) + '\0'.repeat(end - start) + left.slice(end)
        if (!places.includes(entry)) places.push(entry)
      }
      if (!HAN.test(left)) break
    }
    return { places, left: (left.match(/[\p{Script=Han}][^\0\n]*/gu) ?? []).join(' … ') }
  }
}
