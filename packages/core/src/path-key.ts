/*
 * The two forms of a stored path (#659): `pathExact` tells spellings apart, `pathKey` is what two spellings of one file
 * share. Neither trims, strips a root or a line suffix, or resolves `.` and `..`, unlike the search's `normalizePath`.
 */

/** The longest path a write takes and a read may ask for, one number so that every stored path can be asked for. */
export const MAX_CHANGED_PATH_LENGTH = 1_000;

/**
 * The spelling with well-formed UTF-16, `/` as the only separator, no doubled separator, no leading `./` and no
 * trailing `/`; undefined when nothing is left or it holds U+0000, which makes it no path. O(n).
 */
export function pathExact(spelling: string): string | undefined {
  const path = spelling
    .replace(/\p{Surrogate}/gu, "\ufffd")
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
  let start = 0;
  while (path.startsWith("./", start)) start += 2;
  const exact = path.slice(start, path.length > start && path.endsWith("/") ? -1 : undefined);
  return exact === "" || exact.includes("\0") ? undefined : exact;
}

/**
 * The identity of a `pathExact` result regardless of case and Unicode composition. Two files that differ only in case
 * share it. It depends on the Unicode data of the running Node.js, so a change of that data changes stored keys.
 * Lowercase is no case folding, and compatibility forms are other characters: `ß` and `SS`, `İ` and `i`, `ı` and `I`, a
 * final `ς` and a `Σ` with a letter or an extension after it, full-width letters and ligatures stay apart.
 */
export function pathKey(exact: string): string {
  return exact.normalize("NFC").toLowerCase().normalize("NFC");
}
