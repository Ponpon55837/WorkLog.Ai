/** U+FF01 to U+FF5E stand 0xFEE0 after the ASCII characters they are the wide form of; U+3000 is the wide space. */
const WIDE = /[\uff01-\uff5e\u3000]/g;

/**
 * The text a search compares, on both sides: w(c) = a space for U+3000, c - 0xFEE0 for U+FF01 to U+FF5E, else c; then
 * lowercase, with every sigma as one. fold(a + b) = fold(a) + fold(b) for whole characters, so a piece of a text is
 * found in it: `toLowerCase` alone writes a sigma at the end of a word another way than inside one. w keeps the number
 * of code units, so `lowercaseSpans` of the text finds the place of what was found.
 */
export function foldForSearch(text: string): string {
  return text
    .replace(WIDE, (wide) => (wide === "\u3000" ? " " : String.fromCharCode(wide.charCodeAt(0) - 0xfee0)))
    .toLowerCase()
    .replaceAll("ς", "σ");
}
