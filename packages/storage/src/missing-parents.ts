/*
 * Rows that refer to a parent row the database no longer holds (#736). A migration that writes such a row again, itself
 * or through a trigger, fails its foreign key and the whole upgrade with it. A missing project is filled in before the
 * migrations run; any other missing parent stops the upgrade, which then says what it met.
 */
import type { DatabaseSync } from "node:sqlite";
import { boundedText, MISSING_PROJECT_ROOT } from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { inEachLanguage, type LanguageText } from "@work-intelligence/shared/language-error";
import { DATABASE_STOP_WITH } from "./database-error-text.js";
import { brokenConstraint } from "./foreign-key-violations.js";
import { quoteIdentifier } from "./stored-times.js";

/** The name a placeholder gets; a row that still has it was not renamed. */
export function missingProjectName(id: string): string {
  return `找不到的專案 Missing project (${id.slice(0, 8)})`;
}

interface ProjectReference {
  table: string;
  column: string;
}

function columnNames(db: DatabaseSync, table: string): string[] {
  return (db.prepare("SELECT name FROM pragma_table_info(?)").all(table) as Array<{ name: string }>).map(
    ({ name }) => name,
  );
}

function projectReferences(db: DatabaseSync): ProjectReference[] {
  return db
    .prepare(
      `SELECT m.name AS "table", f."from" AS "column" FROM sqlite_schema m, pragma_foreign_key_list(m.name) f
       WHERE m.type = 'table' AND m.sql NOT LIKE 'CREATE VIRTUAL%' AND f."table" = 'projects'
         AND COALESCE(f."to", 'id') = 'id'`,
    )
    .all() as unknown as ProjectReference[];
}

/** The earliest time text in any `*_at` column of the rows that refer to each of the projects. */
function earliestTimes(db: DatabaseSync, references: ProjectReference[], ids: string): Map<string, string> {
  const earliest = new Map<string, string>();
  for (const { table, column } of references) {
    for (const time of columnNames(db, table).filter((name) => name.endsWith("_at"))) {
      const rows = db
        .prepare(
          `SELECT ${quoteIdentifier(column)} AS id, MIN(${quoteIdentifier(time)}) AS at FROM ${quoteIdentifier(table)}
           WHERE ${quoteIdentifier(column)} IN (SELECT value FROM json_each(?))
             AND typeof(${quoteIdentifier(time)}) = 'text' AND ${quoteIdentifier(time)} <> ''
           GROUP BY ${quoteIdentifier(column)}`,
        )
        .all(ids) as Array<{ id: string; at: string }>;
      for (const { id, at } of rows) if (at < (earliest.get(id) ?? "\uffff")) earliest.set(id, at);
    }
  }
  return earliest;
}

/**
 * Adds a paused placeholder for every project that rows refer to and `projects` does not hold, so that
 * `missing = ⋃ π_project(child) − π_id(projects)` is empty, with the child tables read from the schema. Run in the
 * upgrade's transaction before the first pending migration. A database with nothing missing is only read.
 * Cost: one scan of each referring table, and one more per `*_at` column only when something is missing.
 */
export function addMissingProjects(db: DatabaseSync): void {
  // The related-work queue of a session that is gone: the projector joins sessions, so the row can never be worked off,
  // and a session that exists is queued again by its own change. No project is made up for such a row alone.
  if (columnNames(db, "related_work_dirty").length > 0) {
    db.exec(`DELETE FROM related_work_dirty
      WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = related_work_dirty.session_id)`);
  }
  const references = projectReferences(db);
  if (references.length === 0) return;
  const referred = references
    .map(({ table, column }) => `SELECT ${quoteIdentifier(column)} AS id FROM ${quoteIdentifier(table)}`)
    .join(" UNION ALL ");
  const missing = (
    db
      .prepare(`SELECT id FROM (${referred}) WHERE id IS NOT NULL EXCEPT SELECT id FROM projects ORDER BY id`)
      .all() as Array<{ id: string }>
  ).map(({ id }) => id);
  if (missing.length === 0) return;
  const earliest = earliestTimes(db, references, JSON.stringify(missing));
  const insert = db.prepare(
    "INSERT INTO projects (id, name, root_path, status, created_at, updated_at) VALUES (?, ?, ?, 'paused', ?, ?)",
  );
  const now = nowIso();
  for (const id of missing) {
    // Dated by its oldest row, so no list shows it as new.
    const at = earliest.get(id) ?? now;
    insert.run(id, missingProjectName(id), MISSING_PROJECT_ROOT + id, at, at);
  }
}

/**
 * Per table, the rows whose parent other than a project is missing: how many, and the first one's id. The check gives a
 * row of a WITHOUT ROWID table no rowid, so those rows are counted by the condition they break. A message holds an id
 * only as `boundedText`: it is text from the database. Cost: the check, and one scan per such table.
 */
export function describeMissingParents(db: DatabaseSync): LanguageText | undefined {
  const rows = db.prepare("PRAGMA foreign_key_check").all() as Array<{
    table: string;
    rowid: number | null;
    parent: string;
    fkid: number;
  }>;
  const found = new Map<string, { rowids: Set<number>; constraints: Map<number, string> }>();
  for (const { table, rowid, parent, fkid } of rows) {
    if (parent === "projects" || table === "related_work_dirty") continue;
    const group = found.get(table) ?? { rowids: new Set<number>(), constraints: new Map<number, string>() };
    if (rowid === null) group.constraints.set(fkid, parent);
    else group.rowids.add(rowid);
    found.set(table, group);
  }
  if (found.size === 0) return undefined;
  const groups = [...found].map(([table, { rowids, constraints }]) => {
    const [rowid] = rowids;
    if (rowid === undefined) {
      const broken = [...constraints].map(([id, parent]) => `(${brokenConstraint(db, table, parent, id).condition})`);
      const { n } = db
        .prepare(`SELECT count(*) AS n FROM ${quoteIdentifier(table)} c WHERE ${broken.join(" OR ")}`)
        .get() as { n: number };
      return { table, rows: n, first: undefined };
    }
    const row = columnNames(db, table).includes("id")
      ? (db.prepare(`SELECT id FROM ${quoteIdentifier(table)} WHERE rowid = ?`).get(rowid) as { id: unknown })
      : undefined;
    return { table, rows: rowids.size, first: boundedText(String(row?.id ?? rowid)) };
  });
  return inEachLanguage((language) => DATABASE_STOP_WITH.missingParents[language](groups));
}
