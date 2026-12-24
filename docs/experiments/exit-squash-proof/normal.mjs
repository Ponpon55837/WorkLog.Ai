// What "the same database" means here, compared in two independent ways.
//
// `differences` walks both files side by side: every schema object with its text, the order of the indexes and of the
// triggers of each table, every row of every table in rowid order (rowid included, or the primary key of a table without
// one) with the type of every value, and the header's settings. Only the ledger rows after the released schema are left
// out. `setDifferences` asks SQLite instead: each table EXCEPT the other's, both ways, with counts.
//
// Left out on purpose, because they say how a file was written and not what it holds: the schema cookie, the free pages,
// the page count and the page each root is on.
import { Buffer } from "node:buffer";
import { RELEASED } from "./product.mjs";

const SETTINGS = ["user_version", "application_id", "encoding", "auto_vacuum", "page_size", "journal_mode"];
const quoted = (name) => `"${name.replaceAll('"', '""')}"`;
const ledger = "schema_migrations";

function objects(db, schema = "main") {
  return db.prepare(`SELECT type, name, tbl_name, sql FROM ${schema}.sqlite_master ORDER BY rowid`).all();
}

export function tablesOf(db) {
  return db
    .prepare(
      `SELECT l.name, l.wr AS keyed, l.type FROM pragma_table_list l
       WHERE l.schema = 'main' AND l.type IN ('table', 'shadow') AND l.name <> 'sqlite_schema' ORDER BY l.name`,
    )
    .all();
}

const columnsOf = (db, table) =>
  db
    .prepare("SELECT name, pk FROM pragma_table_xinfo(?) ORDER BY cid")
    .all(table)
    .map(({ name, pk }) => ({ name, pk: Number(pk) }));

/** The rows of a table, one after the other, each with its place: the rowid, or the primary key where there is none. */
function rowsOf(db, { name, keyed }) {
  const key = columnsOf(db, name)
    .filter(({ pk }) => pk > 0)
    .sort((left, right) => left.pk - right.pk)
    .map((column) => quoted(column.name));
  const where = name === ledger ? ` WHERE version <= ${RELEASED}` : "";
  const statement = db.prepare(
    keyed
      ? `SELECT * FROM ${quoted(name)}${where} ORDER BY ${key.join(", ")}`
      : `SELECT rowid AS "(rowid)", * FROM ${quoted(name)}${where} ORDER BY rowid`,
  );
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  return { names: statement.columns().map((column) => column.name), rows: statement.iterate() };
}

function same(left, right) {
  if (left === right) return true;
  if (left instanceof Uint8Array && right instanceof Uint8Array) return Buffer.compare(left, right) === 0;
  return typeof left === "number" && typeof right === "number" && Object.is(left, right);
}

const shown = (value) =>
  value instanceof Uint8Array
    ? `x'${Buffer.from(value).toString("hex").slice(0, 40)}'`
    : typeof value === "string"
      ? JSON.stringify(value.length > 90 ? `${value.slice(0, 90)}…` : value)
      : typeof value === "number"
        ? `${value} (real)`
        : String(value);

function list(kind, left, right, found) {
  for (const [key, text] of left) {
    if (!right.has(key)) found.push(`${kind} ${key}: only in the first`);
    else if (right.get(key) !== text) found.push(`${kind} ${key}: ${shown(text)} / ${shown(right.get(key))}`);
  }
  for (const key of right.keys()) if (!left.has(key)) found.push(`${kind} ${key}: only in the second`);
}

/** Every difference between two open databases, at most `limit` rows named per table. */
export function differences(left, right, limit = 3) {
  const found = [];
  const work = { objects: 0, tables: 0, rows: 0, values: 0 };
  const [leftObjects, rightObjects] = [objects(left), objects(right)];
  work.objects = leftObjects.length;
  const texts = (all) => new Map(all.map(({ type, name, tbl_name: on, sql }) => [`${type} ${name} on ${on}`, sql]));
  list("object", texts(leftObjects), texts(rightObjects), found);
  const orders = (all) => {
    const made = Map.groupBy(
      all.filter(({ type }) => type === "index" || type === "trigger"),
      ({ type, tbl_name: on }) => `${type} order on ${on}`,
    );
    return new Map([...made].map(([key, entries]) => [key, entries.map(({ name }) => name).join(" ")]));
  };
  const [leftOrders, rightOrders] = [orders(leftObjects), orders(rightObjects)];
  for (const [key, order] of leftOrders) {
    const other = rightOrders.get(key);
    if (other !== undefined && other !== order && sameNames(order, other)) found.push(`${key}: ${order} / ${other}`);
  }
  const settings = (db) =>
    new Map(SETTINGS.map((name) => [name, String(Object.values(db.prepare(`PRAGMA ${name}`).get())[0])]));
  list("setting", settings(left), settings(right), found);

  const present = new Set(tablesOf(right).map(({ name }) => name));
  for (const table of tablesOf(left)) {
    if (!present.has(table.name)) continue; // named above, as an object
    work.tables += 1;
    const [first, second] = [rowsOf(left, table), rowsOf(right, table)];
    if (first.names.join() !== second.names.join()) {
      found.push(`columns of ${table.name}: ${first.names} / ${second.names}`);
      continue;
    }
    let named = 0;
    for (;;) {
      const [one, two] = [first.rows.next(), second.rows.next()];
      if (one.done && two.done) break;
      if (one.done || two.done) {
        found.push(`rows of ${table.name}: the ${one.done ? "second" : "first"} has more, from ${shown((one.value ?? two.value)[0])}`);
        break;
      }
      work.rows += 1;
      work.values += one.value.length;
      const at = one.value.findIndex((value, index) => !same(value, two.value[index]));
      if (at < 0) continue;
      found.push(
        `row of ${table.name} at ${shown(one.value[0])}/${shown(one.value[1] ?? null)}, ${first.names[at]}: ${shown(one.value[at])} / ${shown(two.value[at])}`,
      );
      if ((named += 1) >= limit) break;
    }
    first.rows.return?.();
    second.rows.return?.();
  }
  return { found, work };
}

function sameNames(left, right) {
  return left.split(" ").sort().join() === right.split(" ").sort().join();
}

/** The second way: SQLite's own set difference between the open database and the file at `path`, and the counts. */
export function setDifferences(db, path) {
  const found = [];
  db.prepare("ATTACH ? AS other").run(path);
  try {
    const only = (left, right) =>
      db
        .prepare(
          `SELECT type, name, tbl_name, sql FROM ${left}.sqlite_master EXCEPT SELECT type, name, tbl_name, sql FROM ${right}.sqlite_master`,
        )
        .all();
    for (const { type, name } of [...only("main", "other"), ...only("other", "main")]) found.push(`object ${type} ${name}`);
    for (const { name } of tablesOf(db)) {
      const values = columnsOf(db, name)
        .map((column) => quoted(column.name))
        .flatMap((column) => [column, `typeof(${column})`]);
      const where = name === ledger ? ` WHERE version <= ${RELEASED}` : "";
      const read = (schema) => `SELECT ${values.join(", ")} FROM ${schema}.${quoted(name)}${where}`;
      try {
        const { n } = db
          .prepare(
            `SELECT (SELECT COUNT(*) FROM (${read("main")} EXCEPT ${read("other")}))
                  + (SELECT COUNT(*) FROM (${read("other")} EXCEPT ${read("main")}))
                  + ABS((SELECT COUNT(*) FROM (${read("main")})) - (SELECT COUNT(*) FROM (${read("other")}))) AS n`,
          )
          .get();
        if (n > 0) found.push(`${n} rows of ${name}`);
      } catch (error) {
        found.push(`${name} cannot be compared: ${error.message}`);
      }
    }
  } finally {
    db.exec("DETACH other");
  }
  return found;
}

/** What the engine itself finds wrong. */
export function engineProblems(db) {
  const integrity = db.prepare("PRAGMA integrity_check").all().map((row) => Object.values(row)[0]);
  const keys = db.prepare("PRAGMA foreign_key_check").all();
  return { integrity: integrity.filter((line) => line !== "ok"), foreignKeys: keys.map((row) => JSON.stringify(row)) };
}

/** Question E: the ledger rows up to the released schema, each value as its type and its bytes. */
export function releasedLedger(db) {
  return db
    .prepare(
      `SELECT version || ' ' || typeof(version) || ' ' || hex(name) || ' ' || typeof(name) || ' ' || hex(applied_at) || ' ' ||
              typeof(applied_at) AS line FROM ${ledger} WHERE version <= ? ORDER BY version`,
    )
    .all(RELEASED)
    .map(({ line }) => line);
}
