import { bitCount, childOf, createTrie, foldUnit, unitsOf } from "./pattern-trie.js";

const SLASH = 47;
const BACKSLASH = 92;

/** A stored path is read with `/` for `\\` and its ASCII capitals small. */
function pathUnit(path: string, at: number): number {
  const unit = path.charCodeAt(at);
  return unit === BACKSLASH ? SLASH : foldUnit(unit);
}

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
  const lengths = [...new Set(queries.map((query) => query.length))].sort((left, right) => left - right);
  const all = 2 ** queries.length - 1;

  /** Few paths have a slash where a query ends; the others need no walk from their start. */
  const canHaveHead = (path: string): boolean => {
    for (const length of lengths) {
      if (length >= path.length) return false;
      if (pathUnit(path, length) === SLASH) return true;
    }
    return false;
  };
  /** The queries that are a directory above the path. */
  const aboveIt = (path: string): number => {
    if (!canHaveHead(path)) return 0;
    let seen = 0;
    let state = 0;
    for (let at = 0; at < path.length; at += 1) {
      const unit = pathUnit(path, at);
      if (unit === SLASH) seen |= heads.ends[state]!;
      state = childOf(heads, state, unit);
      if (state === 0) break;
    }
    return seen;
  };
  /** The queries that are the path or its tail, or that it is a tail of. */
  const atItsEnd = (path: string): number => {
    let seen = 0;
    let state = 0;
    for (let at = path.length - 1; at >= 0; at -= 1) {
      const unit = pathUnit(path, at);
      if (unit === SLASH) seen |= tails.ends[state]!;
      state = childOf(tails, state, unit);
      if (state === 0) return seen;
    }
    // State 0 is no child, and no word passes through it.
    return seen | tails.ends[state]! | tails.through[childOf(tails, state, SLASH)]!;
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
