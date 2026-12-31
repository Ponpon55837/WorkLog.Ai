import { foldForSearch, lowercaseSpans, parseListSearchTerms, sliceWholeCharacters } from "@work-intelligence/core";

interface HighlightSegment {
  text: string;
  match: boolean;
}

/** The first matches marked: each is an element, and an imported text may hold a word a million times. */
const MARKED_MATCHES = 200;

const escapePattern = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const onOneLine = (value: string): string => value.replace(/\s+/g, " ");

/** The words the server matches for this query: quoted phrases kept together, folded, capped. */
export function searchTerms(query: string): string[] {
  return parseListSearchTerms(query).terms;
}

/** Where `text` holds the terms as the search compares them, each place as a span of `text` itself. */
function* matchedSpans(text: string, terms: string[]): Generator<{ start: number; end: number }, void, undefined> {
  if (terms.length === 0) return;
  const longestFirst = [...terms].sort((a, b) => b.length - a.length);
  const spanOf = lowercaseSpans(text);
  for (const { index, 0: found } of foldForSearch(text).matchAll(
    new RegExp(longestFirst.map(escapePattern).join("|"), "gu"),
  )) {
    yield spanOf(index, index + found.length);
  }
}

/** `text` in at most `2 * MARKED_MATCHES + 1` pieces, which together are the whole of it. */
export function highlightSegments(text: string, query: string): HighlightSegment[] {
  const segments: HighlightSegment[] = [];
  let end = 0;
  for (const span of matchedSpans(text, searchTerms(query))) {
    if (segments.length === 2 * MARKED_MATCHES) break;
    // Two matches can lie in one character, as `İ` is searched as two; it is marked once.
    if (span.end <= end) continue;
    const start = Math.max(end, span.start);
    segments.push({ text: text.slice(end, start), match: false }, { text: text.slice(start, span.end), match: true });
    end = span.end;
  }
  return [...segments, { text: text.slice(end), match: false }].filter((segment) => segment.text !== "");
}

/** One line around the first match, with ellipses where the text was cut. */
export function matchExcerpt(text: string, terms: string[], before = 10, after = 56): string | undefined {
  const flat = onOneLine(text).trim();
  const [found] = matchedSpans(flat, terms.map(onOneLine));
  if (!found) return undefined;
  const start = Math.max(0, found.start - before);
  const end = Math.min(flat.length, found.end + after);
  return `${start > 0 ? "…" : ""}${sliceWholeCharacters(flat, start, end)}${end < flat.length ? "…" : ""}`;
}
