import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

/*
 * What the derived tables may hold, against scale-derived-storage.json (docs/testing.md, "衍生資料的大小"): the columns
 * and indexes of each, exactly, so a copy of a fact cannot come back as another column or index unseen; and the bytes
 * of each B-tree after a cold build, so a column that is there cannot grow into a copy either.
 *
 * A tree takes about rows * (payload + 5) / fill bytes. The fill is about 0.9, and 0.7 for idx_path_stats_rank, whose
 * entries move as counts grow. The rows are the paths of Sessions, the records, or the distinct paths of a project.
 */

/**
 * @typedef {import("node:sqlite").DatabaseSync} DatabaseSync
 * @typedef {{ columns: string[], indexes: Record<string, string[]> }} TableLayout an index column is its name, or its expression
 * @typedef {{ layout: Record<string, TableLayout>, bytes: Record<string, number> }} DerivedStorage
 * @typedef {{ layout: Record<string, TableLayout>, bytes: Record<string, Record<string, number>> }} RegisteredStorage `bytes` by tier
 */

const REGISTER = new URL("../scale-derived-storage.json", import.meta.url);

/** @returns {RegisteredStorage} */
export const readRegisteredStorage = () => JSON.parse(readFileSync(fileURLToPath(REGISTER), "utf8"));

/**
 * The columns and indexes of one table. A virtual table's own columns are what it indexes; the tables under it are read
 * as tables of their own.
 * @param {DatabaseSync} db
 * @param {string} table
 * @returns {TableLayout}
 */
function layoutOf(db, table) {
  const names = (/** @type {string} */ sql, /** @type {string} */ name) =>
    db
      .prepare(sql)
      .all(name)
      .map((row) => String(row.name));
  const indexes = names("SELECT name FROM pragma_index_list(?) ORDER BY name", table);
  return {
    columns: names("SELECT name FROM pragma_table_xinfo(?) ORDER BY cid", table),
    indexes: Object.fromEntries(
      indexes.map((index) => [
        index,
        names(
          "SELECT COALESCE(name, '(expression)') AS name FROM pragma_index_xinfo(?) WHERE key ORDER BY seqno",
          index,
        ),
      ]),
    ),
  };
}

/**
 * What the derived tables of a database hold, right after they were built from nothing: the tables under a virtual one
 * (`<name>_data`, ...) are counted as well.
 * @param {DatabaseSync} db
 * @param {readonly string[]} derivedTables
 * @returns {DerivedStorage}
 */
export function derivedStorage(db, derivedTables) {
  const tables = db
    .prepare(
      `SELECT t.name FROM pragma_table_list t WHERE t.schema = 'main' AND EXISTS (
         SELECT 1 FROM json_each(?) derived WHERE t.name = derived.value
           OR (t.type = 'shadow' AND t.name GLOB derived.value || '_*')) ORDER BY t.name`,
    )
    .all(JSON.stringify(derivedTables))
    .map(({ name }) => String(name));
  const layout = Object.fromEntries(tables.map((table) => [table, layoutOf(db, table)]));
  const trees = tables.flatMap((table) => [table, ...Object.keys(layout[table].indexes)]);
  const bytes = db
    .prepare(
      `SELECT name, SUM(pgsize) AS bytes FROM dbstat WHERE aggregate = 1 AND name IN (SELECT value FROM json_each(?))
        GROUP BY name ORDER BY name`,
    )
    .all(JSON.stringify(trees));
  return { layout, bytes: Object.fromEntries(bytes.map((row) => [String(row.name), Number(row.bytes)])) };
}

/**
 * Where the measured storage of a tier is not the registered one. A tier with no registered bytes is judged by the
 * layout alone.
 * @param {string} tier
 * @param {DerivedStorage} measured
 * @param {RegisteredStorage} registered
 * @returns {string[]}
 */
export function derivedStorageProblems(tier, measured, { layout, bytes }) {
  const problems = [];
  for (const table of new Set([...Object.keys(layout), ...Object.keys(measured.layout)])) {
    const [is, was] = [measured.layout[table], layout[table]].map((entry) => JSON.stringify(entry));
    if (is !== was) problems.push(`${table} is ${is ?? "not there"}, registered as ${was ?? "no derived table"}`);
  }
  const registered = bytes[tier];
  if (registered)
    for (const tree of new Set([...Object.keys(registered), ...Object.keys(measured.bytes)])) {
      const [is, was] = [measured.bytes[tree] ?? 0, registered[tree] ?? 0];
      if (is !== was) problems.push(`${tree} takes ${is} bytes, registered as ${was}`);
    }
  return problems.map((problem) => `derived storage at ${tier}: ${problem}`);
}
