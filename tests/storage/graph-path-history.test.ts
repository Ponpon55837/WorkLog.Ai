// The graph's path search over random histories (#659): what the store answers, with the path projection settled, behind,
// half built or passing a Session over, against an unbudgeted search that shares nothing with it.
import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";
import { judgeAnswer } from "../../packages/storage/bench/lib/path-judge.mjs";
import { type PathModel, readPathModel, related, truthDistance } from "../../packages/storage/bench/lib/path-truth.mjs";
import { all } from "../helpers/projector-toy.js";
import { runReadHistories, type Opened } from "../helpers/session-paths-world.js";

const HISTORIES = Number(process.env.HISTORIES ?? 30);
const FIRST_SEED = Number(process.env.FIRST_SEED ?? 1_000);
const STEPS = 60;
const seen = { complete: 0, found: 0, none: 0, pending: 0, derived: 0 };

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

function check({ store, db }: Opened, next: (n: number) => number, settled: boolean): void {
  if (!settled && next(4) !== 0) return;
  const model: PathModel = readPathModel(db);
  const names = model.names.filter((name) => !/\p{Surrogate}/u.test(name));
  const files = names.filter((name) => name.startsWith("file:"));
  const derivable = !repeatsAcrossTheLimit(db);
  for (let question = 0; names.length > 1 && question < 4; question += 1) {
    const includeDerived = derivable && question % 2 === 1;
    const pool = files.length > 1 && question < 3 ? files : names;
    const query = { from: pool[next(pool.length)]!, to: names[next(names.length)]!, includeDerived };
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
    seen.complete += 1;
    seen[answer.found ? "found" : "none"] += 1;
  }
}

describe("the graph's path search over random histories", () => {
  it("is shortest or truly none, or says what it lacks", { timeout: 600_000 }, () => {
    const counts = runReadHistories({ seed: FIRST_SEED, count: HISTORIES, steps: STEPS }, check);
    console.log(JSON.stringify({ histories: HISTORIES, seen, counts }));
    for (const kind of ["void", "restore", "delete session", "delete project", "imported", "raw oversized", "files"])
      expect(counts[kind], kind).toBeGreaterThan(0);
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });
});
