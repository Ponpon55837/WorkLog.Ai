// The hints of the Agent context read the path projection (#659): told as complete they equal what the `sessions` rows
// alone give, and while the index cannot be read it is not read at all.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { StatementSync, type DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextResult, HotspotHint, VerificationStatus } from "../../packages/core/src/index.js";
import type { HotspotRepository } from "../../packages/storage/src/hotspot-repository.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { SEARCH } from "../../packages/storage/src/projector/search.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { runImmediateTransaction, runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { buildProjections } from "../helpers/build-projections.js";
import { observeReads } from "../helpers/observe-reads.js";
import { all, run } from "../helpers/projector-toy.js";
import { closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";

const open: Opened[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const opened of open.splice(0)) closeStore(opened);
});

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 5, 15, 12);
const ago = (milliseconds: number) => new Date(NOW - milliseconds).toISOString();
/** Every statement that names a table of the path index. */
const INDEXED = /\b(session_paths|path_stats)\b|sqlite_autoindex_session_paths|idx_session_paths/;

interface Internals {
  searchIndex: { catchUp(...args: unknown[]): void };
  hotspots: HotspotRepository;
}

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
  buildProjections(store);
  let serial = 0;
  const finalize = (
    changedFiles: string[],
    {
      project = 0,
      completedAt = ago(DAY),
      status = "passed" as VerificationStatus,
      renamedFrom,
    }: { project?: number; completedAt?: string; status?: VerificationStatus; renamedFrom?: string } = {},
  ): string => {
    serial += 1;
    const result = store.finalizeSession({
      projectRoot: projects[project]!.root,
      idempotencyKey: `k${serial}`,
      title: `Session ${serial}`,
      summary: "Synthetic.",
      changedFiles,
      ...(renamedFrom === undefined
        ? {}
        : { changedFileChanges: [{ path: changedFiles[0]!, previousPath: renamedFrom, status: "renamed" as const }] }),
      completedAt,
      verification: { status },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result.session.id;
  };
  const context = (paths: string[], project = 0): ContextResult => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    try {
      const result = store.getContext(projects[project]!.root, { paths });
      if (result.outcome !== "context") throw new Error(`Expected context, got ${result.outcome}`);
      return result;
    } finally {
      clock.mockRestore();
    }
  };
  const hints = (paths: string[], project = 0): HotspotHint[] => context(paths, project).relevant?.hotspots ?? [];
  const current = () => {
    settle(db, SESSION_PATHS);
    settle(db, SEARCH);
  };
  const internals = store as unknown as Internals;
  return { store, db, projects, finalize, context, hints, current, internals };
}

const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/**
 * The hints by plain loops over `sessions`, sharing nothing with the reader or the projection. The histories here write
 * ASCII paths relative to the root, so a key is the lower-cased name.
 */
function truth(db: DatabaseSync, projectId: string, paths: readonly string[]): HotspotHint[] {
  const sessions = all<{ changed_files_json: string; completed_at: string; verification_json: string | null }>(
    db,
    `SELECT s.changed_files_json, s.completed_at, s.verification_json FROM sessions s
     JOIN projects p ON p.id = s.project_id AND p.status = 'tracked'
     WHERE s.project_id = ? AND s.voided_at IS NULL`,
    projectId,
  ).map((row) => {
    const files = (JSON.parse(row.changed_files_json) as unknown[]).filter((file) => typeof file === "string");
    return {
      keys: new Set(files.map((file) => file.toLowerCase())),
      recent: files.length <= 20 && Date.parse(row.completed_at) >= NOW - 30 * DAY,
      status: row.verification_json ? (JSON.parse(row.verification_json) as { status: string }).status : "",
    };
  });
  const requested = new Map<string, string>();
  for (const path of paths) if (!requested.has(path.toLowerCase())) requested.set(path.toLowerCase(), path);
  return [...requested]
    .map(([key, path], position) => {
      const held = sessions.filter((session) => session.keys.has(key));
      const recent = held.filter((session) => session.recent);
      return {
        key,
        explicit: position < 3,
        hint: {
          path,
          days: 30,
          sessionCount: recent.length,
          failedCount: recent.filter((session) => session.status === "failed").length,
          notRunCount: recent.filter((session) => session.status === "not_run").length,
          totalSessions: held.length,
        },
      };
    })
    .filter((row) => row.hint.totalSessions > 0 && (row.hint.sessionCount >= 3 || row.explicit))
    .sort((a, b) => b.hint.sessionCount - a.hint.sessionCount || byteOrder(a.key, b.key))
    .map((row) => row.hint);
}

const counts = (hint: HotspotHint) => [hint.path, hint.sessionCount, hint.totalSessions];

describe("what a context hint counts", () => {
  it("counts the path asked for, not others of its name, and no other project's", () => {
    const { db, projects, finalize, hints } = world(["one", "two"]);
    finalize(["src/a.ts"], { status: "failed" });
    finalize(["SRC/A.ts"], { status: "not_run" });
    finalize(["lib/a.ts"]);
    finalize(["a.ts"]);
    finalize(["src/a.ts"], { project: 1 });
    const asked = ["src/a.ts"];
    expect(hints(asked)).toEqual([
      { path: "src/a.ts", days: 30, sessionCount: 2, failedCount: 1, notRunCount: 1, totalSessions: 2 },
    ]);
    expect(hints(asked)).toEqual(truth(db, projects[0]!.id, asked));
  });

  it("puts a Session of 21 files in the total and not in the 30 days", () => {
    const { finalize, hints } = world();
    const files = (count: number) => ["src/a.ts", ...Array.from({ length: count - 1 }, (_, i) => `other/${i}.ts`)];
    finalize(files(20));
    finalize(files(21));
    expect(hints(["src/a.ts"]).map(counts)).toEqual([["src/a.ts", 1, 2]]);
  });

  it("does not count an old end of a rename that the changed list leaves out", () => {
    const { db, finalize, hints } = world();
    const id = finalize(["src/new.ts"], { renamedFrom: "src/old.ts" });
    // A finalize lists both ends as changed; an older or imported row may hold the old one in the renames alone.
    run(db, `UPDATE sessions SET changed_files_json = '["src/new.ts"]' WHERE id = ?`, id);
    expect(hints(["src/old.ts", "src/new.ts"]).map(counts)).toEqual([["src/new.ts", 1, 1]]);
  });

  it("drops a voided Session and counts it again once restored", () => {
    const { store, finalize, hints } = world();
    finalize(["src/a.ts"]);
    const voided = finalize(["src/a.ts"]);
    store.setSessionVoid({ sessionId: voided, voided: true, reason: "Synthetic." });
    expect(hints(["src/a.ts"]).map(counts)).toEqual([["src/a.ts", 1, 1]]);
    store.setSessionVoid({ sessionId: voided, voided: false, reason: "Synthetic." });
    expect(hints(["src/a.ts"]).map(counts)).toEqual([["src/a.ts", 2, 2]]);
  });

  it("takes the 30 days to the millisecond", () => {
    const { finalize, hints } = world();
    for (const offset of [-1, 0, 1]) finalize(["src/a.ts"], { completedAt: ago(30 * DAY + offset) });
    expect(hints(["src/a.ts"]).map(counts)).toEqual([["src/a.ts", 2, 3]]);
  });

  it("asks once for two spellings of one key", () => {
    const { finalize, hints } = world();
    finalize(["src/caf\u00e9.ts"]);
    finalize(["src/cafe\u0301.ts"]);
    const asked = ["src/CAF\u00c9.ts:12", "src\\cafe\u0301.ts", "src//caf\u00e9.ts"];
    expect(hints(asked).map(counts)).toEqual([["src/CAF\u00c9.ts:12", 2, 2]]);
  });
});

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

describe("context hints and the state of the path index", () => {
  it.each(UNREADABLE)("with %s reads none of its tables, gives no hint and says so", (_, write, reason) => {
    const { db, finalize, context, current } = world();
    for (let i = 0; i < 3; i += 1) finalize(["src/a.ts"]);
    current();
    run(db, write);
    const { result, reads } = observeReads(db, () => context(["src/a.ts"]));
    expect(result.relevant?.hotspots).toBeUndefined();
    expect(result.completeness).toEqual(pending(reason));
    expect(reads.filter((read) => INDEXED.test(read.sql))).toEqual([]);
  });

  it("says it is pending while a void is not applied", () => {
    const { store, db, finalize, context, current, internals } = world();
    finalize(["src/a.ts"]);
    const voided = finalize(["src/a.ts"]);
    current();
    expect(context(["src/a.ts"]).completeness).toEqual({ state: "complete" });
    store.setSessionVoid({ sessionId: voided, voided: true, reason: "Synthetic." });
    vi.spyOn(internals.searchIndex, "catchUp").mockImplementation(() => settle(db, SEARCH));
    expect(context(["src/a.ts"]).completeness).toEqual(pending("behind"));
  });

  it("tries to catch up once and reads both indexes in one transaction", () => {
    const { db, finalize, context, current, internals } = world();
    finalize(["src/a.ts"]);
    current();
    const tries = [vi.spyOn(internals.searchIndex, "catchUp"), vi.spyOn(internals.hotspots, "catchUp")];
    let begun = 0;
    const exec = db.exec.bind(db);
    vi.spyOn(db, "exec").mockImplementation((sql) => {
      if (/^BEGIN\b/.test(sql)) begun += 1;
      exec(sql);
    });
    const transactions = new Set<number>();
    for (const method of ["all", "get"] as const) {
      const original = StatementSync.prototype[method] as (...values: unknown[]) => never;
      vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
        this: StatementSync,
        ...values: unknown[]
      ) {
        const sql = this.sourceSQL;
        const ofPages = values.includes("knowledge_page_state");
        if (
          db.isTransaction &&
          !ofPages &&
          (INDEXED.test(sql) || /\b(projection_state|search_documents)\b/.test(sql))
        ) {
          transactions.add(begun);
        }
        return original.apply(this, values);
      });
    }
    expect(context(["src/a.ts"]).relevant?.hotspots).toHaveLength(1);
    expect(tries.map((spy) => spy.mock.calls.length)).toEqual([1, 0]);
    expect(transactions.size).toBe(1);
  });
});

describe("what a context hint costs", () => {
  /** `count` Sessions that each changed a file named `same.ts` in a folder of its own, written by SQL as copies. */
  function filled(count: number) {
    const made = world();
    const { db, finalize, current } = made;
    const first = finalize(["seed.ts"]);
    run(db, `CREATE TEMP TABLE copy AS SELECT * FROM sessions WHERE id = '${first}'`);
    runImmediateTransaction(db, () => {
      for (let i = 0; i < count; i += 1) {
        run(
          db,
          `UPDATE copy SET id = ?, idempotency_key = ?, changed_files_json = ?, walk_seq = NULL, change_seq = 0,
             content_seq = 0, vv = '{}'`,
          `s${i}`,
          `s${i}`,
          JSON.stringify([`d${i}/same.ts`]),
        );
        run(db, "INSERT INTO sessions SELECT * FROM copy");
      }
    });
    current();
    return made;
  }

  it.skipIf(!vmStepsAvailable())("does not grow with the other files of the same name", () => {
    const steps = [20, 2_000].map((count) => {
      const { db, projects, internals } = filled(count);
      const { result, reads } = observeReads(db, () =>
        runReadTransaction(db, () => internals.hotspots.hintsBeside(projects[0]!.id, ["d7/same.ts"]).read()),
      );
      expect(result.items.map((item) => item.totalSessions)).toEqual([1]);
      return reads.reduce((sum, read) => sum + read.vmSteps!, 0);
    });
    expect(steps[1]! - steps[0]!).toBeLessThanOrEqual(50);
  });
});

describe("context hints after a random history", () => {
  const FILES = ["a.ts", "src/a.ts", "SRC/a.ts", "src/A.ts", "src/b.ts", "lib/a.ts", "lib/b.ts"];
  const STATUSES = ["passed", "failed", "not_run"] as const;

  it("equal the facts whenever they say complete", () => {
    let state = 20_261;
    const next = (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
    const pick = <T>(list: readonly T[]) => list[next(list.length)]!;
    const { store, db, projects, finalize, context, internals } = world(["one", "two"]);
    const real = internals.searchIndex.catchUp.bind(internals.searchIndex);
    let catching = true;
    vi.spyOn(internals.searchIndex, "catchUp").mockImplementation((...args) => {
      if (catching) real(...args);
    });
    const ids: string[] = [];
    const seen = new Map<string, number>();
    const files = () => {
      const some = Array.from({ length: next(4) }, () => pick(FILES));
      return next(12) === 0 ? [...some, ...Array.from({ length: 19 + next(3) }, (_, i) => `wide/${i}.ts`)] : some;
    };
    const instant = () => ago(pick([0, DAY, 30 * DAY - 1, 30 * DAY, 30 * DAY + 1, 40 * DAY]));
    const create = () => {
      const changed = files();
      ids.push(
        finalize(changed, {
          project: next(2),
          completedAt: instant(),
          status: pick(STATUSES),
          ...(changed.length && next(5) === 0 ? { renamedFrom: pick(FILES) } : {}),
        }),
      );
    };
    const onSession = (act: (sessionId: string) => unknown) => () => {
      if (ids.length) act(pick(ids));
    };
    const voided = (value: boolean) =>
      onSession((sessionId) => store.setSessionVoid({ sessionId, voided: value, reason: "Synthetic." }));
    const writes: Array<() => unknown> = [
      create,
      create,
      create,
      voided(true),
      voided(false),
      onSession((sessionId) => {
        if (all(db, "SELECT 1 FROM sessions WHERE id = ? AND voided_at IS NOT NULL", sessionId).length) {
          store.deleteSession(sessionId);
          ids.splice(ids.indexOf(sessionId), 1);
        }
      }),
      onSession((sessionId) => store.updateSessionMetadata({ sessionId, completedAt: instant() })),
      onSession((sessionId) =>
        store.updateSessionMetadata({ sessionId, changedFiles: files(), changedFilesMode: "replace" }),
      ),
      onSession((sessionId) => store.updateSessionVerification(sessionId, { status: pick(STATUSES) }, "agent")),
      // A row the projection passes over, so that it says "skipped".
      onSession((sessionId) => run(db, "UPDATE sessions SET changed_files_json = '[7]' WHERE id = ?", sessionId)),
    ];

    for (let step = 0; step < 300; step += 1) {
      pick(writes)();
      for (let slices = next(2) ? 0 : next(4); slices > 0; slices -= 1) {
        slice(db, SESSION_PATHS, pick(["changes", "changes", "walk"]), 1 + next(8));
      }
      if (next(30) === 0) runImmediateTransaction(db, () => resetProjection(db, SESSION_PATHS));
      if (next(8) === 0) settle(db, SESSION_PATHS);
      const newer = next(20) === 0;
      if (newer) run(db, UNREADABLE[3][1]);
      catching = next(2) === 0;
      const project = next(2);
      const asked = Array.from({ length: 1 + next(5) }, () => pick(FILES));
      const result = context(asked, project);
      const { completeness } = result;
      const reason = completeness.state !== "pending" ? "complete" : completeness.reason;
      seen.set(reason, (seen.get(reason) ?? 0) + 1);
      const given = result.relevant?.hotspots ?? [];
      if (reason === "rebuilding" || reason === "newer_version") expect(given).toEqual([]);
      else if (reason === "complete") {
        expect(given, `step ${step}`).toEqual(truth(db, projects[project]!.id, asked));
      }
      if (reason === "skipped" && next(3) === 0) {
        run(db, "UPDATE sessions SET changed_files_json = '[]' WHERE changed_files_json = '[7]'");
      }
      if (newer) run(db, "UPDATE projection_state SET version = version - 1 WHERE name = 'session_paths'");
    }
    for (const reason of ["complete", "behind", "skipped", "rebuilding", "newer_version"]) {
      expect(seen.get(reason) ?? 0, reason).toBeGreaterThan(5);
    }
  }, 30_000);
});
