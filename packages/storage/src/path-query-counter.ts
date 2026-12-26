import { bitCount, createTrie, unitsOf } from "./pattern-trie.js";

const SLASH = 47;
const BACKSLASH = 92;

/**
 * Counts the distinct `queries` (folded, with `/`, none empty or ending in one) that some stored path matches: they are
 * equal, one is the other's tail, or the query is a directory above the path, at whole segments. Every match is
 * anchored at an end of the path, so a path is read from each end only as far as some query goes on like it, whatever
 * the number of queries.
 */
export function createPathQueryCounter(queries: readonly string[]): (storedPaths: readonly string[]) => number {
  const units = queries.map(unitsOf);
  const heads = createTrie(units);
  const tails = createTrie(units.map((query) => [...query].reverse()));
  for (const trie of [heads, tails]) trie.columns[BACKSLASH] = trie.columns[SLASH]!;
  const lengths = [...new Set(queries.map((query) => query.length))].sort((left, right) => left - right);
  const all = 2 ** queries.length - 1;

  /** Few paths have a slash where a query ends; the others need no walk from their start. */
  const canHaveHead = (path: string): boolean => {
    for (const length of lengths) {
      if (length >= path.length) return false;
      const unit = path.charCodeAt(length);
      if (unit === SLASH || unit === BACKSLASH) return true;
    }
    return false;
  };
  /** The queries that are a directory above the path. */
  const aboveIt = (path: string): number => {
    if (!canHaveHead(path)) return 0;
    const { columns, next, ends, width } = heads;
    let seen = 0;
    let state = 0;
    for (let at = 0; at < path.length; at += 1) {
      const unit = path.charCodeAt(at);
      if (ends[state] !== 0 && (unit === SLASH || unit === BACKSLASH)) seen |= ends[state]!;
      state = next[state * width + columns[unit]!]!;
      if (state === 0) break;
    }
    return seen;
  };
  /** The queries that are the path or its tail, or that it is a tail of. */
  const atItsEnd = (path: string): number => {
    const { columns, next, ends, through, width } = tails;
    const slash = columns[SLASH]!;
    let seen = 0;
    let state = 0;
    for (let at = path.length - 1; at >= 0; at -= 1) {
      const unit = path.charCodeAt(at);
      if (ends[state] !== 0 && (unit === SLASH || unit === BACKSLASH)) seen |= ends[state]!;
      state = next[state * width + columns[unit]!]!;
      if (state === 0) return seen;
    }
    const longer = slash === 0 ? 0 : next[state * width + slash]!;
    return seen | ends[state]! | (longer === 0 ? 0 : through[longer]!);
  };

  return (storedPaths) => {
    let seen = 0;
    for (const path of storedPaths) {
      if (path === "") continue;
      seen |= aboveIt(path) | atItsEnd(path);
      if (seen === all) break;
    }
    return bitCount(seen);
  };
}
