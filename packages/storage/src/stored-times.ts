import type { DatabaseSync } from "node:sqlite";
import {
  instantRecognizerSql,
  readInstant,
  readStoredJsonTimes,
  readStoredTime,
  storedTimeFinding,
  storedTimeFindingLine,
  timeJsonFieldColumn,
  type StoredTimeFinding,
  type TimeColumn,
  type TimeJsonField,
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
 * One statement per table: each listed value that is not already stored is replaced by `stored_instant(key, value)`,
 * and a JSON column holding a field value that is not stored by `stored_json_times(key, json)`, the rewrites
 * `registerStoredInstant` gave this connection. Rows whose values are all stored are not written.
 */
export function storedTimeRewriteSql(
  columns: readonly TimeColumn[],
  jsonFields: readonly TimeJsonField[] = [],
): string {
  const byTable = columnsByTable(columns);
  const tables = new Set([...byTable.keys(), ...jsonFields.map((field) => field.table)]);
  return [...tables]
    .map((table) => {
      const listed = byTable.get(table) ?? [];
      const fields = jsonFields.filter((field) => field.table === table);
      const assignments = [
        ...listed.map((entry) => {
          const column = quoteIdentifier(entry.column);
          const key = `${entry.table}.${entry.column}`.replaceAll("'", "''");
          return `${column} = CASE WHEN ${storedTimeSql(column, entry)} THEN ${column} ELSE stored_instant('${key}', ${column}) END`;
        }),
        ...fields.map((field) => {
          const column = quoteIdentifier(field.column);
          const key = jsonFieldKey(field).replaceAll("'", "''");
          return `${column} = CASE WHEN ${storedJsonTimesSql(column, field)} THEN ${column} ELSE stored_json_times('${key}', ${column}) END`;
        }),
      ];
      const stored = [
        ...listed.map((entry) => storedTimeSql(quoteIdentifier(entry.column), entry)),
        ...fields.map((field) => storedJsonTimesSql(quoteIdentifier(field.column), field)),
      ].join(" AND ");
      return `UPDATE ${quoteIdentifier(table)} SET ${assignments.join(", ")} WHERE NOT (${stored});`;
    })
    .join("\n");
}

/**
 * The stored times the search and related-work indexes copy (`doc_date`), with the mark that has a document rebuilt
 * from its source. The related-work mark refreshes the project like the business trigger does, so a mark naming an
 * old project cannot keep the Session out of its project's rebuild.
 */
const INDEX_COPY_MARKS: ReadonlyArray<{ table: string; column: string; marks: (where: string) => string[] }> = [
  {
    table: "sessions",
    column: "completed_at",
    marks: (where) => [
      `INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'session', id FROM sessions WHERE ${where};`,
      `INSERT INTO related_work_dirty (session_id, project_id) SELECT id, project_id FROM sessions
        WHERE project_id IS NOT NULL AND ${where}
        ON CONFLICT(session_id) DO UPDATE SET project_id = excluded.project_id;`,
    ],
  },
  {
    table: "knowledge",
    column: "updated_at",
    marks: (where) => [
      `INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'knowledge', id FROM knowledge WHERE ${where};`,
    ],
  },
];

/**
 * The documents whose indexed copy of a stored time `storedTimeRewriteSql` is about to respell, marked for rebuilding.
 * It runs before the rewrite and selects with the rewrite's own condition, so the marked set is the respelled set.
 */
export function storedTimeIndexMarksSql(columns: readonly TimeColumn[]): string {
  return INDEX_COPY_MARKS.flatMap((copy) => {
    const entry = columns.find((column) => column.table === copy.table && column.column === copy.column);
    return entry ? copy.marks(`NOT ${storedTimeSql(quoteIdentifier(entry.column), entry)}`) : [];
  }).join("\n");
}

function jsonFieldKey(field: TimeJsonField): string {
  const column = timeJsonFieldColumn(field);
  return `${column.table}.${column.column}`;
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

/** The upgrade met stored times it cannot keep; it changed nothing and wrote no backup. `findings` names each one. */
export class StoredTimesNeedReadingError extends Error {
  public constructor(public readonly findings: readonly StoredTimeFinding[]) {
    const values = findings.reduce((total, finding) => total + finding.count, 0);
    super(
      [
        `The database upgrade stopped before changing anything or writing a backup: ${values} stored time value(s) are not valid times for this version.`,
        ...findings.map(storedTimeFindingLine),
        ...storedTimeRepairGuidance(findings),
      ].join("\n"),
    );
    this.name = "StoredTimesNeedReadingError";
  }
}

/**
 * What the preflight read on the file as found: per stored time this database has (listed column or JSON field), each
 * distinct value the recognizer rejects, with its count. One scan per column, read once per entry point; the stop
 * decision, the repair's listing and its check of the readings are functions of it.
 */
export class StoredTimePreflight {
  private constructor(private readonly rejected: ReadonlyArray<{ entry: TimeColumn; value: unknown; count: number }>) {}

  public static read(
    db: DatabaseSync,
    columns: readonly TimeColumn[],
    jsonFields: readonly TimeJsonField[],
  ): StoredTimePreflight {
    assertUtf8(db);
    const rejected: Array<{ entry: TimeColumn; value: unknown; count: number }> = [];
    const collect = (entry: TimeColumn, sql: string) => {
      for (const row of db.prepare(sql).all() as Array<{ value: unknown; count: number }>)
        rejected.push({ entry, value: row.value, count: Number(row.count) });
    };
    for (const entry of presentTimeColumns(db, columns)) {
      const column = quoteIdentifier(entry.column);
      collect(
        entry,
        `SELECT ${column} AS value, count(*) AS count FROM ${quoteIdentifier(entry.table)}
         WHERE NOT ${storedTimeSql(column, entry)} GROUP BY ${column} ORDER BY ${column}`,
      );
    }
    for (const field of presentTimeJsonFields(db, jsonFields)) {
      const column = quoteIdentifier(field.column);
      const values = jsonFieldValuesSql(`row_.${column}`, field, quoteIdentifier(field.table));
      collect(
        timeJsonFieldColumn(field),
        `SELECT value, count(*) AS count FROM (${values}) WHERE NOT ${storedTimeSql("value", {})}
         GROUP BY value ORDER BY value`,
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
 * `stored_instant(key, value)` and `stored_json_times(key, json)` on this connection: the stored value of a value the
 * recognizer rejected (or the JSON text with its field's values stored), counted per column in `rewritten`. Each throws
 * on a value it cannot store, so it never writes NULL in its place; the preflight has stopped such an upgrade before.
 */
export function registerStoredInstant(
  db: DatabaseSync,
  columns: readonly TimeColumn[],
  jsonFields: readonly TimeJsonField[],
  readings: ReadonlyMap<string, string> | undefined,
  rewritten: Map<string, number>,
): void {
  const count = (key: string, added: number) => {
    if (added > 0) rewritten.set(key, (rewritten.get(key) ?? 0) + added);
  };
  const entries = new Map(columns.map((entry) => [`${entry.table}.${entry.column}`, entry]));
  db.function("stored_instant", { deterministic: false }, (key, value) => {
    const entry = entries.get(String(key));
    if (!entry) throw new Error(`stored_instant: ${String(key)} is not a listed time column`);
    const read = readStoredTime(entry, value, readings);
    if (read.kind !== "stored") throw new StoredTimesNeedReadingError([storedTimeFinding(entry, value, 1, readings)!]);
    count(String(key), 1);
    return read.value;
  });
  const fields = new Map(jsonFields.map((field) => [jsonFieldKey(field), field]));
  db.function("stored_json_times", { deterministic: false }, (key, json) => {
    const field = fields.get(String(key));
    if (!field) throw new Error(`stored_json_times: ${String(key)} is not a listed JSON time field`);
    if (typeof json !== "string") return json;
    const read = readStoredJsonTimes(field, json, readings);
    if (read.refused.length > 0)
      throw new StoredTimesNeedReadingError(
        read.refused.map((value) => storedTimeFinding(timeJsonFieldColumn(field), value, 1, readings)!),
      );
    count(String(key), read.rewritten);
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
