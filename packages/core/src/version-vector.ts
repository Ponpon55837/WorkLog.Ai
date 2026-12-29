import type { ProjectDataTable } from "./index.js";

/**
 * How many times each database has changed what a row says, by the database's author code: `{"<author>": n}`. A column of
 * the tables below, counted by their triggers. A row from before changes were counted starts with one change by a code
 * made from its content (`first-versions.ts`).
 */
export const VERSION_COLUMN = "vv";

/** The tables whose rows are changed after they are made, one by one, on more than one computer. */
export const VERSIONED_TABLES = [
  "sessions",
  "evidence",
  "session_links",
  "knowledge",
  "session_decisions",
  "knowledge_pages",
  "session_diagrams",
  "knowledge_candidates",
  "outstanding_items",
] as const satisfies readonly ProjectDataTable[];

export type VersionedTable = (typeof VERSIONED_TABLES)[number];

export const isVersionedTable = (table: string): table is VersionedTable =>
  (VERSIONED_TABLES as readonly string[]).includes(table);

/**
 * An author is 64 random bits in base64url; a count stays below 10^15, so adding to one is exact. With "~" before it, a
 * code is no computer's: it is made from the content of a row whose changes were not counted.
 */
const VECTOR_TEXT = /^\{(?:"~?[\w-]{11}":[1-9]\d{0,14}(?:,(?!\})|(?=\})))+\}$/;

export const isFirstCode = (code: string): boolean => code.startsWith("~");

/** The counts of a stored vector; undefined for a text no database of ours writes, a repeated author included. */
export function parseVersionVector(text: unknown): Map<string, number> | undefined {
  if (typeof text !== "string" || !VECTOR_TEXT.test(text)) return undefined;
  const counts = JSON.parse(text) as Record<string, number>;
  return JSON.stringify(counts) === text ? new Map(Object.entries(counts)) : undefined;
}

/** The larger count of every author; `left` itself where `right` says no more. */
export function joinVersions(left: string, right: string): string {
  if (left === right) return left;
  const joined = parseVersionVector(left) ?? new Map<string, number>();
  const newer = [...(parseVersionVector(right) ?? [])].filter(([author, count]) => count > (joined.get(author) ?? 0));
  if (newer.length === 0) return left;
  for (const [author, count] of newer) joined.set(author, count);
  return JSON.stringify(Object.fromEntries([...joined].sort(([one], [other]) => (one < other ? -1 : 1))));
}

/**
 * What a row counts that says the same in the file. Where the file tells of a change unknown here, a first code of this
 * side alone goes: it stands for the content both have, and kept it would make the two copies differ for ever.
 */
export function joinAlikeVersions(here: string, file: string): string {
  const joined = joinVersions(here, file);
  const theirs = parseVersionVector(file);
  if (joined === here || !theirs) return joined;
  const counts = Object.entries(JSON.parse(joined) as Record<string, number>);
  return JSON.stringify(Object.fromEntries(counts.filter(([code]) => !isFirstCode(code) || theirs.has(code))));
}

/** `version` without the codes made from content, as a masked row counts: none of what it said is left. */
export function withoutFirstCodes(version: string): string | undefined {
  const own = [...(parseVersionVector(version) ?? [])].filter(([code]) => !isFirstCode(code));
  return own.length > 0 ? JSON.stringify(Object.fromEntries(own)) : undefined;
}

/** `version` with one more change by `author`. */
export function countedVersion(version: string, author: string): string {
  const count = parseVersionVector(version)?.get(author) ?? 0;
  return joinVersions(version, JSON.stringify({ [author]: count + 1 }));
}

/**
 * `newer`: made knowing all of the other; `diverged`: each changed since one state both knew; `unknown`: no code says
 * both knew one, as of two rows that differed before changes were counted.
 */
export type VersionStanding = "same" | "newer" | "older" | "diverged" | "unknown";

/** Where a file's copy of a row stands against the one here. Nothing but the counts says it, no time does. */
export function standingOf(file: string, here: string): VersionStanding {
  const [theirs, ours] = [parseVersionVector(file), parseVersionVector(here)];
  if (!theirs || !ours) return "unknown";
  const exceeds = (left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>) =>
    [...left].some(([author, count]) => count > (right.get(author) ?? 0));
  const [fileSaysMore, hereSaysMore] = [exceeds(theirs, ours), exceeds(ours, theirs)];
  if (fileSaysMore && hereSaysMore) return [...theirs.keys()].some((code) => ours.has(code)) ? "diverged" : "unknown";
  if (fileSaysMore) return "newer";
  return hereSaysMore ? "older" : "same";
}
