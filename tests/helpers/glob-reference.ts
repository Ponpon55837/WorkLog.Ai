/**
 * A glob's reference answer, written apart from the product's matcher. `**\/` is zero or more whole folders at the start
 * of a segment, and one segment's `*` anywhere else.
 */
export function referenceGlobMatches(pattern: string, path: string): boolean {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*" && pattern[index + 1] === "*") {
      const folders = pattern[index + 2] === "/";
      const atSegmentStart = index === 0 || pattern[index - 1] === "/";
      source += !folders ? ".*" : atSegmentStart ? "(?:.*/)?" : "[^/]*/";
      index += folders ? 2 : 1;
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return Boolean(path) && new RegExp(`^${source}$`).test(path);
}
