/*
 * Every operation whose cost grows with a stored entry or a caller path is charged to the scan budget BEFORE it
 * runs, so an exhausted budget stops the loop and `units` never passes `limit`; stored patterns come from Agents and
 * imports, so the weights per operation are measured costs and must not be lowered without re-measuring.
 */
import {
  decode,
  APPLIES_TO_TOKEN_ANY,
  APPLIES_TO_TOKEN_FOLDERS,
  APPLIES_TO_TOKEN_LITERAL,
  APPLIES_TO_TOKEN_SEGMENT,
  isAppliesToGlob,
  isAppliesToStarToken,
  MAX_CHANGED_PATH_LENGTH,
  MAX_STORED_APPLIES_TO_ENTRIES,
  MAX_STORED_APPLIES_TO_ENTRY_LENGTH,
  tokenizeAppliesToGlobCompact,
} from "@work-intelligence/core";
import { normalizePath, type PathContext } from "./search-text.js";
import { CELLS } from "./stored-cells.js";
import { withoutWord } from "./stored-json.js";

export interface AppliesToBudget {
  limit: number;
  units: number;
  exhausted: boolean;
}

export type AppliesToMatcher = (path: string, budget?: AppliesToBudget) => boolean;

interface CompiledAppliesTo {
  matches: AppliesToMatcher;
  never: boolean;
  glob?: { prefix: string; suffix: string };
}

export interface AppliesToWorkCounter {
  examined: number;
}

/** A text with its KMP failure table. */
interface SearchWord {
  readonly word: string;
  readonly failure: Uint32Array;
}

/** An atom, a run of literals or of `?`, and the wildcards before it. */
interface GlobLayer {
  readonly gap: number;
  readonly size: number;
  /** Absent for a run of `?`. */
  readonly word?: SearchWord;
  /** The atom ends in the path segment where the layer before it did. */
  readonly staysInSegment: boolean;
}

/** `prefix` layers `tail` `suffix`, with `tail` the wildcards after the last atom. */
interface CompiledGlob {
  readonly prefix: string;
  readonly suffix: string;
  readonly layers: readonly GlobLayer[];
  readonly tail: number;
  readonly minLength: number;
  readonly size: number;
}

/** What the layers of one comparison share: the path, up to where the suffix starts. */
interface GlobWalk {
  readonly path: string;
  readonly end: number;
  readonly budget: AppliesToBudget | undefined;
}

interface CacheEntry<T> {
  value: T;
  size: number;
  recent: boolean;
}

interface BoundedCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T, size: number): void;
  clear(): void;
}

export const APPLIES_TO_MATCH_UNIT_LIMIT = 20_000_000;

/**
 * A fixed total cut legitimate 20,000-Session history short, so knowledgeToReview grants this times the ordinary cost
 * before each row: ordinary work uses at most a third, while a crafted entry still runs out.
 */
const APPLIES_TO_GRANT_FACTOR = 3;

const FIRST_MARKER = /\[REDACTED:[a-z_]+\]/;

/**
 * The load bound: the import bound with every character a six-byte JSON escape, compactly serialized. Every list an
 * import stores fits (it checks the import bound on the stored, compact value), and so does every list a write stores
 * (30 entries within the same length, `storableAppliesTo`). Only a hand-edited row or one an older version imported is above it; such a row is never loaded
 * and the projection of the path scopes skips it as `oversized`.
 */
export const MAX_STORED_APPLIES_TO_JSON_BYTES =
  MAX_STORED_APPLIES_TO_ENTRIES * (6 * MAX_STORED_APPLIES_TO_ENTRY_LENGTH + 3) + 2;

/**
 * The read bound of a Session's changed files: one request's limit (200 paths of 1,000 characters), every character
 * escaped. It is not a bound on what is stored: `changedFilesMode: "merge"` adds to the stored list with no total, and
 * one finalize stores up to 800 paths (changed files, provenance, renames and their previous paths). A read that meets
 * a longer list does not load it and says so (related outstanding items return `outstanding.changedFiles`), and an
 * import stores such a list as it is (compacted), never refusing it.
 */
export const MAX_STORED_CHANGED_FILES_JSON_BYTES = 200 * (6 * MAX_CHANGED_PATH_LENGTH + 3) + 2;

const JSON_UNITS_PER_CHAR = 4;
const NORMALIZE_UNITS_PER_CHAR = 4;
const COMPILE_UNITS_PER_CHAR = 16;
const PAIR_UNITS = 12;
/** A character read, at most one fallback in the word and one step along the places reached before. */
const LAYER_UNITS_PER_CHAR = 3;
/** The steps of a binary search over any path. */
const LAYER_UNITS = 32;

// Second-chance eviction: a scan of many distinct long patterns evicts one entry per (charged) miss instead of
// clearing the cache, and a hit costs no reordering.
const CACHE_LIMIT = 512;
const CACHE_CHARACTERS = 256_000;
const globCache = createBoundedCache<CompiledGlob>();
const segmentCache = createBoundedCache<SearchWord>();

// What a layer's gap is, besides the star tokens.
const NO_GAP = APPLIES_TO_TOKEN_LITERAL;
const ANY_THEN_SEGMENT = 5;

/**
 * `lowest[gap][s]`: the first place of the path read last from which `gap` reaches s, never lower for a greater s.
 *   NO_GAP: s; SEGMENT: the start of the segment of s; ANY, FOLDERS: after the last line terminator before s;
 *   ANY_THEN_SEGMENT: after the last line terminator before the segment of s, since after one no `/` can follow.
 * It follows from the path alone, so every glob compared with the path uses it.
 */
let lowest = emptyLowest(1_024);
let lastPath: string | undefined;
/** The places the layers so far reach, ascending, and those the next one reaches. */
let reached = new Uint32Array(1_024);
let reachedNext = new Uint32Array(1_024);

let workCounter: AppliesToWorkCounter | undefined;
let budgetProbe: AppliesToBudget[] | undefined;

function emptyLowest(places: number): Uint32Array[] {
  return Array.from({ length: ANY_THEN_SEGMENT + 1 }, () => new Uint32Array(places));
}

/** Characters `.` in a RegExp without the `s` flag does not match; `**` has always excluded them. */
function isLineTerminatorCode(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
}

function createBoundedCache<T>(): BoundedCache<T> {
  const entries = new Map<string, CacheEntry<T>>();
  let characters = 0;
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      entry.recent = true;
      return entry.value;
    },
    clear() {
      entries.clear();
      characters = 0;
    },
    set(key, value, size) {
      entries.set(key, { value, size, recent: false });
      characters += size;
      // Not charged: it runs only after a charged miss, and its moves are amortized within what hits and misses paid.
      while (entries.size > CACHE_LIMIT || characters > CACHE_CHARACTERS) {
        const [oldestKey, oldest] = entries.entries().next().value as [string, CacheEntry<T>];
        entries.delete(oldestKey);
        if (oldest.recent && oldestKey !== key) {
          oldest.recent = false;
          entries.set(oldestKey, oldest);
        } else {
          characters -= oldest.size;
        }
      }
    },
  };
}

function charge(budget: AppliesToBudget | undefined, cost: number): boolean {
  if (!budget) return true;
  if (budget.exhausted || budget.units + cost > budget.limit) {
    budget.exhausted = true;
    return false;
  }
  budget.units += cost;
  return true;
}

function count(examined: number): void {
  if (workCounter) workCounter.examined += examined;
}

function searchWord(word: string): SearchWord {
  const table = new Uint32Array(word.length);
  let examined = 0;
  let matched = 0;
  for (let index = 1; index < word.length; index += 1) {
    const code = word.charCodeAt(index);
    while (matched > 0 && word.charCodeAt(matched) !== code) {
      matched = table[matched - 1]!;
      examined += 1;
    }
    examined += 1;
    if (word.charCodeAt(matched) === code) matched += 1;
    table[index] = matched;
  }
  count(examined);
  return { word, failure: table };
}

/**
 * Where the next occurrence of the word ends, at most at `end`, or -1 (KMP): `at` characters are read and the last
 * `matched` of them are a start of the word, all of it after an occurrence.
 */
function nextWordEnd(text: string, at: number, end: number, { word, failure }: SearchWord, matched: number): number {
  let examined = 0;
  let found = -1;
  while (at < end && found < 0) {
    const code = text.charCodeAt(at);
    at += 1;
    if (matched === word.length) matched = failure[matched - 1]!;
    while (matched > 0 && word.charCodeAt(matched) !== code) {
      matched = failure[matched - 1]!;
      examined += 1;
    }
    examined += 1;
    if (word.charCodeAt(matched) === code) matched += 1;
    if (matched === word.length) found = at;
  }
  count(examined);
  return found;
}

/** The same for a run of `size` characters without a `/`. */
function nextRunEnd(text: string, at: number, end: number, size: number, matched: number): number {
  const from = at;
  let found = -1;
  while (at < end && found < 0) {
    matched = text.charCodeAt(at) === 47 ? 0 : Math.min(matched + 1, size);
    at += 1;
    if (matched === size) found = at;
  }
  count(at - from);
  return found;
}

function hasAt(text: string, at: number, word: string): boolean {
  if (at < 0 || at + word.length > text.length) return false;
  let index = 0;
  while (index < word.length && text.charCodeAt(at + index) === word.charCodeAt(index)) index += 1;
  count(Math.min(index + 1, word.length));
  return index === word.length;
}

function chargedHasAt(text: string, at: number, word: string, budget: AppliesToBudget | undefined): boolean {
  return charge(budget, word.length) && hasAt(text, at, word);
}

function layerOf(gap: number, size: number, text: string | undefined): GlobLayer {
  return {
    gap,
    size,
    ...(text === undefined ? {} : { word: searchWord(text) }),
    staysInSegment: gap === APPLIES_TO_TOKEN_SEGMENT && !text?.includes("/"),
  };
}

function compileGlob(pattern: string): CompiledGlob {
  const { kinds, codes, length } = tokenizeAppliesToGlobCompact(pattern);
  count(pattern.length);
  const layers: GlobLayer[] = [];
  let [prefix, suffix, minLength] = ["", "", 0];
  let gap = NO_GAP;
  for (let from = 0, to = 1; from < length; from = to, to += 1) {
    const kind = kinds[from]!;
    if (isAppliesToStarToken(kind)) {
      gap = gap === NO_GAP || kind !== APPLIES_TO_TOKEN_SEGMENT ? kind : ANY_THEN_SEGMENT;
      continue;
    }
    while (to < length && kinds[to] === kind) to += 1;
    minLength += to - from;
    const text =
      kind === APPLIES_TO_TOKEN_LITERAL
        ? Array.from(codes.subarray(from, to), (code) => String.fromCharCode(code)).join("")
        : undefined;
    if (text !== undefined && from === 0) prefix = text;
    else if (text !== undefined && to === length) suffix = text;
    else {
      layers.push(layerOf(gap, to - from, text));
      gap = NO_GAP;
    }
  }
  return { prefix, suffix, layers, tail: gap, minLength, size: pattern.length };
}

function cachedGlob(pattern: string, budget: AppliesToBudget | undefined): CompiledGlob | undefined {
  const cached = globCache.get(pattern);
  if (cached) return charge(budget, 1) ? cached : undefined;
  if (!charge(budget, COMPILE_UNITS_PER_CHAR * pattern.length + 1)) return undefined;
  const compiled = compileGlob(pattern);
  globCache.set(pattern, compiled, compiled.size);
  return compiled;
}

function chargedIsGlob(pattern: string, budget: AppliesToBudget | undefined): boolean | undefined {
  if (globCache.get(pattern)) return true;
  if (!charge(budget, pattern.length)) return undefined;
  return isAppliesToGlob(pattern);
}

function segmentWord(word: string, budget: AppliesToBudget | undefined): SearchWord | undefined {
  const cached = segmentCache.get(word);
  if (cached) return charge(budget, 1) ? cached : undefined;
  if (!charge(budget, COMPILE_UNITS_PER_CHAR * (word.length + 2) + 1)) return undefined;
  const compiled = searchWord(`/${word}/`);
  segmentCache.set(word, compiled, compiled.word.length);
  return compiled;
}

/** Fills `lowest` for a path. */
function readPath(path: string): void {
  if (path === lastPath) return;
  if (reached.length <= path.length) {
    lowest = emptyLowest(2 * path.length);
    reached = new Uint32Array(2 * path.length);
    reachedNext = new Uint32Array(2 * path.length);
  }
  let segment = 0;
  let line = 0;
  let lineOfSegment = 0;
  for (let at = 0; at <= path.length; at += 1) {
    lowest[NO_GAP]![at] = at;
    lowest[APPLIES_TO_TOKEN_SEGMENT]![at] = segment;
    lowest[APPLIES_TO_TOKEN_ANY]![at] = line;
    lowest[APPLIES_TO_TOKEN_FOLDERS]![at] = line;
    lowest[ANY_THEN_SEGMENT]![at] = lineOfSegment;
    const code = path.charCodeAt(at);
    if (code === 47) {
      segment = at + 1;
      lineOfSegment = line;
    } else if (isLineTerminatorCode(code)) {
      line = at + 1;
    }
  }
  count(path.length + 1);
  lastPath = path;
}

/** Whether `gap` reaches `to` from `from`, a place not after it; `**\/` ends only where a segment starts. */
function gapReaches(gap: number, from: number, to: number): boolean {
  return (
    from >= lowest[gap]![to]! && (gap !== APPLIES_TO_TOKEN_FOLDERS || lowest[APPLIES_TO_TOKEN_SEGMENT]![to] === to)
  );
}

/** The last place up to `end` that `gap` can reach from `from`: a binary search, as `lowest` never falls. */
function lastReached(gap: number, from: number, end: number): number {
  let [low, high] = [from, end];
  let examined = 0;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lowest[gap]![middle]! <= from) low = middle;
    else high = middle - 1;
    examined += 1;
  }
  count(examined);
  return low;
}

/**
 * One layer: from the `places` first of `reached` to those after its atom, whose number it returns.
 *   R(i + 1) = { s + |atom| : the atom stands at s, some r of R(i) has lowest[gap][s] <= r <= s }
 * The greatest r up to s decides, so both sides are walked once. A place is left out when an earlier one reaches all
 * that it does through the gap after it; the walk ends where that holds for all places to come.
 */
function walkLayer({ path, end, budget }: GlobWalk, layer: GlobLayer, gapAfter: number, places: number): number {
  const { gap, size, word } = layer;
  const lastStart = lastReached(gap, reached[places - 1]!, end);
  const stop = layer.staysInSegment ? lastStart : Math.min(end, lastStart + size);
  if (!charge(budget, LAYER_UNITS_PER_CHAR * (stop - reached[0]!))) return 0;
  const covered = lowest[gapAfter === ANY_THEN_SEGMENT ? APPLIES_TO_TOKEN_ANY : gapAfter]!;
  const next = (at: number, matched: number): number =>
    word ? nextWordEnd(path, at, stop, word, matched) : nextRunEnd(path, at, stop, size, matched);
  let from = 0;
  let made = 0;
  for (let at = next(reached[0]!, 0); at >= 0; at = next(at, size)) {
    while (from + 1 < places && reached[from + 1]! <= at - size) from += 1;
    if (!gapReaches(gap, reached[from]!, at - size)) continue;
    if (made === 0 || reachedNext[made - 1]! < covered[at]!) {
      reachedNext[made] = at;
      made += 1;
    }
    if (covered[stop]! <= at) break;
  }
  count(from);
  [reached, reachedNext] = [reachedNext, reached];
  return made;
}

/**
 * Layered reachability: O(min(layers + 1, path) x path) for a pair. The checks before the layers are exact, never
 * heuristics: a failed one proves there is no match.
 */
function globMatches(glob: CompiledGlob, path: string, budget: AppliesToBudget | undefined): boolean {
  const { prefix, suffix, layers, tail } = glob;
  if (path.length < glob.minLength) return false;
  if (!chargedHasAt(path, 0, prefix, budget)) return false;
  if (!chargedHasAt(path, path.length - suffix.length, suffix, budget)) return false;
  if (!charge(budget, path.length + 1 + LAYER_UNITS * layers.length)) return false;
  readPath(path);
  const walk = { path, end: path.length - suffix.length, budget };
  reached[0] = prefix.length;
  let places = 1;
  for (const [index, layer] of layers.entries()) {
    places = walkLayer(walk, layer, layers[index + 1]?.gap ?? tail, places);
    if (places === 0) return false;
  }
  return gapReaches(tail, reached[places - 1]!, walk.end);
}

function plainStrength(stored: string, queried: string, budget: AppliesToBudget | undefined): number {
  if (!stored || !queried) return 0;
  const storedLength = stored.length;
  const queriedLength = queried.length;
  if (storedLength === queriedLength) return chargedHasAt(stored, 0, queried, budget) ? 1 : 0;
  if (storedLength > queriedLength && stored.charCodeAt(storedLength - queriedLength - 1) === 47) {
    if (chargedHasAt(stored, storedLength - queriedLength, queried, budget)) return 0.8;
  }
  if (queriedLength > storedLength && queried.charCodeAt(queriedLength - storedLength - 1) === 47) {
    if (chargedHasAt(queried, queriedLength - storedLength, stored, budget)) return 0.8;
  }
  if (storedLength < queriedLength + 2) {
    return storedLength > queriedLength &&
      stored.charCodeAt(queriedLength) === 47 &&
      chargedHasAt(stored, 0, queried, budget)
      ? 0.6
      : 0;
  }
  if (stored.charCodeAt(queriedLength) === 47 && chargedHasAt(stored, 0, queried, budget)) return 0.6;
  const segment = segmentWord(queried, budget);
  if (!segment || !charge(budget, 2 * storedLength)) return 0;
  return nextWordEnd(stored, 0, storedLength, segment, 0) >= 0 ? 0.6 : 0;
}

export function createAppliesToBudget(limit = APPLIES_TO_MATCH_UNIT_LIMIT): AppliesToBudget {
  const budget = { limit, units: 0, exhausted: false };
  budgetProbe?.push(budget);
  return budget;
}

/** @internal test-only */
export function setAppliesToBudgetProbe(probe: AppliesToBudget[] | undefined): void {
  budgetProbe = probe;
}

function grantAppliesTo(budget: AppliesToBudget, units: number): void {
  if (!budget.exhausted) budget.limit += units;
}

/**
 * Takes back what was granted since `before` and not spent, so no later work has it:
 *   limit = the fixed allowance + for each list what it spent, at most what was granted for it.
 */
export function settleAppliesTo(budget: AppliesToBudget, before: Pick<AppliesToBudget, "limit" | "units">): void {
  budget.limit = Math.min(budget.limit, before.limit + (budget.units - before.units));
}

export function chargeAppliesTo(budget: AppliesToBudget, units: number): boolean {
  return charge(budget, units);
}

/**
 * @internal test-only
 * Empties both compile caches. Their hits and misses are charged, and a bounded cache holds what the process did
 * before, so the work baseline starts each case from this empty state to make its units a function of the case alone.
 */
export function clearAppliesToCaches(): void {
  globCache.clear();
  segmentCache.clear();
}

/** @internal test-only */
export function setAppliesToWorkCounter(counter: AppliesToWorkCounter | undefined): void {
  workCounter = counter;
}

/**
 * A masked list as a write stores it: an entry the masking took past what an import accepts is its first marker alone.
 * A write takes 1,000 characters, so such an entry is mostly markers and names no path. O(length).
 */
export function storableAppliesTo(masked: readonly string[]): string[] {
  return masked.map((entry) =>
    entry.length > MAX_STORED_APPLIES_TO_ENTRY_LENGTH ? (FIRST_MARKER.exec(entry)?.[0] ?? entry) : entry,
  );
}

/**
 * The entries of one stored list. `APPLIES_TO_GRANT_FACTOR` times the ordinary cost of reading them and of comparing each
 * with every one of `paths` is granted first, for this list alone: the caller settles it (`settleAppliesTo`) when it is
 * done with the list. So the number of lists never spends the budget; what a list costs above its grant does.
 */
export function storedAppliesTo(
  stored: string | null,
  contexts: PathContext[],
  budget: AppliesToBudget,
  paths: { readonly count: number; readonly characters: number },
): Array<{ raw: string; pattern: string }> {
  // appliesToColumnSql found the text above MAX_STORED_APPLIES_TO_JSON_BYTES and did not load it.
  if (stored === null) return [];
  grantAppliesTo(budget, APPLIES_TO_GRANT_FACTOR * (JSON_UNITS_PER_CHAR * stored.length + 1));
  if (!charge(budget, JSON_UNITS_PER_CHAR * stored.length + 1)) return [];
  const list = withoutWord(decode(CELLS.knowledge.applies_to_json, stored), "beside");
  if (!list) return [];
  const context = contexts.reduce((total, item) => total + item.name.length + item.rootPath.length, 0);
  for (const raw of list) {
    const read = (NORMALIZE_UNITS_PER_CHAR + COMPILE_UNITS_PER_CHAR) * raw.length + NORMALIZE_UNITS_PER_CHAR * context;
    const compared = paths.count * (PAIR_UNITS + raw.length) + paths.characters;
    grantAppliesTo(budget, APPLIES_TO_GRANT_FACTOR * (read + compared));
  }
  return normalizedAppliesTo(list, contexts, budget);
}

/** @internal test-only */
export function normalizedAppliesTo(
  list: readonly unknown[],
  contexts: PathContext[],
  budget: AppliesToBudget,
): Array<{ raw: string; pattern: string }> {
  const context = contexts.reduce((total, item) => total + item.name.length + item.rootPath.length, 0);
  const entries: Array<{ raw: string; pattern: string }> = [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    if (!charge(budget, NORMALIZE_UNITS_PER_CHAR * (raw.length + context) + 1)) return entries;
    const pattern = normalizePath(raw, contexts);
    if (pattern) entries.push({ raw, pattern });
  }
  return entries;
}

/**
 * The value, or NULL when it is above the bound. `octet_length` of a TEXT value is the stored length, so SQLite reads
 * the record header and not the value's overflow pages; an expression that compares the value itself (`<> '[]'`, a
 * LIKE) would read every page of it. So the filter below and this CASE are the only places a scan names the column.
 */
export function appliesToColumnSql(column: string): string {
  return `CASE WHEN octet_length(${column}) > ${MAX_STORED_APPLIES_TO_JSON_BYTES} THEN NULL ELSE COALESCE(${column}, '[]') END`;
}

/**
 * True for a row with a stored list: an import and every write store the empty list as `[]`, the only two-byte list,
 * and the test reads only the length (see appliesToColumnSql).
 */
export function hasAppliesToSql(column: string): string {
  return `octet_length(${column}) <> 2`;
}

export function chargeStoredJson(budget: AppliesToBudget, text: string): boolean {
  return charge(budget, JSON_UNITS_PER_CHAR * text.length + 1);
}

export function chargeNormalizePath(budget: AppliesToBudget, path: string, contexts: PathContext[]): boolean {
  const context = contexts.reduce((total, item) => total + item.name.length + item.rootPath.length, 0);
  return charge(budget, NORMALIZE_UNITS_PER_CHAR * (path.length + context) + 1);
}

function compileAppliesToEntry(pattern: string, budget?: AppliesToBudget): CompiledAppliesTo {
  const never = { matches: () => false, never: true };
  if (!pattern) {
    return never;
  }
  const isGlob = chargedIsGlob(pattern, budget);
  if (isGlob === undefined) return never;
  if (isGlob) {
    const glob = cachedGlob(pattern, budget);
    if (!glob) return never;
    return {
      matches: (path, pathBudget) =>
        Boolean(path) && charge(pathBudget, PAIR_UNITS) && globMatches(glob, path, pathBudget),
      never: false,
      glob: { prefix: glob.prefix, suffix: glob.suffix },
    };
  }
  return {
    matches: (path, pathBudget) =>
      Boolean(path) && charge(pathBudget, PAIR_UNITS) && plainStrength(path, pattern, pathBudget) > 0,
    never: false,
  };
}

export function compileAppliesTo(pattern: string, budget?: AppliesToBudget): AppliesToMatcher {
  return compileAppliesToEntry(pattern, budget).matches;
}

/** @internal test-only */
export function matchesAppliesTo(path: string, pattern: string): boolean {
  return compileAppliesTo(pattern)(path);
}

export function appliesToStrength(pattern: string, path: string, budget?: AppliesToBudget): number {
  const isGlob = chargedIsGlob(pattern, budget);
  if (isGlob === undefined) return 0;
  if (isGlob) return compileAppliesTo(pattern, budget)(path, budget) ? 0.8 : 0;
  if (!charge(budget, PAIR_UNITS)) return 0;
  return Math.max(plainStrength(pattern, path, budget), plainStrength(path, pattern, budget));
}

export type AppliesToStrengthMatcher = (path: string, budget?: AppliesToBudget) => number;

export interface CompiledAppliesToStrength {
  strength: AppliesToStrengthMatcher;
  never: boolean;
  glob?: { prefix: string; suffix: string };
}

export function compileAppliesToStrengthEntry(pattern: string, budget?: AppliesToBudget): CompiledAppliesToStrength {
  const never: CompiledAppliesToStrength = { strength: () => 0, never: true };
  const isGlob = chargedIsGlob(pattern, budget);
  if (isGlob === undefined) return never;
  if (isGlob) {
    const compiled = compileAppliesToEntry(pattern, budget);
    return {
      strength: (path, pathBudget) => (compiled.matches(path, pathBudget) ? 0.8 : 0),
      never: compiled.never,
      glob: compiled.glob,
    };
  }
  return {
    strength: (path, pathBudget) =>
      charge(pathBudget, PAIR_UNITS)
        ? Math.max(plainStrength(pattern, path, pathBudget), plainStrength(path, pattern, pathBudget))
        : 0,
    never: false,
  };
}
