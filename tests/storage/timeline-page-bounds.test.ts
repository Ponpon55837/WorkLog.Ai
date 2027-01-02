// The pages the timeline's totals read, on a cold connection, against bounds from the data: the day counts are answered
// by the completion index, and by the rows alone whose verification only the row can tell; and the count after the period by the entries up to a day past its end plus, for each
// length class, the long Sessions completed within twice the class's longest length of the end. A count of pages, not a time, so it is the same on every computer; it reads
// /proc/self/io, so it runs on Linux.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { TOP_LENGTH_CLASS } from "../../packages/storage/src/query/session-index-sql.js";
import { capture, type Captured } from "../helpers/query-plan.js";
import { copyRows, fixture } from "../helpers/repro-fixture.js";

const DAY = 86_400_000;
const FIRST = Date.parse("2031-01-01T00:00:00.000Z");
/** The period: March. Its end is `E`. */
const QUERY = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" };
const E = Date.parse("2031-04-01T00:00:00.000Z");
const at = (ms: number) => new Date(ms).toISOString();

const bytesRead = () => Number(/rchar: (\d+)/.exec(readFileSync("/proc/self/io", "utf8"))![1]);

/** The pages `call` reads on a connection that holds only the schema. */
function coldPages(file: string, call: Captured): number {
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec("PRAGMA cache_size = -200000; PRAGMA mmap_size = 0");
  db.prepare("SELECT COUNT(*) FROM sqlite_schema").get();
  const { page_size: size } = db.prepare("PRAGMA page_size").get() as { page_size: number };
  const from = bytesRead();
  db.prepare(call.sql).all(...(call.parameters as never[]));
  const pages = Math.floor((bytesRead() - from) / size);
  db.close();
  return pages;
}

/** Three years of Sessions in two projects: one row in 3 lasts 4 days, one in 50 lasts 20. */
function history() {
  const f = fixture({ onDisk: true });
  const owners = [f.project("main"), f.project("second")];
  const id = f.finalize(owners[0]!, "template", { completedAt: at(FIRST), files: [] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Record<string, unknown>;
  const add = copyRows(f.db, "sessions", template);
  f.db.exec("BEGIN; DELETE FROM sessions");
  const summary = "Synthetic summary. ".repeat(100);
  for (let index = 0; index < 12_000; index += 1) {
    const completed = FIRST + index * 2 * 3_600_000;
    add({
      id: `p-${index}`,
      idempotency_key: `p-${index}`,
      project_id: owners[index % 2]!.id,
      summary,
      completed_at: at(completed),
      started_at: at(completed - (index % 50 === 0 ? 20 * DAY : index % 3 === 0 ? 4 * DAY : 3_600_000)),
    });
  }
  f.db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
  const file = (f.db.prepare("PRAGMA database_list").get() as { file: string }).file;
  return { f, file, owners };
}

describe.skipIf(process.platform !== "linux")("pages the timeline's totals read", () => {
  it("are bounded by the period's rows, the day after it and each length class's window, not by the history", () => {
    const { f, file, owners } = history();
    const calls = capture(f.db, /COUNT\(\*\) AS sessions/, () => void f.store.getTimeline({ ...QUERY, limit: 1 }));
    expect(calls).toHaveLength(2);
    const [daily, late] = calls as [Captured, Captured];

    /** Entries in one leaf page of an index. */
    const perPage = (index: string) => {
      const { cells, pages } = f.db
        .prepare("SELECT SUM(ncell) AS cells, COUNT(*) AS pages FROM dbstat WHERE name = ? AND pagetype = 'leaf'")
        .get(index) as { cells: number; pages: number };
      return cells / pages;
    };
    const count = (sql: string, ...values: string[]) => (f.db.prepare(sql).get(...values) as { n: number }).n;
    const completed = "SELECT COUNT(*) AS n FROM sessions WHERE completed_at >= ? AND completed_at < ?";
    const P = owners.length;
    const e = perPage("idx_sessions_project_voided_completed");
    const n = count(completed, at(Date.parse("2031-03-01T00:00:00.000Z")), at(E));
    const near = count(completed, at(E), at(E + DAY));
    const longs = "FROM sessions WHERE completed_at >= ? AND julianday(completed_at) - julianday(started_at) >= 1";
    // A class `k` below the top holds lengths under `2^(k+1)` days, so its walk ends that long after the period.
    let windows = 0;
    for (let k = 0; k <= TOP_LENGTH_CLASS; k += 1) {
      const atLeast = k === 0 ? 1 : 2 ** k;
      const under = k === TOP_LENGTH_CLASS ? 1_000_000 : 2 ** (k + 1);
      windows += count(
        `SELECT COUNT(*) AS n ${longs} AND completed_at < ?
           AND julianday(completed_at) - julianday(started_at) >= ${atLeast}
           AND julianday(completed_at) - julianday(started_at) < ${under}`,
        at(E + DAY),
        at(k === TOP_LENGTH_CLASS ? E + 4000 * DAY : E + under * DAY),
      );
    }
    const long = count(`SELECT COUNT(*) AS n ${longs}`, at(E + DAY));
    const crossing = count(`SELECT COUNT(*) AS n ${longs} AND started_at < ?`, at(E + DAY), at(E));
    // The fixture holds what the bounds are about: a period's rows, long Sessions across its end, and a long history of
    // long Sessions that no window reaches.
    expect(Math.min(n, near, windows, crossing)).toBeGreaterThan(0);
    expect(long).toBeGreaterThan(20 * windows);
    expect(count(completed, at(E), at(FIRST + 2000 * DAY))).toBeGreaterThan(5 * n);

    const dailyPages = coldPages(file, daily);
    const latePages = coldPages(file, late);
    expect(dailyPages).toBeLessThanOrEqual(8 + 3 * P + (1.5 * n) / e);
    // No term grows with the long Sessions after the period as a whole.
    expect(latePages).toBeLessThanOrEqual(
      8 + 4 * P + (1.5 * near) / e + windows / perPage("idx_sessions_long_completed") + 2 * crossing,
    );

    // A list filtered by the state is counted from the index too, not from its rows.
    const filtered = capture(f.db, /SELECT COUNT\(\*\)[^]*idx_sessions_project_voided_completed/, () =>
      f.store.listSessionsPage({ projectId: owners[0]!.id, verification: "passed", page: 1, pageSize: 5 }),
    );
    expect(filtered).toHaveLength(2);
    for (const call of filtered) expect(coldPages(file, call)).toBeLessThanOrEqual(8 + 3 + (1.5 * 6_000) / e);

    // Damaged verifications, and ones with more gaps than the index looks at: each costs its own row, no other does.
    const march = "completed_at >= ? AND completed_at < ?";
    const gaps = JSON.stringify({ status: "passed", gaps: Array.from({ length: 9 }, (_, index) => `gap ${index}`) });
    for (const [text, rest] of [
      ['{"status":"passed","gaps":"none"}', 0],
      [gaps, 20],
    ] as const)
      f.db
        .prepare(`UPDATE sessions SET verification_json = ? WHERE ${march} AND rowid % 40 = ${rest}`)
        .run(text, at(Date.parse("2031-03-01T00:00:00.000Z")), at(E));
    f.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const fromRows = count(
      `SELECT COUNT(*) AS n FROM sessions WHERE ${march} AND rowid % 20 = 0`,
      at(Date.parse("2031-03-01T00:00:00.000Z")),
      at(E),
    );
    expect(fromRows).toBeGreaterThan(10);
    // A page of each such row, and at most one of the table's inner pages with it.
    expect(coldPages(file, daily)).toBeLessThanOrEqual(8 + 3 * P + (1.5 * n) / e + 2 * fromRows);
    expect(JSON.stringify(f.store.getTimeline({ ...QUERY, limit: 1 }))).toContain('"unreadable"');
  });
});
