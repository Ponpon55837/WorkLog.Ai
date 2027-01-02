import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { SearchRepository } from "../../packages/storage/src/search-repository.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { indexSearch } from "../helpers/build-projections.js";
import { observeReads } from "../helpers/observe-reads.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const base = makeTemporaryDirectory("wi-search-scope-");
const SESSIONS = 60;
let store: WorkIntelligenceStore;
const projects: Array<{ id: string; root: string }> = [];

beforeAll(() => {
  store = new WorkIntelligenceStore(":memory:");
  for (const name of ["one", "two"]) {
    const root = join(base, name);
    mkdirSync(root);
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    projects.push({ id, root });
    for (let index = 0; index < SESSIONS; index += 1) {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `${name}-${index}`,
        title: `Wombat ${name} ${index}`,
        summary: "Routine work.",
        completedAt: new Date(Date.UTC(2026, 2, 1, index)).toISOString(),
        changedFiles: [],
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
    }
    store.recordKnowledge(
      {
        idempotencyKey: `${name}-rule`,
        projectRoot: root,
        kind: "decision",
        title: `Wombat rule ${name}`,
        body: "A synthetic rule.",
      },
      "agent",
    );
  }
  indexSearch(store.databaseHandle);
});

afterAll(() => {
  store.close();
  rmSync(base, { recursive: true, force: true });
});

const recallOf = (projectRoot?: string) =>
  observeReads(store.databaseHandle, () =>
    store.recall({ q: "wombat", limit: 30, ...(projectRoot ? { projectRoot } : {}) }),
  );

const rankingOf = (reads: ReturnType<typeof recallOf>["reads"]) => {
  const ranking = reads.filter(({ sql }) => sql.includes("-bm25(search_fts) AS score"));
  expect(ranking).toHaveLength(1);
  return ranking[0]!;
};

describe("full-text hits of one project", () => {
  it("are the hits of that project alone, and read no project per hit", () => {
    for (const { id, root } of projects) {
      const { result, reads } = recallOf(root);
      if (!("hits" in result)) throw new Error("The recall was refused.");
      expect(result.hits.length).toBeGreaterThan(0);
      expect(new Set(result.hits.map((hit) => hit.projectId))).toEqual(new Set([id]));
      const ranking = rankingOf(reads);
      expect(ranking.rows).toBe(SESSIONS + 1);
      expect(ranking.plan).not.toContain("ux_projects_walk_seq");
      // 72 a row when each hit of the project joined it, 58 with the compare; the other project's hits are in both.
      if (vmStepsAvailable()) expect(ranking.vmSteps! / ranking.rows).toBeLessThan(60);
    }
    expect(rankingOf(recallOf().reads).rows).toBe(2 * (SESSIONS + 1));
  });

  it("are none once the project is no longer tracked, though its documents stay indexed", () => {
    const { id } = projects[0]!;
    const repository = new SearchRepository(store.databaseHandle);
    const scoped = () => repository.recall({ q: "wombat", projectId: id, limit: 5 }).hits.length;
    expect(scoped()).toBe(5);
    store.databaseHandle.prepare("UPDATE projects SET status = 'ignored' WHERE id = ?").run(id);
    try {
      expect(scoped()).toBe(0);
      expect(rankingOf(recallOf().reads).rows).toBe(SESSIONS + 1);
    } finally {
      store.databaseHandle.prepare("UPDATE projects SET status = 'tracked' WHERE id = ?").run(id);
    }
    expect(scoped()).toBe(5);
  });
});
