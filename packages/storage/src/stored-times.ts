import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import {
  instantRecognizerSql,
  readInstant,
  readStoredJsonTimes,
  readStoredTime,
  storedTimeFinding,
  storedTimeFindingLine,
  timeJsonFieldColumn,
  type StoredTimeFinding,
  TIME_COLUMN_COPIES,
  TIME_ORDERED_INDEX_SOURCES,
  type TimeColumn,
  type TimeColumnCopy,
  type TimeJsonField,
  type TimeOrderedIndexSource,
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
 * The field's values in `json`'s array elements, as rows of one column `value`; text that is not a JSON array has none.
 * With `rows`, `json` names a column of that table (aliased `row_`) and every row's values are read.
 */
function jsonFieldValuesSql(json: string, field: TimeJsonField, rows?: string): string {
  const key = `'$.${field.key.replaceAll("'", "''")}'`;
  const array = `CASE WHEN json_valid(${json}) THEN CASE WHEN json_type(${json}) = 'array' THEN ${json} END END`;
  return `SELECT json_extract(element.value, ${key}) AS value FROM ${rows ? `${rows} AS row_, ` : ""}json_each(${array}) AS element
    WHERE element.type = 'object' AND json_type(element.value, ${key}) IS NOT NULL`;
}

/** True when every value of the field in `json` is JSON null or a stored instant. */
function storedJsonTimesSql(json: string, field: TimeJsonField): string {
  return `NOT EXISTS (SELECT 1 FROM (${jsonFieldValuesSql(json, field)}) WHERE NOT ${storedTimeSql("value", {})})`;
}

/**
 * Two triggers per table: an insert, and an update of any listed column or JSON field's column, that leaves a stored
 * time holding anything else is refused, whoever writes it (plain SQL included). Every connection refuses alike: the
 * triggers need no function. The text of each is what `sqlite_master` keeps, so the set can be compared.
 */
export function storedTimeTriggers(
  columns: readonly TimeColumn[],
  jsonFields: readonly TimeJsonField[] = [],
): Array<{ name: string; sql: string }> {
  const tables = new Set([...columns.map((entry) => entry.table), ...jsonFields.map((field) => field.table)]);
  const byTable = columnsByTable(columns);
  return [...tables].flatMap((table) => {
    const listed = byTable.get(table) ?? [];
    const fields = jsonFields.filter((field) => field.table === table);
    const stored = [
      ...listed.map((entry) => storedTimeSql(`NEW.${quoteIdentifier(entry.column)}`, entry)),
      ...fields.map((field) => storedJsonTimesSql(`NEW.${quoteIdentifier(field.column)}`, field)),
    ];
    const updated = [...new Set([...listed.map((entry) => entry.column), ...fields.map((field) => field.column)])];
    const refused = `NOT (${stored.join(" AND ")})`;
    const body = `BEGIN SELECT RAISE(ABORT, 'a stored time must be an instant in the form YYYY-MM-DDTHH:mm:ss.SSSZ'); END`;
    return [
      {
        name: triggerName(table, "insert"),
        sql: `CREATE TRIGGER ${triggerName(table, "insert")} BEFORE INSERT ON ${quoteIdentifier(table)} WHEN ${refused} ${body}`,
      },
      {
        name: triggerName(table, "update"),
        sql: `CREATE TRIGGER ${triggerName(table, "update")} BEFORE UPDATE OF ${updated.map(quoteIdentifier).join(", ")} ON ${quoteIdentifier(table)} WHEN ${refused} ${body}`,
      },
    ];
  });
}

export function storedTimeTriggersSql(
  columns: readonly TimeColumn[],
  jsonFields: readonly TimeJsonField[] = [],
): string {
  return storedTimeTriggers(columns, jsonFields)
    .map((trigger) => `${trigger.sql};`)
    .join("\n");
}

/**
 * The upgrade's copy step (S-1, B32): while `respellStoredTimes` runs, one temporary trigger per source time in
 * `columns` that an index copies sets each copy of a respelled document to the source's new text, one indexed update per
 * copying table and document. Only the documents the rewrite changes are touched; no index table is scanned, no FTS
 * row and no dirty mark is written. `drop` removes the triggers; a rolled-back transaction removes them with it.
 */
export function storedTimeCopyTriggers(
  columns: readonly TimeColumn[],
  copies: readonly TimeColumnCopy[] = TIME_COLUMN_COPIES,
): { create: string; drop: string } {
  const sources = [
    ...new Map(copies.map((copy) => [`${copy.source.table}.${copy.source.column}`, copy.source])).values(),
  ].filter((source) => columns.some((entry) => entry.table === source.table && entry.column === source.column));
  const names: string[] = [];
  const create = sources.map((source) => {
    const name = `stored_time_copy_${triggerTag(source.table)}_${triggerTag(source.column)}`;
    names.push(name);
    const column = quoteIdentifier(source.column);
    const updates = copies
      .filter((copy) => copy.source.table === source.table && copy.source.column === source.column)
      .map(
        (copy) =>
          `UPDATE ${quoteIdentifier(copy.table)} SET ${quoteIdentifier(copy.column)} = NEW.${column}
           WHERE ${copyRowsSql(copy, quoteIdentifier(copy.table), `NEW.${quoteIdentifier(source.key)}`)};`,
      );
    return `CREATE TEMP TRIGGER ${name} AFTER UPDATE OF ${column} ON main.${quoteIdentifier(source.table)}
      WHEN NEW.${column} IS NOT OLD.${column} BEGIN ${updates.join(" ")} END;`;
  });
  return { create: create.join("\n"), drop: names.map((name) => `DROP TRIGGER temp.${name};`).join("\n") };
}

/** The number of `copy`'s rows whose text differs from their source's (rows whose source row is gone are not counted). */
export function timeColumnCopyMismatchSql(copy: TimeColumnCopy): string {
  const { table, column, key } = copy.source;
  return `SELECT count(*) AS n FROM ${quoteIdentifier(copy.table)} c JOIN ${quoteIdentifier(table)} s
    ON ${copyRowsSql(copy, "c", `s.${quoteIdentifier(key)}`)}
    WHERE c.${quoteIdentifier(copy.column)} IS NOT s.${quoteIdentifier(column)}`;
}

/** Sets every row of `copy` whose source row exists to its source's text, as an indexer writes it (test and bench setup). */
export function timeColumnCopyFollowSql(copy: TimeColumnCopy): string {
  const { table, column, key } = copy.source;
  const target = quoteIdentifier(copy.table);
  const from = `FROM ${quoteIdentifier(table)} s WHERE s.${quoteIdentifier(key)} = ${target}.${quoteIdentifier(copy.key)}`;
  const docType = copy.docType
    ? `${target}.${quoteIdentifier(copy.docType.column)} = '${copy.docType.value.replaceAll("'", "''")}' AND `
    : "";
  return `UPDATE ${target} SET ${quoteIdentifier(copy.column)} = (SELECT s.${quoteIdentifier(column)} ${from})
    WHERE ${docType}EXISTS (SELECT 1 ${from} AND s.${quoteIdentifier(column)} IS NOT ${target}.${quoteIdentifier(copy.column)});`;
}

/**
 * F-1 (B32): respelling a time in `TIME_ORDERED_INDEX_SOURCES` can change the order in which the indexer joins a
 * Session's rows (text, then rowid), and so the document a full rebuild writes. Run before the respelling, this lists
 * the Sessions whose order it will change; the caller rebuilds their documents with the indexer in the same transaction
 * (`reindexReorderedSessions`), so no read is left a rebuild to catch up on. A Session whose order is unchanged is not
 * listed: its document already equals a rebuild.
 *
 * A Session's rows sorted by (old text, rowid) keep their order exactly when each row's (new text, rowid) is greater
 * than the row's before it, so one read in the old order decides it, with the new text from the same reading the
 * respelling uses (B32 round 5, MF-C): nothing is stored per row, so no temporary table is written. The read follows the
 * source's index on (session, time) where there is one.
 */
export function reorderedSessions(
  db: DatabaseSync,
  columns: readonly TimeColumn[],
  readings: ReadonlyMap<string, string> | undefined,
  sources: readonly TimeOrderedIndexSource[] = TIME_ORDERED_INDEX_SOURCES,
): string[] {
  const reordered = new Set<string>();
  for (const source of sources) {
    const entry = columns.find((column) => column.table === source.table && column.column === source.column);
    if (!entry) continue;
    const table = quoteIdentifier(source.table);
    const column = quoteIdentifier(source.column);
    const session = quoteIdentifier(source.sessionKey);
    const stored = storedTimeSql(column, entry);
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE NOT ${stored} LIMIT 1`).get()) continue;
    const rows = db.prepare(
      `SELECT ${session} AS order_session, rowid AS row_, ${column} AS value, ${stored} AS stored
       FROM ${table} ORDER BY ${session}, ${column}, rowid`,
    );
    rows.setReadBigInts(true);
    let previous: { session: unknown; value: unknown; row: bigint } | undefined;
    for (const row of rows.iterate() as Iterable<{
      order_session: unknown;
      row_: bigint;
      value: unknown;
      stored: bigint;
    }>) {
      const value = row.stored ? row.value : storedValueOf(entry, row.value, readings);
      if (
        previous !== undefined &&
        previous.session === row.order_session &&
        !reordered.has(String(row.order_session)) &&
        !keyBefore(previous.value, previous.row, value, row.row_)
      )
        reordered.add(String(row.order_session));
      previous = { session: row.order_session, value, row: row.row_ };
    }
  }
  return [...reordered];
}

/**
 * Whether (left text, left rowid) sorts before (right text, rowid) as SQLite orders them: NULL first, then text by
 * bytes. Stored values are NULL or ASCII text, where UTF-16 code units and UTF-8 bytes order alike.
 */
function keyBefore(left: unknown, leftRow: bigint, right: unknown, rightRow: bigint): boolean {
  if (left === right) return leftRow < rightRow;
  if (left === null) return true;
  if (right === null) return false;
  return String(left) < String(right);
}

function jsonFieldKey(field: TimeJsonField): string {
  const column = timeJsonFieldColumn(field);
  return `${column.table}.${column.column}`;
}

/** The columns `table` has in `db`. */
export function existingColumns(db: DatabaseSync, table: string): Set<string> {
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

/** The JSON fields this database has (a database before the column exists has none of its values). */
export function presentTimeJsonFields(db: DatabaseSync, fields: readonly TimeJsonField[]): TimeJsonField[] {
  return fields.filter((field) => existingColumns(db, field.table).has(field.column));
}

/** Thrown when a database's text is not UTF-8: the recognizer counts bytes of UTF-8 text. */
export class UnsupportedTextEncodingError extends Error {
  public constructor(encoding: string) {
    super(`This database is not stored as UTF-8 (${encoding}); Work Intelligence did not change it.`);
    this.name = "UnsupportedTextEncodingError";
  }
}

export function assertUtf8(db: DatabaseSync): void {
  const { encoding } = db.prepare("PRAGMA encoding").get() as { encoding: string };
  if (encoding !== "UTF-8") throw new UnsupportedTextEncodingError(encoding);
}

/*
 * A text reaches the program unchanged inside double quotes in POSIX shells, cmd.exe and PowerShell alike when it holds
 * none of the characters one of them expands or ends a quote on: `"`, `$`, `` ` ``, `\`, `!` (bash history), `%`
 * (cmd), PowerShell's typographic quotes, and control or format characters. Any other text is given in hex.
 */
const QUOTABLE_EVERYWHERE = /^[^"$`\\!%\u2018-\u201f\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u;

function repairArgument(text: string): string {
  return QUOTABLE_EVERYWHERE.test(text)
    ? `"--read=${text}"`
    : `"--read-hex=${Buffer.from(text, "utf8").toString("hex")}"`;
}

/**
 * The repair command with one reading pair per distinct text the findings name, or nothing when they name no text.
 * @internal test-only exported so the shell tests run the exact command
 */
export function storedTimeRepairCommand(
  findings: readonly StoredTimeFinding[],
  standalone?: boolean,
): string | undefined {
  const texts = [...new Set(findings.flatMap((finding) => (typeof finding.value === "string" ? [finding.value] : [])))];
  if (texts.length === 0) return undefined;
  return `${commandName("db:repair-instants", standalone)} ${texts.map((text) => `${repairArgument(text)} "--as=<time>"`).join(" ")}`;
}

/** What to do about the findings: a reading per text, and an edit of the database for a value that is not text. */
export function storedTimeRepairGuidance(findings: readonly StoredTimeFinding[], standalone?: boolean): string[] {
  const command = storedTimeRepairCommand(findings, standalone);
  const notText = findings.some((finding) => typeof finding.value !== "string");
  return [
    ...(command
      ? [
          "Give each text the time it stands for (the same text gets the same time in every column), then start Work Intelligence again:",
          `  ${command}`,
        ]
      : []),
    ...(notText
      ? [
          "A value shown as a BLOB or a number is not text, so no reading can name it: change it to a time with a SQLite tool (the line names its table and column), or restore a backup from before it was written, then start Work Intelligence again.",
        ]
      : []),
  ];
}

/**
 * The upgrade met stored times it cannot keep; it changed nothing and wrote no backup. `findings` names each one.
 *
 * Two readers, two texts. `message` is the whole report for the terminal: the title, each value on its line, and the
 * repair commands. `summary` is what a remote reader gets (the MCP process, whose every answer repeats it): the title
 * with the number of values and one fixed pointer to the command that lists them. Its size is the two fixed texts and
 * the digits of the count, whatever the values are.
 */
export class StoredTimesNeedReadingError extends Error {
  public readonly summary: string;

  public constructor(public readonly findings: readonly StoredTimeFinding[]) {
    const values = findings.reduce((total, finding) => total + finding.count, 0);
    const title = `The database upgrade stopped before changing anything or writing a backup: ${values} stored time value(s) are not valid times for this version.`;
    super([title, ...findings.map(storedTimeFindingLine), ...storedTimeRepairGuidance(findings)].join("\n"));
    this.name = "StoredTimesNeedReadingError";
    this.summary = [
      title,
      `Ask the user to run ${commandName("db:repair-instants")} in a terminal with no arguments: it lists every such value and the command that repairs it. Then start Work Intelligence again.`,
    ].join("\n");
  }
}

/** Rows read per batch by `respellStoredTimes`; the writes stay one row each. */
const RESPELL_BATCH_ROWS = 1024;

/** The stored form of one listed value the recognizer rejected; throws on a value it cannot store, never writes NULL. */
function storedValueOf(entry: TimeColumn, value: unknown, readings: ReadonlyMap<string, string> | undefined): unknown {
  const read = readStoredTime(entry, value, readings);
  if (read.kind !== "stored") throw new StoredTimesNeedReadingError([storedTimeFinding(entry, value, 1, readings)!]);
  return read.value;
}

/** A JSON column's text with its field's values stored, and how many it changed; throws like `storedValueOf`. */
function storedJsonOf(
  field: TimeJsonField,
  json: unknown,
  readings: ReadonlyMap<string, string> | undefined,
): { value: unknown; rewritten: number } {
  if (typeof json !== "string") return { value: json, rewritten: 0 };
  const read = readStoredJsonTimes(field, json, readings);
  if (read.refused.length > 0)
    throw new StoredTimesNeedReadingError(
      read.refused.map((value) => storedTimeFinding(timeJsonFieldColumn(field), value, 1, readings)!),
    );
  return { value: read.value, rewritten: read.rewritten };
}

/**
 * Each listed value that is not already stored replaced by its stored form (`readStoredTime`), and each JSON column
 * holding a field value that is not stored by its text with those values stored; returns the values rewritten per
 * column (`table.column`, a JSON field as `table.column[].key`). Rows whose values are all stored are not written.
 *
 * Row by row (B32 round 5, MF-C): rows are read by rowid in batches, then each is written by its own `UPDATE OR
 * ROLLBACK … WHERE rowid = ?` setting only what changed. Inside a transaction SQLite opens a statement journal for a
 * statement that may write more than one row and may abort (any function call, a `RAISE(ABORT)` trigger, a constraint
 * checked with ABORT), and it records every page the statement first changes, in the temporary folder, outside
 * `max_page_count` and outside the upgrade's space plan. One `UPDATE` per table made that journal about the size of the
 * table. A one-row `UPDATE` still writes more than one row where a trigger fires (the upgrade's copy triggers on
 * Sessions and Knowledge records), and the triggers' NOT NULL checks may abort, so each such row wrote its own journal
 * of its pages and its index copies (B32 round 6, S-h: 3.1 GiB for a 369 MiB file). OR ROLLBACK, which also governs the
 * triggers' statements, leaves no statement that could abort: a failed constraint ends the whole transaction, as the
 * upgrade wants anyway (any failure rolls it back), so SQLite opens no statement journal for any of these writes.
 */
export function respellStoredTimes(
  db: DatabaseSync,
  columns: readonly TimeColumn[],
  jsonFields: readonly TimeJsonField[],
  readings: ReadonlyMap<string, string> | undefined,
): Map<string, number> {
  const rewritten = new Map<string, number>();
  const count = (key: string, added: number) => {
    if (added > 0) rewritten.set(key, (rewritten.get(key) ?? 0) + added);
  };
  const byTable = columnsByTable(columns);
  const tables = new Set([...byTable.keys(), ...jsonFields.map((field) => field.table)]);
  for (const table of tables) {
    const values = [
      ...(byTable.get(table) ?? []).map((entry) => ({
        column: entry.column,
        stored: storedTimeSql(quoteIdentifier(entry.column), entry),
        respell: (value: unknown) => {
          count(`${entry.table}.${entry.column}`, 1);
          return storedValueOf(entry, value, readings);
        },
      })),
      ...jsonFields
        .filter((field) => field.table === table)
        .map((field) => ({
          column: field.column,
          stored: storedJsonTimesSql(quoteIdentifier(field.column), field),
          respell: (value: unknown) => {
            const read = storedJsonOf(field, value, readings);
            count(jsonFieldKey(field), read.rewritten);
            return read.value;
          },
        })),
    ];
    const read = `SELECT rowid AS row_, ${values
      .map((value, index) => `${quoteIdentifier(value.column)} AS v${index}, ${value.stored} AS s${index}`)
      .join(", ")} FROM ${quoteIdentifier(table)}`;
    const notStored = `NOT (${values.map((value) => value.stored).join(" AND ")})`;
    const first = db.prepare(`${read} WHERE ${notStored} ORDER BY rowid LIMIT ?`);
    const next = db.prepare(`${read} WHERE rowid > ? AND ${notStored} ORDER BY rowid LIMIT ?`);
    first.setReadBigInts(true);
    next.setReadBigInts(true);
    const updates = new Map<string, StatementSync>();
    const update = (changed: number[]) => {
      const key = changed.join(",");
      let statement = updates.get(key);
      if (!statement) {
        const assignments = changed.map((index) => `${quoteIdentifier(values[index]!.column)} = ?`).join(", ");
        statement = db.prepare(`UPDATE OR ROLLBACK ${quoteIdentifier(table)} SET ${assignments} WHERE rowid = ?`);
        updates.set(key, statement);
      }
      return statement;
    };
    let rows = first.all(RESPELL_BATCH_ROWS) as Array<Record<string, unknown>>;
    while (rows.length > 0) {
      for (const row of rows) {
        const changed = values.flatMap((_value, index) => (row[`s${index}`] ? [] : [index]));
        const respelled = changed.map((index) => values[index]!.respell(row[`v${index}`]) as SQLInputValue);
        update(changed).run(...respelled, row.row_ as bigint);
      }
      rows = next.all(rows.at(-1)!.row_ as bigint, RESPELL_BATCH_ROWS) as Array<Record<string, unknown>>;
    }
  }
  return rewritten;
}

function copyRowsSql(copy: TimeColumnCopy, alias: string, key: string): string {
  const docType = copy.docType
    ? ` AND ${alias}.${quoteIdentifier(copy.docType.column)} = '${copy.docType.value.replaceAll("'", "''")}'`
    : "";
  return `${alias}.${quoteIdentifier(copy.key)} = ${key}${docType}`;
}

function triggerTag(name: string): string {
  return name.replace(/\W/g, "_");
}

/**
 * What the preflight read on the file as found: per stored time this database has (listed column or JSON field), each
 * distinct value the recognizer rejects and `readStoredTime` gives no stored form without a reading, with its count.
 * One scan per column, read once per entry point; the stop decision, the repair's listing and its check of the readings
 * are functions of it.
 */
export class StoredTimePreflight {
  private constructor(private readonly rejected: ReadonlyArray<{ entry: TimeColumn; value: unknown; count: number }>) {}

  public static read(
    db: DatabaseSync,
    columns: readonly TimeColumn[],
    jsonFields: readonly TimeJsonField[],
  ): StoredTimePreflight {
    assertUtf8(db);
    // Only a value that has no stored form without a reading can be a finding, so the others are left out before the
    // grouping (B32 round 5, MF-C): a file whose times all need respelling (every 1.7 time with an offset) would
    // otherwise sort every value, past the cache into the temporary folder, and hold each one here.
    const entries: TimeColumn[] = [];
    db.function("stored_time_unread", { deterministic: true }, (entry, value) =>
      readStoredTime(entries[Number(entry)]!, value).kind === "stored" ? 0 : 1,
    );
    const rejected: Array<{ entry: TimeColumn; value: unknown; count: number }> = [];
    const collect = (entry: TimeColumn, sql: (unread: (value: string) => string) => string) => {
      const index = entries.push(entry) - 1;
      const unread = (value: string) => `stored_time_unread(${index}, ${value})`;
      for (const row of db.prepare(sql(unread)).all() as Array<{ value: unknown; count: number }>)
        rejected.push({ entry, value: row.value, count: Number(row.count) });
    };
    for (const entry of presentTimeColumns(db, columns)) {
      const column = quoteIdentifier(entry.column);
      collect(
        entry,
        (unread) =>
          `SELECT ${column} AS value, count(*) AS count FROM ${quoteIdentifier(entry.table)}
           WHERE NOT ${storedTimeSql(column, entry)} AND ${unread(column)} GROUP BY ${column} ORDER BY ${column}`,
      );
    }
    for (const field of presentTimeJsonFields(db, jsonFields)) {
      const column = quoteIdentifier(field.column);
      const values = jsonFieldValuesSql(`row_.${column}`, field, quoteIdentifier(field.table));
      collect(
        timeJsonFieldColumn(field),
        (unread) => `SELECT value, count(*) AS count FROM (${values}) WHERE NOT ${storedTimeSql("value", {})}
         AND ${unread("value")} GROUP BY value ORDER BY value`,
      );
    }
    return new StoredTimePreflight(rejected);
  }

  /** The values the upgrade cannot store: those that neither the column's entry nor `readings` turn into a stored value. */
  public findings(readings?: ReadonlyMap<string, string>): StoredTimeFinding[] {
    return this.rejected.flatMap(({ entry, value, count }) => storedTimeFinding(entry, value, count, readings) ?? []);
  }
}

/**
 * Checks a reading given to the repair: `as` must be an instant inside UTC years 0000–9999 (any ISO spelling with a
 * zone), and the value stored is its stored form.
 */
export function storedReading(as: string): string | undefined {
  const read = readInstant(as);
  return read.kind === "instant" ? read.value : undefined;
}
