import { parseListSearchTerms, sliceWholeCharacters } from "@work-intelligence/core";

interface HighlightSegment {
  text: string;
  match: boolean;
}

/** The first matches marked: each is an element, and an imported text may hold a word a million times. */
const MARKED_MATCHES = 200;

const escapePattern = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The words the server matches for this query: quoted phrases kept together, lowercased, capped. */
export function searchTerms(query: string): string[] {
  return parseListSearchTerms(query).terms;
}

function termPattern(terms: string[]): RegExp {
  const longestFirst = [...terms].sort((a, b) => b.length - a.length);
  return new RegExp(`(${longestFirst.map(escapePattern).join("|")})`, "giu");
}

/** `text` in at most `2 * MARKED_MATCHES + 1` pieces, which together are the whole of it. */
export function highlightSegments(text: string, query: string): HighlightSegment[] {
  const terms = searchTerms(query);
  if (!text || terms.length === 0) return [{ text, match: false }];
  const segments: HighlightSegment[] = [];
  let end = 0;
  for (const found of text.matchAll(termPattern(terms))) {
    if (segments.length === 2 * MARKED_MATCHES) break;
    segments.push({ text: text.slice(end, found.index), match: false }, { text: found[0], match: true });
    end = found.index + found[0].length;
  }
  return [...segments, { text: text.slice(end), match: false }].filter((segment) => segment.text !== "");
}

/** One line around the first match, with ellipses where the text was cut. */
export function matchExcerpt(text: string, terms: string[], before = 10, after = 56): string | undefined {
  const flat = text.replace(/\s+/g, " ").trim();
  const found = terms.length > 0 ? termPattern(terms).exec(flat) : null;
  if (!found) return undefined;
  const start = Math.max(0, found.index - before);
  const end = Math.min(flat.length, found.index + found[0].length + after);
  return `${start > 0 ? "…" : ""}${sliceWholeCharacters(flat, start, end)}${end < flat.length ? "…" : ""}`;
}
