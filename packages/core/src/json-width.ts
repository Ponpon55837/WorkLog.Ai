// A string's size in an answer is the width of its JSON text, not its length: an escaped control character or a lone
// surrogate takes six characters, a quote two. Every cut that must fit an answer is priced here, in one place.

/** What marks a cut text; its width is one. */
const ELLIPSIS = "…";

/**
 * `text` when its JSON text (quotes included) is at most `width`; else its longest prefix that is with "…" after it.
 * The prefix ends between code points, so no surrogate pair is split. Below three characters nothing fits beside the
 * quotes and the "…", and the cut text is empty. One pass that stops at the cut: O(min(|text|, width)).
 */
export function clipToJsonWidth(text: string, width: number): { text: string; truncated: boolean } {
  // Each unit takes at least one character, so a longer text is known to be too wide without being serialized.
  if (text.length + 2 <= width && JSON.stringify(text).length <= width) return { text, truncated: false };
  const room = width - 2 - ELLIPSIS.length;
  if (room < 0) return { text: "", truncated: text.length > 0 };
  let used = 0;
  let end = 0;
  for (const character of text) {
    used += JSON.stringify(character).length - 2;
    if (used > room) break;
    end += character.length;
  }
  return { text: text.slice(0, end) + ELLIPSIS, truncated: true };
}
