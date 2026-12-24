// The derived data of each design: its DDL, the triggers that keep it, and what builds it from existing Sessions.
// All of it exists only in this experiment's temporary databases.
//
// Invariant: after any committed write, each table equals the one built again from the live Sessions.
// Cost of a write: hour or UTC-day bucket, at most two rows; interval tree, at most two rows; longest, at most one.
import { performance } from "node:perf_hooks";
import { COMPLETION_INDEX } from "./product.mjs";

const status = (row) => `COALESCE(json_extract(${row}verification_json, '$.status'), 'not_supplied')`;
const gaps = (row) => `COALESCE(json_array_length(${row}verification_json, '$.gaps'), 0)`;
const counts = (row) =>
  `1, ${status(row)} = 'passed', ${status(row)} = 'failed', ${status(row)} = 'passed' AND ${gaps(row)} > 0`;

/** Milliseconds since 0000-01-01 of a stored instant: positive for every year a stored instant can name. */
const EPOCH_SHIFT_SECONDS = 62_167_219_200;
const milliseconds = (instant) =>
  `((unixepoch(substr(${instant}, 1, 19)) + ${EPOCH_SHIFT_SECONDS}) * 1000 + CAST(substr(${instant}, 21, 3) AS INTEGER))`;
export const treeTime = (instant) => Date.parse(instant) + EPOCH_SHIFT_SECONDS * 1000;
/** 9999-12-31T23:59:59.999Z is below 2^49 on this scale, so an instant has 49 bits and a stab reads 49 nodes. */
export const TREE_LEVELS = 49;

function bucketTable(table, width) {
  const key = (row) => `substr(${row}completed_at, 1, ${width})`;
  const add = (row, from) => `INSERT INTO ${table} (project_id, bucket, sessions, passed, failed, partial)
      SELECT ${row}project_id, ${key(row)}, ${counts(row)} ${from}
      ON CONFLICT DO UPDATE SET sessions = sessions + excluded.sessions, passed = passed + excluded.passed,
        failed = failed + excluded.failed, partial = partial + excluded.partial;`;
  const remove = `UPDATE ${table} SET (sessions, passed, failed, partial) = (
        SELECT ${table}.sessions - a, ${table}.passed - b, ${table}.failed - c, ${table}.partial - d
        FROM (SELECT 1 AS a, ${status("OLD.")} = 'passed' AS b, ${status("OLD.")} = 'failed' AS c,
          ${status("OLD.")} = 'passed' AND ${gaps("OLD.")} > 0 AS d))
        WHERE project_id = OLD.project_id AND bucket = ${key("OLD.")} AND OLD.voided_at IS NULL;
      DELETE FROM ${table} WHERE project_id = OLD.project_id AND bucket = ${key("OLD.")} AND sessions = 0;`;
  return {
    tables: [table],
    build: [
      `CREATE TABLE ${table} (project_id TEXT NOT NULL, bucket TEXT NOT NULL, sessions INTEGER NOT NULL,
        passed INTEGER NOT NULL, failed INTEGER NOT NULL, partial INTEGER NOT NULL,
        PRIMARY KEY (project_id, bucket)) WITHOUT ROWID`,
      `INSERT INTO ${table} SELECT project_id, ${key("")}, COUNT(*), SUM(${status("")} = 'passed'),
        SUM(${status("")} = 'failed'), SUM(${status("")} = 'passed' AND ${gaps("")} > 0)
        FROM sessions WHERE voided_at IS NULL GROUP BY 1, 2`,
    ],
    triggers: [
      `CREATE TRIGGER ${table}_insert AFTER INSERT ON sessions WHEN NEW.voided_at IS NULL BEGIN
      ${add("NEW.", "WHERE true")} END`,
      `CREATE TRIGGER ${table}_delete AFTER DELETE ON sessions WHEN OLD.voided_at IS NULL BEGIN
      ${remove} END`,
      // The new bucket first: a change inside one bucket then never deletes and inserts its row.
      `CREATE TRIGGER ${table}_update AFTER UPDATE OF project_id, completed_at, voided_at, verification_json ON sessions
      WHEN NEW.project_id IS NOT OLD.project_id OR ${key("NEW.")} IS NOT ${key("OLD.")}
        OR (NEW.voided_at IS NULL) IS NOT (OLD.voided_at IS NULL)
        OR (NEW.voided_at IS NULL AND (${status("NEW.")} IS NOT ${status("OLD.")}
          OR (${gaps("NEW.")} > 0) IS NOT (${gaps("OLD.")} > 0))) BEGIN
      ${add("NEW.", "WHERE NEW.voided_at IS NULL")}
      ${remove} END`,
    ],
  };
}

/** The effective start is before the completion: only such a Session can be in progress at an instant. */
const spans = (row) => `${row}voided_at IS NULL AND ${row}started_at < ${row}completed_at`;

/**
 * One row per Session that has a length, at its fork node: the value of (start, completion] with the most trailing
 * zeros. With k the highest bit where start and completion differ, that is the completion with its low k bits cleared.
 * log2 of up to 49 bits can round up to the next integer, so the high half is taken on its own (24 bits are exact).
 */
function forkRow(row) {
  const differ = "((s | e) - (s & e))";
  const level = `(CASE WHEN ${differ} >= 33554432 THEN 25 + CAST(log2(${differ} >> 25) AS INTEGER)
        ELSE CAST(log2(${differ}) AS INTEGER) END)`;
  return `SELECT project, (e >> ${level}) << ${level}, e, id, s
        FROM (SELECT ${row}project_id AS project, ${row}id AS id, ${milliseconds(`${row}started_at`)} AS s,
          ${milliseconds(`${row}completed_at`)} AS e`;
}

const TREE = {
  tables: ["p30_span"],
  build: [
    `CREATE TABLE p30_span (project_id TEXT NOT NULL, node INTEGER NOT NULL, completed INTEGER NOT NULL,
      session_id TEXT NOT NULL, started INTEGER NOT NULL,
      PRIMARY KEY (project_id, node, completed, session_id)) WITHOUT ROWID`,
    `INSERT INTO p30_span ${forkRow("")} FROM sessions WHERE ${spans("")})`,
    "CREATE INDEX p30_span_started ON p30_span(project_id, node, started)",
  ],
  triggers: (() => {
    const add = `INSERT INTO p30_span ${forkRow("NEW.")} WHERE ${spans("NEW.")});`;
    const remove = `DELETE FROM p30_span WHERE (project_id, node, completed, session_id) = (
        SELECT project, node, e, id FROM (SELECT project, node, e, id FROM (
          SELECT NULL AS project, NULL AS node, NULL AS e, NULL AS id, NULL AS s WHERE 0
          UNION ALL ${forkRow("OLD.")} WHERE ${spans("OLD.")}))));`;
    return [
      `CREATE TRIGGER p30_span_insert AFTER INSERT ON sessions WHEN ${spans("NEW.")} BEGIN ${add} END`,
      `CREATE TRIGGER p30_span_delete AFTER DELETE ON sessions WHEN ${spans("OLD.")} BEGIN ${remove} END`,
      `CREATE TRIGGER p30_span_update AFTER UPDATE OF project_id, started_at, completed_at, voided_at ON sessions
      WHEN NEW.project_id IS NOT OLD.project_id OR NEW.started_at IS NOT OLD.started_at
        OR NEW.completed_at IS NOT OLD.completed_at
        OR (NEW.voided_at IS NULL) IS NOT (OLD.voided_at IS NULL) BEGIN ${remove} ${add} END`,
    ];
  })(),
};

/**
 * One row per project: no live Session of it lasted longer. An upper bound is enough for a correct read, so a void or
 * a correction never lowers it (that would need the runner-up); only a rebuild does.
 */
const lasted = (row) => `${milliseconds(`${row}completed_at`)} - ${milliseconds(`${row}started_at`)}`;
const LONGEST = {
  tables: ["p30_longest"],
  build: [
    "CREATE TABLE p30_longest (project_id TEXT PRIMARY KEY, ms INTEGER NOT NULL) WITHOUT ROWID",
    `INSERT INTO p30_longest SELECT project_id, MAX(${lasted("")}) FROM sessions WHERE ${spans("")} GROUP BY project_id`,
  ],
  triggers: ["INSERT", "UPDATE OF project_id, started_at, completed_at, voided_at"].map(
    (event, index) => `CREATE TRIGGER p30_longest_${index} AFTER ${event} ON sessions WHEN ${spans("NEW.")} BEGIN
      INSERT INTO p30_longest VALUES (NEW.project_id, ${lasted("NEW.")})
      ON CONFLICT DO UPDATE SET ms = excluded.ms WHERE excluded.ms > ms; END`,
  ),
};

/** The completion index under its own name, wide enough to answer both counts: the product's SQL needs no change. */
const COLUMNS = "project_id, voided_at, completed_at DESC, walk_seq DESC";
const WIDE = {
  tables: [COMPLETION_INDEX],
  build: [
    `DROP INDEX ${COMPLETION_INDEX}`,
    `CREATE INDEX ${COMPLETION_INDEX} ON sessions(${COLUMNS}, started_at, ${status("")}, ${gaps("")})`,
  ],
  triggers: [],
  remove: [`DROP INDEX ${COMPLETION_INDEX}`, `CREATE INDEX ${COMPLETION_INDEX} ON sessions(${COLUMNS})`],
};

export const DESIGNS = {
  hour: bucketTable("p30_hour", 13),
  day: bucketTable("p30_day", 10),
  tree: TREE,
  longest: LONGEST,
  wide: WIDE,
};

/** Builds a design from the Sessions there are and installs what keeps it; the statements' VM steps and time. */
export function install(database, name) {
  const { build, triggers } = DESIGNS[name];
  const started = performance.now();
  let steps = 0;
  database.exec("BEGIN IMMEDIATE");
  for (const sql of build) {
    const statement = database.prepare(sql);
    statement.run();
    steps += statement.stat("vmStep");
  }
  const milliseconds = performance.now() - started;
  for (const sql of triggers) database.exec(sql);
  database.exec("COMMIT");
  return { steps, milliseconds };
}

export function uninstall(database, name) {
  const { tables, triggers, remove } = DESIGNS[name];
  database.exec("BEGIN IMMEDIATE");
  for (const sql of triggers) database.exec(`DROP TRIGGER ${/CREATE TRIGGER (\w+)/.exec(sql)[1]}`);
  for (const sql of remove ?? tables.map((table) => `DROP TABLE ${table}`)) database.exec(sql);
  database.exec("COMMIT");
}
