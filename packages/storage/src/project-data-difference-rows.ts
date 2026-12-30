import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  COMPLETE,
  type ImportDifferenceRow,
  type ImportDifferencesPage,
  type ImportDifferencesQuery,
  type ImportSide,
  type ProjectDataRow,
  type VersionedTable,
} from "@work-intelligence/core";
import { openAttached } from "./database-open.js";
import { differenceName, differingFields } from "./project-data-difference-fields.js";
import { changedAt, type CopiesText, type ImportDifference } from "./project-data-differences.js";
import { rowsByIds } from "./project-data-export.js";
import { hydrateRow } from "./project-data-spill.js";

/**
 * The differences of one preview, beside the uploaded file and gone with it. A page would otherwise read the whole
 * upload again and plan it: O(file) per page. Here it is an index range of this file and one lookup per row in the
 * database: O(log n + page).
 */

const PAGE_SIZE = 50;
/** The file, or the lock its connections leave beside it. */
const FILE_NAME = /^differences-[0-9a-f]{64}-(\d+)\.db/;

interface StoredDifference extends Omit<ImportDifferenceRow, "name" | "fields"> {
  table: VersionedTable;
  localId: string;
  file: ProjectDataRow;
  beside?: CopiesText;
}

/** The name says which plan and which state of the database it was made on, so a file that is there is still right. */
export const differenceRowsPath = (directory: string, planDigest: string, revision: number): string =>
  join(directory, `differences-${planDigest}-${revision}.db`);

const remove = (path: string): void => rmSync(path, { force: true, recursive: true, maxRetries: 3 });

/** What a connection to the draft left beside it. */
function removeStartingWith(directory: string, start: string): void {
  for (const name of readdirSync(directory)) if (name.startsWith(start)) remove(join(directory, name));
}

function dropOutdated(path: string): void {
  const revision = FILE_NAME.exec(basename(path))?.[1];
  for (const name of readdirSync(dirname(path))) {
    const made = FILE_NAME.exec(name);
    if (made && made[1] !== revision) remove(join(dirname(path), name));
  }
}

/** Written under another name first: a reader never opens half a file. O(n log n) for n rows. */
export function writeDifferenceRows(path: string, differences: readonly ImportDifference[]): void {
  dropOutdated(path);
  if (existsSync(path)) return;
  const draft = join(dirname(path), `${randomUUID()}.tmp`);
  // A connection opens only a file that is there.
  writeFileSync(draft, "", { flag: "wx", mode: 0o600 });
  const db = openAttached(draft);
  try {
    db.exec(`
      PRAGMA journal_mode = OFF;
      PRAGMA synchronous = OFF;
      BEGIN;
      CREATE TABLE differences (position INTEGER PRIMARY KEY, project_id TEXT, tbl TEXT, row TEXT) STRICT;
    `);
    const insert = db.prepare("INSERT INTO differences (position, project_id, tbl, row) VALUES (?, ?, ?, ?)");
    for (const [position, { side: _side, local, file, beside, ...difference }] of differences.entries()) {
      const { projectId, table } = difference;
      const stored: StoredDifference = {
        ...difference,
        localId: String(local.id),
        localChangedAt: changedAt(table, local),
        fileChangedAt: changedAt(table, file),
        file: hydrateRow(file),
        ...(beside && { beside: beside() }),
      };
      insert.run(position, projectId, table, JSON.stringify(stored));
    }
    db.exec(`
      CREATE INDEX by_project ON differences (project_id, position);
      CREATE INDEX by_table ON differences (tbl, position);
      CREATE INDEX by_both ON differences (project_id, tbl, position);
      COMMIT;
    `);
  } finally {
    db.close();
  }
  renameSync(draft, path);
  removeStartingWith(dirname(path), basename(draft));
}

function storedRows(path: string, { projectId, table, cursor }: ImportDifferencesQuery) {
  const from = Number(cursor ?? 0);
  const filters = [...(projectId ? (["project_id"] as const) : []), ...(table ? (["tbl"] as const) : [])];
  const values = [...(projectId ? [projectId] : []), ...(table ? [table] : [])];
  const db = openAttached(path, { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT position, row FROM differences
         WHERE ${[...filters.map((column) => `${column} = ?`), "position >= ?"].join(" AND ")}
         ORDER BY position LIMIT ${PAGE_SIZE + 1}`,
      )
      .all(...values, from) as Array<{ position: number; row: string }>;
  } finally {
    db.close();
  }
}

/** The rows here by table and id; a link with the titles of the two Sessions it goes between. */
function localRows(db: DatabaseSync, stored: readonly StoredDifference[]) {
  const rows = new Map<VersionedTable, Map<string, ProjectDataRow>>();
  for (const table of new Set(stored.map((entry) => entry.table))) {
    const ids = stored.flatMap((entry) => (entry.table === table ? [entry.localId] : []));
    rows.set(table, new Map(rowsByIds(db, table, "id", ids).map((row) => [String(row.id), row])));
  }
  return rows;
}

function sessionTitles(db: DatabaseSync, links: readonly ProjectDataRow[]): Map<string, string> {
  const ids = links.flatMap((link) => [String(link.session_id), String(link.related_session_id)]);
  if (ids.length === 0) return new Map();
  return new Map(
    rowsByIds(db, "sessions", "id", [...new Set(ids)]).map(({ id, title }) => [String(id), String(title)]),
  );
}

const textBeside = (beside: CopiesText | undefined, side: ImportSide): ProjectDataRow =>
  Object.fromEntries(Object.entries(beside ?? {}).map(([told, copies]) => [told, copies?.[side] ?? null]));

/** One page after `cursor`; undefined when there is no file for this preview. `db` is the database it was made on. */
export function readDifferenceRows(
  db: DatabaseSync,
  path: string,
  query: ImportDifferencesQuery,
): ImportDifferencesPage | undefined {
  if (!existsSync(path)) return undefined;
  const found = storedRows(path, query);
  const next = found[PAGE_SIZE];
  const stored = found.slice(0, PAGE_SIZE).map(({ row }) => JSON.parse(row) as StoredDifference);
  const here = localRows(db, stored);
  const links = stored.filter(({ table }) => table === "session_links");
  const titles = sessionTitles(
    db,
    links.flatMap(({ localId, file }) => [here.get("session_links")!.get(localId)!, file]),
  );
  const shown = (table: VersionedTable, row: ProjectDataRow): ProjectDataRow => {
    if (table !== "session_links") return row;
    const [from, to] = [row.session_id, row.related_session_id].map((id) => titles.get(String(id)) ?? String(id));
    return { ...row, ends: `${from} → ${to}` };
  };
  return {
    items: stored.map(({ localId, file: ofFile, beside, ...row }) => {
      const local = { ...shown(row.table, here.get(row.table)!.get(localId)!), ...textBeside(beside, "local") };
      const theirs = { ...shown(row.table, ofFile), ...textBeside(beside, "file") };
      return { ...row, name: differenceName(row.table, local), fields: differingFields(row.table, local, theirs) };
    }),
    completeness: next ? { state: "partial", reason: "page_limit", nextCursor: String(next.position) } : COMPLETE,
  };
}
