/*
 * The pending-item text projection (#659): what `relatedPending` ranks by, one trigram index over the pending items of
 * live Sessions and over the title and the start of the summary of the Sessions they come from, and the paths those
 * Sessions changed.
 *
 *   rowid = session.walk_seq * 2^32 + part,  part = 0 title | 1 summary | 2 + item.walk_seq
 *
 * so a posting names its Session and its item, and no posting needs a lookup. A phrase of trigrams is found exactly
 * where the substring is. Texts are folded as SQLite's LOWER does; a control character of a text is written as a space
 * (no word holds one), which leaves the controls below to the index itself:
 *   - each text ends with two separators, so every character starts a trigram and a shorter word is a range of them;
 *   - an item's identifiers (`identifiersIn`, ranges written out) follow its text, each in controls of its own.
 *
 * A path is a row of its own and not text: its trigrams stand in nearly every Session, so a phrase would read them all.
 * `pending_paths` keeps each path once, as it is and with its segments reversed, so what starts with a directory and
 * what ends with a tail are ranges; `pending_path_sessions` says which Sessions changed it.
 *
 * `pending_items` holds one row per such item. `pending_sessions` is maintained from its differences; at rest
 *   pending_sessions = SELECT session_seq, ..., COUNT(*) FROM pending_items GROUP BY session_seq
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { MAX_STORED_CHANGED_FILES_JSON_BYTES } from "../applies-to-match.js";
import { throughIndex } from "../database-schema.js";
import { identifiersIn, storedPaths } from "../outstanding-item-relevance.js";
import { runFtsWrite, withFtsWrites } from "../sqlite-fts.js";
import type { Derived, EntityRef, OwnerBatch, ProjectionDefinition, ProjectionRow } from "./projector.js";

export const SESSION_SEQ_SHIFT = 32;
export const PART = { title: 0, summary: 1, item: 2 } as const;
/** Above this a rowid would not fit 63 bits. */
const SEQ_LIMIT = 2 ** 31 - 4;
/** What the scoring reads of a summary. */
const SUMMARY_CHARACTERS = 2_000;

export const SEPARATOR = "\x1f";
/** Stands in every item that names an identifier, for a read of all of them. */
export const NAMES_IDENTIFIER = "\x03\x03\x03";

/** `#571` or `1.7.36` in characters no text of the index holds: a digit d as U+0010 + d, a dot as U+001A. */
export function identifierText(identifier: string): string {
  const name = identifier.startsWith("#") ? identifier.slice(1) : identifier;
  return `\x02${name.replace(/[\d.]/g, (at) => (at === "." ? "\x1a" : String.fromCharCode(0x10 + Number(at))))}\x02`;
}

/**
 * A path as it is stored: SQLite would write every lone surrogate as the same character, so each is spelled out.
 * Injective and prefix-free per character, so equal, starts-with and ends-with at a `/` stay what they are.
 */
export function pathText(path: string): string {
  return path.replace(/%|\p{Surrogate}/gu, (at) => `%${at.codePointAt(0)!.toString(36)};`);
}

/** The path from its last segment to its first: p ends with `/q` exactly when this of p starts with this of q and `/`. */
export const reversedPath = (path: string) => path.split("/").reverse().join("/");

interface ItemFact {
  id: string;
  session_id: string;
  item_seq: number;
  session_seq: number;
  session_change: number;
  project_id: string;
  text: string;
  folded: string;
}

const itemsSql = (from: string) => `SELECT i.id, s.id AS session_id, i.walk_seq AS item_seq, s.walk_seq AS session_seq,
    s.change_seq AS session_change, s.project_id, i.text, LOWER(i.text) AS folded
  FROM ${from} WHERE i.status = 'pending' AND s.voided_at IS NULL AND s.project_id = i.project_id`;
const ITEMS_OF = {
  session: `${itemsSql(`${throughIndex("sqlite_autoindex_sessions_1", "s")}
    CROSS JOIN ${throughIndex("idx_outstanding_items_session", "i")} ON i.source_session_id = s.id`)} AND s.id = ?`,
  outstanding_item: `${itemsSql(`${throughIndex("sqlite_autoindex_outstanding_items_1", "i")}
    CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = i.source_session_id`)} AND i.id = ?`,
} as const;

const wordText = (folded: string) => `${folded.replace(/\p{Cc}/gu, " ")}${SEPARATOR}${SEPARATOR}`;

function itemText({ text, folded }: ItemFact): string {
  const identifiers = [...identifiersIn(text)];
  return `${wordText(folded)}${identifiers.map(identifierText).join("")}${identifiers.length ? NAMES_IDENTIFIER : ""}`;
}

/**
 * A list of changed files over the stored bound (a hand-edited file's) is indexed as none, and the Session says so
 * whether or not it has pending items: its items change without it.
 */
const LONG_FILES_SQL = `SELECT s.project_id FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
  WHERE s.id = ? AND s.voided_at IS NULL AND octet_length(s.changed_files_json) > ${MAX_STORED_CHANGED_FILES_JSON_BYTES}`;

function derive(db: DatabaseSync, owner: EntityRef): Derived {
  const items = db.prepare(ITEMS_OF[owner.type as keyof typeof ITEMS_OF]).all(owner.id) as unknown as ItemFact[];
  const [first] = items;
  if (first && (first.session_seq >= SEQ_LIMIT || items.some(({ item_seq }) => item_seq >= SEQ_LIMIT)))
    return { rows: { pending_items: [] }, skips: [{ reason: "oversized", projectId: first.project_id }] };
  const longFiles =
    owner.type === "session"
      ? (db.prepare(LONG_FILES_SQL).get(owner.id) as { project_id: string } | undefined)
      : undefined;
  const rows = items.map((item) => {
    const text = itemText(item);
    return {
      item_id: item.id,
      session_id: item.session_id,
      item_seq: item.item_seq,
      session_seq: item.session_seq,
      session_change: item.session_change,
      text_hash: createHash("sha256").update(text, "utf8").digest("base64url").slice(0, 16),
      // Not a column of the table, so it is not stored: `maintain` reads it.
      text,
    };
  });
  return {
    rows: { pending_items: rows },
    ...(longFiles ? { skips: [{ reason: "oversized" as const, projectId: longFiles.project_id }] } : {}),
  };
}

/** The Sessions in arrival order: rowids then rise through the build, which FTS5 takes in one segment per slice. */
function enumerate(db: DatabaseSync, after: string | null, limit: number): OwnerBatch {
  const rows = db
    .prepare(
      `SELECT s.id, s.walk_seq FROM ${throughIndex("ux_sessions_walk_seq", "s")}
       WHERE s.walk_seq > ? ORDER BY s.walk_seq LIMIT ?`,
    )
    .all(after === null ? -1 : Number(after), limit) as unknown as Array<{ id: string; walk_seq: number }>;
  return {
    owners: rows.map(({ id }) => ({ type: "session", id })),
    next: rows.length === limit ? String(rows.at(-1)!.walk_seq) : null,
  };
}

const rowidOf = (sessionSeq: number, part: number) => (BigInt(sessionSeq) << BigInt(SESSION_SEQ_SHIFT)) + BigInt(part);

/** The texts of a Session, by part. */
function sessionTexts(db: DatabaseSync, id: string): string[] {
  const row = db
    .prepare(
      `SELECT LOWER(s.title) AS title, LOWER(substr(s.summary, 1, ${SUMMARY_CHARACTERS})) AS summary
       FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ?`,
    )
    .get(id) as { title: string | null; summary: string | null };
  return [wordText(row.title ?? ""), wordText(row.summary ?? "")];
}

function sessionPaths(db: DatabaseSync, id: string): Set<string> {
  const { files } = db
    .prepare(
      `SELECT CASE WHEN octet_length(s.changed_files_json) <= ${MAX_STORED_CHANGED_FILES_JSON_BYTES}
              THEN s.changed_files_json END AS files
       FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ?`,
    )
    .get(id) as { files: string | null };
  return new Set(storedPaths(files ?? "[]").map(pathText));
}

/** The paths of a Session become `paths`; one that no Session changed any more leaves. */
function writePaths(db: DatabaseSync, sessionSeq: number, paths: ReadonlySet<string>): void {
  const held = new Map(
    (
      db
        .prepare(
          `SELECT p.path_id AS id, p.path FROM ${throughIndex("idx_pending_path_sessions_session", "s")}
           CROSS JOIN pending_paths p ON p.path_id = s.path_id WHERE s.session_seq = ?`,
        )
        .all(sessionSeq) as Array<{ id: number; path: string }>
    ).map(({ id, path }) => [path, id]),
  );
  const unlink = db.prepare("DELETE FROM pending_path_sessions WHERE path_id = ? AND session_seq = ?");
  const forget = db.prepare(
    `DELETE FROM pending_paths WHERE path_id = ?1
       AND NOT EXISTS (SELECT 1 FROM pending_path_sessions s WHERE s.path_id = ?1)`,
  );
  for (const [path, id] of held)
    if (!paths.has(path)) {
      unlink.run(id, sessionSeq);
      forget.run(id);
    }
  const name = db.prepare("INSERT OR IGNORE INTO pending_paths (path, reversed) VALUES (?, ?)");
  const link = db.prepare(
    "INSERT INTO pending_path_sessions (path_id, session_seq) SELECT path_id, ? FROM pending_paths WHERE path = ?",
  );
  for (const path of paths)
    if (!held.has(path)) {
      name.run(path, reversedPath(path));
      link.run(sessionSeq, path);
    }
}

/**
 * pending_sessions += COUNT(added) - COUNT(removed), and the full-text rows of what differs, by ascending rowid (a lower
 * one than the last would make FTS5 flush a segment). A Session's own texts and paths are written when it gains its first item or
 * its `change_seq` moved, and leave with its last item. A count below zero means the table lost an invariant.
 */
function maintain(
  db: DatabaseSync,
  _table: string,
  removed: readonly ProjectionRow[],
  added: readonly ProjectionRow[],
): void {
  const sessions = new Map<number, { delta: number; next?: ProjectionRow }>();
  const writes = new Map<bigint, { gone: boolean; text?: string }>();
  const hashes = new Map<bigint, unknown>();
  const place = (row: ProjectionRow) => rowidOf(row.session_seq as number, PART.item + (row.item_seq as number));
  const sessionOf = (row: ProjectionRow) => {
    const seq = row.session_seq as number;
    if (!sessions.has(seq)) sessions.set(seq, { delta: 0 });
    return sessions.get(seq)!;
  };
  for (const row of removed) {
    sessionOf(row).delta -= 1;
    writes.set(place(row), { gone: true });
    hashes.set(place(row), row.text_hash);
  }
  for (const row of added) {
    const session = sessionOf(row);
    session.delta += 1;
    session.next = row;
    if (hashes.get(place(row)) === row.text_hash) writes.delete(place(row));
    else writes.set(place(row), { gone: hashes.has(place(row)), text: row.text as string });
  }
  for (const [seq, { delta, next }] of sessions) {
    const held = db.prepare("SELECT items, session_change FROM pending_sessions WHERE session_seq = ?").get(seq) as
      { items: number; session_change: number } | undefined;
    const items = (held?.items ?? 0) + delta;
    if (items < 0) throw new Error("pending_sessions does not hold what pending_items lost.");
    const parts = [PART.title, PART.summary];
    if (items === 0) {
      db.prepare("DELETE FROM pending_sessions WHERE session_seq = ?").run(seq);
      if (held) for (const part of parts) writes.set(rowidOf(seq, part), { gone: true });
      writePaths(db, seq, new Set());
    } else if (next && held?.session_change !== next.session_change) {
      db.prepare(
        `INSERT INTO pending_sessions (session_seq, session_id, project_id, completed_at, session_change, items)
         SELECT walk_seq, id, project_id, completed_at, change_seq, ? FROM sessions WHERE id = ?
         ON CONFLICT (session_seq) DO UPDATE SET project_id = excluded.project_id, items = excluded.items,
           completed_at = excluded.completed_at, session_change = excluded.session_change`,
      ).run(items, next.session_id as string);
      const texts = sessionTexts(db, next.session_id as string);
      for (const part of parts) writes.set(rowidOf(seq, part), { gone: held !== undefined, text: texts[part]! });
      writePaths(db, seq, sessionPaths(db, next.session_id as string));
    } else if (delta !== 0) {
      db.prepare("UPDATE pending_sessions SET items = ? WHERE session_seq = ?").run(items, seq);
    }
  }
  const remove = db.prepare("DELETE FROM pending_text_fts WHERE rowid = ?");
  const insert = db.prepare("INSERT INTO pending_text_fts (rowid, text) VALUES (?, ?)");
  withFtsWrites(db, () => {
    for (const [rowid, { gone, text }] of [...writes].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (gone) runFtsWrite(remove, rowid);
      if (text !== undefined) runFtsWrite(insert, rowid, text);
    }
  });
}

export const PENDING_TEXT: ProjectionDefinition = {
  name: "pending_text",
  version: 1,
  entityTypes: ["session", "outstanding_item"],
  tables: ["pending_items"],
  aggregates: ["pending_sessions", "pending_text_fts", "pending_path_sessions", "pending_paths"],
  sourceKeys: { session: ["session_id"], outstanding_item: ["item_id"] },
  derive,
  enumerate,
  onDifference: maintain,
  afterDeletions: (db) =>
    withFtsWrites(db, () =>
      runFtsWrite(db.prepare("INSERT INTO pending_text_fts(pending_text_fts) VALUES ('optimize')")),
    ),
};
