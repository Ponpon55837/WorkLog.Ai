import type { DatabaseSync } from "node:sqlite";
import {
  instantRecognizerSql,
  readInstant,
  readStoredTime,
  storedTimeFinding,
  storedTimeFindingLine,
  type StoredTimeFinding,
  type TimeColumn,
} from "@work-intelligence/core";
import { commandName } from "@work-intelligence/shared";

/**
 * Stored times in SQL (plan K2, migration 57): the condition a listed column's value must meet, the triggers that hold
 * every writer to it, and the preflight that finds the values an upgrade cannot keep. All of it is generated from the
 * one list (`TIME_COLUMNS`) and the one layout (`instantRecognizerSql`).
 */

export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** True when `x` holds what the column may store: NULL, a stored instant, or (for the coverage time) the empty text. */
function storedTimeSql(x: string, entry: Pick<TimeColumn, "empty">): string {
  return `(${x} IS NULL OR ${instantRecognizerSql(x)}${entry.empty === "kept" ? ` OR ${x} = ''` : ""})`;
}

function columnsByTable(columns: readonly TimeColumn[]): Map<string, TimeColumn[]> {
  const byTable = new Map<string, TimeColumn[]>();
  for (const column of columns) {
    const listed = byTable.get(column.table);
    if (listed) listed.push(column);
    else byTable.set(column.table, [column]);
  }
  return byTable;
}

function triggerName(table: string, event: "insert" | "update"): string {
  return `trg_instant_${table.replace(/\W/g, "_")}_${event}`;
}

/**
 * Two triggers per table: an insert, and an update of any listed column, that leaves a listed column holding anything
 * else is refused, whoever writes it (plain SQL included). Every connection refuses alike: the triggers need no function.
 */
export function storedTimeTriggersSql(columns: readonly TimeColumn[]): string {
  return [...columnsByTable(columns)]
    .map(([table, listed]) => {
      const refused = `NOT (${listed.map((entry) => storedTimeSql(`NEW.${quoteIdentifier(entry.column)}`, entry)).join(" AND ")})`;
      const body = `BEGIN SELECT RAISE(ABORT, 'a stored time must be an instant in the form YYYY-MM-DDTHH:mm:ss.SSSZ'); END;`;
      return `CREATE TRIGGER ${triggerName(table, "insert")} BEFORE INSERT ON ${quoteIdentifier(table)} WHEN ${refused} ${body}
CREATE TRIGGER ${triggerName(table, "update")} BEFORE UPDATE OF ${listed.map((entry) => quoteIdentifier(entry.column)).join(", ")} ON ${quoteIdentifier(table)} WHEN ${refused} ${body}`;
    })
    .join("\n");
}

/**
 * One statement per table: each listed value that is not already stored is replaced by `stored_instant(key, value)`, the
 * rewrite `registerStoredInstant` gave this connection. Rows whose values are all stored are not written.
 */
export function storedTimeRewriteSql(columns: readonly TimeColumn[]): string {
  return [...columnsByTable(columns)]
    .map(([table, listed]) => {
      const assignments = listed.map((entry) => {
        const column = quoteIdentifier(entry.column);
        const key = `${entry.table}.${entry.column}`.replaceAll("'", "''");
        return `${column} = CASE WHEN ${storedTimeSql(column, entry)} THEN ${column} ELSE stored_instant('${key}', ${column}) END`;
      });
      const stored = listed.map((entry) => storedTimeSql(quoteIdentifier(entry.column), entry)).join(" AND ");
      return `UPDATE ${quoteIdentifier(table)} SET ${assignments.join(", ")} WHERE NOT (${stored});`;
    })
    .join("\n");
}

function existingColumns(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    (db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as Array<{ name: string }>).map(
      (row) => row.name,
    ),
  );
}

/** The listed columns this database has, in list order (a database before migration 57 may lack some). */
export function presentTimeColumns(db: DatabaseSync, columns: readonly TimeColumn[]): TimeColumn[] {
  const byTable = new Map<string, Set<string>>();
  return columns.filter((entry) => {
    let present = byTable.get(entry.table);
    if (!present) {
      present = existingColumns(db, entry.table);
      byTable.set(entry.table, present);
    }
    return present.has(entry.column);
  });
}

/** Thrown when a database's text is not UTF-8: the recognizer counts bytes of UTF-8 text. */
export class UnsupportedTextEncodingError extends Error {
  public constructor(encoding: string) {
    super(`This database is not stored as UTF-8 (${encoding}); Work Intelligence did not change it.`);
    this.name = "UnsupportedTextEncodingError";
  }
}

function assertUtf8(db: DatabaseSync): void {
  const { encoding } = db.prepare("PRAGMA encoding").get() as { encoding: string };
  if (encoding !== "UTF-8") throw new UnsupportedTextEncodingError(encoding);
}

/**
 * The values of the listed columns the upgrade cannot store: per (column, distinct value), the values the recognizer
 * rejects that the column's entry and `readings` cannot turn into a stored value either. One scan per column; the parser
 * runs once per distinct rejected value. Reads only.
 */
export function storedTimeFindings(
  db: DatabaseSync,
  columns: readonly TimeColumn[],
  readings?: ReadonlyMap<string, string>,
): StoredTimeFinding[] {
  assertUtf8(db);
  const findings: StoredTimeFinding[] = [];
  for (const entry of presentTimeColumns(db, columns)) {
    const column = quoteIdentifier(entry.column);
    const rows = db
      .prepare(
        `SELECT ${column} AS value, count(*) AS count FROM ${quoteIdentifier(entry.table)}
         WHERE NOT ${storedTimeSql(column, entry)} GROUP BY ${column} ORDER BY ${column}`,
      )
      .all() as Array<{ value: unknown; count: number }>;
    for (const row of rows) {
      const finding = storedTimeFinding(entry, row.value, Number(row.count), readings);
      if (finding) findings.push(finding);
    }
  }
  return findings;
}

function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/** The repair command with one `--read=… --as=…` pair per distinct text the findings name. */
export function storedTimeRepairCommand(findings: readonly StoredTimeFinding[]): string {
  const texts = [...new Set(findings.flatMap((finding) => (typeof finding.value === "string" ? [finding.value] : [])))];
  return `${commandName("db:repair-instants")} ${texts.map((text) => `--read=${shellQuote(text)} --as=<time>`).join(" ")}`;
}

/** The upgrade met stored times it cannot keep; it changed nothing and wrote no backup. `findings` names each one. */
export class StoredTimesNeedReadingError extends Error {
  public constructor(public readonly findings: readonly StoredTimeFinding[]) {
    const values = findings.reduce((total, finding) => total + finding.count, 0);
    super(
      [
        `The database upgrade stopped before changing anything or writing a backup: ${values} stored time value(s) are not valid times for this version.`,
        ...findings.map(storedTimeFindingLine),
        "Give each text the time it stands for (the same text gets the same time in every column), then start Work Intelligence again:",
        `  ${storedTimeRepairCommand(findings)}`,
      ].join("\n"),
    );
    this.name = "StoredTimesNeedReadingError";
  }
}

/**
 * `stored_instant(key, value)` on this connection: the column's stored value for a value the recognizer rejected,
 * counted per column in `rewritten`. It throws on a value it cannot store, so it never writes NULL in its place; the
 * preflight has stopped such an upgrade before this runs.
 */
export function registerStoredInstant(
  db: DatabaseSync,
  columns: readonly TimeColumn[],
  readings: ReadonlyMap<string, string> | undefined,
  rewritten: Map<string, number>,
): void {
  const entries = new Map(columns.map((entry) => [`${entry.table}.${entry.column}`, entry]));
  db.function("stored_instant", { deterministic: false }, (key, value) => {
    const entry = entries.get(String(key));
    if (!entry) throw new Error(`stored_instant: ${String(key)} is not a listed time column`);
    const read = readStoredTime(entry, value, readings);
    if (read.kind !== "stored") throw new StoredTimesNeedReadingError([storedTimeFinding(entry, value, 1, readings)!]);
    rewritten.set(String(key), (rewritten.get(String(key)) ?? 0) + 1);
    return read.value;
  });
}

/**
 * Checks a reading given to the repair: `as` must be an instant inside UTC years 0000–9999 (any ISO spelling with a
 * zone), and the value stored is its stored form.
 */
export function storedReading(as: string): string | undefined {
  const read = readInstant(as);
  return read.kind === "instant" ? read.value : undefined;
}
