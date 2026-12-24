// #632: previous and next of a Session in the Sessions list's order, across its pages.
import { describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import type { AdjacentSessionsResult } from "../../packages/core/src/index.js";
import { capture, expectBoundedPlan } from "../helpers/query-plan.js";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";

type Fixture = ReturnType<typeof fixture>;
type Filter = Record<string, unknown>;

/** Every id of the filtered list, in the order the list's own pages show them. */
function listed(f: Fixture, filter: Filter): string[] {
  const ids: string[] = [];
  for (let page = 1; ; page += 1) {
    const result = f.store.listSessionsPage({ ...filter, page, pageSize: 10 });
    ids.push(...result.items.map((item) => item.id));
    if (!result.pageInfo.hasNext) return ids;
  }
}

function adjacent(f: Fixture, sessionId: string, filter: Filter): AdjacentSessionsResult {
  const result = f.store.getAdjacentSessions({ ...filter, sessionId });
  if (result.outcome === "invalid_range") throw new Error("Unexpected date range refusal.");
  return result;
}

function expected(ids: readonly string[], index: number) {
  return {
    outcome: "adjacent",
    previousId: ids[index - 1] ?? null,
    nextId: ids[index + 1] ?? null,
    position: index + 1,
    total: ids.length,
  };
}

/** A small deterministic generator, so a failure can be run again. */
function random(seed: number) {
  return (bound: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % bound;
  };
}

function mixed(f: Fixture) {
  const alpha = f.project("alpha");
  const beta = f.project("beta");
  const next = random(20261224);
  const ids = Array.from({ length: 60 }, (_, index) =>
    f.finalize(next(3) === 0 ? beta : alpha, `mixed-${index}`, {
      // Few distinct instants, so many Sessions tie and the walk key decides.
      completedAt: at(next(6), next(3)),
      files: ["src/a.ts"],
    }),
  );
  const change = f.db.prepare("UPDATE sessions SET voided_at = ?, agent_client = ? WHERE id = ?");
  for (const id of ids) change.run(next(5) === 0 ? at(20) : null, next(4) === 0 ? "claude-code" : "codex", id);
  return { alpha, beta, ids };
}

describe("adjacent Sessions", () => {
  it("crosses the page boundary and names the position in the whole list", () => {
    const f = fixture();
    const owner = f.project("paged");
    for (let index = 0; index < 12; index += 1)
      f.finalize(owner, `paged-${index}`, { completedAt: at(1, index), files: [] });
    const filter = { projectId: owner.id, trackedOnly: true };
    const ids = listed(f, filter);
    const tenth = adjacent(f, ids[9]!, filter);
    expect(tenth).toMatchObject({ position: 10, total: 12, previousId: ids[8], nextId: ids[10] });
    const eleventh = adjacent(f, ids[10]!, filter);
    expect(eleventh).toMatchObject({ position: 11, total: 12, previousId: ids[9], nextId: ids[11] });
  });

  it("walks Sessions of one completion time without skipping or repeating one", () => {
    const f = fixture();
    const owner = f.project("tied");
    for (let index = 0; index < 15; index += 1)
      f.finalize(owner, `tied-${index}`, { completedAt: at(1, index < 3 ? index : 9), files: [] });
    const filter = { projectId: owner.id, trackedOnly: true };
    const ids = listed(f, filter);
    for (const [step, start] of [
      ["nextId", ids[0]!],
      ["previousId", ids.at(-1)!],
    ] as const) {
      const walked: string[] = [start];
      while (walked.length <= ids.length) {
        const result = adjacent(f, walked.at(-1)!, filter);
        if (result.outcome !== "adjacent" || !result[step]) break;
        walked.push(result[step]!);
      }
      expect(walked).toEqual(step === "nextId" ? ids : [...ids].reverse());
    }
  });

  it("agrees with the list for every Session under every filter", () => {
    const f = fixture();
    const { alpha, ids } = mixed(f);
    const filters: Filter[] = [
      {},
      { projectId: alpha.id },
      { voided: "only" },
      { voided: "include" },
      { voided: "include", projectId: alpha.id },
      { voided: "only", projectId: alpha.id },
      { from: at(1).slice(0, 10), to: at(3).slice(0, 10), timeZone: "UTC" },
      { from: at(2).slice(0, 10), timeZone: "UTC", projectId: alpha.id },
      { to: at(2).slice(0, 10), timeZone: "UTC", voided: "include" },
      { agentClient: "claude-code" },
      { agentClient: "claude-code", projectId: alpha.id },
      { query: "mixed-1" },
      { query: "mixed-1", projectId: alpha.id, voided: "include" },
    ];
    for (const base of filters) {
      const filter = { ...base, trackedOnly: true };
      const order = listed(f, filter);
      expect(order.length, JSON.stringify(base)).toBeGreaterThan(1);
      for (const id of ids) {
        const index = order.indexOf(id);
        expect(adjacent(f, id, filter), `${JSON.stringify(base)} ${id}`).toEqual(
          index < 0 ? { outcome: "not_found" } : expected(order, index),
        );
      }
    }
  });

  it("answers not_found for no Session and skipped for a project that is not recorded", () => {
    const f = fixture();
    const owner = f.project("off");
    const id = f.finalize(owner, "off-1", { completedAt: at(1), files: [] });
    expect(adjacent(f, "nothing", { trackedOnly: true })).toEqual({ outcome: "not_found" });
    f.store.updateProject(owner.id, { status: "paused" });
    for (const filter of [{ trackedOnly: true }, { trackedOnly: true, projectId: owner.id }])
      expect(adjacent(f, id, filter)).toMatchObject({ outcome: "skipped", projectId: owner.id });
  });

  it("reports the records a text search left out, so its totals are read as lower bounds", () => {
    const f = fixture();
    const owner = f.project("long");
    const first = f.finalize(owner, "long-1", { completedAt: at(1), files: [] });
    const second = f.finalize(owner, "long-2", { completedAt: at(2), files: [] });
    f.db.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run("x".repeat(5 * 1024 * 1024), first);
    const result = adjacent(f, second, { query: "long", trackedOnly: true });
    expect(result).toMatchObject({ outcome: "adjacent", position: 1, total: 1, searchSkippedRecords: 1 });
    expect(result).toHaveProperty("warnings");
  });
});

/** Rows the statements of `action` handed to Node.js. */
function rowsRead(db: DatabaseSync, action: () => void): number {
  const prepare = db.prepare.bind(db);
  let rows = 0;
  db.prepare = ((sql: string) => {
    const statement = prepare(sql);
    const all = statement.all.bind(statement) as (...values: never[]) => unknown[];
    const get = statement.get.bind(statement) as (...values: never[]) => unknown;
    Object.assign(statement, {
      all: (...values: never[]) => {
        const result = all(...values);
        rows += result.length;
        return result;
      },
      get: (...values: never[]) => {
        const result = get(...values);
        if (result !== undefined) rows += 1;
        return result;
      },
    });
    return statement;
  }) as typeof db.prepare;
  try {
    action();
  } finally {
    db.prepare = prepare;
  }
  return rows;
}

describe("adjacent Sessions read bounds", () => {
  it("reads at most four rows and seeks the list's indexes, however long the history", () => {
    const f = fixture();
    const owner = f.project("big");
    f.finalize(owner, "seed", { completedAt: at(0), files: [] });
    const add = copyRows(
      f.db,
      "sessions",
      f.db.prepare("SELECT * FROM sessions WHERE idempotency_key = 'seed'").get() as Record<string, unknown>,
    );
    f.db.exec("BEGIN");
    for (let index = 0; index < 1200; index += 1) {
      const stamp = new Date(Date.UTC(2026, 0, 2) + index * 60_000).toISOString();
      add({ id: `rs-${index}`, idempotency_key: `rs-${index}`, external_session_id: null, completed_at: stamp });
    }
    f.db.exec("COMMIT");
    const scopes = [
      { filter: { projectId: owner.id, trackedOnly: true }, index: /^idx_sessions_project_voided_completed$/ },
      { filter: { trackedOnly: true }, index: /^idx_sessions_completed$/ },
    ];
    for (const { filter, index } of scopes) {
      for (const [id, range] of [
        ["rs-600", {}],
        ["rs-5", {}],
        ["rs-600", { from: "2026-01-02", to: "2026-01-02", timeZone: "UTC" }],
      ] as const) {
        const query = { ...filter, ...range };
        expect(rowsRead(f.db, () => adjacent(f, id, query))).toBeLessThanOrEqual(4);
        const seeks = capture(f.db, /\bsessions s\b/, () => adjacent(f, id, query)).filter((call) =>
          /LIMIT 1\s*$/.test(call.sql),
        );
        expect(seeks).toHaveLength(2);
        for (const call of seeks) {
          const columns = filter.projectId
            ? ["project_id", "completed_at", ...("from" in range ? [] : ["walk_seq"])]
            : ["completed_at"];
          expectBoundedPlan(f.db, call, { index: "from" in range ? /^idx_sessions_/ : index, columns }, call.sql);
        }
      }
      expect(rowsRead(f.db, () => adjacent(f, "rs-600", { ...filter, query: "seed" }))).toBeLessThanOrEqual(4);
    }
  });
});
