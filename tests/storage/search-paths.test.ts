import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setListSearchScanProbe } from "../../packages/storage/src/list-search-scan.js";
import { basenameHashes, pathHash } from "../../packages/storage/src/search-path-keys.js";
import { SearchRepository } from "../../packages/storage/src/search-repository.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections, indexSearch } from "../helpers/build-projections.js";
import { expectProjectionsMatchFacts } from "../helpers/projection-truth.js";
import { COLLIDING_NAMES, COLLIDING_PATHS } from "../helpers/search-path-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/* The path tables where a path is told apart from the others by its text and not by its hash. */

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function fixture() {
  const directory = makeTemporaryDirectory("wi-search-paths-");
  const store = new WorkIntelligenceStore(join(directory, "work-intelligence.sqlite"), {
    backup: { directory: join(directory, "backups") },
  });
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
  );
  const db = store.databaseHandle;
  const project = (name: string) => {
    const root = join(directory, name);
    mkdirSync(root);
    const added = store.addProject(name, root);
    store.updateProject(added.id, { status: "tracked" });
    return { id: added.id, root, name };
  };
  let serial = 0;
  const session = (projectRoot: string, changedFiles: readonly string[]): string => {
    const saved = store.finalizeSession({
      projectRoot,
      idempotencyKey: `s${(serial += 1)}`,
      title: `Synthetic ${serial}`,
      summary: "Fictional work.",
      changedFiles: [...changedFiles],
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session.");
    return saved.session.id;
  };
  const knowledge = (projectRoot: string, references: readonly string[]): string => {
    const saved = store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: `k${(serial += 1)}`,
        kind: "gotcha",
        title: `Synthetic rule ${serial}`,
        body: "Fictional body.",
        references: [...references],
      },
      "agent",
    );
    if (saved.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    return saved.knowledge.id;
  };
  const setFiles = (sessionId: string, changedFiles: readonly string[]) =>
    store.updateSessionMetadata({ sessionId, changedFiles: [...changedFiles], changedFilesMode: "replace" } as never);
  const remove = (sessionId: string) => {
    store.setSessionVoid({ sessionId, voided: true, reason: "synthetic" });
    store.deleteSession(sessionId);
  };
  const names = () => {
    buildProjections(store);
    expectProjectionsMatchFacts(db);
    return db.prepare("SELECT n, path FROM search_paths ORDER BY project, path_hash, n").all() as Array<{
      n: number;
      path: string;
    }>;
  };
  const found = (path: string, projectRoot?: string) => {
    const answer = store.recall({ paths: [path], limit: 20, ...(projectRoot ? { projectRoot } : {}) } as never);
    if (answer.outcome !== "recall") throw new Error(answer.outcome);
    return answer.hits.map((hit) => [hit.id, hit.matchedPaths]).sort();
  };
  return { store, db, project, session, knowledge, setFiles, remove, names, found };
}

describe("the paths of the search index", () => {
  it("keeps paths of one hash apart, and gives a freed number to the next path without its documents", () => {
    const { project, session, setFiles, remove, names } = fixture();
    const [a, b, c] = COLLIDING_PATHS;
    expect(new Set(COLLIDING_PATHS.map(pathHash)).size).toBe(1);
    const { root } = project("one");
    const [first, second] = [session(root, [a]), session(root, [b, a])];
    expect(names()).toEqual([
      { n: 0, path: a },
      { n: 1, path: b },
    ]);
    // The same hash before and after: only the digest of the list tells the change.
    setFiles(first, [c]);
    expect(names()).toEqual([
      { n: 0, path: a },
      { n: 1, path: b },
      { n: 2, path: c },
    ]);
    setFiles(second, [b]);
    expect(names()).toEqual([
      { n: 1, path: b },
      { n: 2, path: c },
    ]);
    const third = session(root, [a, c]);
    expect(names()).toEqual([
      { n: 0, path: a },
      { n: 1, path: b },
      { n: 2, path: c },
    ]);
    for (const id of [first, second, third]) remove(id);
    expect(names()).toEqual([]);
  });

  it("answers a path with the documents that have it, not with those of another path of its hash", () => {
    const { store, project, session, knowledge, names, found } = fixture();
    const [a, b, c] = COLLIDING_PATHS;
    const { root } = project("one");
    const [first, second, third] = [session(root, [a]), session(root, [b]), knowledge(root, [c])];
    names();
    for (const [path, id] of [
      [a, first],
      [b, second],
      [c, third],
    ] as const) {
      expect(found(path)).toEqual([[id, [path]]]);
      expect(found(path, root)).toEqual([[id, [path]]]);
    }
    const weighted = store.recall({ paths: [c], types: ["knowledge"], limit: 5 } as never);
    expect(weighted.outcome === "recall" && weighted.hits.map((hit) => [hit.id, hit.matchedPaths])).toEqual([
      [third, [c]],
    ]);
  });

  it("counts a path over the size cap without the shorter one of its hash", () => {
    const { store, db, project, session } = fixture();
    const [short, long] = ["src/129597/index.ts", "src/1033767/index.ts"];
    expect(pathHash(short)).toBe(pathHash(long));
    session(project("one").root, [short, long]);
    indexSearch(db);
    setListSearchScanProbe({ scans: [], maxRowBytes: short.length });
    cleanups.push(() => setListSearchScanProbe(undefined));
    expect(store.recall({ paths: ["no/such.ts"] })).toMatchObject({
      completeness: { unresumable: { window: "search.pathRowBytes", examined: 1 } },
    });
  });

  it("finds a file name only by itself where two share a range of hashes", () => {
    const { db, project, session, knowledge, found } = fixture();
    const [one, other] = COLLIDING_NAMES;
    expect(basenameHashes(one)).toEqual(basenameHashes(other));
    const { id, root } = project("one");
    const ids = [one, other].map((name) => [session, knowledge].map((record) => record(root, [`src/${name}`])));
    indexSearch(db);
    const search = new SearchRepository(db, { readOnly: true });
    for (const [at, name] of [one, other].entries()) {
      expect(found(name)).toEqual([...ids[at]!].sort().map((doc) => [doc, [`src/${name}`]]));
      // The Knowledge of a context has a read of its own, which seeks the range of the name's hashes.
      const related = search.knowledgeForWeightedPaths(new Map([[`lib/src/${name}`, 1]]), id, 5);
      expect(related.map((row) => row.id)).toEqual([ids[at]![1]]);
    }
  });

  it("keeps a path of two projects apart when one of them is deleted", () => {
    const { store, project, session, knowledge, names, found } = fixture();
    const [left, right] = [project("left"), project("right")];
    const kept = session(left.root, ["src/shared.ts"]);
    session(right.root, ["src/shared.ts", "src/only-right.ts"]);
    knowledge(right.root, ["src/shared.ts"]);
    expect(names().map(({ path }) => path)).toHaveLength(3);
    expect(found("src/shared.ts", left.root)).toEqual([[kept, ["src/shared.ts"]]]);
    const deleted = store.deleteProject(right.id, right.name);
    expect(deleted).toMatchObject({ outcome: "project_deleted", deletedCounts: { searchPaths: 3 } });
    expect(names()).toEqual([{ n: 0, path: "src/shared.ts" }]);
    expect(found("src/shared.ts")).toEqual([[kept, ["src/shared.ts"]]]);
  });

  it("moves the paths of a Session with it to another project", () => {
    const { db, project, session, names, found } = fixture();
    const [left, right] = [project("left"), project("right")];
    const id = session(left.root, ["src/shared.ts"]);
    expect(names()).toHaveLength(1);
    db.prepare("UPDATE sessions SET project_id = ? WHERE id = ?").run(right.id, id);
    expect(names()).toEqual([{ n: 0, path: "src/shared.ts" }]);
    expect(found("src/shared.ts", right.root)).toEqual([[id, ["src/shared.ts"]]]);
    expect(found("src/shared.ts", left.root)).toEqual([]);
  });

  it("keeps a path that only a Knowledge record has left", () => {
    const { project, session, knowledge, remove, names } = fixture();
    const { root } = project("one");
    const id = session(root, ["src/shared.ts"]);
    knowledge(root, ["src/shared.ts"]);
    names();
    remove(id);
    expect(names()).toEqual([{ n: 0, path: "src/shared.ts" }]);
  });
});
