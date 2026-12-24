import { Buffer } from "node:buffer";
import { DatabaseSync } from "node:sqlite";

/*
 * Whether two upgraded files hold the same: every table's rows in rowid order (the index tables of FTS5 included), value
 * by value, and every entry of the schema by its text. Written by neither upgrade and read by neither. Two things are
 * left out, both different between two runs of the same product: `schema_migrations.applied_at` (a clock) and the root
 * page numbers of the schema.
 */
const LEFT_OUT = new Map([["schema_migrations", new Set(["applied_at"])]]);
const quoted = (name) => `"${name.replaceAll('"', '""')}"`;

const same = (left, right) =>
  left instanceof Uint8Array && right instanceof Uint8Array ? Buffer.compare(left, right) === 0 : Object.is(left, right);

function schemaOf(db) {
  return db
    .prepare("SELECT type || ' ' || name || ' ' || tbl_name || ' ' || COALESCE(sql, '') AS text FROM sqlite_schema ORDER BY type, name")
    .all()
    .map((row) => row.text);
}

function rowsOf(db, table) {
  const columns = db
    .prepare(`PRAGMA table_xinfo(${quoted(table.name)})`)
    .all()
    .map((column) => column.name)
    .filter((name) => !LEFT_OUT.get(table.name)?.has(name));
  const key = table.wr ? "" : "rowid, ";
  const statement = db.prepare(
    `SELECT ${key}${columns.map(quoted).join(", ")} FROM ${quoted(table.name)}${table.wr ? "" : " ORDER BY rowid"}`,
  );
  statement.setReturnArrays(true);
  statement.setReadBigInts(true);
  return statement.iterate();
}

/** @returns {{ differences: string[], tables: number, rows: number }} the first differences, at most one per table */
export function compareDatabases(leftPath, rightPath) {
  const left = new DatabaseSync(leftPath, { readOnly: true });
  const right = new DatabaseSync(rightPath, { readOnly: true });
  try {
    const differences = [];
    const [leftSchema, rightSchema] = [schemaOf(left), schemaOf(right)];
    const only = (from, other) => from.filter((text) => !other.includes(text)).map((text) => text.slice(0, 90));
    differences.push(...only(leftSchema, rightSchema).map((text) => `schema, only left: ${text}`));
    differences.push(...only(rightSchema, leftSchema).map((text) => `schema, only right: ${text}`));
    const tables = left.prepare("PRAGMA table_list").all().filter((table) => table.schema === "main" && table.name !== "sqlite_schema" && ["table", "shadow"].includes(table.type));
    let rows = 0;
    for (const table of differences.length > 0 ? [] : tables) {
      const [leftRows, rightRows] = [rowsOf(left, table), rowsOf(right, table)];
      for (;;) {
        const [a, b] = [leftRows.next(), rightRows.next()];
        if (a.done && b.done) break;
        rows += 1;
        if (a.done || b.done || !a.value.every((value, index) => same(value, b.value[index]))) {
          differences.push(`${table.name}: row ${String((a.done ? b : a).value[0])} differs`);
          break;
        }
      }
    }
    return { differences, tables: tables.length, rows };
  } finally {
    left.close();
    right.close();
  }
}
