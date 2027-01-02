/*
 * The Session text projection (#659): what the Sessions list searches, one full-text row of trigrams per Session. A
 * phrase of trigrams is found exactly where the substring is, so for a word of three or more characters
 *   MATCH(word) = { s | instr(text(s), word) > 0 }
 * and the count and the page need no second look at the text. `session_texts` holds, per indexed Session, only what
 * finds and compares its full-text row; the filters read the Session itself, through `idx_sessions_walk_place`.
 *
 * The full-text rowid is week(completed_at) * 2^28 + walk_seq: a page is read from the index newest week first and stops
 * after the week that fills it, whose Sessions the reader orders. With m(w) the matches of week w and v the week that
 * holds the last of the page's P matches,
 *   matches read for a page = P to find v, and sum of m(w) for w >= v, which is less than P + m(v)
 * so a page costs its own size and one week's matches, whatever the history holds. The unit decides the size, because every place of a
 * trigram stores the distance to the one before it: walk_seq apart within a unit, 2^28 between two. A finer unit costs a
 * step of 2^28 per Session; without one the newest matches could not be told from the oldest.
 *
 * text(s) = every value the substring predicate reads (`SESSION_TEXT_VALUES_SQL`), folded by `foldForSearch`, each followed by
 * U+001F, and one more at the end: no word can match across two values, and every character starts a trigram.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { parseInstant } from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { listSearchRowCap, SESSION_SEARCH_ROW_BYTES } from "../list-search-scan.js";
import { rebound } from "../prepared-statements.js";
import {
  SESSION_TEXT_BYTES_SQL,
  SESSION_TEXT_UNREADABLE_SQL,
  SESSION_TEXT_VALUES_SQL,
} from "../session-text-predicate.js";
import { runFtsWrite, withFtsWrites } from "../sqlite-fts.js";
import {
  deletedIds,
  PROJECT_OF_RECORD,
  type Derived,
  type EntityRef,
  type OwnerBatch,
  type ProjectionDefinition,
  type ProjectionRow,
} from "./projector.js";

export const PLACE_SEQ_BITS = 28;
const WEEK_MS = 7 * 24 * 60 * 60_000;
/** Compared only with the hash of the same Session's text before a change. */
const TEXT_HASH_BYTES = 8;
const SEPARATOR = "\x1f";

/** Any four-digit year is within 2^19 weeks of 1970, so a rowid is an integer JavaScript holds too. */
export function textRowid(completedAt: string, walkSeq: number): number {
  return Math.floor(Date.parse(completedAt) / WEEK_MS) * 2 ** PLACE_SEQ_BITS + walkSeq;
}

function derive(db: DatabaseSync, { id }: EntityRef): Derived {
  const row = db
    .prepare(
      `SELECT s.project_id, s.completed_at, s.walk_seq, ${SESSION_TEXT_BYTES_SQL} AS bytes,
         ${SESSION_TEXT_UNREADABLE_SQL} AS unreadable
       FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ?`,
    )
    .get(id) as
    { project_id: string; completed_at: string; walk_seq: number; bytes: number; unreadable: number } | undefined;
  if (!row) return { rows: { session_texts: [] } };
  const unreadable = row.unreadable === 1 ? [{ reason: "invalid_json" as const, projectId: row.project_id }] : [];
  const skipped = (reason: "oversized" | "invalid_instant"): Derived => ({
    rows: { session_texts: [] },
    skips: [{ reason, projectId: row.project_id }],
  });
  if (row.bytes > listSearchRowCap(SESSION_SEARCH_ROW_BYTES) || row.walk_seq >= 2 ** PLACE_SEQ_BITS)
    return skipped("oversized");
  if (parseInstant(row.completed_at) !== row.completed_at) return skipped("invalid_instant");
  const values = db.prepare(SESSION_TEXT_VALUES_SQL).all({ $id: id }) as Array<{ value: string | null }>;
  // A NUL would end the text for the tokenizer; a word with one is never looked up in the index.
  const text = `${values.map(({ value }) => `${(value ?? "").replaceAll("\0", SEPARATOR)}${SEPARATOR}`).join("")}${SEPARATOR}`;
  const stored = {
    session_id: id,
    place: textRowid(row.completed_at, row.walk_seq),
    text_hash: createHash("sha256").update(text, "utf8").digest().subarray(0, TEXT_HASH_BYTES),
  };
  // Not a column of the table, so it is not stored: `indexTexts` reads it.
  return { rows: { session_texts: [{ ...stored, text }] }, skips: unreadable };
}

/**
 * One project after another, each oldest first; within a batch by rowid, as the full-text index takes rowids that rise
 * in a transaction in one segment. The position is the last Session's key, its project last.
 */
function enumerate(db: DatabaseSync, after: string | null, limit: number): OwnerBatch {
  const [, walkSeq, completedAt, projectId] = after?.match(/^(\d+)\|([^|]*)\|(.*)$/s) ?? [null, "-1", "", "\u{10ffff}"];
  const read = (where: string) =>
    `SELECT id, project_id, completed_at, walk_seq FROM (SELECT s.id, s.project_id, s.completed_at, s.walk_seq
       FROM ${throughIndex("idx_sessions_project_completed_walk", "s")} WHERE ${where}
       ORDER BY s.project_id DESC, s.completed_at, s.walk_seq LIMIT ${rebound()})`;
  const rows = db
    .prepare(
      `${read(`s.project_id = ${rebound()} AND (s.completed_at, s.walk_seq) > (?, ?)`)}
       UNION ALL ${read("s.project_id < ?")} LIMIT ${rebound()}`,
    )
    .all(projectId!, completedAt!, Number(walkSeq), limit, projectId!, limit, limit) as Array<{
    id: string;
    project_id: string;
    completed_at: string;
    walk_seq: number;
  }>;
  const last = rows.at(-1);
  const placed = rows.map(({ id, completed_at, walk_seq }) => ({ id, place: textRowid(completed_at, walk_seq) }));
  return {
    owners: placed.sort((a, b) => a.place - b.place).map(({ id }) => ({ type: "session", id })),
    next: last && rows.length === limit ? `${last.walk_seq}|${last.completed_at}|${last.project_id}` : null,
  };
}

/** The full-text rows follow `session_texts`; a change that keeps the place and the text (a void) is no difference. */
function indexTexts(
  db: DatabaseSync,
  _table: string,
  removed: readonly ProjectionRow[],
  added: readonly ProjectionRow[],
): void {
  const rowid = (row: ProjectionRow) => BigInt(row.place as number);
  const [old] = removed;
  const [next] = added;
  withFtsWrites(db, () => {
    if (old) runFtsWrite(db.prepare("DELETE FROM session_text_fts WHERE rowid = ?"), rowid(old));
    if (next) {
      const insert = db.prepare("INSERT INTO session_text_fts (rowid, text) VALUES (?, ?)");
      runFtsWrite(insert, rowid(next), next.text as string);
    }
  });
}

function forgetProject(db: DatabaseSync): void {
  const ofDeleted = `session_id IN ${deletedIds("session")}`;
  withFtsWrites(db, () =>
    runFtsWrite(
      db.prepare(`DELETE FROM session_text_fts WHERE rowid IN (SELECT place FROM session_texts WHERE ${ofDeleted})`),
    ),
  );
  db.prepare(`DELETE FROM session_texts WHERE ${ofDeleted}`).run();
}

export const SESSION_TEXT: ProjectionDefinition = {
  name: "session_text",
  version: 5,
  entityTypes: ["session"],
  tables: ["session_texts"],
  aggregates: ["session_text_fts"],
  sourceKeys: { session: ["session_id"] },
  derive,
  projectOf: PROJECT_OF_RECORD,
  enumerate,
  onDifference: indexTexts,
  forgetProject,
};
