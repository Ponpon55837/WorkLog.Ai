// How often SQLite compiles a statement again as it runs (#659). SQLite calls the authorizer while it compiles and never
// while it runs, so the calls of a run over those of the first compile tell it without a clock.
import { constants, type DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";

export interface StatementRuns {
  runs: number;
  /** Runs that compiled the statement again. */
  compiles: number;
}

type Runs<Name extends "all" | "get" | "run" | "iterate"> = (
  ...values: SQLInputValue[]
) => ReturnType<StatementSync[Name]>;

/** The runs of every statement text `run` prepares on `db`. One kept from before is prepared anew. */
export function statementRuns(db: DatabaseSync, run: () => void): Map<string, StatementRuns> {
  const found = new Map<string, StatementRuns>();
  let calls = 0;
  const during = <T>(work: () => T): [T, number] => {
    const before = calls;
    const value = work();
    return [value, calls - before];
  };
  const { prepare } = db;
  db.setAuthorizer(() => {
    calls += 1;
    return constants.SQLITE_OK;
  });
  db.prepare = (sql: string): StatementSync => {
    const [statement, whole] = during(() => prepare.call(db, sql));
    const counted = <T>(work: () => T): T => {
      const [value, again] = during(work);
      const entry = found.get(sql) ?? { runs: 0, compiles: 0 };
      found.set(sql, entry);
      entry.runs += 1;
      if (again >= whole / 2) entry.compiles += 1;
      return value;
    };
    const all = statement.all.bind(statement) as Runs<"all">;
    const get = statement.get.bind(statement) as Runs<"get">;
    const change = statement.run.bind(statement) as Runs<"run">;
    const iterate = statement.iterate.bind(statement) as Runs<"iterate">;
    return Object.assign(statement, {
      all: (...values: SQLInputValue[]) => counted(() => all(...values)),
      get: (...values: SQLInputValue[]) => counted(() => get(...values)),
      run: (...values: SQLInputValue[]) => counted(() => change(...values)),
      // SQLite compiles again as it reads the first row.
      *iterate(...values: SQLInputValue[]) {
        const rows = iterate(...values);
        let next = counted(() => rows.next());
        try {
          for (; !next.done; next = rows.next()) yield next.value;
        } finally {
          rows.return?.();
        }
      },
    });
  };
  try {
    run();
  } finally {
    db.prepare = prepare;
    db.setAuthorizer(null);
  }
  return found;
}
