// The search layer hands every match to its readers, and can keep the best of each type among the hits.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import type { SearchRepository } from "../../packages/storage/src/search-repository.js";
import { indexSearch } from "../helpers/build-projections.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function seeded(sessions: number, knowledge: number) {
  const root = mkdtempSync(join(tmpdir(), "wi-recall-matches-"));
  directories.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Fictional Kiln", root);
  store.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < sessions; index += 1) {
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s-${index}`,
      title: `Kiln glaze crawling ${index}`,
      summary: "Kiln glaze crawling again.",
    });
  }
  for (let index = 0; index < knowledge; index += 1) {
    store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `k-${index}`,
        kind: "gotcha",
        title: `Dust rule ${index}`,
        body: `Glaze crawls in a kiln ${index}.`,
      },
      "agent",
    );
  }
  indexSearch(store.databaseHandle);
  const search = (store as unknown as { searchIndex: SearchRepository }).searchIndex;
  return { search, projectId: project.id };
}

const ofType = (hits: ReadonlyArray<{ type: string }>, type: string) => hits.filter((hit) => hit.type === type).length;

describe("the matches of a recall", () => {
  it.each([
    [30, 12],
    [12, 30],
    [3, 40],
    [40, 0],
  ])("keeps min(5, matched) of each type of %i Sessions and %i Knowledge", (sessions, knowledge) => {
    const { search, projectId } = seeded(sessions, knowledge);
    const read = search.recall({ q: "kiln glaze crawling", projectId, limit: 20, floorPerType: 5 });

    expect(read.matches!.totals.session.count).toBe(sessions);
    expect(read.matches!.totals.knowledge.count).toBe(knowledge);
    expect(ofType(read.hits, "session")).toBeGreaterThanOrEqual(Math.min(5, sessions));
    expect(ofType(read.hits, "knowledge")).toBeGreaterThanOrEqual(Math.min(5, knowledge));
    expect(read.matches!.floor.size).toBe(read.hits.length - Math.min(20, sessions + knowledge));
  });

  it("adds nothing without a floor", () => {
    const { search, projectId } = seeded(30, 12);
    const read = search.recall({ q: "kiln glaze crawling", projectId, limit: 20 });

    expect(read.hits).toHaveLength(20);
    expect(read.matches!.floor.size).toBe(0);
  });
});
