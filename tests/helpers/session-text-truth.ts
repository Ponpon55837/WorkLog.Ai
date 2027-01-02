// What a text search of Sessions should find and what its index should hold, from the fact tables alone (#659): its own
// reading of the texts, folding, word test and trigrams, sharing nothing with the search or the projection.
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { decode } from "../../packages/core/src/index.js";
import { CELLS } from "../../packages/storage/src/stored-cells.js";
import { foldedCharacters } from "./fold-truth.js";

type SessionFacts = {
  id: string;
  title: string;
  summary: string;
  work_summary_json: string;
  changed_files_json: string;
  completed_at: string;
  walk_seq: number;
  project_id: string;
  voided_at: string | null;
};

const ROW_LIMIT = 4 * 1024 * 1024;

/** As the tokenizer keeps it: NUL is stored as the separator, and SQLite reads the two noncharacters as U+FFFD. */
const indexedText = (value: string): string => value.replaceAll("\0", "\x1f").replace(/[\ufffe\uffff]/g, "\ufffd");

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The values searched of one Session: title, summary, the lines of the work summary, changed files, event summaries. */
export function searchedValues(db: DatabaseSync, session: SessionFacts): string[] {
  const sections = json(session.work_summary_json);
  const files = json(session.changed_files_json);
  const events = db
    .prepare("SELECT summary FROM work_events WHERE session_id = ? ORDER BY occurred_at, rowid")
    .all(session.id) as Array<{ summary: string }>;
  return [
    session.title,
    session.summary,
    ...(sections && typeof sections === "object"
      ? Object.values(sections).flatMap((v) => (Array.isArray(v) ? v : []))
      : []),
    ...(Array.isArray(files) ? files : []),
    ...events.map((event) => event.summary),
  ].map((value) => foldedCharacters(String(value)));
}

export const sessionFacts = (db: DatabaseSync): SessionFacts[] =>
  db
    .prepare(
      `SELECT id, title, summary, work_summary_json, changed_files_json, completed_at, walk_seq, project_id, voided_at
       FROM sessions`,
    )
    .all() as SessionFacts[];

function sizeOf(db: DatabaseSync, session: SessionFacts): number {
  const events = db.prepare("SELECT summary FROM work_events WHERE session_id = ?").all(session.id);
  return [
    session.title,
    session.summary,
    session.work_summary_json,
    session.changed_files_json,
    ...events.map((event) => event.summary as string),
  ].reduce((sum, text) => sum + Buffer.byteLength(text), 0);
}

/** The rows, skips and trigrams of the index as a build from the facts would leave them. */
function sessionTextTruth(db: DatabaseSync) {
  const truth = { rows: [] as unknown[], skips: [] as unknown[], tokens: [] as string[] };
  for (const session of sessionFacts(db).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const { id, project_id, completed_at, walk_seq } = session;
    const at = Date.parse(completed_at);
    const placed = !Number.isNaN(at) && new Date(at).toISOString() === completed_at;
    const reason = sizeOf(db, session) > ROW_LIMIT ? "oversized" : placed ? undefined : "invalid_instant";
    if (reason) {
      truth.skips.push({ entity_id: id, reason, project_id });
      continue;
    }
    // Kept with what reads of it: a word of the rest is not found, which the skip says.
    const { work_summary_json: summary, changed_files_json: files } = CELLS.sessions;
    const read = [decode(summary, session.work_summary_json), decode(files, session.changed_files_json)];
    if (read.some(({ kind }) => kind === "unreadable"))
      truth.skips.push({ entity_id: id, reason: "invalid_json", project_id });
    const place = Math.floor(at / 604_800_000) * 2 ** 28 + walk_seq;
    truth.rows.push({ session_id: id, place });
    const characters = [
      ...searchedValues(db, session)
        .map((value) => `${indexedText(value)}\x1f`)
        .join(""),
      "\x1f",
    ];
    for (let i = 0; i + 2 < characters.length; i += 1) {
      truth.tokens.push(`${place} ${i} ${characters.slice(i, i + 3).join("")}`);
    }
  }
  truth.tokens.sort();
  return truth;
}

/** What the index holds, in the shape of `sessionTextTruth`. */
function sessionTextTables(db: DatabaseSync) {
  const plain = (sql: string) =>
    db
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  return {
    rows: plain("SELECT session_id, place FROM session_texts ORDER BY session_id"),
    skips: plain(
      "SELECT entity_id, reason, project_id FROM projection_skips WHERE name = 'session_text' ORDER BY entity_id",
    ),
    tokens: plain("SELECT doc, offset, term FROM session_text_terms")
      .map(({ doc, offset, term }) => `${doc} ${offset} ${term}`)
      .sort(),
  };
}

/** The index is the one a build from the facts leaves. Only the first difference is shown: a diff of all trigrams takes minutes. */
export function assertTextIndexMatchesFacts(db: DatabaseSync): void {
  const held = sessionTextTables(db);
  const truth = sessionTextTruth(db);
  for (const part of ["rows", "skips", "tokens"] as const) {
    const at = truth[part].findIndex((entry, n) => !isDeepStrictEqual(entry, held[part][n]));
    if (at >= 0) assert.deepStrictEqual(held[part][at], truth[part][at], part);
    assert.equal(held[part].length, truth[part].length, part);
  }
}
