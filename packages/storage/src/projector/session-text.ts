/*
 * The Session text projection (#659): what the Sessions list searches, one full-text row of trigrams per Session. A
 * phrase of trigrams is found exactly where the substring is, so for a word of three or more characters
 *   MATCH(word) = { s | instr(text(s), word) > 0 }
 * and the count and the page need no second look at the Session. `session_texts` holds one row per indexed Session with
 * the columns the common filters name, under the names they have in `sessions`.
 *
 * The full-text rowid is the Session's place in display order, minute(completed_at) * 2^28 + walk_seq, so a page is read
 * from the index newest first and stops at its limit. Two Sessions of one minute are ordered by the reader. A Session
 * whose place does not fit is passed over, like an oversized one, and the search reads its text.
 *
 * text(s) = every value the substring predicate reads (`SEARCHED_VALUES_SQL`), folded by SQLite's LOWER, each followed by
 * U+001F, and one more at the end: no word can match across two values, and every character starts a trigram.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { parseInstant } from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { SESSION_SEARCH_ROW_BYTES } from "../list-search-scan.js";
import { runFtsWrite, withFtsWrites } from "../sqlite-fts.js";
import type { Derived, EntityRef, OwnerBatch, ProjectionDefinition, ProjectionRow } from "./projector.js";

export const PLACE_SEQ_BITS = 28;
/** The minutes are counted from here; the limit keeps every rowid an integer that JavaScript holds: 1937 to 2063. */
const PLACE_EPOCH_MS = Date.UTC(2000, 0, 1);
const PLACE_MINUTE_LIMIT = 2 ** (53 - PLACE_SEQ_BITS);
const SEPARATOR = "\x1f";

/** A place in display order as the full-text rowid. */
export function textRowid(minute: number, walkSeq: number): bigint {
  return (BigInt(minute) << BigInt(PLACE_SEQ_BITS)) + BigInt(walkSeq);
}

export function placeMinute(instant: string): number {
  return Math.floor((Date.parse(instant) - PLACE_EPOCH_MS) / 60_000);
}

/** The bytes of the values a search reads, as the substring predicate charges them. */
const SEARCHED_BYTES_SQL = `COALESCE(octet_length(s.title), 0) + COALESCE(octet_length(s.summary), 0)
  + COALESCE(octet_length(s.work_summary_json), 0) + COALESCE(octet_length(s.changed_files_json), 0)
  + (SELECT COALESCE(SUM(octet_length(e.summary)), 0) FROM ${throughIndex("idx_events_session_occurred", "e")}
     WHERE e.session_id = s.id)`;

/** The values the substring predicate of `SessionRepository.buildFilter` compares, by the same expressions. */
const SEARCHED_VALUES_SQL = `SELECT LOWER(s.title) AS value FROM sessions s WHERE s.id = $id
  UNION ALL SELECT LOWER(s.summary) FROM sessions s WHERE s.id = $id
  UNION ALL SELECT LOWER(line.value) FROM sessions s,
    json_each(CASE WHEN json_valid(s.work_summary_json) THEN s.work_summary_json ELSE '{}' END) section,
    json_each(CASE WHEN section.type = 'array' THEN section.value ELSE '[]' END) line WHERE s.id = $id
  UNION ALL SELECT LOWER(file.value) FROM sessions s,
    json_each(CASE WHEN json_valid(s.changed_files_json) AND json_type(s.changed_files_json) = 'array'
      THEN s.changed_files_json ELSE '[]' END) file WHERE s.id = $id
  UNION ALL SELECT LOWER(e.summary) FROM ${throughIndex("idx_events_session_occurred", "e")} WHERE e.session_id = $id`;

function derive(db: DatabaseSync, { id }: EntityRef): Derived {
  const row = db
    .prepare(
      `SELECT s.project_id, s.completed_at, s.walk_seq, s.voided_at, ${SEARCHED_BYTES_SQL} AS bytes
       FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ?`,
    )
    .get(id) as
    { project_id: string; completed_at: string; walk_seq: number; voided_at: string | null; bytes: number } | undefined;
  if (!row) return { rows: { session_texts: [] } };
  const skipped = (reason: "oversized" | "invalid_instant"): Derived => ({
    rows: { session_texts: [] },
    skips: [{ reason, projectId: row.project_id }],
  });
  if (row.bytes > SESSION_SEARCH_ROW_BYTES || row.walk_seq >= 2 ** PLACE_SEQ_BITS) return skipped("oversized");
  const minute = placeMinute(row.completed_at);
  if (parseInstant(row.completed_at) !== row.completed_at || !(Math.abs(minute) < PLACE_MINUTE_LIMIT))
    return skipped("invalid_instant");
  const values = db.prepare(SEARCHED_VALUES_SQL).all({ $id: id }) as Array<{ value: string | null }>;
  // A NUL would end the text for the tokenizer; a word with one is never looked up in the index.
  const text = `${values.map(({ value }) => `${(value ?? "").replaceAll("\0", SEPARATOR)}${SEPARATOR}`).join("")}${SEPARATOR}`;
  const stored = {
    session_id: id,
    completed_minute: minute,
    walk_seq: row.walk_seq,
    project_id: row.project_id,
    completed_at: row.completed_at,
    voided_at: row.voided_at,
    text_hash: createHash("sha256").update(text, "utf8").digest("base64url").slice(0, 22),
  };
  // Not a column of the table, so it is not stored: `indexTexts` reads it.
  return { rows: { session_texts: [{ ...stored, text }] } };
}

/** In display order, oldest first: the full-text index takes rowids that rise within a transaction in one segment. */
function enumerate(db: DatabaseSync, after: string | null, limit: number): OwnerBatch {
  const [ms, seq] = after === null ? [undefined, -1] : after.split(":").map(Number);
  const rows = db
    .prepare(
      `SELECT s.id, s.completed_at, s.walk_seq FROM ${throughIndex("idx_sessions_completed", "s")}
       WHERE (s.completed_at, s.walk_seq) > (?, ?) ORDER BY s.completed_at, s.walk_seq LIMIT ?`,
    )
    .all(ms === undefined ? "" : new Date(ms).toISOString(), seq!, limit) as unknown as Array<{
    id: string;
    completed_at: string;
    walk_seq: number;
  }>;
  const last = rows.at(-1);
  return {
    owners: rows.map(({ id }) => ({ type: "session", id })),
    next: last && rows.length === limit ? `${Date.parse(last.completed_at)}:${last.walk_seq}` : null,
  };
}

/** The full-text rows follow `session_texts`; a row whose place and text stay (a void) keeps its full-text row. */
function indexTexts(
  db: DatabaseSync,
  _table: string,
  removed: readonly ProjectionRow[],
  added: readonly ProjectionRow[],
): void {
  const rowid = (row: ProjectionRow) => textRowid(row.completed_minute as number, row.walk_seq as number);
  const [old] = removed;
  const [next] = added;
  if (old && next && rowid(old) === rowid(next) && old.text_hash === next.text_hash) return;
  withFtsWrites(db, () => {
    if (old) runFtsWrite(db.prepare("DELETE FROM session_text_fts WHERE rowid = ?"), rowid(old));
    if (next) {
      const insert = db.prepare("INSERT INTO session_text_fts (rowid, text) VALUES (?, ?)");
      runFtsWrite(insert, rowid(next), next.text as string);
    }
  });
}

export const SESSION_TEXT: ProjectionDefinition = {
  name: "session_text",
  version: 1,
  entityTypes: ["session"],
  tables: ["session_texts"],
  aggregates: ["session_text_fts"],
  sourceKeys: { session: ["session_id"] },
  derive,
  enumerate,
  onDifference: indexTexts,
  afterDeletions: (db) =>
    withFtsWrites(db, () =>
      runFtsWrite(db.prepare("INSERT INTO session_text_fts(session_text_fts) VALUES ('optimize')")),
    ),
};
