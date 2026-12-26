// Two computers that worked apart, their copies, and what of a database is compared.
import { join } from "node:path";
import { lib, versions } from "./bulk.mjs";
import { clock, fileOf, pair, random, work } from "./use.mjs";

/** `days` of work on both without an exchange, and the file of A as B would import it. */
export function apart(seed, { days = 30, rate = 1, skew = 0, upgrade = false } = {}) {
  const r = random(seed * 104_729 + 7);
  const [a, b] = pair({ skew });
  for (let day = 0; day < days; day += 1) {
    clock.now = Date.UTC(2030, 1, 1 + day);
    work(a, r, day, rate * 0.7);
    work(b, r, day, rate * 0.3);
  }
  if (upgrade) for (const { store, name } of [a, b]) store.db.prepare("UPDATE row_versions SET vv = json_object(?, 1)").run(name);
  return { a, b, file: fileOf(a) };
}
let copies = 0;
/** Another computer with the same database. `author`: a new author code, as the design asks after a restore. */
export function fork(machine, author) {
  const file = join(lib.scratch, `fork-${process.pid}-${(copies += 1)}.sqlite`);
  machine.store.db.prepare("VACUUM INTO ?").run(file);
  return open({ ...machine, file }, author);
}
export function open(machine, author) {
  const store = new lib.WorkIntelligenceStore(machine.file);
  store.db.exec("PRAGMA synchronous = OFF");
  if (author) store.db.prepare("UPDATE version_local SET replica = ?").run(author);
  return { ...machine, name: author ?? machine.name, store };
}
const quoted = (name) => `"${name}"`;
export const tablesOf = (db) => db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%' ORDER BY name").all().map(({ name }) => name);
/** Every stored row of every table: table -> key -> row. */
export const dump = (db) =>
  new Map(tablesOf(db).map((name) => [name, new Map(db.prepare(`SELECT * FROM ${quoted(name)}`).all().map((row, at) => [name === "row_versions" ? `${row.tbl} ${row.id}` : String(row.id ?? at), row]))]));
/** What differs: "table.column" (or "table, rows only in the first/second") -> how many rows. */
export function unlike(x, y) {
  const all = {};
  const add = (name) => (all[name] = (all[name] ?? 0) + 1);
  for (const [name, rows] of x) {
    for (const [key, row] of rows) {
      const other = y.get(name).get(key);
      if (!other) add(`${name}, only in the first`);
      else for (const column of Object.keys(row)) if (row[column] !== other[column]) add(`${name}.${column}`);
    }
    for (const key of y.get(name).keys()) if (!rows.has(key)) add(`${name}, only in the second`);
  }
  return all;
}
/** What the import decides on: the contents and vectors of all rows, and whether a Knowledge item is held. */
export const settled = (db) => JSON.stringify([[...versions.contentsOf(db)].sort(), [...versions.vectorsOf(db)].sort(([p], [q]) => (p < q ? -1 : 1)), db.prepare("SELECT id, status_overridden FROM knowledge ORDER BY id").all()]);
