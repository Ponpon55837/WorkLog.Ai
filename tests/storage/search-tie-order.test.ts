import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SearchRepository } from "../../packages/storage/src/search-repository.js";
import { compareSqlText } from "../../packages/storage/src/sql-text-order.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/*
 * Equally ranked answers are ordered by the records, never by the order the index rows were written in: documents of one
 * score and date by (type, id), and of equally strong paths the first in byte order is the one named.
 */

const AT = "2026-03-01T00:00:00.000Z";
/** In UTF-8 byte order the full-width letter comes first; in UTF-16 code unit order the mathematical one does. */
const FULL_WIDTH = "lib/\u{ff41}.ts";
const ASTRAL = "lib/\u{1d41a}.ts";

const base = mkdtempSync(join(tmpdir(), "wi-tie-order-"));
const stores: WorkIntelligenceStore[] = [];

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(AT));
});

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

afterAll(() => {
  vi.useRealTimers();
  rmSync(base, { recursive: true, force: true });
});

function trackedStore(): { store: WorkIntelligenceStore; projectId: string } {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Apiary", base);
  store.updateProject(project.id, { status: "tracked" });
  return { store, projectId: project.id };
}

function session(store: WorkIntelligenceStore, key: string, changedFiles: string[] = []): string {
  const result = store.finalizeSession({
    projectRoot: base,
    idempotencyKey: key,
    title: "Wax moth",
    summary: "Routine work.",
    completedAt: AT,
    changedFiles,
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

function knowledge(store: WorkIntelligenceStore, key: string, references: string[] = []) {
  const result = store.recordKnowledge({
    projectRoot: base,
    idempotencyKey: key,
    kind: "decision",
    title: "Wax moth",
    body: "Routine work.",
    references,
  });
  if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  return result.knowledge.id;
}

/** The index as it is, then written again one document at a time, last id first, then rebuilt once and twice. */
function rewritings(store: WorkIntelligenceStore, ids: { session: string[]; knowledge: string[] }): Array<() => void> {
  const index = new SearchRepository(store.databaseHandle);
  const documents = Object.entries(ids)
    .flatMap(([type, list]) => list.map((id) => [type, id] as const))
    .sort((left, right) => compareSqlText(right[1], left[1]));
  return [
    () => index.syncIndex(),
    () => {
      for (const [type, id] of documents) {
        store.databaseHandle.prepare("INSERT INTO search_dirty (doc_type, doc_id) VALUES (?, ?)").run(type, id);
        index.syncIndex();
      }
    },
    () => void index.rebuildIndex(),
    () => void index.rebuildIndex(),
  ];
}

function recalled(store: WorkIntelligenceStore, limit: number) {
  const result = store.recall({ q: "wax moth", limit });
  if (result.outcome !== "recall") throw new Error(result.outcome);
  return result.hits;
}

const ordered = (ids: string[]) => [...ids].sort(compareSqlText);

describe("the order of equally ranked search answers", () => {
  it.each([
    ["sessions first", false],
    ["knowledge first", true],
  ])("is (type, id) within one score and date, with %s written", (_, reversed) => {
    const { store } = trackedStore();
    const ids = { session: [] as string[], knowledge: [] as string[] };
    const writes = [
      ...[0, 1, 2, 3].map((n) => () => ids.session.push(session(store, `s${n}`))),
      ...[0, 1, 2, 3].map((n) => () => ids.knowledge.push(knowledge(store, `k${n}`))),
    ];
    for (const write of reversed ? writes.reverse() : writes) write();
    const expected = [...ordered(ids.knowledge), ...ordered(ids.session)];

    for (const rewrite of rewritings(store, ids)) {
      rewrite();
      const all = recalled(store, 20);
      expect(new Set(all.map((hit) => hit.score)).size).toBe(1);
      expect(all.map((hit) => hit.id)).toEqual(expected);
      expect(recalled(store, 5).map((hit) => hit.id)).toEqual(expected.slice(0, 5));
      const searched = new SearchRepository(store.databaseHandle).rankKnowledge({
        q: "wax moth",
        status: "active",
        limit: 3,
      });
      expect(searched.hits.map((hit) => hit.id)).toEqual(ordered(ids.knowledge).slice(0, 3));
    }
  });

  it("names the first in byte order of equally strong paths, and ranks equal path matches by id", () => {
    const { store, projectId } = trackedStore();
    const files = ["src/c.ts", "src/b.ts", "src/a.ts"];
    const ids = {
      session: [session(store, "s", files)],
      knowledge: [
        knowledge(store, "references", files),
        knowledge(store, "astral", [ASTRAL, FULL_WIDTH]),
        knowledge(store, "twin", files),
      ],
    };
    const [references, astral, twin] = ids.knowledge as [string, string, string];

    for (const rewrite of rewritings(store, ids)) {
      rewrite();
      const index = new SearchRepository(store.databaseHandle);
      const named = new Map(
        index.recall({ paths: ["src"], projectId, limit: 20 }).hits.map((hit) => [hit.id, hit.matchedPaths]),
      );
      expect(named.get(ids.session[0]!)).toEqual(["src/a.ts"]);
      expect(named.get(references)).toEqual(["src/a.ts"]);
      expect(named.get(twin)).toEqual(["src/a.ts"]);
      const inDirectory = index.recall({ paths: ["lib"], projectId, limit: 20 }).hits.find((hit) => hit.id === astral);
      expect(inDirectory?.matchedPaths).toEqual([FULL_WIDTH]);

      const weighted = index.knowledgeForWeightedPaths(
        new Map([
          [ASTRAL, 1],
          [FULL_WIDTH, 1],
          ["src/b.ts", 1],
          ["src/a.ts", 1],
        ]),
        projectId,
        10,
      );
      expect(weighted.find((item) => item.id === astral)?.matchedPath).toBe(FULL_WIDTH);
      expect(weighted.find((item) => item.id === references)?.matchedPath).toBe("src/a.ts");
      const tied = weighted.filter((item) => item.id === references || item.id === twin);
      expect(tied[0]?.score).toBe(tied[1]?.score);
      expect(tied.map((item) => item.id)).toEqual(ordered([references, twin]));
    }
  });

  it("reads path references of one date by id, so the same ones fall past the window", () => {
    const { store, projectId } = trackedStore();
    const [first, second] = ordered([knowledge(store, "one", ["src/a.ts"]), knowledge(store, "two", ["src/a.ts"])]) as [
      string,
      string,
    ];
    const index = new SearchRepository(store.databaseHandle);
    index.syncIndex();
    // 2,000 references of the later id are written before the one of the earlier id; the window holds 2,000 of the 2,001.
    store.databaseHandle.exec("DELETE FROM search_paths");
    const insert = store.databaseHandle.prepare(
      `INSERT INTO search_paths (doc_type, doc_id, project_id, path, basename, weight, doc_date)
       VALUES ('knowledge', ?, ?, 'src/a.ts', 'a.ts', 1, ?)`,
    );
    for (let row = 0; row < 2_000; row += 1) insert.run(second, projectId, AT);
    insert.run(first, projectId, AT);
    const weighted = index.knowledgeForWeightedPaths(new Map([["src/a.ts", 1]]), projectId, 10);
    expect(weighted.map((item) => item.id)).toEqual([first, second]);
  });
});
