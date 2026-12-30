// What the work baseline's definition rests on (docs/testing.md, "讀取工作量"): a value measured after advancing
// `data_revision` is the cold value, `result` and `(fixture)` say the same thing on every run, and a cache that is not
// keyed by the data revision is found. Fictional fixtures only.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { clearAppliesToCaches, setAppliesToBudgetProbe } from "../../packages/storage/src/applies-to-match.js";
import {
  CONNECTION_IDENTITY_SQL,
  DataRevisionCache,
  readConnectionDatabaseId,
} from "../../packages/storage/src/data-revision-cache.js";
import { connectionMark, trackConnections, withProcessReadProbe } from "../../packages/storage/src/query/read-probe.js";
import type { KeptWindow } from "../../packages/storage/src/knowledge-breadth.js";
import { contextHash } from "../../packages/storage/src/projector/knowledge-waiting.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyReminder } from "../helpers/attention-pages.js";
import { buildProjections } from "../helpers/build-projections.js";

// Before any store is opened: a connection is new when its first prepare comes after the mark (connectionMark).
trackConnections();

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
  buildProjections(store);
  const project = store.addProject("cold", root);
  store.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < 30; index += 1)
    store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `k${index}`,
        kind: "gotcha",
        title: `Area ${index} rule`,
        body: `Area ${index} keeps a map.`,
        appliesTo: [`src/a${index % 10}/**`],
      },
      "agent",
    );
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
  extra: {
    changedFiles?: string[];
    decisions?: string[];
    verification?: "passed" | "not_run";
    parentSessionId?: string;
  } = {},
) {
  return store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Change ${key}`,
    summary: "One more change.",
    workSummary: { outcomes: [], scope: [], decisions: extra.decisions ?? [], verification: [], nextSteps: [] },
    changedFiles: extra.changedFiles ?? ["src/a1/more.ts"],
    verification: { status: extra.verification ?? "passed" },
    ...(extra.parentSessionId ? { parentSessionId: extra.parentSessionId } : {}),
  });
}

/**
 * The nine `DataRevisionCache` instances: the property that holds each, a public read that goes through it, and a write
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
  {
    cache: "AttentionWalk.forks",
    field: "forks",
    read: (store: WorkIntelligenceStore) => store.getAttention({ kind: "knowledge" }),
    write: (store: WorkIntelligenceStore, root: string) => {
      const rule = (key: string, supersedesId?: string): string => {
        const result = store.recordKnowledge(
          {
            projectRoot: root,
            idempotencyKey: key,
            kind: "decision",
            title: `Rule ${key}`,
            body: `Rule ${key} keeps a map.`,
            ...(supersedesId ? { supersedesId } : {}),
          },
          "agent",
        );
        if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
        return result.knowledge.id;
      };
      const replaced = rule("replaced");
      rule("first", replaced);
      rule("second", replaced);
    },
  },
  {
    cache: "AttentionWalk.away",
    field: "away",
    read: (store: WorkIntelligenceStore) => store.getWaitingKnowledge(),
    write: (store: WorkIntelligenceStore) => {
      const [item] = everyReminder(store, { kind: "knowledge" });
      const { projectId, kind, sourceId, sourceRevision, preference } = item!;
      const choice = { projectId: projectId!, kind, sourceId, sourceRevision, expectedRevision: preference!.revision };
      store.updateAttentionPreference({ ...choice, action: "hide" });
    },
  },
  {
    cache: "WorkIntelligenceStore.threadTotals",
    field: "threadTotals",
    read: (store: WorkIntelligenceStore) => store.listThreads({ limit: 5 }),
    write: (store: WorkIntelligenceStore, root: string) => {
      const start = finalizeMore(store, root, "start");
      if (start.outcome !== "finalized") throw new Error(start.outcome);
      finalizeMore(store, root, "next", { parentSessionId: start.session.id });
    },
  },
  {
    cache: "KnowledgeService.breadthWindows",
    field: "breadthWindows",
    read: (store: WorkIntelligenceStore, root: string) => store.searchKnowledge({ projectRoot: root, limit: 20 }),
    write: (store: WorkIntelligenceStore, root: string) => finalizeMore(store, root, "w"),
  },
  {
    cache: "KnowledgeService.newestChanges",
    field: "newestChanges",
    read: (store: WorkIntelligenceStore, root: string) => store.searchKnowledge({ projectRoot: root, limit: 20 }),
    write: (store: WorkIntelligenceStore, root: string) => finalizeMore(store, root, "w"),
  },
] as const;

/** What of a held value is read from the data: a window also holds what was worked out of it, more with every read. */
function readOf(value: unknown): unknown {
  const { window } = (value ?? {}) as Partial<KeptWindow>;
  return window ? [window.sessions, window.lists.map((list) => list.files())] : value;
}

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
  const note = (cache: object, ...values: [served: unknown, truth: unknown]) => {
    const name = nameOf.get(cache as never);
    if (name === undefined) return;
    const [served, truth] = values.map(readOf);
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
  it("finds exactly the nine caches the rows below name, so a tenth needs its own row", () => {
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
        connectionMark,
        identitySql: CONNECTION_IDENTITY_SQL,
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
      connectionMark,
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
      connectionMark,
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

  it("does not see the temporary directory where it is stored in lower case, the form paths are compared in", () => {
    const hashOf = (directory: string) =>
      resultHash({ root_path: `${directory.toLowerCase()}/ppp` }, [[directory, "<fixture>"]]);
    expect(hashOf("/tmp/wi-Ab1")).toBe(hashOf("/tmp/wi-xY2"));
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

  const hashOf = (directory: string): string => fixtureHash(directory, [[directory, "<fixture>"]], contextHash);

  it("hashes a project's root alike in two directories where only the hash of the root is stored, a wrong one not", () => {
    const [first, second] = [seeded(), seeded()];
    buildProjections(stores.at(-2)!);
    for (const store of stores.splice(0)) store.close();
    copyFileSync(first.path, second.path);
    const copy = new DatabaseSync(second.path);
    // The move leaves no other mark: a trigger would count it as a revision.
    for (const { name } of copy.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger'").all())
      copy.exec(`DROP TRIGGER "${name}"`);
    copy.prepare("UPDATE projects SET root_path = ?").run(canonicalizeProjectRoot(second.root));
    const moved = hashOf(dirname(second.path));
    const { changes } = copy
      .prepare("UPDATE knowledge_waiting SET context = ?")
      .run(contextHash({ name: "cold", rootPath: second.root }));
    copy.close();
    expect(changes).toBe(30);
    expect(hashOf(dirname(second.path))).toBe(hashOf(dirname(first.path)));
    expect(moved).not.toBe(hashOf(dirname(first.path)));
  });

  it("seeds the author a database counts its changes under: alike in two builds, its own in every file of one", () => {
    const authorsOf = (name: string): unknown[] => {
      const directory = mkdtempSync(join(tmpdir(), "wi-fx-"));
      directories.push(directory);
      const store = new WorkIntelligenceStore(join(directory, name));
      stores.push(store);
      seedDatabaseId(join(directory, name), name);
      store.updateProject(store.addProject("alpha", directory).id, { status: "tracked" });
      finalizeMore(store, directory, "s");
      const own = store.databaseHandle.prepare("SELECT author FROM change_revisions").get()!.author;
      return [
        own,
        ...Object.keys(JSON.parse(String(store.databaseHandle.prepare("SELECT vv FROM sessions").get()!.vv))),
      ];
    };
    const [own, ...counted] = authorsOf("one.sqlite");
    expect(own).toMatch(/^[\w-]{11}$/);
    expect(counted).toEqual([own]);
    expect(authorsOf("one.sqlite")).toEqual([own, own]);
    expect(authorsOf("other.sqlite")[0]).not.toBe(own);
  });

  it("hashes the seeded data: the same seed in two directories alike, a project more or a value more not", () => {
    const directoryOf = (): string => {
      const directory = mkdtempSync(join(tmpdir(), "wi-fx-"));
      directories.push(directory);
      return directory;
    };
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

// What a connection keeps for its whole life, the identity a cursor binds (`readConnectionDatabaseId`), is not a cache of
// the data: the advanced instance keeps it across the advance and a new one reads it once. `coldDifferences` takes that
// statement's work out of both sides (`identitySql`); each row below plants one bug and the judgment must name it.
describe("the cold check knows the connection's identity from the data", () => {
  async function pairWith(
    plant: (store: WorkIntelligenceStore, root: string) => unknown,
    reset: () => void = () => undefined,
    identitySql: string = CONNECTION_IDENTITY_SQL,
  ) {
    const { path, root, open } = seeded();
    let store = open();
    const pair = await measureColdPair({
      run: () => plant(store, root),
      probe: withProcessReadProbe,
      connectionMark,
      setAppliesToBudgetProbe,
      clearAppliesToCaches,
      advance: () => advanceDataRevision(path),
      identitySql,
      renew: () => {
        store.close();
        store = open();
        reset();
      },
    });
    return { pair, lines: coldDifferences("planted", pair) };
  }

  it("passes a case that binds a cursor: the advanced instance kept the identity, the new one read it once", async () => {
    const { pair, lines } = await pairWith((store) => readConnectionDatabaseId(store.databaseHandle));
    expect(pair.advanced.identity).toBeUndefined();
    expect(pair.renewed.identity).toMatchObject({ executions: 1, rows: 1 });
    expect(pair.advanced.executions).toBe(0);
    expect(pair.renewed.executions).toBe(1);
    expect(lines).toEqual([]);
  });

  it("finds the data memo of the test above with the identity statement passed", async () => {
    let remembered: unknown;
    const { lines } = await pairWith(
      (store, root) => (remembered ??= store.searchKnowledge({ projectRoot: root, limit: 20 })),
      () => (remembered = undefined),
    );
    expect(lines).toContainEqual(expect.stringMatching(/^planted: executions \d+ against the baseline 0/));
  });

  it("finds a data memo that saves one statement of one row, though the new instance also reads the identity", async () => {
    let remembered: unknown;
    const { lines } = await pairWith(
      (store) =>
        (remembered ??= store.databaseHandle.prepare("SELECT title FROM knowledge ORDER BY rowid LIMIT 1").get()),
      () => (remembered = undefined),
    );
    expect(lines).toContainEqual(expect.stringMatching(/^planted: executions 1 against the baseline 0/));
  });

  it("finds a data memo kept by the identity statement's own text: its saved read is not the identity's", async () => {
    const memo = new WeakMap<object, unknown>();
    const { lines } = await pairWith((store) => {
      const db = store.databaseHandle;
      if (!memo.has(db)) {
        db.prepare(CONNECTION_IDENTITY_SQL).get();
        memo.set(db, db.prepare("SELECT COUNT(*) AS n FROM knowledge").get());
      }
      return memo.get(db);
    });
    expect(lines).toContainEqual(expect.stringMatching(/^planted: executions 1 against the baseline 0/));
  });

  it("(a) finds the advanced instance reading the identity again: its constant is not kept", async () => {
    const { lines } = await pairWith((store) => store.databaseHandle.prepare(CONNECTION_IDENTITY_SQL).get());
    expect(lines).toContainEqual(
      expect.stringContaining(
        "the advanced instance read its connection's identity 1 time(s), 1 more than once on each of 0 newly opened",
      ),
    );
  });

  it("(b) finds the new instance reading the identity twice: two keepers of one constant", async () => {
    const first = new WeakMap<object, unknown>();
    const second = new WeakMap<object, unknown>();
    const { lines } = await pairWith((store) => {
      const db = store.databaseHandle;
      if (!first.has(db)) first.set(db, db.prepare(CONNECTION_IDENTITY_SQL).get());
      if (!second.has(db)) second.set(db, db.prepare(CONNECTION_IDENTITY_SQL).get());
      return first.get(db);
    });
    expect(lines).toContainEqual(
      expect.stringContaining(
        "the new instance read its connection's identity 2 time(s), 1 more than once on each of 1 newly opened",
      ),
    );
  });

  it("(c) finds another statement that reads the connection's constant: it is not the one taken out", async () => {
    const memo = new WeakMap<object, unknown>();
    const { lines } = await pairWith((store) => {
      const db = store.databaseHandle;
      if (!memo.has(db)) memo.set(db, db.prepare("SELECT database_id FROM change_revisions LIMIT 1").get());
      return memo.get(db);
    });
    expect(lines).toContainEqual(expect.stringMatching(/^planted: executions 1 against the baseline 0/));
  });

  // The old instance's data cache saves the data read and reads the identity in its place; the data it saves is exactly
  // one row of 32 bytes, so with the identity taken from one side only the three measures would be equal (red team g17, G2).
  it("(G2) finds a data cache that saves a one-row 32-byte read and reads the identity in its place, in the data's own work", async () => {
    const memo = new Map<unknown, unknown>();
    const { pair, lines } = await pairWith(
      (store) => {
        const db = store.databaseHandle;
        const { databaseId } = db.prepare(CONNECTION_IDENTITY_SQL).get() as { databaseId: string };
        if (!memo.has(databaseId))
          memo.set(
            databaseId,
            db
              .prepare(
                "SELECT substr(title || '................................', 1, 32) AS t FROM knowledge ORDER BY rowid LIMIT 1",
              )
              .get(),
          );
        return memo.get(databaseId);
      },
      () => memo.clear(),
    );
    // Taken out of both sides, the advanced instance read nothing and the new one read one row of 32 bytes.
    expect(pair.advanced.identity).toMatchObject({ executions: 1, rows: 1, bytes: 32 });
    expect(pair.renewed.identity).toMatchObject({ executions: 1, rows: 1, bytes: 32 });
    expect(lines).toContainEqual(expect.stringMatching(/^planted: executions 1 against the baseline 0/));
    expect(lines).toContainEqual(expect.stringMatching(/^planted: rows 1 against the baseline 0/));
    expect(lines).toContainEqual(expect.stringMatching(/^planted: bytes 32 against the baseline 0/));
  });

  it("finds the identity statement by the key the probe counts it under, whatever its spelling", async () => {
    const respelled = CONNECTION_IDENTITY_SQL.replace(/ /g, "\n   ");
    expect(respelled).not.toBe(CONNECTION_IDENTITY_SQL);
    const { pair, lines } = await pairWith(
      (store) => store.databaseHandle.prepare(CONNECTION_IDENTITY_SQL).get(),
      () => undefined,
      respelled,
    );
    expect(pair.advanced.identity).toMatchObject({ executions: 1 });
    expect(lines).toContainEqual(
      expect.stringContaining(
        "the advanced instance read its connection's identity 1 time(s), 1 more than once on each of 0 newly opened",
      ),
    );
  });

  // One read on each connection a run newly opened, the same for every case: a case that opens a connection on every call
  // (the recall evaluator) has one on the advanced side too, and a case on two stores has two on the new side.
  it("lets a case that opens a connection on every call read the identity once per connection, on both sides", async () => {
    const { path, root, open } = seeded();
    void root;
    const opened: WorkIntelligenceStore[] = [];
    const { pair, lines } = await pairWith(() => {
      const fresh = open();
      opened.push(fresh);
      return readConnectionDatabaseId(fresh.databaseHandle);
    });
    void path;
    // A store opened inside the window also prepares on the connections of its name lock: they count as new too, and
    // the one that reads the identity is among them.
    expect(pair.advanced.connections).toBeGreaterThanOrEqual(1);
    expect(pair.renewed.connections).toBeGreaterThanOrEqual(1);
    expect(pair.advanced.identity).toMatchObject({ executions: 1 });
    expect(pair.renewed.identity).toMatchObject({ executions: 1 });
    expect(lines).toEqual([]);
  });

  it("lets a case on two new connections read the identity once on each, and finds a second read of either", async () => {
    const second = seeded();
    /** `reads`: which of the two connections each read of the identity is on. */
    const twoStores = async (reads: ReadonlyArray<0 | 1>) => {
      const { path, open } = seeded();
      let first = open();
      let other = second.open();
      const pair = await measureColdPair({
        run: () => {
          const handles = [first.databaseHandle, other.databaseHandle];
          // Both are used, whichever reads the identity.
          for (const handle of handles) handle.prepare("SELECT 1").get();
          for (const read of reads) handles[read]!.prepare(CONNECTION_IDENTITY_SQL).get();
          return reads.length;
        },
        probe: withProcessReadProbe,
        connectionMark,
        setAppliesToBudgetProbe,
        clearAppliesToCaches,
        advance: () => advanceDataRevision(path),
        identitySql: CONNECTION_IDENTITY_SQL,
        renew: () => {
          first.close();
          other.close();
          first = open();
          other = second.open();
        },
      });
      return coldDifferences("two", pair);
    };
    // Each run reads on both connections once (which the new side may), but the old ones read it on the advanced side
    // too, since this plant keeps no cache: those are the lines.
    const lines = await twoStores([0, 1]);
    expect(lines).toContainEqual(
      expect.stringContaining(
        "the advanced instance read its connection's identity 2 time(s), 2 more than once on each of 0 newly opened",
      ),
    );
    expect(lines.some((line) => line.includes("the new instance"))).toBe(false);
    const three = await twoStores([0, 1, 0]);
    expect(three).toContainEqual(
      expect.stringContaining(
        "the new instance read its connection's identity 3 time(s), 1 more than once on each of 2 newly opened",
      ),
    );
    // As many reads as connections, but both on one: the total alone passes it.
    expect(await twoStores([0, 0])).toContainEqual(
      expect.stringContaining(
        "the new instance read its connection's identity 2 time(s), 1 more than once on each of 2",
      ),
    );
  });

  it("does not pass a pair whose new connections were not counted", async () => {
    const { path, root, open } = seeded();
    const store = open();
    const pair = await measureColdPair({
      run: () => store.searchKnowledge({ projectRoot: root, limit: 20 }),
      probe: withProcessReadProbe,
      setAppliesToBudgetProbe,
      clearAppliesToCaches,
      advance: () => advanceDataRevision(path),
      identitySql: CONNECTION_IDENTITY_SQL,
      renew: () => undefined,
    });
    expect(coldDifferences("blind", pair)).toContainEqual(expect.stringContaining("new connections were not counted"));
  });
});
