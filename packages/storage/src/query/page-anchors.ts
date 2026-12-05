import type { DatabaseSync, SQLInputValue } from "node:sqlite";

/**
 * One anchor list on one connection, alive for one `withPageAnchors` call. A read of the list orders by `a.pos` (the
 * place in the list, the table's primary key), so SQLite can join an index range to each anchor in the declared order
 * without a temporary B-tree; `a.after` is the anchor's own resume point.
 */
export interface PageAnchors {
  readonly size: number;
  /**
   * Opens a read of `sql`, which reads `PAGE_ANCHORS`: a new statement each time, so no statement ever has two
   * iterators. The scope closes it when it ends; after that, `next()` throws.
   */
  iterate<Row>(sql: string, ...parameters: SQLInputValue[]): Iterator<Row>;
}

/** The anchor list's table, connection-local. Only this module writes the name; a read uses this constant. */
export const PAGE_ANCHORS = "temp.page_anchors";

const CREATE_SQL = `CREATE TEMP TABLE IF NOT EXISTS page_anchors (
  pos INTEGER PRIMARY KEY, id TEXT NOT NULL, after INTEGER NOT NULL
) STRICT`;
const CLEAR_SQL = `DELETE FROM ${PAGE_ANCHORS}`;
const FILL_SQL = `INSERT INTO ${PAGE_ANCHORS} (pos, id, after) SELECT a.key, a.value ->> 0, a.value ->> 1 FROM json_each(?) a`;

const holders = new WeakSet<DatabaseSync>();

const NOTHING: Iterator<never> = { next: () => ({ done: true, value: undefined }) };

/**
 * Runs `body` with `entries` (`[id, after]` in list order) as this connection's anchor list. The list is written before
 * `body` reads a row, and every read `body` opens through it is closed when the scope ends, however it ends. A second
 * list on the same connection inside the scope throws, as would reading the first one's table after it was rewritten
 * (which yields the other list's rows silently). It must run inside a transaction: the list is written and read at the
 * read's snapshot and rolls back with it (so a failed first call leaves no table, and each call creates it if absent).
 * An empty list touches no table, so a page without Sessions runs no statement. The three writes go through `prepare`
 * so a read probe counts them. A connection opened read-only writes temporary tables; one with `PRAGMA query_only`
 * does not, and a non-empty list fails there (`read_only`): tests that stand in `query_only` for a read-only database
 * do not cover a read that uses this.
 */
export function withPageAnchors<T>(
  db: DatabaseSync,
  entries: readonly (readonly [id: string, after: number])[],
  body: (anchors: PageAnchors) => T,
): T {
  if (holders.has(db)) throw new Error("This connection already holds a page's anchor list.");
  if (!db.isTransaction) throw new Error("A page's anchor list is written and read inside one transaction.");
  holders.add(db);
  const opened: Iterator<unknown>[] = [];
  let open = true;
  try {
    if (entries.length > 0) {
      db.prepare(CREATE_SQL).run();
      db.prepare(CLEAR_SQL).run();
      db.prepare(FILL_SQL).run(JSON.stringify(entries));
    }
    return body({
      size: entries.length,
      iterate<Row>(sql: string, ...parameters: SQLInputValue[]): Iterator<Row> {
        if (!open) throw new Error("A page's anchor list was read after its scope ended.");
        if (entries.length === 0) return NOTHING;
        const read = db.prepare(sql).iterate(...parameters) as Iterator<Row>;
        opened.push(read);
        return {
          next() {
            if (!open) throw new Error("A page's anchor list was read after its scope ended.");
            return read.next();
          },
          return(value?: unknown) {
            return read.return?.(value) ?? { done: true, value: undefined };
          },
        };
      },
    });
  } finally {
    open = false;
    for (const read of opened) read.return?.();
    holders.delete(db);
  }
}
