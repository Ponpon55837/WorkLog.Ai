// Hotspots read from the path projection (#659): whatever was written and however far the index has come, an answer
// told as complete equals what the `sessions` rows alone give, and an unreadable index is not read at all.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectedSteps, readAnswerCosts } from "../../packages/storage/bench/lib/answer-costs.mjs";
import { hotspotFacts } from "../../packages/storage/bench/lib/answer-facts.mjs";
import type { HotspotResult, VerificationStatus } from "../../packages/core/src/index.js";
import { HotspotRepository } from "../../packages/storage/src/hotspot-repository.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { observeReads } from "../helpers/observe-reads.js";
import { all, run } from "../helpers/projector-toy.js";
import { closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";
import { pathTruth } from "../helpers/session-paths-truth.js";

const open: Opened[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const opened of open.splice(0)) closeStore(opened);
});

type Query = NonNullable<Parameters<Opened["store"]["getHotspots"]>[0]>;
type Answer = Extract<HotspotResult, { outcome: "hotspots" }>;

const at = (milliseconds: number) => new Date(Date.UTC(2026, 0, 10) + milliseconds).toISOString();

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
    {
      project = 0,
      completedAt = at((serial + 1) * 1_000),
      status = "passed" as VerificationStatus,
    }: { project?: number; completedAt?: string; status?: VerificationStatus } = {},
  ): string => {
    serial += 1;
    const result = store.finalizeSession({
      projectRoot: projects[project]!.root,
      idempotencyKey: `k${serial}`,
      title: `Session ${serial}`,
      summary: "Synthetic.",
      changedFiles,
      completedAt,
      verification: { status },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result.session.id;
  };
  const answer = (query: Query = {}): Answer => {
    const result = store.getHotspots(query);
    if (result.outcome !== "hotspots") throw new Error(`Expected hotspots, got ${result.outcome}`);
    return result;
  };
  const current = () => settle(db, SESSION_PATHS);
  return { store, db, projects, finalize, answer, current };
}

/** Every statement that names a table of the path index. */
const INDEXED = /\b(session_paths|path_stats)\b|sqlite_autoindex_session_paths|idx_session_paths/;

const shape = (answer: Answer) =>
  answer.items.map((item) => ({
    projectId: item.projectId,
    path: item.path,
    sessionCount: item.sessionCount,
    failedCount: item.failedCount,
    notRunCount: item.notRunCount,
    lastChangedAt: item.lastChangedAt,
    recentSessions: item.recentSessions.map((session) => session.id),
  }));

const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const folderOf = (path: string) => (path.includes("/") ? path.split("/").slice(0, -1).join("/") : ".");

/** The same answer by plain loops over the facts, sharing nothing with the reader or the projection. */
function truth(opened: Pick<Opened, "db">, query: Query) {
  const { db } = opened;
  const bound = (day: string, after: number) => Date.parse(`${day}T00:00:00.000Z`) + after * 86_400_000;
  const from = query.from === undefined ? -Infinity : bound(query.from, 0);
  const before = query.to === undefined ? Infinity : bound(query.to, 1);
  const tracked = new Set(
    all<{ id: string }>(db, "SELECT id FROM projects WHERE status = 'tracked'")
      .map((row) => row.id)
      .filter((id) => query.projectId === undefined || id === query.projectId),
  );
  const walk = new Map(
    all<{ id: string; walk_seq: number }>(db, "SELECT id, walk_seq FROM sessions").map((row) => [row.id, row.walk_seq]),
  );
  const rows = pathTruth(db).rows.filter(
    (row) =>
      tracked.has(row.project_id as string) &&
      row.counted === 1 &&
      (row.completed_at as number) >= from &&
      (row.completed_at as number) < before,
  );
  const directory = query.groupBy === "directory";
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = directory ? folderOf(row.path_key as string) : (row.path_key as string);
    const id = JSON.stringify([row.project_id, key]);
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  const newest = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    (b.completed_at as number) - (a.completed_at as number) ||
    walk.get(b.session_id as string)! - walk.get(a.session_id as string)!;
  return [...groups]
    .map(([id, held]) => {
      const [projectId, key] = JSON.parse(id) as [string, string];
      const sessions = [...new Map(held.sort(newest).map((row) => [row.session_id, row])).values()];
      const spelled = held
        .filter((row) => row.session_id === sessions[0]!.session_id)
        .map((row) => row.path_exact as string)
        .sort(byteOrder)[0]!;
      return {
        key,
        projectId,
        path: directory ? folderOf(spelled) : spelled,
        sessionCount: sessions.length,
        failedCount: sessions.filter((row) => row.verification_status === "failed").length,
        notRunCount: sessions.filter((row) => row.verification_status === "not_run").length,
        lastChangedAt: new Date(sessions[0]!.completed_at as number).toISOString(),
        recentSessions: sessions.slice(0, 5).map((row) => row.session_id as string),
      };
    })
    .sort(
      (a, b) =>
        b.sessionCount - a.sessionCount ||
        b.failedCount - a.failedCount ||
        byteOrder(b.lastChangedAt, a.lastChangedAt) ||
        byteOrder(a.key, b.key) ||
        byteOrder(a.projectId, b.projectId),
    )
    .slice(0, query.limit ?? 20)
    .map(({ key: _key, ...item }) => item);
}

const pending = (reason: string) => ({ state: "pending", projection: "session_paths", reason });

const UNREADABLE = [
  ["no state row", "DELETE FROM projection_state WHERE name = 'session_paths'", "rebuilding"],
  ["an older version", "UPDATE projection_state SET version = 0 WHERE name = 'session_paths'", "rebuilding"],
  ["a first build under way", "INSERT INTO projection_walks VALUES ('session_paths', '', '', NULL)", "rebuilding"],
  [
    "a newer version",
    "UPDATE projection_state SET version = version + 1 WHERE name = 'session_paths'",
    "newer_version",
  ],
] as const;

describe("hotspots while the path index cannot be read", () => {
  it.each(UNREADABLE)("with %s reads none of its tables and says so", (_, write, reason) => {
    const { db, finalize, answer, current } = world();
    finalize(["src/a.ts"]);
    current();
    run(db, write);
    for (const query of [{}, { groupBy: "directory" }, { from: "2026-01-01" }] as Query[]) {
      const { result, reads } = observeReads(db, () => answer(query));
      expect(result.items).toEqual([]);
      expect(result.completeness).toEqual(pending(reason));
      expect(reads.filter((read) => INDEXED.test(read.sql))).toEqual([]);
    }
  });

  it("adds no hotspot risk to a report, and the report says it is pending", () => {
    const { store, db, finalize, current } = world();
    for (let i = 0; i < 4; i += 1) finalize(["src/a.ts"], { status: "failed" });
    current();
    const query = { period: "day", from: "2026-01-10", to: "2026-01-10", timeZone: "UTC", language: "zh-TW" } as const;
    const whole = store.getReport(query);
    if (whole.outcome !== "report") throw new Error("Expected a report");
    expect(whole.completeness).toEqual({ state: "complete" });
    expect(whole.risks.filter((risk) => risk.label.includes("src/a.ts"))).toHaveLength(1);

    run(db, UNREADABLE[3][1]);
    const { result, reads } = observeReads(db, () => store.getReport(query));
    if (result.outcome !== "report") throw new Error("Expected a report");
    expect(result.completeness).toEqual(pending("newer_version"));
    expect(result.risks.filter((risk) => risk.label.includes("src/a.ts"))).toEqual([]);
    expect(reads.filter((read) => INDEXED.test(read.sql))).toEqual([]);
  });
});

describe("hotspots while the path index is behind", () => {
  it("leaves out of the preview a Session voided since, and says it is behind", () => {
    const { store, finalize, answer, current } = world();
    const kept = finalize(["src/a.ts"]);
    const voided = finalize(["src/a.ts"]);
    current();
    store.setSessionVoid({ sessionId: voided, voided: true, reason: "Recorded by mistake." });
    vi.spyOn(HotspotRepository.prototype, "catchUp").mockImplementation(() => {});

    for (const query of [{}, { from: "2026-01-01" }, { groupBy: "directory" }] as Query[]) {
      const result = answer(query);
      expect(result.completeness).toEqual(pending("behind"));
      expect(result.items[0]?.recentSessions.map((session) => session.id)).toEqual([kept]);
    }
  });
});

describe("what a hotspot counts", () => {
  it("lists six Sessions of one instant newest written first", () => {
    const { finalize, answer, current } = world();
    const ids = Array.from({ length: 6 }, () => finalize(["src/a.ts"], { completedAt: at(0) }));
    current();
    for (const query of [{}, { from: "2026-01-01" }, { groupBy: "directory" }] as Query[]) {
      expect(answer(query).items[0]?.recentSessions.map((session) => session.id)).toEqual(ids.slice(1).reverse());
    }
  });

  it("counts a Session of 20 files and not one of 21", () => {
    const { finalize, answer, current } = world();
    const files = (count: number) => ["src/a.ts", ...Array.from({ length: count - 1 }, (_, i) => `other/${i}.ts`)];
    finalize(files(20));
    finalize(files(21));
    current();
    for (const query of [{}, { from: "2026-01-01" }] as Query[]) {
      expect(answer(query).items.find((item) => item.path === "src/a.ts")?.sessionCount).toBe(1);
    }
    expect(answer({ groupBy: "directory" }).items.map((item) => [item.path, item.sessionCount])).toEqual([
      ["other", 1],
      ["src", 1],
    ]);
  });

  it("orders two projects with the same path and counts by project id", () => {
    const { projects, finalize, answer, current } = world(["one", "two"]);
    for (const project of [1, 0]) finalize(["src/a.ts"], { project, completedAt: at(0) });
    current();
    const expected = projects.map((project) => project.id).sort(byteOrder);
    for (const query of [{}, { from: "2026-01-01" }, { groupBy: "directory" }] as Query[]) {
      expect(answer(query).items.map((item) => item.projectId)).toEqual(expected);
      expect(answer({ ...query, limit: 1 }).items.map((item) => item.projectId)).toEqual([expected[0]]);
    }
  });

  it("counts a Session once per folder, the top one as '.', and no subfolder with its parent", () => {
    const { finalize, answer, current } = world();
    finalize(["src/a.ts", "src/b.ts", "README.md"]);
    finalize(["src/sub/c.ts", "src/sub0.ts", "srcx/d.ts"]);
    current();
    expect(answer({ groupBy: "directory" }).items.map((item) => [item.path, item.sessionCount])).toEqual([
      ["src", 2],
      ["src/sub", 1],
      ["srcx", 1],
      [".", 1],
    ]);
  });

  it("takes the period's bounds in the user's time zone, to the millisecond", () => {
    const { finalize, answer, current } = world();
    // 2026-01-11 in Taipei is [2026-01-10T16:00, 2026-01-11T16:00) UTC.
    const hour = 3_600_000;
    const bounds = [16 * hour - 1, 16 * hour, 40 * hour - 1, 40 * hour];
    const ids = bounds.map((offset) => finalize(["src/a.ts"], { completedAt: at(offset) }));
    current();
    for (const groupBy of ["file", "directory"] as const) {
      const result = answer({ groupBy, from: "2026-01-11", to: "2026-01-11", timeZone: "Asia/Taipei" });
      expect(result.items[0]?.sessionCount).toBe(2);
      expect(result.items[0]?.recentSessions.map((session) => session.id)).toEqual([ids[2], ids[1]]);
    }
  });
});

describe("what a hotspot read costs", () => {
  /** `count` Sessions of five files each, written by SQL as copies of one. */
  function filled(count: number) {
    const made = world(["one", "two"]);
    const { db, projects, finalize, current } = made;
    const first = finalize(["seed.ts"]);
    run(db, `CREATE TEMP TABLE copy AS SELECT * FROM sessions WHERE id = '${first}'`);
    runImmediateTransaction(db, () => {
      for (let i = 0; i < count; i += 1) {
        const files = Array.from({ length: 5 }, (_, j) => `src/d${(i + j) % 40}/f${(i * 7 + j) % 200}.ts`);
        run(
          db,
          `UPDATE copy SET id = ?, idempotency_key = ?, project_id = ?, completed_at = ?, changed_files_json = ?,
             walk_seq = NULL, change_seq = 0, content_seq = 0, vv = '{}'`,
          `s${i}`,
          `s${i}`,
          projects[i % 2]!.id,
          at(i * 60_000),
          JSON.stringify(files),
        );
        run(db, "INSERT INTO sessions SELECT * FROM copy");
      }
    });
    current();
    return made;
  }

  it.skipIf(!vmStepsAvailable()).each([200, 4_000])(
    "stays within its bound at %i Sessions",
    (sessions) => {
      const { db, answer } = filled(sessions);
      const steps = (query: Query) =>
        observeReads(db, () => answer(query))
          .reads.filter((read) => INDEXED.test(read.sql))
          .reduce((sum, read) => sum + read.vmSteps!, 0);
      const count = (sql: string) => all<{ n: number }>(db, sql)[0]!.n;
      const paths = count("SELECT COUNT(*) AS n FROM path_stats");
      const rows = count("SELECT COUNT(*) AS n FROM session_paths");
      const fixed = 5_000;
      expect(steps({})).toBeLessThanOrEqual(10 * paths + fixed);
      // What the scale gates give the same read (scale-answer-costs.json), for the answer of this one.
      const { costs } = readAnswerCosts({ node: process.versions.node, sqlite: process.versions.sqlite! });
      const facts = hotspotFacts(db, { from: "2026-01-01", to: "9999-12-31", limit: 20 });
      const cost = costs["hotspots (date range)"]!.statements.reduce(
        (sum, each) => sum + expectedSteps(each, facts),
        0,
      );
      expect(steps({ from: "2026-01-01" })).toBeLessThanOrEqual(cost + fixed);
      expect(steps({ groupBy: "directory" })).toBeLessThanOrEqual(120 * rows + fixed);
      expect(steps({ groupBy: "directory", from: "2026-01-01" })).toBeLessThanOrEqual(120 * rows + fixed);
    },
    120_000,
  );
});

describe("hotspots after a random history", () => {
  const FILES = ["a.ts", "src/a.ts", "SRC/a.ts", "src/b.ts", "src/sub/c.ts", "src/sub0.ts", "srcx/d.ts", "README.md"];
  const STATUSES = ["passed", "failed", "not_run"] as const;
  const DAY = 86_400_000;

  it("equals the facts whenever it says complete, and never previews a Session that is not there", () => {
    let state = 20_261;
    const next = (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
    const pick = <T>(list: readonly T[]) => list[next(list.length)]!;
    const real = HotspotRepository.prototype.catchUp;
    let catching = true;
    vi.spyOn(HotspotRepository.prototype, "catchUp").mockImplementation(function (this: HotspotRepository, readOnly) {
      if (catching) real.call(this, readOnly);
    });
    const made = world(["one", "two"]);
    const { store, db, projects, finalize, answer } = made;
    const ids: string[] = [];
    const seen = new Map<string, number>();
    const files = () => {
      const some = Array.from({ length: next(4) }, () => pick(FILES));
      return next(12) === 0 ? [...some, ...Array.from({ length: 19 + next(3) }, (_, i) => `wide/${i}.ts`)] : some;
    };
    const someId = () => (ids.length ? pick(ids) : undefined);
    const writes: Array<() => void> = [
      () => ids.push(finalize(files(), { project: next(2), completedAt: at(next(4) * DAY), status: pick(STATUSES) })),
      () => ids.push(finalize(files(), { project: next(2), completedAt: at(next(4) * DAY), status: pick(STATUSES) })),
      () => {
        const sessionId = someId();
        if (sessionId) store.setSessionVoid({ sessionId, voided: next(3) > 0, reason: "Synthetic." });
      },
      () => run(db, "UPDATE sessions SET completed_at = ? WHERE id = ?", at(next(4) * DAY), someId() ?? ""),
      () => run(db, "UPDATE sessions SET changed_files_json = ? WHERE id = ?", JSON.stringify(files()), someId() ?? ""),
      () => run(db, "UPDATE sessions SET changed_files_json = ? WHERE id = ?", next(2) ? "[" : "[]", someId() ?? ""),
      () => run(db, "DELETE FROM sessions WHERE id = ?", someId() ?? ""),
    ];

    for (let step = 0; step < 500; step += 1) {
      pick(writes)();
      // Half the writes are left unapplied, so that reads often find the index behind.
      for (let slices = next(2) ? 0 : next(4); slices > 0; slices -= 1) {
        slice(db, SESSION_PATHS, pick(["changes", "changes", "walk"]), 1 + next(8));
      }
      if (next(40) === 0) runImmediateTransaction(db, () => resetProjection(db, SESSION_PATHS));
      if (next(12) === 0) settle(db, SESSION_PATHS);
      const newer = next(30) === 0;
      if (newer) run(db, UNREADABLE[3][1]);
      catching = next(2) === 0;
      const query: Query = {
        groupBy: pick(["file", "directory"]),
        limit: pick([1, 3, 20]),
        ...(next(2) ? { from: `2026-01-${10 + next(3)}`, timeZone: "UTC" } : {}),
        ...(next(3) === 0 ? { to: `2026-01-${11 + next(3)}`, timeZone: "UTC" } : {}),
        ...(next(3) === 0 ? { projectId: pick(projects).id } : {}),
      };
      if (query.from && query.to && query.from > query.to) delete query.to;
      const result = answer(query);
      const reason = result.completeness.state === "pending" ? result.completeness.reason : "complete";
      seen.set(reason, (seen.get(reason) ?? 0) + 1);
      if (reason === "rebuilding" || reason === "newer_version") expect(result.items).toEqual([]);
      else if (reason !== "behind") expect(shape(result), `step ${step}`).toEqual(truth(made, query));
      for (const item of result.items) {
        for (const session of item.recentSessions) {
          expect(
            all(
              db,
              "SELECT 1 FROM sessions WHERE id = ? AND voided_at IS NULL AND project_id = ?",
              session.id,
              item.projectId,
            ),
          ).toHaveLength(1);
        }
      }
      if (newer) run(db, "UPDATE projection_state SET version = version - 1 WHERE name = 'session_paths'");
    }
    for (const reason of ["complete", "behind", "skipped", "rebuilding", "newer_version"]) {
      expect(seen.get(reason) ?? 0, reason).toBeGreaterThan(5);
    }
  }, 60_000);
});
