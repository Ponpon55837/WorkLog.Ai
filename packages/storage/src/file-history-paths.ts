/*
 * What an input path of a file history read may mean (#659): the spellings tried, in order, against the path tables.
 */
import { pathExact, pathKey } from "@work-intelligence/core";
import type { PathContext } from "./search-text.js";

export type PathMatch = "key" | "exact";

/** One spelling an input may mean: `shown` as the answer names it, `match` as the tables and the cursor hold it. */
export interface PathCandidate {
  readonly shown: string;
  readonly match: string;
}

/** A line suffix a tool appends to a path: `:12`, `:12:3`, or `#L7` and the rest of that name, never a folder. */
const LINE_SUFFIX = /(?:#[Ll]\d[^/]*|:\d+(?::\d+)?)$/;

/** The path below a project root or followed worktree, "" for a root itself; anything else stays as written. */
function relativeToRoot(raw: string, contexts: readonly PathContext[]): string {
  const value = raw.replace(/\\/g, "/");
  const lower = value.toLowerCase();
  for (const { rootPath } of contexts) {
    const root = rootPath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    if (root && lower === root) return "";
    if (root && lower.startsWith(`${root}/`)) return value.slice(root.length + 1);
  }
  return value;
}

function withoutProjectName(path: string, contexts: readonly PathContext[]): string {
  const lower = path.toLowerCase();
  const found = contexts.find((each) => each.name && lower.startsWith(`${each.name.toLowerCase()}/`));
  return found ? path.slice(found.name.length + 1) : path;
}

/**
 * `exact` asks for the spelling as written and nothing else. `key` falls back, in order: trimmed, without a leading
 * project name, without a line suffix, without both. At most five, each a match once; none for an input that is no path.
 */
export function pathCandidates(raw: string, mode: PathMatch, contexts: readonly PathContext[]): PathCandidate[] {
  if (raw.trim() === "") return [];
  const literal = relativeToRoot(raw, contexts);
  const trimmed = relativeToRoot(raw.trim(), contexts);
  const noLine = trimmed.replace(LINE_SUFFIX, "");
  const forms =
    mode === "exact"
      ? [literal]
      : [literal, trimmed, withoutProjectName(trimmed, contexts), noLine, withoutProjectName(noLine, contexts)];
  const candidates = new Map<string, PathCandidate>();
  for (const form of forms) {
    const shown = pathExact(form);
    if (shown === undefined) continue;
    const match = mode === "exact" ? shown : pathKey(shown);
    if (!candidates.has(match)) candidates.set(match, { shown, match });
  }
  return [...candidates.values()];
}
