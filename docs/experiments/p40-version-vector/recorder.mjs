// A. Records every column every statement of an import writes, in order, with the product function that wrote it.
// One TEMP trigger per column (`AFTER UPDATE OF c` fires when c is in the SET list, changed or not) and one per insert
// and delete, on the import's own connection. The writer is read from the JavaScript stack while the statement runs, by
// a function the trigger calls, so the list of writers comes from the run and not from reading the code.
import { Buffer } from "node:buffer";
import { STATE_TIMES } from "./content.mjs";

const PRODUCT = /\/packages\/storage\/(?:src|dist)\/([\w-]+)\.[jt]s/;
/** The product functions between the import's transaction and the statement, outermost first. */
function writer() {
  const { stackTraceLimit, prepareStackTrace } = Error;
  Error.stackTraceLimit = 40;
  Error.prepareStackTrace = (_error, sites) => sites.map((site) => [site.getFunctionName(), site.getFileName() ?? ""]);
  const sites = new Error().stack;
  Object.assign(Error, { stackTraceLimit, prepareStackTrace });
  if (sites.some(([name]) => name?.endsWith("plantedWrite"))) return "planted";
  const chain = [];
  for (const [name, path] of sites) {
    const file = PRODUCT.exec(path)?.[1];
    if (!file) continue;
    if (file === "pre-write-backup" || (file === "project-data-transfer" && !/^(insertRow|updateRow|applyPage\w+|syncPage\w+)$/.test(name ?? ""))) break;
    if (name) chain.unshift(name.split(".").at(-1));
  }
  return chain.join(" > ") || "writePlanned";
}

const quote = (name) => `"${name}"`;
export function storedTables(db) {
  return db
    .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map(({ name }) => {
      const columns = db.prepare("SELECT name, pk FROM pragma_table_info(?)").all(name);
      const key = columns.filter(({ pk }) => pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
      return { name, columns: columns.map((c) => c.name), key: key.length > 0 ? key : [columns[0].name] };
    });
}

/** Starts recording; `stop()` returns the entries in order and removes everything it installed. */
export function record(db, { skip = () => false } = {}) {
  db.function("wi_writer", writer);
  const names = [];
  const sql = [];
  db.exec("CREATE TEMP TABLE write_log (seq INTEGER PRIMARY KEY, tbl, key, op, col, changed, writer)");
  for (const { name, columns, key } of storedTables(db)) {
    const keyOf = (side) => key.map((c) => `quote(${side}.${quote(c)})`).join(" || '|' || ");
    const add = (suffix, event, side, column, changed) => {
      const trigger = `wi_log_${name}_${suffix}`;
      names.push(trigger);
      sql.push(`CREATE TEMP TRIGGER ${quote(trigger)} AFTER ${event} ON main.${quote(name)} BEGIN
        INSERT INTO write_log (tbl, key, op, col, changed, writer)
        VALUES ('${name}', ${keyOf(side)}, '${event.split(" ")[0]}', '${column}', ${changed}, wi_writer()); END`);
    };
    add("insert", "INSERT", "NEW", "*", 1);
    add("delete", "DELETE", "OLD", "*", 1);
    for (const column of columns) {
      if (skip(name, column)) continue;
      const [next, past] = [`NEW.${quote(column)}`, `OLD.${quote(column)}`];
      const changed = STATE_TIMES.has(column) ? `(${next} IS NULL) IS NOT (${past} IS NULL)` : `${next} IS NOT ${past}`;
      // 1: the stored value changed. 2: and so did what counts as content (whether a state time is set).
      add(column, `UPDATE OF ${quote(column)}`, "NEW", column, `(${next} IS NOT ${past}) + (${changed})`);
    }
  }
  // One transaction: each statement would otherwise commit the schema of its own.
  db.exec(`BEGIN; ${sql.join(";\n")}; COMMIT`);
  return {
    stop() {
      const entries = db.prepare("SELECT * FROM write_log ORDER BY seq").all().map((entry) => ({ ...entry }));
      db.exec(`BEGIN; ${names.map((name) => `DROP TRIGGER temp.${quote(name)}`).join(";\n")}; DROP TABLE temp.write_log; COMMIT`);
      return entries;
    },
  };
}

/** Every row of every table, to compare two moments without the triggers. */
export function snapshot(db) {
  const all = new Map();
  for (const { name, key } of storedTables(db))
    for (const row of db.prepare(`SELECT * FROM ${quote(name)}`).all())
      all.set(`${name} ${key.map((c) => sqlQuote(row[c])).join("|")}`, row);
  return all;
}
const sqlQuote = (value) =>
  value === null ? "NULL" : typeof value === "string" ? `'${value.replaceAll("'", "''")}'` : String(value);

/** The cells that differ between two snapshots and that no entry of the log names. */
export function unrecorded(before, after, entries) {
  const seen = new Set(entries.map(({ tbl, key, col }) => `${tbl} ${key} ${col}`));
  const missing = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const [old, now] = [before.get(id), after.get(id)];
    if (old && now) {
      for (const column of Object.keys(now))
        if (!same(old[column], now[column]) && !seen.has(`${id} ${column}`) && !seen.has(`${id} *`)) missing.push(`${id} ${column}`);
    } else if (!seen.has(`${id} *`)) missing.push(`${id} *`);
  }
  return missing;
}
const same = (left, right) => (left instanceof Uint8Array ? Buffer.compare(left, right) === 0 : left === right);
