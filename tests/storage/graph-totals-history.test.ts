// The graph's first-page totals over random histories (#659): after every step, with the path projection settled,
// behind, half built or passing a Session over, they are what the Sessions' own lists give.
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { totalsOfFacts } from "../helpers/graph-totals-truth.js";
import { all } from "../helpers/projector-toy.js";
import { runReadHistories, type Opened } from "../helpers/session-paths-world.js";
import { whileWriteLocked } from "../helpers/write-lock.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../helpers/seeded-ids.js")).seededIds(await original()));

const HISTORIES = Number(process.env.HISTORIES ?? 30);
const FIRST_SEED = Number(process.env.FIRST_SEED ?? 20_000);
const STEPS = 60;
const seen = { settled: 0, behind: 0, building: 0, skipped: 0, paused: 0 };

function countState(db: DatabaseSync): void {
  const has = (sql: string) => all(db, sql).length > 0;
  if (!has("SELECT 1 FROM projection_state") || has("SELECT 1 FROM projection_walks")) seen.building += 1;
  else if (has("SELECT 1 FROM projection_skips WHERE name = 'session_paths'")) seen.skipped += 1;
  else seen.settled += 1;
  if (has("SELECT 1 FROM projects WHERE status = 'paused'")) seen.paused += 1;
}

function check({ store, db }: Opened, next: (n: number) => number): void {
  if (next(12) === 0) {
    // A paused project is out of the scope; its rows stay in the projection.
    const projects = all<{ id: string; status: string }>(db, "SELECT id, status FROM projects ORDER BY id");
    const project = projects[next(projects.length)]!;
    store.updateProject(project.id, { status: project.status === "tracked" ? "paused" : "tracked" });
  }
  const totals = () => {
    const graph = store.getGraph({});
    assert(graph.outcome === "graph");
    const { totalNodes, totalEdges, totalNodesByKind } = graph;
    return { totalNodes, totalEdges, totalNodesByKind };
  };
  const [session] = all<{ id: string; changed_files_json: string }>(
    db,
    "SELECT id, changed_files_json FROM sessions ORDER BY id LIMIT 1",
  );
  if (session && next(6) === 0) {
    // The totals while the projection is behind.
    const list = db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?");
    list.run('["behind.ts"]', session.id);
    assert.deepEqual(whileWriteLocked(db, totals), totalsOfFacts(db));
    list.run(session.changed_files_json, session.id);
    seen.behind += 1;
  }
  assert.deepEqual(totals(), totalsOfFacts(db));
  countState(db);
}

describe("the graph's totals over random histories", () => {
  it("equal the facts after every step", { timeout: 600_000 }, () => {
    const counts = runReadHistories({ seed: FIRST_SEED, count: HISTORIES, steps: STEPS }, check);
    console.log(JSON.stringify({ histories: HISTORIES, seen, counts }));
    for (const kind of ["files", "void", "restore", "delete session", "delete project", "imported", "reset"])
      expect(counts[kind], kind).toBeGreaterThan(0);
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });
});
