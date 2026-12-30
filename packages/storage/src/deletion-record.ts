import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataCounts, ProjectDataRow, ProjectDataTable } from "@work-intelligence/core";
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
 *   alone(x)   <=> blocked(x) even if every project of the file is put back
 *   blocked = alone + the sum of with(P) over the file's projects P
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
/** The rows a project's deletion takes only when they are its own; others go for citing it. */
const RESIDENT_TABLES = ["sessions", "knowledge", "knowledge_pages"] as const satisfies readonly ProjectDataTable[];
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
}

/** What an import puts back, for `takeBackProjects`. */
export interface TakenBack {
  /** The deleted projects, by the id they had here. */
  projects: ReadonlySet<string>;
  /** `recordKey` of the file's rows that stay out all the same: of a file project that was one with these here. */
  stillOut: readonly string[];
}

export interface FileDeletions {
  blocked: readonly BlockedRow[];
  takenBack: TakenBack;
  /** Per project of the file, by the file's id: the rows that stay out because they went with it. */
  withProject: ReadonlyMap<string, ProjectDataCounts>;
  /** The rows that stay out whichever project of the file is put back. */
  alone: ProjectDataCounts;
}

const recordKey = (table: ProjectDataTable, id: unknown) => `${table} ${String(id)}`;

/** Per table, the rows that stay out, each with the deleted project it went with; null for none. */
type Gone = ReadonlyMap<ProjectDataTable, Map<unknown, string | null>>;

/**
 * Per deleted project, the projects of the file it was: the one with its id, and one whose own rows went with it, which
 * this computer had under another id.
 */
function fileProjectsOf(
  recorded: readonly RecordedDeletion[],
  tables: Record<ProjectDataTable, ProjectDataRow[]>,
): Map<string, Set<string>> {
  const projects = new Map(tables.projects.map(({ id }) => [String(id), new Set([String(id)])]));
  const inFile = new Set(projects.keys());
  for (const table of RESIDENT_TABLES) {
    const homes = new Map(
      recorded.flatMap(({ tbl, id, with_project }) => (tbl === table && with_project ? [[id, with_project]] : [])),
    );
    for (const row of homes.size > 0 ? tables[table] : []) {
      const home = homes.get(String(row.id));
      const project = String(row.project_id);
      if (!home || !inFile.has(project)) continue;
      projects.set(home, (projects.get(home) ?? new Set()).add(project));
    }
  }
  return projects;
}

/**
 * The projects of the file that this computer had under an id of their own, now deleted, and has not got since. Each is
 * as deleted as one with the recorded id: imported again, it would be an empty project.
 */
function deletedUnderAnotherId(db: DatabaseSync, projects: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  const here = new Set((db.prepare("SELECT id FROM projects").all() as Array<{ id: string }>).map(({ id }) => id));
  return new Set(
    [...projects].flatMap(([deleted, inFile]) => [...inFile].filter((id) => id !== deleted && !here.has(id))),
  );
}

/** Adds to `gone` every row of `table` whose parent is there; says whether it added one. */
function spreadToChildren(gone: Gone, table: ProjectDataTable, rows: readonly ProjectDataRow[]): boolean {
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

/** Adds the records to `gone`, then every row of the file below them. A row that is there keeps what it went with. */
function spread(
  gone: Gone,
  records: readonly RecordedDeletion[],
  tables: Record<ProjectDataTable, ProjectDataRow[]>,
  goneWith: (record: RecordedDeletion) => string | null,
): void {
  for (const record of records) {
    const mine = gone.get(record.tbl);
    if (mine && !mine.has(record.id)) mine.set(record.id, goneWith(record));
  }
  const names = [...gone.keys()];
  while (names.filter((table) => spreadToChildren(gone, table, tables[table])).length > 0);
}

/** Takes the rows in `gone` out of `tables`. */
function takeOut(gone: Gone, tables: Record<ProjectDataTable, ProjectDataRow[]>): BlockedRow[] {
  const blocked: BlockedRow[] = [];
  for (const [table, mine] of gone) {
    if (mine.size === 0) continue;
    const kept = tables[table].filter((row) => {
      if (mine.has(row.id)) blocked.push({ table, row });
      return !mine.has(row.id);
    });
    if (kept.length < tables[table].length) tables[table] = kept;
  }
  return blocked;
}

/**
 * Takes the blocked rows out of the file's `tables` and returns them. Ids are the file's own, so it runs before a
 * project is mapped to a local one. The projects in `takeBack` are judged as after `takeBackProjects`.
 *
 * The record is read once and spreads down the parent columns until no row is added, so nothing is built per row. What
 * no choice puts back spreads first: its count is then the same whatever is chosen.
 */
export function takeBlockedRows(
  db: DatabaseSync,
  tables: Record<ProjectDataTable, ProjectDataRow[]>,
  takeBack: readonly string[] = [],
): FileDeletions {
  const recorded = db
    .prepare("SELECT tbl, id, with_project FROM deletion_record")
    .all() as unknown as RecordedDeletion[];
  if (recorded.length === 0) {
    return { blocked: [], takenBack: { projects: new Set(), stillOut: [] }, withProject: new Map(), alone: {} };
  }
  const chosen = new Set(takeBack);
  const projects = fileProjectsOf(recorded, tables);
  const back = new Set([...projects].flatMap(([id, inFile]) => ([...inFile].some((p) => chosen.has(p)) ? [id] : [])));
  for (const id of deletedUnderAnotherId(db, projects)) {
    if (!chosen.has(id)) recorded.push({ tbl: "projects", id, with_project: null });
  }
  const deletedProject = ({ tbl, id, with_project }: RecordedDeletion) => (tbl === "projects" ? id : with_project);
  const returnable = groupedBy(recorded, (record) => projects.has(deletedProject(record) ?? ""));

  const gone: Gone = new Map((Object.keys(tables) as ProjectDataTable[]).map((table) => [table, new Map()]));
  spread(gone, returnable.get(false) ?? [], tables, () => null);
  // Of several file projects that were one here, each comes back by its own choice.
  const staysOut = (returnable.get(true) ?? []).filter(({ tbl, id, with_project }) =>
    tbl === "projects" ? !chosen.has(id) : !back.has(with_project!),
  );
  spread(gone, staysOut, tables, deletedProject);

  const blocked = takeOut(gone, tables);
  const byProject = groupedBy(blocked, ({ table, row }) => {
    const inFile = projects.get(gone.get(table)!.get(row.id) ?? "");
    return inFile?.has(String(row.project_id)) ? String(row.project_id) : inFile?.values().next().value;
  });
  const alone = countRows(byProject.get(undefined) ?? []);
  byProject.delete(undefined);
  const withProject = new Map([...byProject].map(([id, rows]) => [id!, countRows(rows)]));
  const stillOut = back.size > 0 ? blocked.map(({ table, row }) => recordKey(table, row.id)) : [];
  return { blocked, takenBack: { projects: back, stillOut }, withProject, alone };
}

function countRows(rows: readonly BlockedRow[]): ProjectDataCounts {
  const counts: ProjectDataCounts = {};
  for (const { table } of rows) counts[table] = (counts[table] ?? 0) + 1;
  return counts;
}

/** While a project is deleted, the rows that go are recorded as gone with it; outside, as deleted by themselves. */
export function recordDeletionsWith(db: DatabaseSync, projectId: string | null): void {
  db.prepare("UPDATE deletion_scope SET project_id = ?").run(projectId);
}

/**
 * Lets permanently deleted projects be imported again, with every row that went with them; what was deleted by itself
 * stays out, and so does what the file has in a project that was not chosen. The rows' records go too: left behind,
 * they would count again at the project's next deletion, and keep out rows that were not here then. The rows come back
 * as the file has them, so what is written here from now on counts under a new author.
 */
export function takeBackProjects(db: DatabaseSync, { projects, stillOut }: TakenBack): void {
  if (projects.size === 0) return;
  db.prepare(
    `DELETE FROM deletion_record
     WHERE ((tbl = 'projects' AND id IN (SELECT value FROM json_each(?1)))
         OR with_project IN (SELECT value FROM json_each(?1)))
       AND tbl || ' ' || id NOT IN (SELECT value FROM json_each(?2))`,
  ).run(JSON.stringify([...projects]), JSON.stringify(stillOut));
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
