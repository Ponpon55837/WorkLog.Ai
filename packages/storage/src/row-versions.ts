import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  countedVersion,
  isVersionedTable,
  PROJECT_DATA_LOCAL_ONLY_COLUMNS,
  withoutFirstCodes,
  type VersionedTable,
} from "@work-intelligence/core";
import { ownStatusSql } from "./knowledge-own-status.js";
import { prepared } from "./prepared-statements.js";
import { PROJECT_DATA_FIELDS } from "./project-data-fields.js";

const AUTHOR = "FROM change_revisions WHERE singleton = 1";
const AUTHOR_PATH = `(SELECT '$."' || author || '"' ${AUTHOR})`;

const CODE_GLOB = "[A-Za-z0-9_-]".repeat(11);

/**
 * `parseVersionVector` reads `vv`, as a condition on a stored value: 1 or 0, never NULL. Strict JSON with no escape and
 * no space has one text for a count, so what is left to ask is the codes, that none comes twice, and the range.
 */
export const readableVersionSql = (vv: string): string => `CASE
  WHEN typeof(${vv}) = 'text' AND instr(${vv}, '\\') = 0 AND json_valid(${vv}) THEN ${vv} = json(${vv}) AND ifnull((
    SELECT count(DISTINCT key) = count(*) AND min(type = 'integer' AND value BETWEEN 1 AND 999999999999999
      AND iif(substr(key, 1, 1) = '~', substr(key, 2), key) GLOB '${CODE_GLOB}') FROM json_each(${vv})), 0)
  ELSE 0 END`;

/** The vector of a row this database made (`version-vector.ts`). */
export const FIRST_VERSION_SQL = `(SELECT json_object(author, 1) ${AUTHOR})`;
/** The row's vector with one more change made here. The authors stay in order, so that one vector has one text. */
export const NEXT_VERSION_SQL = `CASE WHEN json_extract(vv, ${AUTHOR_PATH}) IS NULL
  THEN (SELECT json_group_object(key, value ORDER BY key)
    FROM (SELECT key, value FROM json_each(vv) UNION ALL SELECT author, 1 ${AUTHOR}))
  ELSE json_set(vv, ${AUTHOR_PATH}, json_extract(vv, ${AUTHOR_PATH}) + 1) END`;

/**
 * A code nobody has written under. A database takes a new one where its rows may go back to an earlier state: the counts
 * it gives from then on are not those another computer already has for something else.
 */
export function newVersionAuthor(): string {
  return randomBytes(8).toString("base64url");
}

export function renewVersionAuthor(db: DatabaseSync): void {
  db.prepare("UPDATE change_revisions SET author = ? WHERE singleton = 1").run(newVersionAuthor());
}

export function readVersionAuthor(db: DatabaseSync): string {
  return (db.prepare("SELECT author FROM change_revisions WHERE singleton = 1").get() as { author: string }).author;
}

/**
 * After the text of a stored row was masked: a code made from what it said before does not stay, a change made here
 * stands for it. `sessions` by ID, any row by its rowid.
 */
export function dropFirstCodes(db: DatabaseSync, table: string, row: { id: string } | { rowid: number }): void {
  if (!isVersionedTable(table)) return;
  const [column, key] = "id" in row ? ["id", row.id] : ["rowid", row.rowid];
  const { vv } = prepared(db, `SELECT vv FROM ${table} WHERE ${column} = ?`).get(key!) as { vv: string };
  const kept = withoutFirstCodes(vv) ?? countedVersion("", readVersionAuthor(db));
  if (kept !== vv) prepared(db, `UPDATE ${table} SET vv = ? WHERE ${column} = ?`).run(kept, key!);
}

/** Over `NEW` and `OLD`: whether a write changed what the row says to another computer (`PROJECT_DATA_FIELDS`). */
export function versionChangedSql(table: VersionedTable, columns: readonly string[]): string {
  const fields: Readonly<Record<string, string | { kind: string }>> = PROJECT_DATA_FIELDS[table];
  return columns
    .flatMap((column) => {
      const field = fields[column];
      if (!field && !PROJECT_DATA_LOCAL_ONLY_COLUMNS[table]?.includes(column)) {
        throw new Error(`${table}.${column} is not classified.`);
      }
      const read = (row: string) =>
        table === "knowledge" && column === "status" ? ownStatusSql(`${row}.`) : `${row}.${column}`;
      // A parent is part of what the row says: a link turned around changes nothing else.
      const kind = typeof field === "object" ? field.kind : field;
      if (kind === "content" || kind === "parent") return [`${read("NEW")} IS NOT ${read("OLD")}`];
      // Emptied, it says nothing: its target was deleted for good, or the status beside it says what a person took back.
      if (kind === "choice") return [`(NEW.${column} IS NOT NULL AND NEW.${column} IS NOT OLD.${column})`];
      if (kind === "state") return [`(NEW.${column} IS NULL) IS NOT (OLD.${column} IS NULL)`];
      return [];
    })
    .join(" OR ");
}
