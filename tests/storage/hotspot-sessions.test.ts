// The Sessions a file hotspot counts, page by page (#637): a walk told as complete lists exactly what the `sessions`
// rows give, and an unreadable path index is not read at all.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pathExact, pathKey, type HotspotSessionsQuery } from "../../packages/core/src/index.js";
import { HotspotRepository } from "../../packages/storage/src/hotspot-repository.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS, sessionPathsProjection } from "../../packages/storage/src/projector/session-paths.js";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { runImmediateTransaction, runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { observeReads } from "../helpers/observe-reads.js";
import { all, run } from "../helpers/projector-toy.js";
import { closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";

const open: Opened[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const opened of open.splice(0)) closeStore(opened);
});

const DAY = 86_400_000;
const at = (milliseconds: number) => new Date(Date.UTC(2026, 0, 10) + milliseconds).toISOString();

/** Every statement that names a table of the path index. */
const INDEXED = /\b(session_paths|path_stats)\b|sqlite_autoindex_session_paths|idx_session_paths/;

const pending = (reason: string) => ({ state: "pending", projection: "session_paths", reason });

function world(names: readonly string[] = ["one"]) {
  const opened = openStore();
  open.push(opened);
  const { store, db, directory } = opened;
  const projects = names.map((name) => {
    const root = join(directory, name);
    mkdirSync(root);
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root };
  });
  let serial = 0;
  const finalize = (
    changedFiles: string[],
    { project = 0, completedAt = at((serial + 1) * 1_000) }: { project?: number; completedAt?: string } = {},
  ): string => {
    serial += 1;
    const result = store.finalizeSession({
      projectRoot: projects[project]!.root,
      idempotencyKey: `k${serial}`,
      title: `Session ${serial}`,
      summary: "Synthetic.",
      changedFiles,
      completedAt,
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result.session.id;
  };
  const read = (query: Partial<HotspotSessionsQuery> = {}) =>
    store.getHotspotSessions({ projectId: projects[0]!.id, path: "src/a.ts", ...query });
  const answer = (query: Partial<HotspotSessionsQuery> = {}) => {
    const result = read(query);
    if (result.outcome !== "hotspot_sessions") throw new Error(`Expected Sessions, got ${result.outcome}`);
    const { completeness } = result;
    const cursor = "nextCursor" in completeness ? completeness.nextCursor : undefined;
    return { ids: result.items.map((item) => item.id), completeness, cursor };
  };
  /** Every page from the first, by the cursors. */
  const walk = (query: Partial<HotspotSessionsQuery> = {}) => {
    const pages = [answer(query)];
    while (pages.at(-1)!.completeness.state === "partial") {
      pages.push(answer({ ...query, cursor: pages.at(-1)!.cursor! }));
      if (pages.length > 10_000) throw new Error("The walk never ended.");
    }
    return {
      ids: pages.flatMap((page) => page.ids),
      pages,
      complete: pages.at(-1)!.completeness.state === "complete",
    };
  };
  const hotspot = (query: { from?: string; to?: string; timeZone?: string } = {}, path = "src/a.ts") => {
    const result = store.getHotspots({ projectId: projects[0]!.id, ...query });
    if (result.outcome !== "hotspots") throw new Error("Expected hotspots");
    return result.items.find((item) => item.path === path)!;
  };
  const current = () => settle(db, SESSION_PATHS);
  /** Reads see the index as the writes left it. */
  const stayBehind = () => vi.spyOn(HotspotRepository.prototype, "catchUp").mockImplementation(() => {});
  const voided = (sessionId: string) =>
    store.setSessionVoid({ sessionId, voided: true, reason: "Recorded by mistake." });
  return { store, db, projects, finalize, read, answer, walk, hotspot, current, stayBehind, voided };
}

describe("the Sessions of a file hotspot", () => {
  it("are the ones its row counts: of this project, inside the period, and no Session of 21 files", () => {
    const { finalize, walk, hotspot, current } = world(["one", "two"]);
    const recent = Array.from({ length: 7 }, (_, i) => finalize(["src/a.ts"], { completedAt: at(-i * DAY) }));
    const old = finalize(["src/a.ts"], { completedAt: at(-125 * DAY) });
    finalize(["src/a.ts"], { project: 1, completedAt: at(0) });
    finalize(["src/a.ts", ...Array.from({ length: 20 }, (_, i) => `wide/${i}.ts`)], { completedAt: at(0) });
    current();
    const ninety = { from: "2025-10-13", timeZone: "UTC" };
    expect(walk(ninety).ids).toEqual(recent);
    expect(walk(ninety).ids).toHaveLength(hotspot(ninety).sessionCount);
    expect(walk().ids).toEqual([...recent, old]);
    expect(walk().ids).toHaveLength(hotspot().sessionCount);
  });

  it("go on through Sessions of one instant, newest written first, the first five the preview", () => {
    const { finalize, walk, hotspot, current } = world();
    const ids = Array.from({ length: 6 }, () => finalize(["src/a.ts"], { completedAt: at(0) }));
    current();
    const result = walk({ limit: 2 });
    expect(result.ids).toEqual([...ids].reverse());
    expect(result.pages.map((page) => page.ids.length)).toEqual([2, 2, 2]);
    expect(result.complete).toBe(true);
    expect(result.ids.slice(0, 5)).toEqual(hotspot().recentSessions.map((session) => session.id));
  });

  it("take the period's bounds to the millisecond, and keep them while the clock moves", () => {
    const { finalize, answer, current } = world();
    // 2026-01-11 in Taipei is [2026-01-10T16:00, 2026-01-11T16:00) UTC.
    const hour = 3_600_000;
    const bounds = [16 * hour - 1, 16 * hour, 40 * hour - 1, 40 * hour];
    const ids = bounds.map((offset) => finalize(["src/a.ts"], { completedAt: at(offset) }));
    current();
    const period = { from: "2026-01-11", to: "2026-01-11", timeZone: "Asia/Taipei", limit: 1 };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(at(2 * DAY)));
    const first = answer(period);
    vi.setSystemTime(Date.parse(at(400 * DAY)));
    const second = answer({ ...period, cursor: first.cursor! });
    expect([first.ids, second.ids]).toEqual([[ids[2]], [ids[1]]]);
    expect(second.completeness).toEqual({ state: "complete" });
  });

  it("are the same for spellings that differ in case, and not for the old end of a rename", () => {
    const { db, finalize, walk, current } = world();
    const lower = finalize(["src/a.ts"]);
    const upper = finalize(["seed.ts"]);
    const renamed = finalize(["seed.ts"]);
    run(db, "UPDATE sessions SET changed_files_json = ? WHERE id = ?", '["SRC/A.ts"]', upper);
    run(
      db,
      "UPDATE sessions SET changed_files_json = ?, changed_file_changes_json = ? WHERE id = ?",
      '["src/new.ts"]',
      JSON.stringify([{ path: "src/new.ts", previousPath: "src/a.ts", status: "renamed" }]),
      renamed,
    );
    current();
    for (const path of ["src/a.ts", "SRC/A.ts", "Src\\a.ts", "./src/a.ts"]) {
      expect(walk({ path }).ids, path).toEqual([upper, lower]);
    }
    expect(walk({ path: "src/new.ts" }).ids).toEqual([renamed]);
  });

  it("check the project and the path themselves when their hashes collide", () => {
    const { db, projects, finalize } = world(["one", "two"]);
    const mine = [finalize(["src/a.ts"]), finalize(["src/a.ts"])].reverse();
    finalize(["src/a.ts"], { project: 1, completedAt: at(1_500) });
    finalize(["src/b.ts"], { completedAt: at(1_600) });
    const collide = () => 1;
    const projection = sessionPathsProjection(collide);
    runImmediateTransaction(db, () => resetProjection(db, projection));
    settle(db, projection);
    const repository = new HotspotRepository(db, projection, collide);
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const page = runReadTransaction(db, () =>
        repository.sessions({ projectId: projects[0]!.id, path: "src/a.ts", limit: 1, cursor }),
      );
      if ("outcome" in page) throw new Error(page.reason);
      pages.push(page.items.map((item) => item.id));
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    } while (cursor !== undefined && pages.length < 10);
    expect(pages).toEqual(mine.map((id) => [id]));
  });

  it("refuse a cursor of another project, path or period, and accept another spelling of the same path", () => {
    const { projects, finalize, read, answer, current } = world(["one", "two"]);
    for (const project of [0, 0, 0, 1, 1]) finalize(["src/a.ts", "src/b.ts"], { project });
    current();
    const period = { from: "2026-01-01", to: "2026-01-31", timeZone: "UTC", limit: 1 };
    const { cursor } = answer(period);
    const refused = { outcome: "invalid_cursor", reason: "other_query" };
    expect(read({ ...period, cursor, projectId: projects[1]!.id })).toEqual(refused);
    expect(read({ ...period, cursor, path: "src/b.ts" })).toEqual(refused);
    expect(read({ ...period, cursor, from: "2026-01-02" })).toEqual(refused);
    expect(read({ ...period, cursor, to: "2026-01-30" })).toEqual(refused);
    expect(read({ limit: 1, cursor })).toEqual(refused);
    expect(read({ ...period, cursor: "not-a-cursor" })).toEqual({ outcome: "invalid_cursor", reason: "malformed" });
    expect(answer({ ...period, cursor, path: "SRC/A.ts" }).ids).toHaveLength(1);
  });

  it("leave out a Session voided during the walk, miss no other, and go on past a page that is all left out", () => {
    const { finalize, answer, current, stayBehind, voided } = world();
    const ids = Array.from({ length: 7 }, () => finalize(["src/a.ts"])).reverse();
    current();
    stayBehind();
    const first = answer({ limit: 2 });
    expect(first.ids).toEqual(ids.slice(0, 2));
    // One already read, and both of the next page.
    for (const id of [ids[0]!, ids[2]!, ids[3]!]) voided(id);
    const second = answer({ limit: 2, cursor: first.cursor! });
    expect(second.ids).toEqual([]);
    expect(second.completeness).toMatchObject({ ...pending("behind"), nextCursor: expect.any(String) });
    const third = answer({ limit: 2, cursor: second.cursor! });
    const fourth = answer({ limit: 2, cursor: third.cursor! });
    expect([third.ids, fourth.ids]).toEqual([ids.slice(4, 6), ids.slice(6)]);
    expect(fourth.completeness).toEqual(pending("behind"));
  });

  it.each([
    ["no state row", "DELETE FROM projection_state WHERE name = 'session_paths'", "rebuilding"],
    ["an older version", "UPDATE projection_state SET version = 0 WHERE name = 'session_paths'", "rebuilding"],
    ["a first build under way", "INSERT INTO projection_walks VALUES ('session_paths', '', '', NULL)", "rebuilding"],
    [
      "a newer version",
      "UPDATE projection_state SET version = version + 1 WHERE name = 'session_paths'",
      "newer_version",
    ],
  ])("with %s read nothing of the index and give the cursor back", (_, write, reason) => {
    const { db, finalize, answer, current } = world();
    for (let i = 0; i < 3; i += 1) finalize(["src/a.ts"]);
    current();
    const { cursor } = answer({ limit: 1 });
    run(db, write);
    for (const [query, expected] of [
      [{ limit: 1 }, pending(reason)],
      [
        { limit: 1, cursor },
        { ...pending(reason), nextCursor: cursor },
      ],
    ] as const) {
      const { result, reads } = observeReads(db, () => answer(query));
      expect(result.ids).toEqual([]);
      expect(result.completeness).toEqual(expected);
      expect(reads.filter((each) => INDEXED.test(each.sql))).toEqual([]);
    }
  });

  it("are refused for a project that is paused or unknown, and for dates that are none", () => {
    const { store, projects, read } = world();
    expect(read({ projectId: "nobody" }).outcome).toBe("skipped");
    expect(read({ from: "2026-02-30" }).outcome).toBe("invalid_range");
    store.updateProject(projects[0]!.id, { status: "paused" });
    expect(read().outcome).toBe("skipped");
  });
});

describe("what a page of them costs", () => {
  /** `count` Sessions of one file, written by SQL as copies of one. */
  function filled(count: number) {
    const made = world();
    const { db, finalize, current } = made;
    const first = finalize(["src/a.ts"]);
    run(db, `CREATE TEMP TABLE copy AS SELECT * FROM sessions WHERE id = '${first}'`);
    runImmediateTransaction(db, () => {
      for (let i = 1; i < count; i += 1) {
        run(
          db,
          `UPDATE copy SET id = ?, idempotency_key = ?, completed_at = ?, walk_seq = NULL, change_seq = 0,
             content_seq = 0, vv = '{}'`,
          `s${i}`,
          `s${i}`,
          at(i * 1_000),
        );
        run(db, "INSERT INTO sessions SELECT * FROM copy");
      }
    });
    current();
    return made;
  }

  /** The VM steps of the index reads of a first page and of one from the middle of the file. */
  function steps(count: number, period: { from?: string }) {
    const { db, answer } = filled(count);
    let cursor: string | undefined;
    for (let read = 0; read < count / 2; read += 100) cursor = answer({ ...period, limit: 100, cursor }).cursor;
    const cost = (query: Partial<HotspotSessionsQuery>) =>
      observeReads(db, () => answer(query))
        .reads.filter((read) => INDEXED.test(read.sql))
        .reduce((sum, read) => sum + read.vmSteps!, 0);
    return [cost(period), cost({ ...period, cursor })] as const;
  }

  it.skipIf(!vmStepsAvailable())(
    "does not grow with the Sessions of the file",
    () => {
      for (const period of [{}, { from: "2026-01-01" }]) {
        const [smallFirst, smallMiddle] = steps(1_000, period);
        const [largeFirst, largeMiddle] = steps(20_000, period);
        expect(smallFirst).toBeGreaterThan(0);
        expect(Math.abs(largeFirst - smallFirst)).toBeLessThanOrEqual(100);
        expect(Math.abs(largeMiddle - smallMiddle)).toBeLessThanOrEqual(100);
        // Within c (n + 1) steps for the default n = 20: a cursor adds a comparison per row, not per Session.
        expect(largeMiddle).toBeLessThanOrEqual(30 * 21);
      }
    },
    120_000,
  );
});

describe("the walk after a random history", () => {
  const FILES = ["src/a.ts", "SRC/a.ts", "src/b.ts", "README.md"];

  it("equals the facts whenever every page is complete, and never lists a Session that is not there", () => {
    let state = 637;
    const next = (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
    const pick = <T>(list: readonly T[]) => list[next(list.length)]!;
    const real = HotspotRepository.prototype.catchUp;
    let catching = true;
    vi.spyOn(HotspotRepository.prototype, "catchUp").mockImplementation(function (this: HotspotRepository, readOnly) {
      if (catching) real.call(this, readOnly);
    });
    const { store, db, projects, finalize, walk, answer } = world(["one", "two"]);
    const ids: string[] = [];
    const someId = () => (ids.length ? pick(ids) : "");
    // Case-only spellings are written by SQL: finalize would ask the file system.
    const files = () => {
      const some = Array.from({ length: next(3) }, () => pick(FILES));
      return next(12) === 0 ? [...some, ...Array.from({ length: 19 + next(3) }, (_, i) => `wide/${i}.ts`)] : some;
    };
    const rewrite = (column: string, value: string) =>
      run(db, `UPDATE sessions SET ${column} = ? WHERE id = ?`, value, someId());
    const create = () => ids.push(finalize(["src/a.ts"], { project: next(2), completedAt: at(next(4) * DAY) }));
    const writes: Array<() => void> = [
      create,
      create,
      () => {
        const sessionId = someId();
        if (sessionId) store.setSessionVoid({ sessionId, voided: next(3) > 0, reason: "Synthetic." });
      },
      () => rewrite("completed_at", at(next(4) * DAY)),
      () => rewrite("changed_files_json", JSON.stringify(files())),
      () => rewrite("changed_files_json", next(2) ? "[" : "[]"),
      () => run(db, "DELETE FROM sessions WHERE id = ?", someId()),
    ];
    const truth = (projectId: string, path: string, from?: string, to?: string) =>
      all<{ id: string; completed_at: string; changed_files_json: string }>(
        db,
        `SELECT id, completed_at, changed_files_json FROM sessions WHERE project_id = ? AND voided_at IS NULL
         ORDER BY completed_at DESC, walk_seq DESC`,
        projectId,
      )
        .filter((row) => {
          let listed: string[] = [];
          try {
            listed = JSON.parse(row.changed_files_json) as string[];
          } catch {
            // Unreadable: no files.
          }
          return (
            listed.length <= 20 &&
            listed.some((file) => pathKey(pathExact(file)!) === pathKey(path)) &&
            (from === undefined || row.completed_at >= `${from}T00:00:00.000Z`) &&
            (to === undefined || row.completed_at <= `${to}T23:59:59.999Z`)
          );
        })
        .map((row) => row.id);

    const seen = new Map<string, number>();
    for (let step = 0; step < 300; step += 1) {
      pick(writes)();
      for (let slices = next(2) ? 0 : next(4); slices > 0; slices -= 1) {
        slice(db, SESSION_PATHS, pick(["changes", "changes", "walk"]), 1 + next(8));
      }
      if (next(40) === 0) runImmediateTransaction(db, () => resetProjection(db, SESSION_PATHS));
      if (next(8) === 0) settle(db, SESSION_PATHS);
      const newer = next(30) === 0;
      if (newer) run(db, "UPDATE projection_state SET version = version + 1 WHERE name = 'session_paths'");
      catching = next(2) === 0;
      const projectId = pick(projects).id;
      const path = pick(FILES);
      const from = next(2) ? `2026-01-${10 + next(3)}` : undefined;
      let to = next(3) === 0 ? `2026-01-${11 + next(3)}` : undefined;
      if (from && to && from > to) to = undefined;
      const query = { projectId, path, limit: 1 + next(4), timeZone: "UTC", from, to };
      const first = answer(query);
      const reason = first.completeness.state === "pending" ? first.completeness.reason : "complete";
      seen.set(reason, (seen.get(reason) ?? 0) + 1);
      let listed: string[] = [];
      if (reason === "rebuilding" || reason === "newer_version") expect(first.ids).toEqual([]);
      else if (reason === "complete") {
        const result = walk(query);
        listed = result.ids;
        if (result.complete) expect(listed, `step ${step}`).toEqual(truth(projectId, path, from, to));
      } else {
        // Behind or skipped: follow the cursors to the end all the same.
        let page = first;
        for (;;) {
          listed.push(...page.ids);
          if (!page.cursor) break;
          page = answer({ ...query, cursor: page.cursor });
        }
        if (reason === "skipped") expect(listed, `step ${step}`).toEqual(truth(projectId, path, from, to));
      }
      expect(new Set(listed).size).toBe(listed.length);
      for (const id of listed) {
        expect(
          all(db, "SELECT 1 FROM sessions WHERE id = ? AND voided_at IS NULL AND project_id = ?", id, projectId),
        ).toHaveLength(1);
      }
      if (newer) run(db, "UPDATE projection_state SET version = version - 1 WHERE name = 'session_paths'");
    }
    for (const reason of ["complete", "behind", "skipped", "rebuilding", "newer_version"]) {
      expect(seen.get(reason) ?? 0, reason).toBeGreaterThan(3);
    }
  }, 60_000);
});
