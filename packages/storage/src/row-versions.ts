import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  countedVersion,
  isVersionedTable,
  parseVersionVector,
  PROJECT_DATA_LOCAL_ONLY_COLUMNS,
  withoutFirstCodes,
  type VersionedTable,
} from "@work-intelligence/core";
import { ownStatusSql } from "./knowledge-own-status.js";
import { prepared } from "./prepared-statements.js";
import { PROJECT_DATA_FIELDS } from "./project-data-fields.js";

interface RowPlace {
  column: "id" | "rowid";
  key: string | number;
}

const AUTHOR = "FROM change_revisions WHERE singleton = 1";
const AUTHOR_PATH = `(SELECT '$."' || author || '"' ${AUTHOR})`;

const CODE_GLOB = "[A-Za-z0-9_-]".repeat(11);

/**
 * `parseVersionVector` reads `vv`, as a condition on a stored value: 1 or 0, never NULL. Strict JSON with no escape and
 * no space has one text for a count, so what is left to ask is the codes, that none comes twice, and the range.
 * @internal test-only export
 */
export const readableVersionSql = (vv: string): string => `CASE
  WHEN typeof(${vv}) = 'text' AND instr(${vv}, '\\') = 0 AND json_valid(${vv}) THEN ${vv} = json(${vv}) AND ifnull((
    SELECT count(DISTINCT key) = count(*) AND min(type = 'integer' AND value BETWEEN 1 AND 999999999999999
      AND iif(substr(key, 1, 1) = '~', substr(key, 2), key) GLOB '${CODE_GLOB}') FROM json_each(${vv})), 0)
  ELSE 0 END`;

/** The vector of a row this database made (`version-vector.ts`). */
export const FIRST_VERSION_SQL = `(SELECT json_object(author, 1) ${AUTHOR})`;
/**
 * The row's vector with one more change made here. The authors stay in order, so that one vector has one text. One that
 * cannot be read starts again, under the new author the database has taken by then (`renewedAuthorSql`,
 * `renewUnreadable`): v' = {author: 1}.
 */
export const NEXT_VERSION_SQL = `CASE WHEN NOT ${readableVersionSql("vv")} THEN ${FIRST_VERSION_SQL}
  WHEN json_extract(vv, ${AUTHOR_PATH}) IS NULL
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

export function writeVersionAuthor(db: DatabaseSync, author: string): void {
  db.prepare("UPDATE change_revisions SET author = ? WHERE singleton = 1").run(author);
}

/**
 * For a trigger that moves the counter where `counts`: unreadable(OLD.vv) => author := a new code. What the row counted
 * before is lost, and another computer may have more of it, so none of its next counts may be under the old one.
 */
export const renewedAuthorSql = (counts: string): string => `author = CASE
  WHEN (${counts}) AND NOT ${readableVersionSql("OLD.vv")} THEN substr(hex(randomblob(6)), 1, 11) ELSE author END`;

/** The same before a write that no trigger counts; `vv` is what the row was read with, and it may be counted since. */
export function renewUnreadable(db: DatabaseSync, table: VersionedTable, { column, key }: RowPlace, vv: unknown): void {
  if (parseVersionVector(vv)) return;
  prepared(
    db,
    `UPDATE change_revisions SET author = ? WHERE singleton = 1
       AND NOT (SELECT ${readableVersionSql("vv")} FROM ${table} WHERE ${column} = ?)`,
  ).run(newVersionAuthor(), key);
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
  const place: RowPlace = "id" in row ? { column: "id", key: row.id } : { column: "rowid", key: row.rowid };
  const { column, key } = place;
  const { vv } = prepared(db, `SELECT vv FROM ${table} WHERE ${column} = ?`).get(key) as { vv: string };
  renewUnreadable(db, table, place, vv);
  const kept = withoutFirstCodes(vv) ?? countedVersion("", readVersionAuthor(db));
  if (kept !== vv) prepared(db, `UPDATE ${table} SET vv = ? WHERE ${column} = ?`).run(kept, key);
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
