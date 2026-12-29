/*
 * DRAFT of the trigger side of "a version is written once" (not a migration): node draft-triggers.mjs <database copy>
 * An import, and only it, sets change_revisions.importing while it writes its rows, inside its own write transaction.
 * While it is set, a row may arrive with its vector and the stamp triggers keep it; while it is not, the guards refuse a
 * given vector as before, so every other write is counted by the trigger:
 *   importing = 0  =>  vv' = FIRST (insert) | NEXT(vv) (a change of content) | vv (no change)
 */
import console from "node:console";
import process from "node:process";
import { isMainModule } from "../../../../scripts/main-module.mjs";
import { DatabaseSync } from "node:sqlite";

const IMPORTING = "(SELECT importing FROM change_revisions WHERE singleton = 1)";

export function draftTriggerSql(sql) {
  let out = sql
    .replaceAll("NEW.vv IS NOT '{}'", `(NEW.vv IS NOT '{}' AND ${IMPORTING} = 0)`)
    .replaceAll("NEW.vv IS OLD.vv", `(NEW.vv IS OLD.vv OR ${IMPORTING} = 1)`);
  if (/CREATE TRIGGER trg_stamp_\w+_alone\b/.test(out))
    out = out.replace(/\bWHEN\b([\s\S]*?)\bBEGIN\b/, `WHEN ${IMPORTING} = 0 AND ($1) BEGIN`);
  // The update stamp first: the insert rewrite below also makes a CASE, and an insert has no OLD.
  // A row that arrives with its vector gets no vector write: a write that changes nothing would pass for a business one.
  out = out.replace(
    /SET vv = (\(SELECT json_object\(author, 1\)\s+FROM change_revisions WHERE singleton = 1\))\s+WHERE rowid = NEW\.rowid/,
    "SET vv = $1 WHERE rowid = NEW.rowid AND NEW.vv = '{}'",
  );
  out = out
    .replace(/, vv = CASE WHEN /g, ", vv = CASE WHEN NEW.vv IS NOT OLD.vv THEN vv WHEN ")
    .replace(
      /, vv = (\(SELECT json_object\(author, 1\)\s+FROM change_revisions WHERE singleton = 1\))/g,
      ", vv = CASE WHEN NEW.vv = '{}' THEN $1 ELSE NEW.vv END",
    );
  if (/SET vv = CASE WHEN json_extract/.test(out))
    out = out.replace("WHERE rowid = NEW.rowid AND (", "WHERE rowid = NEW.rowid AND NEW.vv IS OLD.vv AND (");
  return out;
}

export function applyDraftTriggers(path) {
  const db = new DatabaseSync(path);
  db.exec("BEGIN IMMEDIATE");
  db.exec("ALTER TABLE change_revisions ADD COLUMN importing INTEGER NOT NULL DEFAULT 0");
  // Every trigger of a table is made again in its order, so that they keep firing in that order.
  const tables = db
    .prepare("SELECT DISTINCT tbl_name AS name FROM sqlite_schema WHERE type = 'trigger' AND sql LIKE '%vv%'")
    .all();
  let rewritten = 0;
  for (const { name } of tables) {
    const triggers = db
      .prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ? ORDER BY rowid")
      .all(name);
    for (const trigger of triggers) db.exec(`DROP TRIGGER ${trigger.name}`);
    for (const trigger of triggers) {
      const sql = draftTriggerSql(trigger.sql);
      if (sql !== trigger.sql) rewritten += 1;
      db.exec(sql);
    }
  }
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return { tables: tables.length, rewritten };
}

if (isMainModule(import.meta)) console.log(applyDraftTriggers(process.argv[2]));
