/*
 * The two forms of a stored path (#659): `pathExact` tells spellings apart, `pathKey` is what two spellings of one file
 * share. Neither trims, strips a root or a line suffix, or resolves `..`, unlike the search's `normalizePath`.
 */

/** The longest path a write takes and a read may ask for, one number so that every stored path can be asked for. */
export const MAX_CHANGED_PATH_LENGTH = 1_000;

/** Matches exactly the spellings that `pathExact` changes in more than a trailing `/`. */
const RESPELLED = /[\\\p{Surrogate}]|\/\/|(?:^|\/)\.(?:\/|$)/u;

/** What Unicode composition can change. */
const BEYOND_ASCII = /[\u0080-\uffff]/;

/** The spelling with well-formed UTF-16 and single `/` separators only. */
function withOneSeparator(spelling: string): string {
  return spelling
    .replace(/\p{Surrogate}/gu, "\ufffd")
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
}

function respell(spelling: string): string {
  return withOneSeparator(spelling)
    .split("/")
    .filter((segment) => segment !== ".")
    .join("/");
}

/**
 * The spelling with well-formed UTF-16, `/` as the only separator, no doubled separator, no `.` segment and no
 * trailing `/`; undefined when nothing is left or it holds U+0000, which makes it no path. O(n).
 */
export function pathExact(spelling: string): string | undefined {
  const path = RESPELLED.test(spelling) ? respell(spelling) : spelling;
  const exact = path.endsWith("/") ? path.slice(0, -1) : path;
  return exact === "" || exact.includes("\0") ? undefined : exact;
}

/**
 * The identity of a `pathExact` result regardless of case and Unicode composition. Two files that differ only in case
 * share it. It depends on the Unicode data of the running Node.js, so a change of that data changes stored keys.
 * Lowercase is no case folding, and compatibility forms are other characters: `ß` and `SS`, `İ` and `i`, `ı` and `I`, a
 * final `ς` and a `Σ` with a letter or an extension after it, full-width letters and ligatures stay apart.
 */
export function pathKey(exact: string): string {
  return BEYOND_ASCII.test(exact) ? exact.normalize("NFC").toLowerCase().normalize("NFC") : exact.toLowerCase();
}

/** Final sigma as sigma; stored keys keep both, so a filter folds them as it reads. */
function foldSigma(key: string): string {
  return key.replace(/\u03c2/g, "\u03c3");
}

/**
 * What a typed path filter looks for inside a `pathKey`: the same separators and case, without its `.` segments or
 * the `/` it may start with. Its end stays as typed: a trailing `/` names a folder, a trailing `.` may begin a name. Final sigma is written `\u03c3`, so the key it is sought in
 * has to be folded by the same rule (`foldSigma`): which of the two forms lower-casing gives depends on the next letter.
 */
export function pathNeedle(spelling: string): string {
  return foldSigma(
    pathKey(
      withOneSeparator(spelling)
        .replace(/(^|\/)(?:\.\/)+/g, "$1")
        .replace(/^\//, ""),
    ),
  );
}
