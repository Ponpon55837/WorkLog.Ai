import { lowercaseSpans } from "@work-intelligence/core";
import { sliceWholeCharacters } from "@work-intelligence/shared";

/** The scripts indexed as character pairs. The long vowel mark `ー` belongs to none, so it is listed by itself. */
export const CJK_CLASS = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\u30fc";
const SYMBOL_LANGUAGE_TOKENS: Record<string, string> = { "c++": "cplusplus", "c#": "csharp", "f#": "fsharp" };
const NON_CJK_LETTER = `(?![${CJK_CLASS}])\\p{L}`;
const SYMBOL_LANGUAGE = `(?<!${NON_CJK_LETTER}|(?![${CJK_CLASS}])\\p{N}|[+#])(?:c\\+\\+|c#|f#)(?!${NON_CJK_LETTER}|[+#])`;
// A word starts with a letter or digit and keeps the combining marks that follow (Thai, Devanagari and the like).
const WORD = `(?:(?![${CJK_CLASS}])[\\p{L}\\p{N}])(?:(?![${CJK_CLASS}])[\\p{L}\\p{N}\\p{M}])*`;
const TOKEN_RUN = new RegExp(`(${SYMBOL_LANGUAGE})|([${CJK_CLASS}]+)|(${WORD})`, "giu");
/** Enough for a word, not needed for one: NFKC keeps two ASCII letters or digits side by side and a CJK character CJK. */
const SURE_WORD = new RegExp(`[A-Za-z0-9]{2}|[${CJK_CLASS}]`, "u");

// Dropped from queries only; the index keeps them so document statistics stay honest.
const QUERY_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "can",
  "do",
  "does",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "what",
  "when",
  "where",
  "which",
  "why",
  "with",
  "什麼",
  "為什",
  "怎麼",
  "如何",
  "哪裡",
  "哪些",
  "我們",
  "這個",
  "那個",
  "一個",
  "可以",
  "是否",
  "有沒",
  "沒有",
  "的問",
]);

function splitIdentifier(run: string): string[] {
  return run
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2")
    .split(" ");
}

/** The words of the text in order, read no further than the match that makes them `enough`. */
function firstTokens(text: string, enough: number): string[] {
  const tokens: string[] = [];
  for (const match of text.normalize("NFKC").matchAll(TOKEN_RUN)) {
    if (tokens.length >= enough) break;
    const [, symbolLanguage, cjk, word] = match;
    if (symbolLanguage) {
      tokens.push(SYMBOL_LANGUAGE_TOKENS[symbolLanguage.toLowerCase()]!);
    } else if (cjk) {
      const chars = Array.from(cjk);
      if (chars.length === 1) {
        tokens.push(cjk);
        continue;
      }
      for (let index = 0; index < chars.length - 1; index += 1) {
        tokens.push(`${chars[index]}${chars[index + 1]}`);
      }
    } else if (word) {
      const whole = word.toLowerCase();
      if (whole.length >= 2) {
        tokens.push(whole);
      }
      const parts = splitIdentifier(word);
      if (parts.length > 1) {
        for (const part of parts) {
          if (part.length >= 2) {
            tokens.push(part.toLowerCase());
          }
        }
      }
    }
  }
  return tokens;
}

export function tokenize(text: string): string[] {
  return firstTokens(text, Infinity);
}

/** Whether `tokenize` finds a word in the text. */
export function hasWord(text: string): boolean {
  return SURE_WORD.test(text) || firstTokens(text, 1).length > 0;
}

export interface QueryWord {
  word: string;
  terms: string[];
}

export function parseQueryWords(query: string): QueryWord[] {
  const words: QueryWord[] = [];
  for (const word of query.split(/[\s,;，；、。]+/u)) {
    const terms = [...new Set(tokenize(word))].filter((term) => !QUERY_STOPWORDS.has(term));
    if (terms.length > 0) {
      words.push({ word, terms });
    }
  }
  return words;
}

function matchesByPrefix(term: string): boolean {
  return /^[a-z0-9]{4,}$/.test(term);
}

export function ftsTermExpression(term: string): string {
  return matchesByPrefix(term) ? `"${term}"*` : `"${term}"`;
}

/** The in-memory form of `ftsTermExpression`: the same terms match the start of a token. */
export function hasTerm(tokens: ReadonlySet<string>, term: string): boolean {
  if (tokens.has(term)) return true;
  if (!matchesByPrefix(term)) return false;
  for (const token of tokens) if (token.startsWith(term)) return true;
  return false;
}

export interface MarkdownSection {
  heading: string;
  content: string;
}

/**
 * The Markdown code fence open after `line`, "" outside one, by CommonMark's rules: a fence closes only with its own
 * character at least as many times and nothing but spaces after it, and a backtick fence cannot open on a line that has
 * another backtick. Indentation is the caller's rule.
 */
export function fenceAfter(open: string, line: string): string {
  const match = /^\s*(`{3,}|~{3,})/.exec(line);
  if (!match) return open;
  const fence = match[1]!;
  const rest = line.slice(match[0].length);
  if (!open) return fence.startsWith("`") && rest.includes("`") ? "" : fence;
  return fence.startsWith(open) && /^[ \t]*$/.test(rest) ? "" : open;
}

/** The lines that can be a heading or a fence, by how they begin: no other line decides where a section starts. */
const MARKED_LINE = /(?:^|\n)([^\S\n]{0,3}[#`~][^\n]*?)(?=\r?\n|$)/g;

/** The sections in order, each cut when it is asked for: the text is read no further than the heading that ends it. */
export function* splitMarkdownSections(markdown: string): Generator<MarkdownSection> {
  let heading = "";
  let start = 0;
  let fence = "";
  const contentTo = (end?: number) => markdown.slice(start, end).replaceAll("\r\n", "\n").trim();
  for (const { 1: line = "", index } of markdown.matchAll(MARKED_LINE)) {
    fence = fenceAfter(fence, line);
    const headingMatch = fence ? null : /^\s{0,3}#{1,3}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!headingMatch) continue;
    const content = contentTo(index);
    if (content) yield { heading, content };
    heading = headingMatch[1] ?? "";
    start = index;
  }
  const content = contentTo();
  if (content) yield { heading, content };
}

/**
 * At most `maxLength` characters around the first term found. With `lead`, the excerpt starts that many characters
 * before the term even where less than `maxLength` follows: for a line that shows only the excerpt's beginning.
 */
export function excerptAround(text: string, terms: string[], maxLength = 220, lead?: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const lower = collapsed.toLowerCase();
  let position = -1;
  for (const term of terms) {
    const found = lower.indexOf(term);
    if (found >= 0 && (position < 0 || found < position)) {
      position = found;
    }
  }
  if (position >= 0) position = lowercaseSpans(collapsed)(position, position).start;
  if (lead === undefined && collapsed.length <= maxLength) {
    return collapsed;
  }
  const start =
    lead === undefined
      ? Math.max(0, Math.min(position < 0 ? 0 : position - Math.floor(maxLength / 3), collapsed.length - maxLength))
      : Math.max(0, position - lead);
  const slice = sliceWholeCharacters(collapsed, start, start + maxLength);
  return `${start > 0 ? "…" : ""}${slice}${start + maxLength < collapsed.length ? "…" : ""}`;
}

export type ReferenceKind = "path" | "commit" | "url";

export interface NormalizedReference {
  kind: ReferenceKind;
  value: string;
}

export interface PathContext {
  name: string;
  rootPath: string;
}

const COMMIT_SHA = /^[0-9a-f]{7,40}$/i;
const URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const LOWERED_ROOT_LIMIT = 64;
const loweredRoots = new Map<string, string>();

/** Not a RegExp: `/\/+$/` retries from every slash of a run (quadratic). */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return end === value.length ? value : value.slice(0, end);
}

function loweredRoot(rootPath: string): string {
  let root = loweredRoots.get(rootPath);
  if (root === undefined) {
    if (loweredRoots.size >= LOWERED_ROOT_LIMIT) loweredRoots.clear();
    root = trimTrailingSlashes(rootPath.replace(/\\/g, "/")).toLowerCase();
    loweredRoots.set(rootPath, root);
  }
  return root;
}

function isLineTerminatorCode(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
}

/** `value.replace(/#L\d+.*$/i, "")` in linear time; the RegExp backtracks from every `#L` (quadratic). */
function stripLineAnchor(value: string): string {
  let from = 0;
  for (let index = value.length - 1; index >= 0; index -= 1) {
    if (isLineTerminatorCode(value.charCodeAt(index))) {
      from = index + 1;
      break;
    }
  }
  for (let index = from; index + 2 < value.length; index += 1) {
    if (value.charCodeAt(index) !== 35) continue;
    const letter = value.charCodeAt(index + 1);
    const digit = value.charCodeAt(index + 2);
    if ((letter === 76 || letter === 108) && digit >= 48 && digit <= 57) return value.slice(0, index);
  }
  return value;
}

/**
 * `value` after `prefix`, compared ignoring case; undefined when it does not start so. The cut is the prefix's own
 * length: lowercasing can lengthen a string (`İ`), so a lowercased length would cut too much.
 */
export function afterPrefix(value: string, prefix: string): string | undefined {
  return value.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase() ? value.slice(prefix.length) : undefined;
}

export function normalizePath(raw: string, projects: PathContext[] = []): string {
  let value = raw.trim();
  if (value.includes("\\")) value = value.replace(/\\/g, "/");
  if (value.startsWith("./")) value = value.slice(2);
  value = stripLineAnchor(value);
  const last = value.charCodeAt(value.length - 1);
  if (last >= 48 && last <= 57) value = value.replace(/:\d+(?::\d+)?$/, "");
  const lower = value.toLowerCase();
  for (const project of projects) {
    const root = loweredRoot(project.rootPath);
    if (root && (lower === root || lower.startsWith(`${root}/`))) {
      return trimTrailingSlashes(lower.slice(root.length + 1));
    }
  }
  for (const project of projects) {
    const name = project.name.toLowerCase();
    if (name && lower.startsWith(`${name}/`)) {
      return trimTrailingSlashes(lower.slice(name.length + 1));
    }
  }
  return trimTrailingSlashes(lower);
}

export function normalizeReference(reference: string, projects: PathContext[] = []): NormalizedReference[] {
  const results: NormalizedReference[] = [];
  for (const part of reference.split(/\s+|[(),]|@(?=[0-9a-f]{7,40}\b)/i)) {
    const value = part.trim();
    if (!value) {
      continue;
    }
    if (COMMIT_SHA.test(value)) {
      results.push({ kind: "commit", value: value.toLowerCase() });
    } else if (URL_PATTERN.test(value)) {
      results.push({ kind: "url", value });
    } else if (/[/\\.]/.test(value)) {
      const path = normalizePath(value, projects);
      if (path) {
        results.push({ kind: "path", value: path });
      }
    }
  }
  return results;
}

export function pathMatchStrength(stored: string, queried: string): number {
  if (!stored || !queried) {
    return 0;
  }
  if (stored === queried) {
    return 1;
  }
  if (stored.endsWith(`/${queried}`) || queried.endsWith(`/${stored}`)) {
    return 0.8;
  }
  if (stored.startsWith(`${queried}/`) || stored.includes(`/${queried}/`)) {
    return 0.6;
  }
  return 0;
}

export function pathBasename(path: string): string {
  const index = path.lastIndexOf("/");
  return index >= 0 ? path.slice(index + 1) : path;
}
