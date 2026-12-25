/*
 * The two forms of a stored path (#659): `pathExact` tells spellings apart, `pathKey` is what two spellings of one file
 * share. Neither trims, strips a root or a line suffix, or resolves `.` and `..`, unlike the search's `normalizePath`.
 */

/** The spelling with well-formed UTF-16 and single `/` separators only. */
function withOneSeparator(spelling: string): string {
  return spelling
    .replace(/\p{Surrogate}/gu, "\ufffd")
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
}

/**
 * The spelling with well-formed UTF-16, `/` as the only separator, no doubled separator, no leading `./` and no
 * trailing `/`; undefined when nothing is left or it holds U+0000, which makes it no path. O(n).
 */
export function pathExact(spelling: string): string | undefined {
  const path = withOneSeparator(spelling);
  let start = 0;
  while (path.startsWith("./", start)) start += 2;
  const exact = path.slice(start, path.length > start && path.endsWith("/") ? -1 : undefined);
  return exact === "" || exact.includes("\0") ? undefined : exact;
}

/**
 * The identity of a `pathExact` result regardless of case and Unicode composition. Two files that differ only in case
 * share it. It depends on the Unicode data of the running Node.js, so a change of that data changes stored keys.
 */
export function pathKey(exact: string): string {
  return exact.normalize("NFC").toLowerCase().normalize("NFC");
}

/** Final sigma as sigma; stored keys keep both, so a filter folds them as it reads. */
function foldSigma(key: string): string {
  return key.replace(/\u03c2/g, "\u03c3");
}

/**
 * What a typed path filter looks for inside a `pathKey`: the same separators and case, without the `./` or `/` it may
 * start with. A trailing `/` stays, as it names a folder. Final sigma is written `\u03c3`, so the key it is sought in
 * has to be folded by the same rule (`foldSigma`): which of the two forms lower-casing gives depends on the next letter.
 */
export function pathNeedle(spelling: string): string {
  return foldSigma(pathKey(withOneSeparator(spelling).replace(/^(?:\.?\/)+/, "")));
}
