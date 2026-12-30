// runtime-plants.mjs <tree> --checker=<this file>: the boundary check of that tree, asked about the toy files.
// It reads the texts from the source. A call the source does not show gets what `run` ran, as ran.json does for the tests
// (a row has one such call at most); without that it is said as "unwatched".
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const sql = join(resolve(process.argv[2]), "scripts/storage-boundaries/sql.mjs");
const { readSql } = await import(pathToFileURL(sql).href);

export function observe({ scan, root, db, run }) {
  db.exec("PRAGMA foreign_keys = OFF"); // as openSchema does: a cascade is not the author's
  const triggers = new Set(
    db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger'")
      .all()
      .map((row) => row.name),
  );
  const named = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
  const columnsOf = (name) => db.prepare(`PRAGMA table_info("${name}")`).all();
  const tables = new Map(
    named.map(({ name }) => [name, new Map(columnsOf(name).map((column) => [column.name, false]))]),
  );
  const schema = { db, triggers, tables, ownerOf: () => undefined };
  const source = join(root, "packages/app/src");
  const files = scan.program
    .getSourceFiles()
    .map(({ fileName }) => fileName)
    .filter((name) => name.startsWith(source));
  const texts = [];
  for (const method of ["prepare", "exec"])
    db[method] = (sql) => {
      texts.push(sql);
      return DatabaseSync.prototype[method].call(db, sql);
    };
  run();
  delete db.prepare;
  delete db.exec;
  const read = (ran) =>
    readSql(files, source, schema, (file) => file.replace(/^.*\/src\//, "").split("/")[0], ran, scan);
  const found = read(new Map(read(new Map()).unread.map(({ hash }) => [hash, texts])));
  const seen = new Set();
  const name = (file) => file.replace(/^packages\/app\/src\//, "").replace(".ts", "");
  for (const { uses } of found.statements)
    for (const [verb, table, column, file] of uses) seen.add(`${name(file)} ${verb} ${table}.${column}`);
  for (const [trigger, verb, table, column] of found.triggers)
    seen.add(`trigger ${trigger} ${verb} ${table}.${column}`);
  for (const { file } of found.unread) seen.add(`${name(file)} unwatched`);
  return seen;
}
