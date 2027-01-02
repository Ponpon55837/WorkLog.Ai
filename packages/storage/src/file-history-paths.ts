/*
 * What an input path of a file history read may mean (#659): the spellings tried, in order, against the path tables.
 */
import { decode, pathExact, pathKey } from "@work-intelligence/core";
import { renameEnds } from "./projector/session-paths.js";
import { compareSqlText } from "./sql-text-order.js";
import { belowPrefix, prefixKey, type PathContext } from "./search-text.js";
import { CELLS } from "./stored-cells.js";
import { withoutWord } from "./stored-json.js";

export type PathMatch = "key" | "exact";

/** One spelling an input may mean: `shown` as the answer names it, `match` as the tables and the cursor hold it. */
export interface PathCandidate {
  readonly shown: string;
  readonly match: string;
}

/** The old paths of a file: several, or one whose place in the history is not known, make it `uncertain`. */
interface RenameSources {
  previousPaths: string[];
  uncertain: boolean;
}

/** A line suffix a tool appends to a path: `:12`, `:12:3`, or `#L7` and the rest of that name, never a folder. */
const LINE_SUFFIX = /(?:#[Ll]\d[^/]*|:\d+(?::\d+)?)$/;

/** The spelling below a prefix, by whole segments: a key has as many as its spelling but not as many characters. */
function spelledBelow(exact: string, prefix: string): string | undefined {
  const cut = prefixKey(prefix);
  const below = belowPrefix(pathKey(exact), cut);
  return below === undefined ? undefined : exact.split("/").slice(cut.split("/").length).join("/");
}

/** A recorded spelling as the tables and the cursor of `mode` hold it. */
export function pathMatch(path: string, mode: PathMatch): string {
  return mode === "exact" ? path : pathKey(path);
}

/** The path below a project root or followed worktree, "" for a root itself; anything else stays as written. */
function relativeToRoot(exact: string, contexts: readonly PathContext[]): string {
  for (const { rootPath } of contexts) {
    const below = spelledBelow(exact, rootPath);
    if (below !== undefined) return below;
  }
  return exact;
}

function withoutProjectName(exact: string, contexts: readonly PathContext[]): string {
  for (const { name } of contexts) {
    const below = spelledBelow(exact, name);
    if (below) return below;
  }
  return exact;
}

/**
 * `exact` asks for the spelling as written and nothing else. `key` falls back, in order: trimmed, without a leading
 * project name, without a line suffix, without both. At most five, each a match once; none for an input that is no path.
 */
export function pathCandidates(raw: string, mode: PathMatch, contexts: readonly PathContext[]): PathCandidate[] {
  if (raw.trim() === "") return [];
  const literal = relativeToRoot(pathExact(raw) ?? "", contexts);
  const trimmed = relativeToRoot(pathExact(raw.trim()) ?? "", contexts);
  const noLine = trimmed.replace(LINE_SUFFIX, "");
  const forms =
    mode === "exact"
      ? [literal]
      : [literal, trimmed, withoutProjectName(trimmed, contexts), noLine, withoutProjectName(noLine, contexts)];
  const candidates = new Map<string, PathCandidate>();
  for (const form of forms) {
    const shown = pathExact(form);
    if (shown === undefined) continue;
    const match = pathMatch(shown, mode);
    if (!candidates.has(match)) candidates.set(match, { shown, match });
  }
  return [...candidates.values()];
}

/**
 * The paths the list's renames brought into `match`, as `derive` reads the list (`renameEnds`). A rename within one
 * match is none. Uncertain with more than one source, or when a rename into the path shares a file with another of the
 * list (a -> b with x -> a), as the list records no order. O(r log r).
 */
export function renameHint(changesJson: string, mode: PathMatch, match: string): RenameSources | undefined {
  const list = withoutWord(decode(CELLS.sessions.changed_file_changes_json, changesJson), "beside");
  if (!list) return undefined;
  const same = (path: string) => pathMatch(path, mode);
  const renames = list.flatMap((item) => {
    const ends = renameEnds(item);
    if (!ends?.renamed || same(ends.from!) === same(ends.to)) return [];
    return [{ from: ends.from!, fromMatch: same(ends.from!), toMatch: same(ends.to) }];
  });
  const into = renames.filter((rename) => rename.toMatch === match);
  if (into.length === 0) return undefined;
  const previousPaths = [...new Set(into.map((rename) => rename.from))].sort(compareSqlText);
  const sources = new Set(into.map((rename) => rename.fromMatch));
  const chained =
    renames.some((rename) => sources.has(rename.toMatch)) || renames.some((rename) => rename.fromMatch === match);
  return { previousPaths, uncertain: previousPaths.length > 1 || chained };
}
