import { constants, type DatabaseSync, type SQLInputValue } from "node:sqlite";

/**
 * Where a statement ran: in the index sync (whatever transaction that was in), else in a read transaction, in a
 * transaction that holds the write lock, or alone (autocommit).
 */
export type Place = "sync" | "snapshot" | "write" | "alone";
export type Step = { sql: string; place: Place; version: number };

/**
 * Runs `answer` with `commit` (a commit of another connection, which throws SQLITE_BUSY when it cannot land) tried
 * before every statement `db` executes, and returns where each statement ran and the `PRAGMA data_version` it saw.
 * A commit lands wherever one can: it is refused only while `db` itself holds the write lock, which is how a statement
 * is known to be in a write transaction. data_version changes exactly when `db` sees another connection's commit, so the
 * statements of one snapshot share one value and any two statements with a commit between their snapshots do not.
 * A statement is the sync's when it runs while `index.syncIndexForRead` is running, which is known by wrapping that
 * method on this one instance. The sync returns nothing, so nothing it reads reaches the answer except through the
 * database; a statement the wrap does not cover is not "sync", so a sync reached some other way is seen as the answer's.
 * `steps` holds only statements prepared on `db` during the answer: one prepared earlier (a cached statement) or run through
 * a tag store is refused by the read probe of `pnpm test:work` ("could not count"), which is what holds that class.
 * `reads` is every `table.column` those statements name, as SQLite's authorizer reports it when a statement is prepared
 * (a column of a WHERE or an ORDER BY as well as of the select list; the sync's statements are not in it). A statement
 * prepared before the call is in it as well: setting an authorizer expires every prepared statement of the connection,
 * so it is prepared again, and reported, when it next runs (measured on both Nodes). What is reported is the column: not
 * the path read in a JSON document it stores, and for a generated column not the columns it is made from.
 */
export function withInterleavedCommits<T>(
  db: DatabaseSync,
  commit: () => void,
  index: { syncIndexForRead(...args: never[]): unknown },
  answer: () => T,
): { value: T; steps: Step[]; reads: Set<string> } {
  const steps: Step[] = [];
  const reads = new Set<string>();
  const prepare = db.prepare.bind(db);
  const version = prepare("PRAGMA data_version");
  const sync = index.syncIndexForRead.bind(index) as (...args: unknown[]) => unknown;
  let syncing = 0;
  const before = (sql: string): void => {
    let landed = true;
    try {
      commit();
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5) throw error; // SQLITE_BUSY
      landed = false;
    }
    const place: Place = syncing > 0 ? "sync" : !landed ? "write" : db.isTransaction ? "snapshot" : "alone";
    steps.push({ sql, place, version: (version.get() as { data_version: number }).data_version });
  };
  db.prepare = (sql: string) => {
    const statement = prepare(sql);
    return new Proxy(statement, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (key === "all" || key === "get" || key === "run" || key === "iterate")
          return (...parameters: SQLInputValue[]) => {
            before(sql);
            return (value as (...args: SQLInputValue[]) => unknown).apply(target, parameters);
          };
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  };
  // The wrap passes its arguments on and returns what the sync returns, so it changes nothing the store sees.
  index.syncIndexForRead = (...args: unknown[]) => {
    syncing += 1;
    try {
      return sync(...args);
    } finally {
      syncing -= 1;
    }
  };
  // In(answer), measured: every `table.column` a statement outside the sync names, as SQLite's authorizer reports it
  // when the statement is prepared (a column of a WHERE or an ORDER BY as well as one of the select list).
  db.setAuthorizer((action, table, column) => {
    if (action === constants.SQLITE_READ && syncing === 0) reads.add(`${table}.${column}`);
    return constants.SQLITE_OK;
  });
  try {
    return { value: answer(), steps, reads };
  } finally {
    db.setAuthorizer(null);
    delete (db as { prepare?: unknown }).prepare;
    delete (index as { syncIndexForRead?: unknown }).syncIndexForRead;
  }
}
