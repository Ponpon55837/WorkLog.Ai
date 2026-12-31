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
 * An author is random: 64 bits in base64url, or the 44 of 11 hexadecimal digits where SQL makes it. A count stays below
 * 10^15, so adding to one is exact. With "~" before it, a code is no computer's: it is made from the content of a row
 * whose changes were not counted.
 */
const VECTOR_TEXT = /^\{(?:"~?[\w-]{11}":[1-9]\d{0,14}(?:,(?!\})|(?=\})))+\}$/;

const isFirstCode = (code: string): boolean => code.startsWith("~");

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

function hasOwnFirstCode(left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>): boolean {
  return [...left.keys()].some((code) => isFirstCode(code) && !right.has(code));
}

/**
 * Where a file's copy of a row stands against the one here. Nothing but the counts says it, no time does.
 *
 * Two copies with a first code in common are not told apart by the other ones that only one of them has: such a code
 * stands for the same content as the common one, or for a choice made since, and that choice is a count which is
 * compared. Where each has one that the other lacks, each was changed by itself, and every code is compared.
 */
export function standingOf(file: string, here: string): VersionStanding {
  const [theirs, ours] = [parseVersionVector(file), parseVersionVector(here)];
  if (!theirs || !ours) return "unknown";
  const settled =
    [...theirs.keys()].some((code) => isFirstCode(code) && ours.has(code)) &&
    !(hasOwnFirstCode(theirs, ours) && hasOwnFirstCode(ours, theirs));
  const exceeds = (left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>) =>
    [...left].some(([code, count]) => count > (right.get(code) ?? 0) && !(settled && isFirstCode(code)));
  const [fileSaysMore, hereSaysMore] = [exceeds(theirs, ours), exceeds(ours, theirs)];
  if (fileSaysMore && hereSaysMore) return [...theirs.keys()].some((code) => ours.has(code)) ? "diverged" : "unknown";
  if (fileSaysMore) return "newer";
  return hereSaysMore ? "older" : "same";
}
