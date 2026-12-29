import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow, ProjectDataTable } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";
import { emptiesWithTarget, FIELD_TARGETS, type FieldTarget } from "./project-data-fields.js";
import { renewVersionAuthor } from "./row-versions.js";

/**
 * What a permanent deletion leaves behind, for the files of other computers that still hold the rows:
 *
 *   blocked(x) <=> (table, id) in deletion_record or blocked(a parent of x, as the file names it)
 *   value(x.c) = the column ?? cleared_refs(x, c)
 *
 * Triggers write the record (`trg_deleted_*`), so every way of deleting a row is covered. Only rows no other row takes
 * along need one: the parent rule answers for the rest.
 */

/** A reference as `cleared_refs` keeps it. */
export type Reference = FieldTarget & { kind: "ref" | "choice" };

/** @internal test-only */
export const REFERENCES = FIELD_TARGETS.filter((field): field is Reference => emptiesWithTarget(field.kind));
const PARENTS = groupedBy<FieldTarget, ProjectDataTable>(
  FIELD_TARGETS.filter(({ kind }) => kind === "parent"),
  ({ table }) => table,
);
/** Given when the row is made and never emptied by a person: a side without the value only lost it. */
const WRITE_ONCE: ReadonlySet<string> = new Set([
  "knowledge.session_id",
  "knowledge.supersedes_id",
  "knowledge_candidates.session_id",
]);
const PAGE_CURSOR = "knowledge_pages.checked_through_session_id";

function groupedBy<Item, Key>(items: Iterable<Item>, keyOf: (item: Item) => Key): Map<Key, Item[]> {
  const groups = new Map<Key, Item[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return groups;
}

const nameOf = ({ table, column }: Pick<FieldTarget, "table" | "column">) => `${table}.${column}`;

const clearableOf = (table: ProjectDataTable): readonly Reference[] =>
  REFERENCES.filter((reference) => reference.table === table);

export const writeOnceColumns = (table: ProjectDataTable): readonly string[] =>
  clearableOf(table).flatMap((reference) => (WRITE_ONCE.has(nameOf(reference)) ? [reference.column] : []));

interface ParentColumn {
  column: string;
  target: ProjectDataTable;
  /** The column names that parent only in rows with this value. */
  when?: { column: string; value: string };
}

function parentsOf(table: ProjectDataTable): readonly ParentColumn[] {
  const named: ParentColumn[] = (PARENTS.get(table) ?? []).map(({ column, target }) => ({ column, target }));
  if (table !== "projects") named.push({ column: "project_id", target: "projects" });
  // The Session's deletion deletes the items about its decisions by this column.
  if (table === "agent_review_request_items") {
    named.push({ column: "source_session_id", target: "sessions", when: { column: "item_kind", value: "decision" } });
  }
  return named;
}

interface RecordedDeletion {
  tbl: ProjectDataTable;
  id: string;
  with_project: string | null;
}

export interface BlockedRow {
  table: ProjectDataTable;
  row: ProjectDataRow;
  /** The recorded row this one is blocked by: itself, or a parent. */
  by: RecordedDeletion;
}

export interface FileDeletions {
  blocked: readonly BlockedRow[];
  /** The deleted projects the import puts back, for `takeBackProject`. */
  takenBack: ReadonlySet<string>;
}

/**
 * The deleted projects that the chosen projects of a file are: each itself, and the one its rows went with where this
 * computer had the same project under an id of its own.
 */
function deletedProjectsOf(
  recorded: ReadonlyMap<ProjectDataTable, ReadonlyMap<unknown, RecordedDeletion>>,
  tables: Record<ProjectDataTable, ProjectDataRow[]>,
  chosen: ReadonlySet<unknown>,
): Set<string> {
  const projects = new Set(tables.projects.flatMap(({ id }) => (chosen.has(id) ? [String(id)] : [])));
  if (projects.size === 0) return projects;
  for (const [table, records] of recorded) {
    for (const row of tables[table]) {
      const project = chosen.has(row.project_id) ? records.get(row.id)?.with_project : undefined;
      if (project) projects.add(project);
    }
  }
  return projects;
}

/** Adds to `gone` every row of `table` whose parent is there; says whether it added one. */
function spreadToChildren(
  gone: ReadonlyMap<ProjectDataTable, Map<unknown, RecordedDeletion>>,
  table: ProjectDataTable,
  rows: readonly ProjectDataRow[],
): boolean {
  const mine = gone.get(table)!;
  const before = mine.size;
  const parents = parentsOf(table);
  for (const row of rows) {
    if (mine.has(row.id)) continue;
    const parent = parents.find(
      ({ column, target, when }) => gone.get(target)?.has(row[column]) && (!when || row[when.column] === when.value),
    );
    if (parent) mine.set(row.id, gone.get(parent.target)!.get(row[parent.column])!);
  }
  return mine.size > before;
}

/**
 * Takes the blocked rows out of the file's `tables` and returns them. Ids are the file's own, so it runs before a
 * project is mapped to a local one. The projects in `takeBack` are judged as after `takeBackProject`.
 *
 * The record is read once and spreads down the parent columns until no row is added, so nothing is built per row.
 */
export function takeBlockedRows(
  db: DatabaseSync,
  tables: Record<ProjectDataTable, ProjectDataRow[]>,
  takeBack: readonly string[] = [],
): FileDeletions {
  const names = Object.keys(tables) as ProjectDataTable[];
  const gone = new Map(names.map((table) => [table, new Map<unknown, RecordedDeletion>()]));
  const recorded = db
    .prepare("SELECT tbl, id, with_project FROM deletion_record")
    .all() as unknown as RecordedDeletion[];
  for (const record of recorded) gone.get(record.tbl)?.set(record.id, record);
  const takenBack = deletedProjectsOf(gone, tables, new Set(takeBack));
  if (recorded.length === 0) return { blocked: [], takenBack };
  for (const { tbl, id, with_project } of recorded) {
    if (takenBack.has(tbl === "projects" ? id : (with_project ?? ""))) gone.get(tbl)?.delete(id);
  }
  while (names.filter((table) => spreadToChildren(gone, table, tables[table])).length > 0);
  const blocked: BlockedRow[] = [];
  for (const table of names) {
    const mine = gone.get(table)!;
    if (mine.size === 0) continue;
    const kept = tables[table].filter((row) => {
      const by = mine.get(row.id);
      if (by) blocked.push({ table, row, by });
      return !by;
    });
    if (kept.length < tables[table].length) tables[table] = kept;
  }
  return { blocked, takenBack };
}

/** The projects of the file that were deleted here, or whose rows went with a project deleted here. */
export function projectsDeletedHere(blocked: readonly BlockedRow[]): Set<string> {
  return new Set(
    blocked.flatMap(({ table, row, by }) => {
      if (table === "projects") return [String(row.id)];
      return by.with_project !== null && row.project_id ? [String(row.project_id)] : [];
    }),
  );
}

/** While a project is deleted, the rows that go are recorded as gone with it; outside, as deleted by themselves. */
export function recordDeletionsWith(db: DatabaseSync, projectId: string | null): void {
  db.prepare("UPDATE deletion_scope SET project_id = ?").run(projectId);
}

/**
 * Lets a permanently deleted project be imported again, with every row that went with it; what was deleted by itself
 * stays out. The rows' records go too: left behind, they would count again at the project's next deletion, and keep out
 * rows that were not here then. The rows come back as the file has them, so what is written here from now on counts
 * under a new author.
 */
export function takeBackProject(db: DatabaseSync, projectId: string): void {
  db.prepare("DELETE FROM deletion_record WHERE (tbl = 'projects' AND id = ?1) OR with_project = ?1").run(projectId);
  renewVersionAuthor(db);
}

const keyHash = (projectId: string, key: string) => createHash("sha256").update(`${projectId}\n${key}`).digest("hex");

/**
 * Adds to a permanently deleted Session's record a hash of its project and the key it was made under, so that a call
 * sent again does not make it anew. Its address needs none: that is its id. An import goes by the id alone.
 */
export function recordSessionKey(db: DatabaseSync, sessionId: string, projectId: string, key: string): void {
  db.prepare("UPDATE deletion_record SET key_hash = ? WHERE tbl = 'sessions' AND id = ?").run(
    keyHash(projectId, key),
    sessionId,
  );
}

/** How many Sessions made under a key were permanently deleted from a project here. */
export function deletionsUnderKey(db: DatabaseSync, projectId: string, key: string): number {
  const { count } = prepared(
    db,
    `SELECT COUNT(*) AS count FROM ${throughIndex("idx_deletion_record_key", "d")} WHERE d.key_hash = ?`,
  ).get(keyHash(projectId, key)) as { count: number };
  return count;
}

export function isDeletedSession(db: DatabaseSync, sessionId: string): boolean {
  return prepared(db, "SELECT 1 FROM deletion_record WHERE tbl = 'sessions' AND id = ?").get(sessionId) !== undefined;
}

/** The rows of a table with the values their emptied references had. */
export function* withClearedReferences(
  db: DatabaseSync,
  table: ProjectDataTable,
  rows: Iterable<ProjectDataRow>,
): Generator<ProjectDataRow> {
  const kept =
    clearableOf(table).length === 0
      ? []
      : (db.prepare("SELECT id, col, value FROM cleared_refs WHERE tbl = ?").all(table) as Array<{
          id: string;
          col: string;
          value: string;
        }>);
  if (kept.length === 0) {
    yield* rows;
    return;
  }
  const byRow = groupedBy(kept, ({ id }) => id);
  for (const row of rows) {
    const values = (byRow.get(String(row.id)) ?? []).filter(({ col }) => (row[col] ?? null) === null);
    yield values.length === 0 ? row : { ...row, ...Object.fromEntries(values.map(({ col, value }) => [col, value])) };
  }
}

/** Before a Session's permanent deletion empties the columns that name it. */
export function keepReferencesTo(db: DatabaseSync, sessionId: string): void {
  for (const { table, column, target } of REFERENCES) {
    if (target !== "sessions") continue;
    db.prepare(
      `INSERT INTO cleared_refs (tbl, id, col, value)
       SELECT '${table}', id, '${column}', ${column} FROM ${table} WHERE ${column} = ?
       ON CONFLICT (tbl, id, col) DO UPDATE SET value = excluded.value`,
    ).run(sessionId);
  }
}

/** A planned row as its columns can hold it. `keep` writes down the references they cannot, once the row is written. */
export interface StorableRow {
  row: ProjectDataRow;
  keep: () => void;
}

/**
 * How to write each of a table's planned `rows`, in their order. A reference can be stored when its target is here, in
 * the row's own project: one read per target for the whole table, and the rows of the table itself as they are written.
 */
export function storableRows(
  db: DatabaseSync,
  table: ProjectDataTable,
  rows: readonly ProjectDataRow[],
): (row: ProjectDataRow) => StorableRow {
  const references = clearableOf(table);
  if (references.length === 0 || rows.length === 0) return (row) => ({ row, keep: () => undefined });
  // As SQLite stores a text: a lone surrogate becomes U+FFFD.
  const text = (value: unknown) => Buffer.from(String(value)).toString();
  const place = (id: unknown, projectId: unknown) => JSON.stringify([text(id), text(projectId)]);
  const here = new Map<ProjectDataTable, Set<string>>(
    [...groupedBy(references, ({ target }) => target)].map(([target, columns]) => {
      const ids = new Set(rows.flatMap((row) => columns.map(({ column }) => text(row[column] ?? ""))));
      const found = db
        .prepare(`SELECT id, project_id FROM ${target} WHERE id IN (SELECT value FROM json_each(?))`)
        .all(JSON.stringify([...ids])) as Array<{ id: string; project_id: string | null }>;
      return [target, new Set(found.map(({ id, project_id }) => place(id, project_id)))] as const;
    }),
  );
  const forget = db.prepare("DELETE FROM cleared_refs WHERE tbl = ? AND id = ?");
  const keep = db.prepare("INSERT INTO cleared_refs (tbl, id, col, value) VALUES (?, ?, ?, ?)");
  return (row) => {
    const missing = references.flatMap(({ column, target }) => {
      const value = row[column];
      const stored = row.project_id && here.get(target)?.has(place(value, row.project_id));
      return typeof value === "string" && !stored ? [[column, value] as const] : [];
    });
    return {
      row: missing.length === 0 ? row : { ...row, ...Object.fromEntries(missing.map(([column]) => [column, null])) },
      keep: () => {
        here.get(table)?.add(place(row.id, row.project_id));
        forget.run(table, String(row.id));
        for (const [column, value] of missing) keep.run(table, String(row.id), column, value);
      },
    };
  };
}

/**
 * After an import: a reference whose target is here again goes back to its column. A page's cursor returns only where it
 * is the position the page was read to; read past it, the kept value says nothing any more and goes.
 */
export function returnReferences(db: DatabaseSync): void {
  if (!db.prepare("SELECT 1 FROM cleared_refs LIMIT 1").get()) return;
  for (const reference of REFERENCES) {
    const { table, column, target } = reference;
    const kept = `SELECT r.value FROM cleared_refs r WHERE r.tbl = '${table}' AND r.id = ${table}.id AND r.col = '${column}'`;
    const here = `SELECT 1 FROM ${target} t WHERE t.id = r.value AND t.project_id = ${table}.project_id`;
    if (nameOf(reference) === PAGE_CURSOR) {
      db.prepare(
        `DELETE FROM cleared_refs WHERE tbl = '${table}' AND col = '${column}' AND value IS NOT (
           SELECT p.covered_through_session_id FROM ${table} p WHERE p.id = cleared_refs.id)`,
      ).run();
    }
    db.prepare(
      `UPDATE ${table} SET ${column} = (${kept})
       WHERE ${column} IS NULL
         AND id IN (SELECT id FROM cleared_refs WHERE tbl = '${table}' AND col = '${column}')
         AND EXISTS (${kept} AND EXISTS (${here}))`,
    ).run();
    db.prepare(
      `DELETE FROM cleared_refs WHERE tbl = '${table}' AND col = '${column}'
         AND EXISTS (SELECT 1 FROM ${table} x WHERE x.id = cleared_refs.id AND x.${column} IS NOT NULL)`,
    ).run();
  }
}
