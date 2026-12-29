/**
 * Statements kept compiled between calls. One holds no rows, only the values of its last run, and SQLite compiles it
 * again by itself after a schema change, so a write by any process makes none of them wrong. Known algorithm: a
 * least-recently-used cache, O(1) a use, as `DatabaseSync.createTagStore` keeps for tagged templates.
 */
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";

/** `db.prepare`, once for each text. */
export type PrepareOnce = (sql: string) => StatementSync;

/**
 * A parameter (`?`, or its name) in a statement that one call runs once per row, project or page, written `+?`. SQLite
 * reads the value of a bare one while it plans (a LIMIT, a term of the ORDER BY, the condition of a partial index) and
 * compiles the statement again when a run gives it another value; Node 24 does so for many more statements than Node 26,
 * and one compile can take longer than the read (#659). The value of `+?` is known only to the run: same index, same rows.
 */
export function rebound(parameter = "?"): string {
  return `+${parameter}`;
}

interface KeptStatements {
  readonly prepare: DatabaseSync["prepare"];
  readonly free: Map<string, StatementSync>;
}

/** More texts than the reads and writes of a store have; the ones a filter writes itself take turns. */
const KEPT_LIMIT = 500;

const kept = new WeakMap<DatabaseSync, KeptStatements>();

export function preparedOnce(db: DatabaseSync): PrepareOnce {
  const statements = new Map<string, StatementSync>();
  return (sql) => {
    let found = statements.get(sql);
    if (!found) statements.set(sql, (found = db.prepare(sql)));
    return found;
  };
}

/** From now to `forgetStatements`, which its owner calls as it closes: a kept statement keeps its connection in memory. */
export function keepStatements(db: DatabaseSync): void {
  kept.set(db, { prepare: db.prepare, free: new Map() });
}

export function forgetStatements(db: DatabaseSync): void {
  kept.delete(db);
}

/** The free statements of `db`. A read probe replaces `prepare` and counts only what it prepares, so it starts empty. */
function freeStatements(db: DatabaseSync): KeptStatements["free"] | undefined {
  const held = kept.get(db);
  if (held && held.prepare !== db.prepare) keepStatements(db);
  return kept.get(db)?.free;
}

/** Takes the free statement of `sql` out, or compiles one. */
function take(db: DatabaseSync, free: KeptStatements["free"] | undefined, sql: string): StatementSync {
  const statement = free?.get(sql);
  if (!statement) return db.prepare(sql);
  free!.delete(sql);
  return statement;
}

/** The map is in order of last use, so its first text is the one to give up. */
function giveBack(free: KeptStatements["free"] | undefined, sql: string, statement: StatementSync): void {
  if (!free) return;
  free.set(sql, statement);
  if (free.size > KEPT_LIMIT) free.delete(free.keys().next().value!);
}

/**
 * The statement of `sql`. Every caller of the text shares it, so it is run to its end at once (`get`, `all`, `run`) and
 * no mode is set on it; `rowsOf` is for reading row by row.
 */
export function prepared(db: DatabaseSync, sql: string): StatementSync {
  const free = freeStatements(db);
  const statement = take(db, free, sql);
  giveBack(free, sql, statement);
  return statement;
}

/** Reads `statement` to its end or to where its reader stops, and only then gives it back. */
function* readRows<Row>(
  free: KeptStatements["free"] | undefined,
  sql: string,
  statement: StatementSync,
  parameters: readonly SQLInputValue[],
): Generator<Row, void, undefined> {
  try {
    yield* statement.iterate(...parameters) as Iterable<Row>;
  } catch (error) {
    // SQLite tells the error of a failed read once more when the statement is reset, so the next reader compiles its own.
    free = undefined;
    throw error;
  } finally {
    giveBack(free, sql, statement);
  }
}

/**
 * The rows of `sql` one at a time. While they are read the statement is no one else's. It is taken out at the call, not
 * at the first row, so the bench that counts work by call site sees who asked.
 */
export function rowsOf<Row>(
  db: DatabaseSync,
  sql: string,
  parameters: readonly SQLInputValue[],
): Generator<Row, void, undefined> {
  const free = freeStatements(db);
  return readRows(free, sql, take(db, free, sql), parameters);
}
