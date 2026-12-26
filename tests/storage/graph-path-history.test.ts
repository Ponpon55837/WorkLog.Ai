// The graph's totals, its path search and the all-time hotspots over random histories (#659): what the store answers,
// settled or behind, against what the facts give by reads that share nothing with the path projection.
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { judgeAnswer } from "../../packages/storage/bench/lib/path-judge.mjs";
import { readPathModel, related, truthDistance } from "../../packages/storage/bench/lib/path-truth.mjs";
import type { Opened } from "../helpers/session-paths-world.js";
import { runReadHistories } from "../helpers/session-paths-world.js";
import { pathTruth } from "../helpers/session-paths-truth.js";
import { all } from "../helpers/projector-toy.js";

const HISTORIES = Number(process.env.HISTORIES ?? 40);
const FIRST_SEED = Number(process.env.FIRST_SEED ?? 1_000);
const STEPS = 60;
const seen = { totals: 0, fallback: 0, paths: 0, complete: 0, pending: 0, derived: 0, hotspots: 0 };

const LISTS = `SELECT s.project_id, f.value FROM sessions s JOIN projects p ON p.id = s.project_id AND p.status = 'tracked',
  json_each(CASE WHEN json_valid(s.changed_files_json) AND json_type(s.changed_files_json) = 'array'
    THEN s.changed_files_json ELSE '[]' END) f WHERE s.voided_at IS NULL`;

/** File nodes and all edges, from the lists and the relations themselves. */
function graphTruth(db: DatabaseSync): { files: number; edges: number } {
  const n = (sql: string) => all<{ n: number }>(db, sql)[0]!.n;
  const live = "s.voided_at IS NULL AND s.project_id IN (SELECT id FROM projects WHERE status = 'tracked')";
  return {
    files: n(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT project_id, value FROM (${LISTS}))`),
    edges:
      n(`SELECT COUNT(*) AS n FROM (${LISTS})`) +
      n(`SELECT COUNT(*) AS n FROM sessions s WHERE ${live}`) +
      n(`SELECT COUNT(*) AS n FROM knowledge WHERE status = 'active'
           AND project_id IN (SELECT id FROM projects WHERE status = 'tracked')`) +
      n(
        `SELECT COUNT(*) AS n FROM evidence e JOIN sessions s ON s.id = e.session_id WHERE e.voided_at IS NULL AND ${live}`,
      ) +
      n(`SELECT COUNT(*) AS n FROM session_links l JOIN sessions s ON s.id = l.session_id
           JOIN sessions o ON o.id = l.related_session_id WHERE l.removed_at IS NULL AND ${live}
           AND ${live.replaceAll("s.", "o.")}`),
  };
}

function check({ store, db }: Opened, next: (n: number) => number, settled: boolean): void {
  if (next(5) === 0) {
    // A paused project is out of every scope; its rows stay in the index.
    const projects = all<{ id: string; status: string }>(db, "SELECT id, status FROM projects ORDER BY id");
    const project = projects[next(projects.length)]!;
    store.updateProject(project.id, { status: project.status === "tracked" ? "paused" : "tracked" });
  }
  const graph = store.getGraph({});
  assert(graph.outcome === "graph");
  const truth = graphTruth(db);
  assert.deepEqual({ files: graph.totalNodesByKind!.file, edges: graph.totalEdges }, truth);
  seen.totals += 1;
  if (all(db, "SELECT 1 FROM projection_skips WHERE name = 'session_paths'").length > 0) seen.fallback += 1;

  const model = readPathModel(db) as unknown as {
    names: string[];
    projects: Array<{ id: string }>;
    sessions: Map<string, { id: string }>;
  };
  const names = model.names.filter((name) => name.isWellFormed());
  // The truth counts a list's distinct names against the co-change limit, the product its entries.
  const repeated = all<{ json: string }>(
    db,
    "SELECT changed_files_json AS json FROM sessions WHERE json_valid(changed_files_json) AND typeof(changed_files_json) = 'text'",
  ).some(({ json }) => {
    const files: unknown = JSON.parse(json);
    return Array.isArray(files) && files.length > 20 && new Set(files).size <= 20;
  });
  const tracked = new Set(model.projects.map(({ id }) => id));
  for (let question = 0; names.length > 1 && question < 6; question += 1) {
    const includeDerived = !repeated && question % 2 === 1;
    const files = names.filter((name) => name.startsWith("file:"));
    const pool = files.length > 1 && question < 4 ? files : names;
    const query = { from: pool[next(pool.length)]!, to: names[next(names.length)]!, includeDerived };
    const answer = store.getGraphPath(query);
    assert(answer.outcome === "graph_path");
    seen.paths += 1;
    if (includeDerived) seen.derived += 1;
    if (answer.completeness.state === "pending") {
      // Behind or passed over: never a false relation, and never called shortest or none.
      seen.pending += 1;
      assert.ok(answer.reason, "a pending answer says what it lacks");
      for (const { from, to } of answer.steps) assert.ok(related(model, from.id, to.id, query), `${from.id} ${to.id}`);
      const distance = truthDistance(model, query.from, query.to, query);
      if (answer.found) assert.ok(distance !== null && answer.steps.length >= distance);
      continue;
    }
    seen.complete += 1;
    const verdict = judgeAnswer(model as never, query, answer);
    assert.equal(verdict.wrongComplete, false, JSON.stringify({ query, verdict }));
    assert.equal(verdict.invalidPath, false, JSON.stringify({ query, verdict }));
    assert.equal(verdict.complete, true, "a graph this small is within the budget");
  }
  assert.ok(tracked.size >= 0);

  if (!settled) return;
  const limit = 1 + next(12);
  const hotspots = store.getHotspots({ limit });
  assert(hotspots.outcome === "hotspots");
  const ranked = pathTruth(db)
    .stats.filter((row) => tracked.has(String(row.project_id)))
    .sort(
      (a, b) =>
        Number(b.session_count) - Number(a.session_count) ||
        Number(b.failed_count) - Number(a.failed_count) ||
        Number(b.last_changed_at) - Number(a.last_changed_at) ||
        Buffer.compare(Buffer.from(String(a.path_key)), Buffer.from(String(b.path_key))) ||
        (String(a.project_id) < String(b.project_id) ? -1 : 1),
    )
    .slice(0, limit);
  assert.deepEqual(
    hotspots.items.map((item) => [
      item.projectId,
      item.sessionCount,
      item.failedCount,
      item.notRunCount,
      item.lastChangedAt,
    ]),
    ranked.map((row) => [
      row.project_id,
      row.session_count,
      row.failed_count,
      row.not_run_count,
      new Date(Number(row.last_changed_at)).toISOString(),
    ]),
  );
  seen.hotspots += 1;
}

describe("the graph's reads of the path projection over random histories", () => {
  it("equal the facts, settled or behind", { timeout: 600_000 }, () => {
    const counts = runReadHistories({ seed: FIRST_SEED, count: HISTORIES, steps: STEPS }, check);
    console.log(JSON.stringify({ seen, counts }));
    for (const kind of ["void", "restore", "delete session", "delete project", "imported", "raw oversized", "files"])
      expect(counts[kind], kind).toBeGreaterThan(0);
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });
});
