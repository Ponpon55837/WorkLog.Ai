// What the work baseline's definition rests on (docs/testing.md, "讀取工作量"): a value measured after advancing
// `data_revision` is the cold value, `result` and `(fixture)` say the same thing on every run, and a cache that is not
// keyed by the data revision is found. Fictional fixtures only.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { inspect, isDeepStrictEqual } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  advanceDataRevision,
  coldDifferences,
  measureCaseWork,
  measureColdPair,
} from "../../packages/storage/bench/lib/work-baseline.mjs";
import {
  compressTimestamps,
  fixtureHash,
  resultHash,
  seedDatabaseId,
} from "../../packages/storage/bench/lib/work-result.mjs";
import { clearAppliesToCaches, setAppliesToBudgetProbe } from "../../packages/storage/src/applies-to-match.js";
import { DataRevisionCache } from "../../packages/storage/src/data-revision-cache.js";
import { withProcessReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      // A store the test closed itself.
    }
  }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function seeded(): { path: string; root: string; open: () => WorkIntelligenceStore } {
  const directory = mkdtempSync(join(tmpdir(), "wi-cold-"));
  directories.push(directory);
  const root = join(directory, "project");
  mkdirSync(root);
  const path = join(directory, "cold.sqlite");
  const open = (): WorkIntelligenceStore => {
    const store = new WorkIntelligenceStore(path);
    stores.push(store);
    return store;
  };
  const store = open();
  const project = store.addProject("cold", root);
  store.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < 30; index += 1)
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `k${index}`,
      kind: "gotcha",
      title: `Area ${index} rule`,
      body: `Area ${index} keeps a map.`,
      appliesTo: [`src/a${index % 10}/**`],
    });
  for (let index = 0; index < 60; index += 1)
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s${index}`,
      title: `Change ${index}`,
      summary: "Routine change.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [`src/a${index % 10}/f${index}.ts`],
      verification: { status: "passed" },
    });
  return { path, root, open };
}

/** A finalize on the seeded project: the write of most rows below, each changing what one cache holds. */
function finalizeMore(
  store: WorkIntelligenceStore,
  root: string,
  key: string,
  extra: { changedFiles?: string[]; decisions?: string[]; verification?: "passed" | "not_run" } = {},
) {
  return store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Change ${key}`,
    summary: "One more change.",
    workSummary: { outcomes: [], scope: [], decisions: extra.decisions ?? [], verification: [], nextSteps: [] },
    changedFiles: extra.changedFiles ?? ["src/a1/more.ts"],
    verification: { status: extra.verification ?? "passed" },
  });
}

/**
 * The six `DataRevisionCache` instances: the property that holds each, a public read that goes through it, and a write
 * that changes the value it holds (a row whose write left the value alone would prove nothing about a stale answer).
 */
const CACHES = [
  {
    cache: "MetadataBackfillService.followUpCounts",
    field: "followUpCounts",
    read: (store: WorkIntelligenceStore) => store.countMetadataBackfillFollowUps(),
    write: (store: WorkIntelligenceStore, root: string) => finalizeMore(store, root, "w", { verification: "not_run" }),
  },
  {
    cache: "KnowledgeService.stalenessResults",
    field: "stalenessResults",
    read: (store: WorkIntelligenceStore, root: string) => store.searchKnowledge({ projectRoot: root, limit: 20 }),
    write: (store: WorkIntelligenceStore, root: string) =>
      finalizeMore(store, root, "w", { changedFiles: ["src/a3/more.ts", "src/a4/more.ts"] }),
  },
  {
    cache: "KnowledgeService.inDoubtResults",
    field: "inDoubtResults",
    read: (store: WorkIntelligenceStore) => store.getAttention({ kind: "knowledge" }),
    write: (store: WorkIntelligenceStore, root: string) =>
      finalizeMore(store, root, "w", { changedFiles: ["src/a3/more.ts", "src/a4/more.ts"] }),
  },
  {
    cache: "KnowledgeCandidates.listedBacklogs",
    field: "listedBacklogs",
    read: (store: WorkIntelligenceStore) => store.listKnowledgeCandidates({}),
    write: (store: WorkIntelligenceStore, root: string) =>
      finalizeMore(store, root, "w", { decisions: ["Keep the map."] }),
  },
  {
    cache: "KnowledgeCandidates.requestInfos",
    field: "requestInfos",
    read: (store: WorkIntelligenceStore, root: string) => store.getContext(root),
    // A request that is still open skips this read in getContext, so the request is cancelled: it leaves a last request.
    write: (store: WorkIntelligenceStore, root: string) => {
      const request = store.requestKnowledgeCandidates(root);
      if (request.outcome !== "knowledge_candidate_request") throw new Error("Could not open a candidate request.");
      store.cancelKnowledgeCandidateRequest(request.request.id);
    },
  },
  {
    cache: "KnowledgeCandidates.backlogSnapshots",
    field: "backlogSnapshots",
    read: (store: WorkIntelligenceStore, root: string) => store.getContext(root),
    write: (store: WorkIntelligenceStore, root: string) =>
      finalizeMore(store, root, "w", { decisions: ["Keep the map."] }),
  },
] as const;

const shown = (value: unknown): string => inspect(value, { depth: null, sorted: true });

/** The instances of DataRevisionCache reachable from a store, by the property that holds each. */
function cachesOf(store: WorkIntelligenceStore): Map<string, DataRevisionCache<unknown>> {
  const found = new Map<string, DataRevisionCache<unknown>>();
  const seen = new Set<object>();
  const walk = (value: unknown, depth: number) => {
    if (typeof value !== "object" || value === null || seen.has(value) || depth > 4) return;
    seen.add(value);
    for (const [property, child] of Object.entries(value)) {
      if (child instanceof DataRevisionCache) found.set(property, child);
      else walk(child, depth + 1);
    }
  };
  walk(store, 0);
  return found;
}

/**
 * What each cache did while `run` ran: how many times it computed (the recompute count), the value it served against
 * the value computed fresh at that moment, and the fresh values in order. Reads go through the real cache; `compute` is
 * only called a second time, outside the count, to have the truth to compare with.
 */
async function watchCaches(caches: Map<string, DataRevisionCache<unknown>>, run: () => unknown) {
  const nameOf = new Map([...caches].map(([name, cache]) => [cache, name]));
  const computes: Record<string, number> = {};
  const wrong: string[] = [];
  const fresh: Record<string, string[]> = {};
  const note = (cache: object, served: unknown, truth: unknown) => {
    const name = nameOf.get(cache as never);
    if (name === undefined) return;
    (fresh[name] ??= []).push(shown(truth));
    if (!isDeepStrictEqual(served, truth)) wrong.push(`${name}: served ${shown(served)}, computed ${shown(truth)}`);
  };
  const realGet = DataRevisionCache.prototype.get;
  const realGetMany = DataRevisionCache.prototype.getMany;
  const get = vi.spyOn(DataRevisionCache.prototype, "get").mockImplementation(function (
    this: never,
    key,
    compute,
    cacheable,
  ) {
    const name = nameOf.get(this);
    const served = realGet.call(
      this,
      key,
      () => {
        if (name !== undefined) computes[name] = (computes[name] ?? 0) + 1;
        return compute();
      },
      cacheable,
    );
    note(this, served, compute());
    return served;
  });
  const getMany = vi.spyOn(DataRevisionCache.prototype, "getMany").mockImplementation(function (
    this: never,
    keys,
    computeMissing,
  ) {
    const name = nameOf.get(this);
    const served = realGetMany.call(this, keys, (missing) => {
      if (name !== undefined) computes[name] = (computes[name] ?? 0) + 1;
      return computeMissing(missing);
    });
    const truth = computeMissing([...keys]).values;
    note(this, new Map([...served].filter(([key]) => truth.has(key))), truth);
    return served;
  });
  try {
    const answer = run();
    return { answer, computes, wrong, fresh };
  } finally {
    get.mockRestore();
    getMany.mockRestore();
  }
}

describe("each DataRevisionCache computes once per revision and key, and serves what a recompute would", () => {
  it("finds exactly the six caches the rows below name, so a seventh needs its own row", () => {
    const { open } = seeded();
    expect([...cachesOf(open()).keys()].sort()).toEqual(CACHES.map((row) => row.field).sort());
  });

  it.each(CACHES)("$cache: a second read reuses, a write recomputes and serves the new value", async (row) => {
    const { root, open } = seeded();
    const store = open();
    const cache = cachesOf(store);
    const read = () => row.read(store, root);
    const once = await watchCaches(cache, read);
    // The read reaches this cache, or nothing below says anything about it.
    expect(once.computes[row.field] ?? 0).toBeGreaterThanOrEqual(1);
    const again = await watchCaches(cache, read);
    expect(again.computes[row.field] ?? 0).toBe(0);
    row.write(store, root);
    const after = await watchCaches(cache, read);
    // The write changed what the cache holds, so a reused old value would be a wrong one; a recompute is owed.
    expect(after.computes[row.field] ?? 0).toBeGreaterThanOrEqual(1);
    expect(after.fresh[row.field]).not.toEqual(once.fresh[row.field]);
    const last = await watchCaches(cache, read);
    expect(last.computes[row.field] ?? 0).toBe(0);
    expect([...once.wrong, ...again.wrong, ...after.wrong, ...last.wrong]).toEqual([]);
  });
});

describe("a value measured after advancing data_revision is cold", () => {
  it.each(CACHES)(
    "$cache: the cache is used, one revision empties it, and a new instance reads the same work",
    async ({ read }) => {
      const { path, root, open } = seeded();
      let store = open();
      const run = () => read(store, root);
      const options = {
        run,
        probe: withProcessReadProbe,
        setAppliesToBudgetProbe,
        clearAppliesToCaches,
        advance: () => advanceDataRevision(path),
        renew: () => {
          store.close();
          store = open();
        },
      };
      run();
      const warm = (await withProcessReadProbe(run)).totals;
      const pair = await measureColdPair(options);
      // The read is cheaper from the cache than from the data, or this fixture would prove nothing about the cache.
      expect(warm.executions ?? 0).toBeLessThan(pair.advanced.executions ?? 0);
      expect(coldDifferences("read", pair)).toEqual([]);
      expect(pair.advanced.result).toBe(pair.renewed.result);
    },
  );

  it("is the same value whatever the case before it left in the cache (the warm run computes too)", async () => {
    const { path, root, open } = seeded();
    const store = open();
    const run = () => store.searchKnowledge({ projectRoot: root, limit: 20 });
    const options = {
      run,
      probe: withProcessReadProbe,
      setAppliesToBudgetProbe,
      clearAppliesToCaches,
      advance: () => advanceDataRevision(path),
    };
    const first = await measureCaseWork(options);
    // The case before ended with this read cached at the current revision; the compile caches are empty again.
    run();
    const second = await measureCaseWork(options);
    expect(second).toEqual(first);
    expect(first.appliesToUnits).toBeGreaterThan(0);
  });

  it("finds a cache that is not keyed by the data revision, as work a new instance does and the old one skips", async () => {
    const { path, root, open } = seeded();
    let store = open();
    // A planted memo: it survives the advance, as a cache keyed by anything else would.
    let remembered: unknown;
    const run = () => (remembered ??= store.searchKnowledge({ projectRoot: root, limit: 20 }));
    const options = {
      run,
      probe: withProcessReadProbe,
      setAppliesToBudgetProbe,
      clearAppliesToCaches,
      advance: () => advanceDataRevision(path),
      renew: () => {
        store.close();
        store = open();
        remembered = undefined;
      },
    };
    const pair = await measureColdPair(options);
    expect(pair.advanced.executions ?? 0).toBeLessThan(pair.renewed.executions ?? 0);
    expect(coldDifferences("planted", pair)).toContainEqual(
      expect.stringMatching(/^planted: executions \d+ against the baseline 0/),
    );
  });

  it("advances the database by exactly one revision, and leaves one without a revision alone", () => {
    const { path, open } = seeded();
    open();
    const revision = (file: string) => {
      const db = new DatabaseSync(file);
      try {
        return (
          db.prepare("SELECT data_revision AS revision FROM change_revisions WHERE singleton = 1").get() as {
            revision: number;
          }
        ).revision;
      } finally {
        db.close();
      }
    };
    const before = revision(path);
    advanceDataRevision(path);
    expect(revision(path)).toBe(before + 1);
    const plain = join(directories[0]!, "plain.sqlite");
    const db = new DatabaseSync(plain);
    db.prepare("CREATE TABLE t (x INTEGER)").run();
    db.close();
    expect(() => advanceDataRevision(plain)).not.toThrow();
  });
});

describe("result and (fixture) say the same thing on every run", () => {
  it("does not see the temporary directory, the clock's milliseconds or a paging cursor's bytes", () => {
    const answer = (directory: string, shift: number, cursor: string) => ({
      project: { rootPath: `${directory}/ppp` },
      items: [
        { at: `2026-12-01T12:00:00.${String(100 + shift).padStart(3, "0")}Z` },
        { at: `2026-12-01T12:00:01.${String(300 + shift).padStart(3, "0")}Z` },
      ],
      nextCursor: cursor,
    });
    const placeholders = (directory: string): Array<[string, string]> => [[directory, "<fixture>"]];
    expect(resultHash(answer("/tmp/a-1", 0, "abc"), placeholders("/tmp/a-1"))).toBe(
      resultHash(answer("/var/folders/b-2", 17, "xyz"), placeholders("/var/folders/b-2")),
    );
  });

  it("sees an answer that changed: another item, another order of events, another value, a missing cursor", () => {
    const base = {
      items: [
        { at: "2026-12-01T12:00:00.100Z", id: "a" },
        { at: "2026-12-01T12:00:00.200Z", id: "b" },
      ],
    };
    const hash = resultHash(base);
    expect(resultHash({ items: [base.items[0]] })).not.toBe(hash);
    expect(resultHash({ items: [{ ...base.items[0], id: "c" }, base.items[1]] })).not.toBe(hash);
    // The same two instants the other way round: the order of events is part of the answer.
    expect(
      resultHash({
        items: [
          { at: "2026-12-01T12:00:00.200Z", id: "a" },
          { at: "2026-12-01T12:00:00.100Z", id: "b" },
        ],
      }),
    ).not.toBe(hash);
    expect(resultHash({ ...base, nextCursor: "x" })).not.toBe(hash);
    expect(resultHash({ ...base, nextCursor: "x" })).toBe(resultHash({ ...base, nextCursor: "y" }));
    expect(resultHash(undefined)).not.toBe(resultHash(null));
  });

  it("compresses instants to their rank: sorted once, equal instants alike, any other text untouched", () => {
    expect(
      compressTimestamps('"2026-12-01T12:00:09.5Z","2026-12-01T12:00:03Z","2026-12-01T12:00:09.500Z","x 2026-12-01"'),
    ).toBe('"<T1>","<T0>","<T1>","x 2026-12-01"');
  });

  it("hashes the seeded data: the same seed in two directories alike, a project more or a value more not", () => {
    const directoryOf = (): string => {
      const directory = mkdtempSync(join(tmpdir(), "wi-fx-"));
      directories.push(directory);
      return directory;
    };
    const hashOf = (directory: string): string => fixtureHash(directory, [[directory, "<fixture>"]]);
    const first = directoryOf();
    const store = new WorkIntelligenceStore(join(first, "fixture.sqlite"));
    stores.push(store);
    store.updateProject(store.addProject("alpha", "/tmp/wi-fixture-alpha").id, { status: "tracked" });
    seedDatabaseId(join(first, "fixture.sqlite"), "fixture.sqlite");
    store.close();
    const second = directoryOf();
    copyFileSync(join(first, "fixture.sqlite"), join(second, "fixture.sqlite"));
    // The same data in two directories hashes alike.
    expect(hashOf(second)).toBe(hashOf(first));
    // An unrelated project moved `recall`'s VM steps by 58% and left every result as it was (red team ledger2, N-M2).
    const more = new WorkIntelligenceStore(join(second, "fixture.sqlite"));
    stores.push(more);
    more.addProject("beta", "/tmp/wi-fixture-beta");
    more.close();
    expect(hashOf(second)).not.toBe(hashOf(first));
  });
});
