export interface TextSpan {
  start: number;
  end: number;
}

/**
 * Turns a span found in `text.toLowerCase()` into the span of `text` it came from. `İ` is one code unit and its
 * lowercase is two, so an offset into the lowercased text is past the same character in the text written.
 */
export function lowercaseSpans(text: string): (from: number, to: number) => TextSpan {
  if (text.toLowerCase().length === text.length) return (start, end) => ({ start, end });
  const starts: number[] = [];
  const ends: number[] = [0];
  let at = 0;
  for (const character of text) {
    for (let unit = character.toLowerCase().length; unit > 0; unit -= 1) {
      starts.push(at);
      ends.push(at + character.length);
    }
    at += character.length;
  }
  return (from, to) => ({ start: starts[from] ?? at, end: ends[to] ?? at });
}
