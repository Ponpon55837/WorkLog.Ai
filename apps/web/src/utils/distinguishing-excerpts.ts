/** What each text must show for a reader to tell it from every other text of the list (see `distinguishingExcerpts`). */
const DEFAULT_FLOOR = 24;

/** The longest common prefix of every text with its nearest neighbour in `order` (sorted), as code point counts. */
function neighbourOverlaps(order: readonly (readonly string[])[]): number[] {
  const sorted = order
    .map((characters, index) => ({ characters, index }))
    .sort((left, right) => {
      const length = Math.min(left.characters.length, right.characters.length);
      for (let at = 0; at < length; at += 1) {
        const difference = left.characters[at]!.codePointAt(0)! - right.characters[at]!.codePointAt(0)!;
        if (difference !== 0) return difference;
      }
      return left.characters.length - right.characters.length;
    });
  const overlap = (left: readonly string[], right: readonly string[]): number => {
    let at = 0;
    while (at < left.length && at < right.length && left[at] === right[at]) at += 1;
    return at;
  };
  const longest = new Array<number>(order.length).fill(0);
  for (let position = 1; position < sorted.length; position += 1) {
    const shared = overlap(sorted[position - 1]!.characters, sorted[position]!.characters);
    for (const { index } of [sorted[position - 1]!, sorted[position]!])
      longest[index] = Math.max(longest[index]!, shared);
  }
  return longest;
}

/**
 * For each text, the shortest window that tells it from every other text of the list: its first `p + 1` characters,
 * where `p` is the longest prefix it shares with any other text, or its last `s + 1`, where `s` is the longest shared
 * suffix, whichever is shorter (the prefix on a tie), and never fewer than `floor` characters so a reader still
 * recognises the text. A window that reaches the whole text shows the whole text; a shorter one is marked with an
 * ellipsis on the side that was cut. The longest prefix a text shares with any other is shared with one of its two
 * neighbours in sorted order, so one sort of the texts and one of their reversals give every `p` and `s`: O(k log k · L)
 * for k texts of L characters, not the k² · L of comparing every pair. Equal texts cannot be told apart and show alike.
 */
export function distinguishingExcerpts(texts: readonly string[], floor = DEFAULT_FLOOR): string[] {
  const forward = texts.map((text) => Array.from(text));
  const backward = forward.map((characters) => [...characters].reverse());
  const prefixes = neighbourOverlaps(forward);
  const suffixes = neighbourOverlaps(backward);
  return forward.map((characters, index) => {
    const prefix = Math.max(floor, prefixes[index]! + 1);
    const suffix = Math.max(floor, suffixes[index]! + 1);
    const window = Math.min(prefix, suffix);
    if (window >= characters.length) return characters.join("");
    return prefix <= suffix
      ? `${characters.slice(0, window).join("")}…`
      : `…${characters.slice(characters.length - window).join("")}`;
  });
}
