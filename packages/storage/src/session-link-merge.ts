import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  VERSION_COLUMN,
  type ProjectDataImportStrategy,
  type ProjectDataRow,
  type SessionLinkRelation,
  type VerificationUpdateSource,
  type VersionStanding,
} from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";
import { isDecidedLink, isLiveLink } from "./query/validity.js";
import { compareSqlText } from "./sql-text-order.js";
import { rankSuccessor, versionRank } from "./version-rank.js";

/** The one row a pair of Sessions has, live or removed. */
export type LinkRow = {
  id: string;
  session_id: string;
  related_session_id: string;
  relation: SessionLinkRelation;
  source: VerificationUpdateSource;
  created_at: string;
  removed_at: string | null;
  changed_at: string | null;
};

const LINK_COLUMNS = [
  "id",
  "session_id",
  "related_session_id",
  "relation",
  "source",
  "created_at",
  "removed_at",
  "changed_at",
] as const satisfies ReadonlyArray<keyof LinkRow>;

/** The order of rows alike in every other respect, so that the maximum is one row on every computer. */
const TIE_COLUMNS = ["session_id", "relation", "id", "source", "created_at"] as const satisfies ReadonlyArray<
  keyof LinkRow
>;

const rankOf = (link: LinkRow): number => versionRank("session_links", link)!;

/**
 * The total order of a pair's rows; the pair keeps max(stored, candidate), so no order of writes or imports matters:
 *
 *   decided > automatic; decided: later > earlier; automatic: continues > related, then earlier > later; at one time:
 *   removed > live; TIE_COLUMNS
 *
 * @internal test-only (exported for the model's comparison)
 */
export function compareLinks(left: LinkRow, right: LinkRow): number {
  const decided = isDecidedLink(left);
  return (
    Number(decided) - Number(isDecidedLink(right)) ||
    (decided
      ? rankOf(left) - rankOf(right)
      : Number(left.relation === "continues") - Number(right.relation === "continues") ||
        rankOf(right) - rankOf(left)) ||
    Number(isLiveLink(right)) - Number(isLiveLink(left)) ||
    TIE_COLUMNS.reduce((order, column) => order || compareSqlText(left[column], right[column]), 0)
  );
}

/**
 * max(stored, candidate) by `compareLinks`; the stored row itself when nothing changes.
 *
 * @internal test-only (exported for the model's comparison)
 */
export function mergeLink<Row extends LinkRow>(stored: Row | undefined, candidate: Row): Row {
  return stored && compareLinks(stored, candidate) >= 0 ? stored : candidate;
}

/** max(now, rank(link) + 1 ms): the time of a write that comes after `link` here, whatever clock dated `link`. */
function laterThan(link: LinkRow | undefined, now: string): string {
  if (!link) return now;
  const next = rankSuccessor("session_links", link);
  return Date.parse(now) >= Date.parse(next) ? now : next;
}

/** The key of a pair, whichever of the two Sessions the row starts from. */
export function linkPairKey(link: Pick<LinkRow, "session_id" | "related_session_id">): string {
  return JSON.stringify([link.session_id, link.related_session_id].sort(compareSqlText));
}

/** The decision time of a row that has none: its removal, or its creation on the web, are a person's (as in 1.7). */
export function linkDecidedAt(link: ProjectDataRow): string | null {
  const own = link.changed_at ?? link.removed_at ?? (link.source === "web" ? link.created_at : null);
  return typeof own === "string" ? own : null;
}

/**
 * The one row of a pair from rows as schemas before 89 kept them. There, turning a link around removed its row and made
 * one of the other direction with no `changed_at`: a live row no older than the removal is the decision that replaced it.
 */
function settlePair<Row extends LinkRow>(rows: readonly Row[]): Row {
  const filled = rows.map((row) => ({ ...row, changed_at: linkDecidedAt(row) }));
  const lastRemoved = filled
    .filter((row) => !isLiveLink(row))
    .reduce<Row | undefined>((last, row) => (last && rankOf(last) >= rankOf(row) ? last : row), undefined);
  return filled
    .map((row) =>
      lastRemoved && isLiveLink(row) && rankOf(row) >= rankOf(lastRemoved)
        ? { ...row, changed_at: laterThan(lastRemoved, new Date(rankOf(row)).toISOString()) }
        : row,
    )
    .reduce((kept, row) => mergeLink(kept, row));
}

/** One row per pair, with its decision time: what migration 89 makes of the stored rows and an import of a file's. O(n). */
export function settleLinks<Row extends LinkRow>(rows: readonly Row[]): Row[] {
  const pairs = new Map<string, Row[]>();
  for (const row of rows) {
    const key = linkPairKey(row);
    const pair = pairs.get(key);
    if (pair) pair.push(row);
    else pairs.set(key, [row]);
  }
  return [...pairs.values()].map(settlePair);
}

type LinkRequest = Pick<LinkRow, "session_id" | "related_session_id" | "relation" | "source">;

/** The candidate of a person or `work_link_sessions` that links the pair, dated after what is stored. */
export function decidedLink(stored: LinkRow | undefined, link: LinkRequest, now: string): LinkRow {
  const at = laterThan(stored, now);
  return { id: randomUUID(), created_at: at, ...stored, ...link, removed_at: null, changed_at: at };
}

/** The candidate that removes a link: what the link said stays on the row. */
export function removedLink(stored: LinkRow, now: string): LinkRow {
  const at = laterThan(stored, now);
  return { ...stored, removed_at: at, changed_at: at };
}

/** The copy a person took over the other of a pair: dated after both, so neither computer's old file turns it back. */
export function chosenLink(chosen: LinkRow, other: LinkRow, now: string): LinkRow {
  return { ...chosen, changed_at: laterThan(chosen, laterThan(other, now)) };
}

/**
 * The candidate of a finalize: automatic and dated after what is stored, so it takes only a pair that has no row. An
 * automatic related link it says more of becomes that row.
 */
export function automaticLink(stored: LinkRow | undefined, link: LinkRequest, now: string): LinkRow {
  if (stored && !isDecidedLink(stored) && stored.relation === "related" && link.relation === "continues") {
    return { ...stored, ...link };
  }
  return { id: randomUUID(), created_at: laterThan(stored, now), ...link, removed_at: null, changed_at: null };
}

const PAIR_SQL = "min(session_id, related_session_id), max(session_id, related_session_id)";
const COLUMNS_SQL = LINK_COLUMNS.join(", ");
const VALUES_SQL = LINK_COLUMNS.map((column) => `@${column}`).join(", ");
const TAKEN_SQL = LINK_COLUMNS.filter((column) => column !== "id")
  .map((column) => `${column} = excluded.${column}`)
  .join(", ");

const pairRowSql = (columns: string) => `SELECT ${columns} FROM ${throughIndex("idx_session_links_pair", "l")}
     WHERE min(l.session_id, l.related_session_id) = min(@one, @other)
       AND max(l.session_id, l.related_session_id) = max(@one, @other)`;

export function readPairLink(db: DatabaseSync, sessionId: string, relatedSessionId: string): LinkRow | undefined {
  return prepared(db, pairRowSql(COLUMNS_SQL)).get({ one: sessionId, other: relatedSessionId }) as LinkRow | undefined;
}

/** The pair's row with its vector, which only an import reads. */
export function readVersionedPairLink(
  db: DatabaseSync,
  sessionId: string,
  relatedSessionId: string,
): (LinkRow & { vv: string }) | undefined {
  return prepared(db, pairRowSql(`${COLUMNS_SQL}, ${VERSION_COLUMN}`)).get({
    one: sessionId,
    other: relatedSessionId,
  }) as (LinkRow & { vv: string }) | undefined;
}

/** Writes the row a merge chose: the pair's row takes every column of it, its ID and direction too. */
export function writeLink(db: DatabaseSync, link: LinkRow): void {
  prepared(
    db,
    `INSERT INTO session_links (${COLUMNS_SQL}) VALUES (${VALUES_SQL})
     ON CONFLICT(${PAIR_SQL}) DO UPDATE SET id = excluded.id, ${TAKEN_SQL}`,
  ).run(link);
}

/** The one write of a local entry: the pair keeps max(stored, candidate), and nothing is written when it is stored. */
export function putLink(db: DatabaseSync, stored: LinkRow | undefined, candidate: LinkRow): LinkRow {
  const kept = mergeLink(stored, candidate);
  if (kept !== stored) writeLink(db, kept);
  return kept;
}

/** A link of an import file, whose rows the schema has checked, with the decision time it may lack. */
export function linkRowOf(row: ProjectDataRow): LinkRow {
  return {
    id: String(row.id),
    session_id: String(row.session_id),
    related_session_id: String(row.related_session_id),
    relation: row.relation === "continues" ? "continues" : "related",
    source: row.source === "web" ? "web" : "agent",
    created_at: String(row.created_at),
    removed_at: typeof row.removed_at === "string" ? row.removed_at : null,
    changed_at: linkDecidedAt(row),
  };
}

/** Whether two rows of a pair show one link: from the same Session, of the same kind, and both live or both removed. */
const saysTheSame = (left: LinkRow, right: LinkRow): boolean =>
  left.session_id === right.session_id && left.relation === right.relation && isLiveLink(left) === isLiveLink(right);

/** Whether two rows of a pair are one content: a link a person or an Agent decided says more than an automatic one. */
export const sameLink = (left: LinkRow, right: LinkRow): boolean =>
  saysTheSame(left, right) && isDecidedLink(left) === isDecidedLink(right);

/** Whether the row here says as much as an alike copy of it. */
export const holdsLink = (here: LinkRow, file: LinkRow): boolean => isDecidedLink(here) || !isDecidedLink(file);

/**
 * What an import does with the file's link of a pair that has a row here. A copy made knowing the other follows it.
 * Where nothing proves that and a person or an Agent decided both, neither is taken; otherwise max(stored, file) stands,
 * which an automatic link never is against a decided one. A merge takes no newer content, so there it settles only two
 * writes of one time.
 */
export function linkDisposition(
  stored: LinkRow,
  file: LinkRow,
  standing: VersionStanding,
  strategy: ProjectDataImportStrategy,
): "skip" | "keep" | "update" | "newer" | "both_changed" | "order_unknown" {
  // An automatic link that a finalize said more of keeps its time, and is newer content all the same.
  const oneTime = rankOf(stored) === rankOf(file) && (standing !== "newer" || isDecidedLink(file));
  const taken = strategy === "newer-wins" || oneTime;
  if (saysTheSame(stored, file)) return taken && mergeLink(stored, file) !== stored ? "update" : "skip";
  if (standing === "older") return "keep";
  if (standing !== "newer") {
    if (isDecidedLink(stored) && isDecidedLink(file)) return standing === "unknown" ? "order_unknown" : "both_changed";
    if (mergeLink(stored, file) === stored) return "keep";
  }
  return taken ? "update" : "newer";
}
