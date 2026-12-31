/**
 * The text a search compares, on both sides. fold(a + b) = fold(a) + fold(b) for whole characters, so a piece of a text
 * is found in it: `toLowerCase` alone writes a sigma at the end of a word another way than inside one.
 */
export function foldForSearch(text: string): string {
  return text.toLowerCase().replaceAll("ς", "σ");
}
