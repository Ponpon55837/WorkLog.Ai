// The graph's path search over random histories (#659): what the store answers, with the path projection settled, behind,
// half built or passing a Session over, against an unbudgeted search that shares nothing with it.
import assert from "node:assert/strict";
import { describe, expect, it, vi } from "vitest";
import type { GraphNode } from "../../packages/core/src/index.js";
import { judgeAnswer } from "../../packages/storage/bench/lib/path-judge.mjs";
import { type PathModel, readPathModel, related, truthDistance } from "../../packages/storage/bench/lib/path-truth.mjs";
import { all } from "../helpers/projector-toy.js";
import { addSharedFiles, runReadHistories, type Opened } from "../helpers/session-paths-world.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../helpers/seeded-ids.js")).seededIds(await original()));

const HISTORIES = Number(process.env.HISTORIES ?? 30);
const FIRST_SEED = Number(process.env.FIRST_SEED ?? 1_000);
const STEPS = 60;
const seen = { complete: 0, found: 0, none: 0, pending: 0, derived: 0, coChanged: 0 };

/** The truth counts a list's distinct names against the co-change limit, the product its entries. */
function repeatsAcrossTheLimit(db: Opened["db"]): boolean {
  return all<{ json: string }>(
    db,
    "SELECT changed_files_json AS json FROM sessions WHERE json_valid(changed_files_json) AND typeof(changed_files_json) = 'text'",
  ).some(({ json }) => {
    const files: unknown = JSON.parse(json);
    return Array.isArray(files) && files.length > 20 && new Set(files).size <= 20;
  });
}

/** The first name of a Session and the names related to it by a co-change, for every Session of few files. */
function coChangedPairs(model: PathModel): Array<readonly [string, string]> {
  return [...model.sessions.values()]
    .filter(({ files }) => files.length <= 20)
    .flatMap(({ projectId, files: [first, ...rest] }) =>
      rest
        .map((file) => [`file:${projectId}:${first}`, `file:${projectId}:${file}`] as const)
        .filter(([a, b]) => related(model, a, b, { includeDerived: true })),
    );
}

/** Of every live Session: those of few files that list both ends of the edge. */
function sharedSessions(db: Opened["db"], from: GraphNode, to: GraphNode): number {
  return all<{ json: string }>(
    db,
    `SELECT changed_files_json AS json FROM sessions
      WHERE project_id = '${from.projectId}' AND voided_at IS NULL AND json_valid(changed_files_json)
        AND typeof(changed_files_json) = 'text'`,
  ).filter(({ json }) => {
    const files: unknown = JSON.parse(json);
    return Array.isArray(files) && files.length <= 20 && files.includes(from.label) && files.includes(to.label);
  }).length;
}

/** Random steps seldom leave two files in three Sessions, so every history ends with a project that has such a pair. */
function checkChangedTogether(opened: Opened, next: (n: number) => number): void {
  const { store, db } = opened;
  const { id, sessions } = addSharedFiles(opened, next, ["x.ts", "y.ts"]);
  const [from, to] = next(2) ? ["x.ts", "y.ts"] : ["y.ts", "x.ts"];
  const query = { from: `file:${id}:${from}`, to: `file:${id}:${to}`, includeDerived: true };
  const answer = store.getGraphPath(query);
  assert(answer.outcome === "graph_path");
  const verdict = judgeAnswer(readPathModel(db), query, answer);
  assert.deepEqual([verdict.complete, verdict.wrongComplete, verdict.invalidPath], [true, false, false]);
  assert.deepEqual(
    answer.steps.map(({ edge, reason }) => [edge.provenance, reason]),
    [["derived", `${sessions} 筆 Session 同時修改了這兩個檔案`]],
  );
  seen.coChanged += 1;
}

function check({ store, db }: Opened, next: (n: number) => number, settled: boolean): void {
  if (!settled && next(4) !== 0) return;
  const model: PathModel = readPathModel(db);
  const { names } = model;
  const files = names.filter((name) => name.startsWith("file:"));
  const derivable = !repeatsAcrossTheLimit(db);
  for (let question = 0; names.length > 1 && question < 4; question += 1) {
    const includeDerived = derivable && question % 2 === 1;
    const pool = files.length > 1 && question < 3 ? files : names;
    // Two random names are hardly ever a co-change: every other time the ends are one, where there is one.
    const pairs = includeDerived && next(2) === 0 ? coChangedPairs(model) : [];
    const [from, to] =
      pairs.length > 0 ? pairs[next(pairs.length)]! : [pool[next(pool.length)]!, names[next(names.length)]!];
    const query = { from, to, includeDerived };
    const answer = store.getGraphPath(query);
    assert(answer.outcome === "graph_path");
    if (includeDerived) seen.derived += 1;
    if (answer.completeness.state === "pending") {
      seen.pending += 1;
      assert.ok(answer.reason, "a pending answer says what it lacks");
      for (const { from, to } of answer.steps) assert.ok(related(model, from.id, to.id, query), `${from.id} ${to.id}`);
      const distance = truthDistance(model, query.from, query.to, query);
      if (answer.found) assert.ok(typeof distance === "number" && answer.steps.length >= distance);
      continue;
    }
    const verdict = judgeAnswer(model, query, answer);
    assert.equal(verdict.complete, true, "a graph this small is within the budget");
    assert.equal(verdict.wrongComplete, false, JSON.stringify({ query, verdict }));
    assert.equal(verdict.invalidPath, false, JSON.stringify({ query, verdict }));
    for (const { from, to, edge, reason } of answer.steps.filter((step) => step.edge.provenance === "derived")) {
      assert.equal(edge.reason, `${sharedSessions(db, from, to)} 筆 Session 同時修改了這兩個檔案`);
      assert.equal(reason, edge.reason);
      seen.coChanged += 1;
    }
    seen.complete += 1;
    seen[answer.found ? "found" : "none"] += 1;
  }
}

describe("the graph's path search over random histories", () => {
  it("is shortest or truly none, or says what it lacks", { timeout: 600_000 }, () => {
    const counts = runReadHistories({ seed: FIRST_SEED, count: HISTORIES, steps: STEPS }, (opened, next, settled) => {
      check(opened, next, settled);
      if (settled) checkChangedTogether(opened, next);
    });
    console.log(JSON.stringify({ histories: HISTORIES, seen, counts }));
    for (const kind of ["void", "restore", "delete session", "delete project", "imported", "raw oversized", "files"])
      expect(counts[kind], kind).toBeGreaterThan(0);
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
    expect(seen.coChanged).toBeGreaterThanOrEqual(HISTORIES);
  });
});
