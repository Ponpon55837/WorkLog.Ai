export type AppliesToGlobToken =
  { kind: "literal"; char: string } | { kind: "one" } | { kind: "segment" } | { kind: "any" } | { kind: "folders" };

/**
 * Writes above it are rejected: compiling a glob allocates per literal run, so a star-heavy glob costs several times
 * the measured compile weight per character. A stored or imported entry above it still matches, charged like any other.
 */
export const MAX_APPLIES_TO_GLOB_STARS = 16;

/** Write limits; matching compares whatever is stored and charges each step to the match budget instead. */
export const MAX_APPLIES_TO_ENTRY_LENGTH = 1_000;
export const MAX_APPLIES_TO_ENTRIES = 30;

/**
 * Import bound, wider than the write limits because credential redaction lengthens an entry. An import checks it on
 * the value it stores, after redaction (project-data-stored-lists.ts), so every row an import stores imports again.
 * A write redacts after its own check and is not held to this bound: an entry of 1,000 characters can be stored
 * longer than 4,096 (a known limitation, `tests/redesign/open/issue-659-applies-to-write-redaction.test.ts`).
 */
export const MAX_STORED_APPLIES_TO_ENTRIES = 100;
export const MAX_STORED_APPLIES_TO_ENTRY_LENGTH = 4_096;

export const APPLIES_TO_TOKEN_LITERAL = 0;
export const APPLIES_TO_TOKEN_ONE = 1;
export const APPLIES_TO_TOKEN_SEGMENT = 2;
export const APPLIES_TO_TOKEN_ANY = 3;
/** `**\/` at the start of a segment: zero or more whole folders. */
export const APPLIES_TO_TOKEN_FOLDERS = 4;

export const APPLIES_TO_GLOB_STARS_FIX = `Use at most ${MAX_APPLIES_TO_GLOB_STARS} * or ** wildcards per appliesTo glob (adjacent stars count once): split it into narrower globs or list plain paths.`;

const GLOB_CHARACTERS = /[*?]/;

export function isAppliesToGlob(pattern: string): boolean {
  return GLOB_CHARACTERS.test(pattern);
}

export interface CompactAppliesToGlob {
  kinds: Uint8Array;
  codes: Uint16Array;
  length: number;
  stars: number;
}

export function isAppliesToStarToken(kind: number): boolean {
  return kind >= APPLIES_TO_TOKEN_SEGMENT;
}

export function tokenizeAppliesToGlobCompact(pattern: string): CompactAppliesToGlob {
  const kinds = new Uint8Array(pattern.length);
  const codes = new Uint16Array(pattern.length);
  let length = 0;
  let stars = 0;
  // Stars are counted apart from the tokens: every `**`, with a slash after it, is one kind, and a run of one kind
  // counts once. So `**/**` is one wildcard, and no stored glob counts more than before `**/` had a token of its own.
  let counted = APPLIES_TO_TOKEN_LITERAL;
  let gluedSlash = -1;
  for (let index = 0; index < pattern.length; index += 1) {
    const code = pattern.charCodeAt(index);
    const double = code === 42 && pattern.charCodeAt(index + 1) === 42;
    let kind = APPLIES_TO_TOKEN_LITERAL;
    if (code === 42 && pattern.charCodeAt(index + 1) === 42) {
      const slash = pattern.charCodeAt(index + 2) === 47;
      if (slash && (index === 0 || pattern.charCodeAt(index - 1) === 47)) {
        kind = APPLIES_TO_TOKEN_FOLDERS;
        index += 2;
      } else {
        // Glued to other text, `**/` is one `*` and a literal slash.
        kind = slash ? APPLIES_TO_TOKEN_SEGMENT : APPLIES_TO_TOKEN_ANY;
        index += 1;
        if (slash) gluedSlash = index + 1;
      }
    } else if (code === 42) {
      kind = APPLIES_TO_TOKEN_SEGMENT;
    } else if (code === 63) {
      kind = APPLIES_TO_TOKEN_ONE;
    }
    if (isAppliesToStarToken(kind)) {
      const counts = double ? APPLIES_TO_TOKEN_ANY : APPLIES_TO_TOKEN_SEGMENT;
      if (counts !== counted) stars += 1;
      counted = counts;
      if (length > 0 && kinds[length - 1] === kind) continue;
    } else if (index !== gluedSlash) {
      counted = APPLIES_TO_TOKEN_LITERAL;
    }
    kinds[length] = kind;
    codes[length] = kind === APPLIES_TO_TOKEN_LITERAL ? code : 0;
    length += 1;
  }
  return { kinds, codes, length, stars };
}

export function tokenizeAppliesToGlob(pattern: string): AppliesToGlobToken[] {
  const { kinds, codes, length } = tokenizeAppliesToGlobCompact(pattern);
  const names = ["literal", "one", "segment", "any", "folders"] as const;
  return Array.from({ length }, (_, index) =>
    kinds[index] === APPLIES_TO_TOKEN_LITERAL
      ? { kind: "literal" as const, char: String.fromCharCode(codes[index]!) }
      : { kind: names[kinds[index]!] as Exclude<AppliesToGlobToken["kind"], "literal"> },
  );
}

export function isOverComplexAppliesToGlob(pattern: string): boolean {
  return isAppliesToGlob(pattern) && tokenizeAppliesToGlobCompact(pattern).stars > MAX_APPLIES_TO_GLOB_STARS;
}
