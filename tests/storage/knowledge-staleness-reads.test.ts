import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Completeness, KnowledgeRecord } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { DataRevisionCache } from "../../packages/storage/src/data-revision-cache.js";
import { BreadthWindows } from "../../packages/storage/src/knowledge-breadth.js";
import { PAGE_WAITS_HINT } from "../../packages/storage/src/knowledge-page-reminder.js";
import { laterChanges, newestChanges } from "../../packages/storage/src/knowledge-staleness.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { ReadScope } from "../../packages/storage/src/read-scope.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { buildProjections } from "../helpers/build-projections.js";
import { holdClock } from "../helpers/held-clock.js";
import { factsFingerprint } from "../helpers/facts-fingerprint.js";
import { withInterleavedCommits } from "../helpers/interleaved-commits.js";
import { WaitingHistory, waitingTruths } from "../helpers/knowledge-waiting-world.js";
import { openedKnowledge } from "../helpers/opened-knowledge.js";
import { all } from "../helpers/projector-toy.js";
import { closeStore, openStore, slice, type Opened } from "../helpers/session-paths-world.js";
import { withholdStaleness } from "../helpers/staleness-pending.js";
import { everyReminder, shownReminders } from "../helpers/attention-pages.js";

const HISTORIES = Number(process.env.READS_HISTORIES ?? 12);
const FIRST = Number(process.env.READS_FIRST ?? 0);
const PATH = "src/a.ts";

function ids(items: ReadonlyArray<{ id: string }>): string[] {
  return items.map(({ id }) => id).sort();
}

/** The lists, one opened record and the reminders against the truth found Session by Session. */
function checkReads({ store, db }: Opened, seen: Record<"stale" | "contradicted" | "source_voided", number>): void {
  const truths = waitingTruths(db);
  const roots = new Map(
    all<{ id: string; root_path: string }>(db, "SELECT id, root_path FROM projects").map((row) => [row.id, row]),
  );
  const listed = new Map<string, KnowledgeRecord>();
  for (const status of ["active", "archived"] as const) {
    const answer = store.searchKnowledge({ status, pageSize: 200 });
    if (answer.outcome !== "knowledge") throw new Error("Expected Knowledge.");
    expect(answer).not.toHaveProperty("completeness");
    for (const item of answer.items) listed.set(item.id, item);
  }
  expect(listed.size).toBe(truths.length);
  for (const { row, stale, sourceState, review } of truths) {
    const item = listed.get(row.knowledge_id)!;
    const alone = openedKnowledge(store, roots.get(row.project_id)!.root_path, row.knowledge_id);
    const [flag, opened] = [item.possiblyStale, alone.possiblyStale];
    for (const read of [item, alone]) expect([read.sourceState, read.review?.reason]).toEqual([sourceState, review]);
    const newest = stale ? [row.latest_session_id, new Date(row.latest_at!).toISOString()] : [undefined, undefined];
    expect([flag?.sessionId, flag?.completedAt]).toEqual(newest);
    expect([opened?.sessionId, opened?.completedAt]).toEqual(newest);
    if (stale) expect(opened!.sessionCount! > 1).toBe(row.previous_session_id !== null);
  }
  const waiting = truths.filter(({ row }) => row.reason !== null).map(({ row }) => ({ ...row, id: row.knowledge_id }));
  expect(
    everyReminder(store, { kind: "knowledge" })
      .map(({ sourceId }) => sourceId)
      .sort(),
  ).toEqual(ids(waiting));
  const counted = store.getWaitingKnowledge();
  expect(counted.outcome === "waiting_knowledge" && counted.stale?.listed).toBe(waiting.length);
  const filtered = store.searchKnowledge({ possiblyStale: true, pageSize: 200 });
  if (filtered.outcome !== "knowledge") throw new Error("Expected Knowledge.");
  expect(ids(filtered.items)).toEqual(ids(waiting));
  seen.stale += waiting.filter(({ reason }) => reason === 2).length;
  for (const { row, review } of truths) if (review && row.reason === 1) seen[review] += 1;
}

// Every record is made before the Sessions, which complete in 2031.
beforeEach(() => {
  holdClock();
  vi.setSystemTime(Date.UTC(2030, 0, 1));
});

describe("what the readers tell of later work", () => {
  it("equals the truth found Session by Session, in random histories", { timeout: 600_000 }, () => {
    const seen = { stale: 0, contradicted: 0, source_voided: 0 };
    for (let seed = FIRST; seed < FIRST + HISTORIES; seed += 1) {
      const history = new WaitingHistory(seed, SESSION_PATHS, (opened) => checkReads(opened, seen));
      try {
        history.run(25);
      } catch (error) {
        throw new Error(`seed ${seed}: ${(error as Error).message}`, { cause: error });
      } finally {
        history.close();
      }
    }
    expect(seen.stale).toBeGreaterThan(20);
    expect(seen.contradicted).toBeGreaterThan(0);
    expect(seen.source_voided).toBeGreaterThan(0);
  });
});

const opened: Opened[] = [];
const others: Array<{ close: () => void }> = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const other of others.splice(0)) other.close();
  opened.splice(0).forEach(closeStore);
});

/** One rule about `PATH` that a later Session changed, one that nobody changed, and the path tables built. */
function world() {
  const o = openStore();
  opened.push(o);
  const { store, directory } = o;
  const root = join(directory, "app");
  mkdirSync(root);
  const { id: projectId } = store.addProject("app", root);
  store.updateProject(projectId, { status: "tracked" });
  let count = 0;
  const rule = (appliesTo: string[]): string => {
    const key = `rule-${(count += 1)}`;
    const saved = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: key,
        kind: "gotcha",
        title: `Orchard ${key}`,
        body: "Orchard ladder.",
        appliesTo,
      },
      "agent",
    );
    if (saved.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    return saved.knowledge.id;
  };
  const session = (files: string[]) => {
    const key = `session-${(count += 1)}`;
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Orchard ${key}`,
      summary: "Orchard ladder.",
      changedFiles: files,
      completedAt: new Date(Date.UTC(2031, 0, 1, 0, count)).toISOString(),
    });
    if (saved.outcome !== "finalized") throw new Error("Expected finalize.");
    return { id: saved.session.id, review: saved.knowledgeToReview, truncated: saved.knowledgeToReviewTruncated };
  };
  const stale = rule([PATH]);
  const quiet = rule(["docs/**"]);
  buildProjections(store);
  const later = session([PATH]);
  buildProjections(store);
  return { ...o, root, projectId, stale, quiet, later, rule, session };
}

function readOnly(directory: string): WorkIntelligenceStore {
  return new WorkIntelligenceStore(join(directory, "w.sqlite"), {
    mode: "read-only",
    expectedSchemaVersion: LATEST_SCHEMA_VERSION,
  });
}

type World = ReturnType<typeof world>;

interface Told {
  /** What the answer holds of the changed rule. */
  flagged: boolean;
  completeness?: Completeness;
  partial?: boolean;
}

/** Every reader of the flags, each through the entry the apps call. */
const READERS: Record<string, (store: WorkIntelligenceStore, w: World) => Told> = {
  list: (store, w) => {
    const answer = store.searchKnowledge({ projectRoot: w.root });
    if (answer.outcome !== "knowledge") throw new Error(answer.outcome);
    const item = answer.items.find(({ id }) => id === w.stale);
    return { flagged: item!.possiblyStale !== undefined, completeness: answer.completeness };
  },
  "list of the possibly stale": (store, w) => {
    const answer = store.searchKnowledge({ projectRoot: w.root, possiblyStale: true });
    if (answer.outcome !== "knowledge") throw new Error(answer.outcome);
    return { flagged: answer.items.some(({ id }) => id === w.stale), completeness: answer.completeness };
  },
  "Agent list": (store, w) => {
    const answer = store.searchKnowledgeForAgent({ projectRoot: w.root });
    if (answer.outcome !== "knowledge") throw new Error(answer.outcome);
    const item = answer.items.find(({ id }) => id === w.stale);
    return { flagged: item!.possiblyStale !== undefined, completeness: answer.completeness };
  },
  "compact Agent list of the possibly stale": (store, w) => {
    const answer = store.searchKnowledgeCompactForAgent({ projectRoot: w.root, possiblyStale: true });
    if (answer.outcome !== "knowledge") throw new Error(answer.outcome);
    return { flagged: answer.items.some(({ id }) => id === w.stale), completeness: answer.completeness };
  },
  "partial matches of an Agent's search": (store, w) => {
    const answer = store.searchKnowledgeForAgent({ projectRoot: w.root, q: "orchard ladder unheardof" });
    if (answer.outcome !== "knowledge") throw new Error(answer.outcome);
    const item = answer.relaxedMatches?.find(({ id }) => id === w.stale);
    return { flagged: item?.possiblyStale === true, completeness: answer.completeness };
  },
  "opened record": (store, w) => {
    const answer = store.getKnowledgeHistory({ projectRoot: w.root, knowledgeId: w.stale, view: "current" });
    if (answer.outcome !== "knowledge_current") throw new Error(answer.outcome);
    return { flagged: answer.knowledge.possiblyStale !== undefined, completeness: answer.completeness };
  },
  "opened record with its history": (store, w) => {
    const answer = store.getKnowledgeHistory({ projectRoot: w.root, knowledgeId: w.stale });
    if (answer.outcome !== "knowledge_history") throw new Error(answer.outcome);
    return { flagged: answer.knowledge.possiblyStale !== undefined, completeness: answer.completeness };
  },
  reminders: (store, w) => {
    const answer = store.getAttention({ kind: "knowledge", projectId: w.projectId });
    if (answer.outcome !== "attention") throw new Error(answer.outcome);
    const group = answer.groups.find(({ kind }) => kind === "knowledge")!;
    return {
      flagged: shownReminders(answer.items).some(({ sourceId }) => sourceId === w.stale),
      partial: group.state === "pending",
    };
  },
  context: (store, w) => {
    const answer = store.getContext(w.root, { task: "orchard ladder", paths: [PATH] });
    if (answer.outcome !== "context") throw new Error(answer.outcome);
    const items = [...answer.recentKnowledge, ...(answer.relevant?.knowledge ?? [])].filter(({ id }) => id === w.stale);
    expect(items.length).toBeGreaterThan(0);
    return { flagged: items.some((item) => item.possiblyStale), completeness: answer.completeness };
  },
  recall: (store, w) => {
    const answer = store.recall({ projectRoot: w.root, q: "orchard ladder", types: ["knowledge"] });
    if (answer.outcome !== "recall") throw new Error(answer.outcome);
    const item = answer.hits.find(({ id }) => id === w.stale);
    return { flagged: item?.possiblyStale === true, completeness: answer.completeness };
  },
};

/** What each state is made of, and whether the flags that are there are told in it. */
const STATES: Array<
  [string, "newer_version" | "rebuilding" | "behind" | "skipped", boolean, (w: World) => WorkIntelligenceStore]
> = [
  [
    "written by a newer app",
    "newer_version",
    false,
    ({ store, db }) => {
      withholdStaleness(db);
      return store;
    },
  ],
  [
    "being rebuilt",
    "rebuilding",
    false,
    ({ store, db }) => {
      runImmediateTransaction(db, () => resetProjection(db, SESSION_PATHS));
      return store;
    },
  ],
  [
    "behind, while another connection writes",
    "behind",
    false,
    ({ store, directory, later }) => {
      const other = new DatabaseSync(join(directory, "w.sqlite"));
      others.push(other);
      other.prepare("UPDATE sessions SET changed_files_json = '[]' WHERE id = ?").run(later.id);
      other.exec("BEGIN IMMEDIATE");
      return store;
    },
  ],
  [
    "behind, in an app that only reads",
    "behind",
    false,
    ({ db, directory, later }) => {
      db.prepare("UPDATE sessions SET changed_files_json = '[]' WHERE id = ?").run(later.id);
      const reading = readOnly(directory);
      others.push(reading);
      return reading;
    },
  ],
  [
    "without a Session that cannot be read",
    "skipped",
    true,
    ({ store, db, session }) => {
      const damaged = session(["docs/a.md"]).id;
      db.prepare("UPDATE sessions SET changed_files_json = '[7]' WHERE id = ?").run(damaged);
      buildProjections(store);
      return store;
    },
  ],
];

describe("a reader of what later work says", () => {
  it.each(Object.entries(READERS))("%s: flags the changed rule and calls the answer whole", (_, read) => {
    const w = world();
    const { flagged, completeness, partial } = read(w.store, w);
    expect([flagged, partial ?? false]).toEqual([true, false]);
    expect(JSON.stringify(completeness) ?? "").not.toContain("session_paths");
  });

  it.each(
    STATES.flatMap(([state, reason, told, enter]) =>
      Object.entries(READERS).map(([name, read]) => [name, state, reason, told, enter, read] as const),
    ),
  )("%s, %s: says so and guesses nothing", (_, __, reason, told, enter, read) => {
    const w = world();
    const store = enter(w);
    const { flagged, completeness, partial } = read(store, w);
    expect(flagged).toBe(told);
    if (partial === undefined) {
      // The search index can be behind as well, and be the one `projection` names.
      const named = completeness?.state === "pending" ? [completeness, ...(completeness.alsoPending ?? [])] : [];
      expect(named).toContainEqual(expect.objectContaining({ projection: SESSION_PATHS.name, reason }));
    } else expect(partial).toBe(true);
  });

  it("keeps nothing told without a Session that was passed over, whose rows can come at the same data revision", () => {
    const w = world();
    const revision = () => all(w.db, "SELECT data_revision FROM change_revisions");
    const { derive } = SESSION_PATHS;
    const passing = vi.spyOn(SESSION_PATHS, "derive").mockImplementation((db, owner) => {
      if (owner.id === w.later.id) throw new Error("Cannot be read.");
      return derive(db, owner);
    });
    const rebuild = () => {
      runImmediateTransaction(w.db, () => resetProjection(w.db, SESSION_PATHS));
      buildProjections(w.store);
    };
    rebuild();
    const before = revision();
    const list = () => READERS.list!(w.store, w);
    expect(list()).toMatchObject({ flagged: false, completeness: { reason: "skipped" } });
    passing.mockRestore();
    rebuild();
    expect(revision()).toEqual(before);
    expect(list()).toEqual({ flagged: true, completeness: undefined });
  });

  it("tells them in an app that only reads, once they are built", () => {
    const w = world();
    const reading = readOnly(w.directory);
    others.push(reading);
    for (const read of Object.values(READERS)) expect(read(reading, w).flagged).toBe(true);
  });

  it("follows another connection's write on the next read", () => {
    const w = world();
    const other = new DatabaseSync(join(w.directory, "w.sqlite"));
    others.push(other);
    const list = () => READERS.list!(w.store, w);
    expect(list().flagged).toBe(true);
    other.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(w.later.id);
    expect(list()).toEqual({ flagged: false, completeness: undefined });
    other.prepare("UPDATE sessions SET voided_at = NULL WHERE id = ?").run(w.later.id);
    expect(list()).toEqual({ flagged: true, completeness: undefined });
  });

  it.each(["searchKnowledge", "searchKnowledgeForAgent"] as const)(
    "%s: lists no rule as stale without the mark, wherever another connection confirms it during the read",
    (name) => {
      const seen = { marked: 0, left: 0 };
      for (let at = 0; ; at += 1) {
        const w = world();
        const other = new WorkIntelligenceStore(join(w.directory, "w.sqlite"));
        others.push(other);
        let statement = 0;
        const confirm = () => {
          if (statement++ !== at) return;
          other.finalizeSession({
            projectRoot: w.root,
            idempotencyKey: "applied",
            title: "Applied",
            summary: "Applied.",
            changedFiles: [],
            appliedKnowledgeIds: [w.stale],
            completedAt: "2031-02-01T00:00:00.000Z",
          });
          buildProjections(other);
        };
        const { value: answer } = withInterleavedCommits(w.db, confirm, { catchUp: () => undefined }, () =>
          w.store[name]({ projectRoot: w.root, possiblyStale: true }),
        );
        if (answer.outcome !== "knowledge") throw new Error(answer.outcome);
        expect(answer.items.filter((item) => !item.possiblyStale && !item.review)).toEqual([]);
        if (answer.items.length > 0) seen.marked += 1;
        else seen.left += 1;
        // The read ran fewer statements than the confirmation waited for: every place was tried.
        if (statement <= at) break;
      }
      expect(Math.min(seen.marked, seen.left)).toBeGreaterThan(0);
    },
  );

  it("no longer flags a rule confirmed after the change, and again after a newer one", () => {
    const w = world();
    const confirm = (completedAt: string) =>
      w.store.finalizeSession({
        projectRoot: w.root,
        idempotencyKey: `applied-${completedAt}`,
        title: "Applied",
        summary: "Applied.",
        changedFiles: [],
        appliedKnowledgeIds: [w.stale],
        completedAt,
      });
    expect(READERS.reminders!(w.store, w).flagged).toBe(true);
    confirm("2031-02-01T00:00:00.000Z");
    for (const read of Object.values(READERS)) expect(read(w.store, w).flagged).toBe(false);
    w.store.finalizeSession({
      projectRoot: w.root,
      idempotencyKey: "after",
      title: "After",
      summary: "After.",
      changedFiles: [PATH],
      completedAt: "2031-03-01T00:00:00.000Z",
    });
    for (const read of Object.values(READERS)) expect(read(w.store, w).flagged).toBe(true);
  });
});

describe("a finalize whose answer was lost", () => {
  it("is told the same when it is sent again, writes no fact, and leaves the lists right", () => {
    const w = world();
    const fresh = w.rule(["src/b.ts"]);
    w.store.requestKnowledgePageUpdate({ projectRoot: w.root, slug: "pitfalls" });
    const flagsOf = () => {
      const answer = w.store.searchKnowledge({ projectRoot: w.root });
      if (answer.outcome !== "knowledge") throw new Error(answer.outcome);
      expect(answer).not.toHaveProperty("completeness");
      return Object.fromEntries(answer.items.map(({ id, possiblyStale }) => [id, possiblyStale?.sessionId]));
    };
    // The store that is asked again holds answers of before the write.
    expect(flagsOf()).toEqual({ [w.stale]: w.later.id, [w.quiet]: undefined, [fresh]: undefined });
    const send = (store: WorkIntelligenceStore) => {
      const saved = store.finalizeSession({
        projectRoot: w.root,
        idempotencyKey: "lost",
        title: "Lost",
        summary: "Lost.",
        changedFiles: ["src/b.ts"],
        completedAt: "2031-02-01T00:00:00.000Z",
      });
      if (saved.outcome !== "finalized") throw new Error(saved.outcome);
      const { duplicate, session, knowledgePageMaintenanceHint: hint, knowledgeToReview: review } = saved;
      return { duplicate, id: session.id, hint, review };
    };
    const gone = new WorkIntelligenceStore(join(w.directory, "w.sqlite"));
    const lost = send(gone);
    gone.close();
    expect(lost).toMatchObject({ duplicate: false, hint: PAGE_WAITS_HINT, review: [{ id: fresh, path: "src/b.ts" }] });
    const committed = () => [factsFingerprint(w.db), all(w.db, "SELECT data_revision FROM change_revisions")];
    const before = committed();
    expect(send(w.store)).toEqual({ ...lost, duplicate: true });
    expect(committed()).toEqual(before);
    expect(flagsOf()).toEqual({ [w.stale]: w.later.id, [w.quiet]: undefined, [fresh]: lost.id });
  });
});

describe("index work that ends after a newer write", () => {
  const OLD = "2031-02-01T00:00:00.000Z";
  /** What the newer write does to the Sessions whose index work is still to do, and whether they are later work after it. */
  const NEWER: Array<[string, boolean, string]> = [
    ["voids them", false, "voided_at = '2031-03-01T00:00:00.000Z'"],
    ["dates them before the rule", false, "completed_at = '2020-01-01T00:00:00.000Z'"],
    ["takes the file from them", false, "changed_files_json = '[]'"],
    ["retitles them", true, "title = 'Newer'"],
  ];

  it.each(NEWER)("tells no reader what was true before it, one that %s", (_, flagged, newer) => {
    const w = world();
    const rule = w.rule(["src/b.ts"]);
    buildProjections(w.store);
    const worker = new DatabaseSync(join(w.directory, "w.sqlite"));
    const reading = readOnly(w.directory);
    others.push(worker, reading);
    const told = () => {
      const answer = reading.searchKnowledge({ projectRoot: w.root });
      if (answer.outcome !== "knowledge") throw new Error(answer.outcome);
      return { flag: answer.items.find(({ id }) => id === rule)!.possiblyStale, completeness: answer.completeness };
    };
    expect(told()).toEqual({ flag: undefined, completeness: undefined });
    const ids = [1, 2, 3].map(() => w.session(["docs/none.txt"]).id);
    buildProjections(w.store);
    // The facts alone, as a process that ends right after its commit leaves them.
    const change = w.db.prepare("UPDATE sessions SET changed_files_json = ?, completed_at = ? WHERE id = ?");
    for (const id of ids) change.run('["src/b.ts"]', OLD, id);
    w.db.exec("PRAGMA busy_timeout = 0");
    const { derive } = SESSION_PATHS;
    const slow = vi.spyOn(SESSION_PATHS, "derive").mockImplementation((db, owner) => {
      const derived = derive(db, owner);
      // Between what a slice works out and what it writes, no other write can come.
      if (db === worker) expect(() => change.run("[]", OLD, ids[0]!)).toThrow("database is locked");
      return derived;
    });
    slice(worker, SESSION_PATHS, "changes", 1);
    // The older work is done for one of them when the newer writes commit; the rest of it ends after them.
    w.db.prepare(`UPDATE sessions SET ${newer} WHERE id IN (?, ?, ?)`).run(...ids);
    let behind = 0;
    for (; told().completeness; behind += 1) {
      expect(told()).toEqual({ flag: undefined, completeness: expect.objectContaining({ reason: "behind" }) });
      expect(behind).toBeLessThan(20);
      slice(worker, SESSION_PATHS, "changes", 1);
    }
    expect(behind).toBeGreaterThan(1);
    expect(slow.mock.calls.filter(([db]) => db === worker).length).toBeGreaterThan(1);
    expect(told().flag?.sessionTitle).toBe(flagged ? "Newer" : undefined);
  });
});

describe("an answer without a flag", () => {
  it("says whether there was nothing, nobody asked, it cannot be told yet, it is a part or it failed", () => {
    const w = world();
    const list = (projectRoot: string, more = {}) => w.store.searchKnowledgeForAgent({ projectRoot, ...more });
    const bare = join(w.directory, "bare");
    mkdirSync(bare);
    // Not asked: nothing was read.
    const { id } = w.store.addProject("bare", bare);
    expect(list(bare)).toEqual(expect.objectContaining({ outcome: "skipped", projectStatus: "unregistered" }));
    expect(list(bare)).not.toHaveProperty("items");
    expect(list(bare)).not.toHaveProperty("completeness");
    // Whole and empty.
    w.store.updateProject(id, { status: "tracked" });
    buildProjections(w.store);
    expect(list(bare)).toMatchObject({ outcome: "knowledge", items: [], completeness: { state: "complete" } });
    // A part: there is more, and a way to it.
    expect(list(w.root, { limit: 1 })).toMatchObject({
      outcome: "knowledge",
      items: [expect.anything()],
      completeness: { state: "partial", reason: "page_limit", nextCursor: expect.any(String) },
    });
    // Not caught up: the rules are listed, and that none is flagged is not told as "none is stale".
    const restore = withholdStaleness(w.db);
    const behind = list(w.root);
    expect(behind).toMatchObject({ completeness: { state: "pending", projection: SESSION_PATHS.name } });
    expect("items" in behind && behind.items.map(({ possiblyStale }) => possiblyStale)).toEqual([undefined, undefined]);
    restore();
    expect(list(w.root)).toMatchObject({ completeness: { state: "complete" } });
  });

  it("of a context has a section for the task only when one was asked for", () => {
    const w = world();
    const asked = w.store.getContext(w.root, { paths: ["none/x.txt"] });
    expect(asked).toMatchObject({ outcome: "context", relevant: { confidence: "none" } });
    const unasked = w.store.getContext(w.root);
    expect(unasked).toMatchObject({ outcome: "context", completeness: { state: "complete" } });
    expect(unasked).not.toHaveProperty("relevant");
  });

  it.each(Object.entries(READERS))(
    "%s: says so when the flags cannot be read, and keeps nothing of it",
    (name, read) => {
      const w = world();
      const prepare = w.db.prepare.bind(w.db);
      const failing = vi.spyOn(w.db, "prepare").mockImplementation((sql) => {
        if (/\bknowledge_waiting\b/.test(sql)) throw new Error("Synthetic read failure.");
        return prepare(sql);
      });
      if (name === "reminders")
        // The other kinds are still told, so the group says it.
        expect(w.store.getAttention({ kind: "knowledge", projectId: w.projectId })).toMatchObject({
          items: [],
          groups: [{ kind: "knowledge", state: "failed" }],
        });
      else expect(() => read(w.store, w)).toThrow("Synthetic read failure.");
      failing.mockImplementation(prepare);
      expect(read(w.store, w).flagged).toBe(true);
    },
  );
});

describe("the later Sessions of records opened together", () => {
  it("are those each has alone, by its own baseline, found in one walk", () => {
    const w = world();
    const at = (row: { id: string }) =>
      (w.db.prepare("SELECT completed_at AS at FROM sessions WHERE id = ?").get(row.id) as { at: string }).at;
    const answered = w.rule([PATH]);
    // Answered in the very millisecond of the first change.
    w.db.prepare("UPDATE knowledge SET created_at = ? WHERE id = ?").run(at(w.later), answered);
    const next = w.session([PATH]);
    buildProjections(w.store);
    const { value, totals } = withReadProbe(w.db, () => laterChanges(w.db, [w.stale, answered]));
    const sessionsOf = (rule: string) => value.get(rule)!.map(({ id }) => id);
    expect([sessionsOf(w.stale), sessionsOf(answered)]).toEqual([[next.id, w.later.id], [next.id]]);
    const walks = [...totals.bySql].filter(([sql]) => sql.includes("idx_path_stats_newest"));
    expect(walks.map(([, { executions }]) => executions)).toEqual([1]);
  });

  it("count no broad change of the record's own Session", () => {
    const w = world();
    const broad = () => w.session([PATH, ...Array.from({ length: 20 }, (_, n) => `src/more-${n}.ts`)]).id;
    const rule = w.rule([PATH]);
    w.db.prepare("UPDATE knowledge SET session_id = ? WHERE id = ?").run(broad(), rule);
    buildProjections(w.store);
    expect(openedKnowledge(w.store, w.root, rule)).not.toHaveProperty("broadChangesSince");
    broad();
    expect(openedKnowledge(w.store, w.root, rule)).toMatchObject({ broadChangesSince: 1 });
  });
});

describe("the answer of a write to Knowledge", () => {
  it("tells the newest change alone, and that it could not when the read after the commit fails", () => {
    const w = world();
    const retitle = (title: string) => {
      const saved = w.store.updateKnowledge({ projectRoot: w.root, knowledgeId: w.stale, title }, "agent");
      if (saved.outcome !== "knowledge_updated") throw new Error(saved.outcome);
      return saved;
    };
    const told = retitle("Orchard ladders");
    expect(told).not.toHaveProperty("completeness");
    expect(told.knowledge.possiblyStale).toMatchObject({ sessionId: w.later.id });
    expect(told.knowledge.possiblyStale).not.toHaveProperty("sessionCount");
    const prepare = w.db.prepare.bind(w.db);
    vi.spyOn(w.db, "prepare").mockImplementation((sql) => {
      if (sql.includes("w.latest_walk_seq, s.id AS session_id")) throw new Error("Synthetic read failure.");
      return prepare(sql);
    });
    const untold = retitle("Orchard ladders again");
    expect(untold.completeness).toEqual({ state: "pending", projection: SESSION_PATHS.name, reason: "behind" });
    expect(untold.knowledge).toMatchObject({ title: "Orchard ladders again" });
    expect(untold.knowledge).not.toHaveProperty("possiblyStale");
  });
});

describe("the Knowledge a finalize puts in doubt", () => {
  it("is listed by that finalize alone, and never guessed without the path tables", () => {
    const w = world();
    expect(w.later).toMatchObject({ review: [{ id: w.stale, path: PATH }] });
    expect(w.later.truncated).toBeUndefined();
    expect(w.session([PATH]).review).toBeUndefined();
    const fresh = w.rule(["src/b.ts"]);
    const restore = withholdStaleness(w.db);
    expect(w.session(["src/b.ts"])).toMatchObject({ review: undefined, truncated: true });
    restore();
    expect(w.rule(["src/c.ts"])).not.toBe(fresh);
    expect(w.session(["src/c.ts"]).review).toHaveLength(1);
  });
});

describe("the statements that find what changed", () => {
  const statementsOf = ({ db }: World, read: () => unknown) => withReadProbe(db, read).totals.executions;

  it("are one more for each 500 paths that match, whatever the Sessions", () => {
    const w = world();
    const wide = w.rule(["src/wide/**"]);
    // At most 20 files of a Session count.
    const change = (from: number, to: number) => {
      for (let at = from; at < to; at += 20)
        w.session(Array.from({ length: Math.min(20, to - at) }, (_, i) => `src/wide/${at + i}.ts`));
      buildProjections(w.store);
      const found = laterChanges(w.db, [wide]).get(wide)!;
      expect(new Set(found.flatMap(({ paths }) => paths)).size).toBe(to);
      return statementsOf(w, () => laterChanges(w.db, [wide]));
    };
    const one = change(0, 1);
    expect([change(1, 500), change(500, 501), change(501, 1_000), change(1_000, 1_001)]).toEqual([
      one,
      one + 1,
      one + 1,
      one + 2,
    ]);
  });

  it("are the same for a list of rules, however many Sessions changed them last", () => {
    const w = world();
    const rules = Array.from({ length: 12 }, (_, i) => w.rule([`lib/${i}/**`]));
    rules.forEach((_, i) => w.session([`lib/${i}/b.ts`, `lib/${i}/a.ts`, "other.ts"]));
    buildProjections(w.store);
    const newest = newestChanges(w.db, rules);
    expect(rules.map((id) => newest.get(id)!.paths)).toEqual(rules.map((_, i) => [`lib/${i}/a.ts`, `lib/${i}/b.ts`]));
    expect(new Set([...newest.values()].map(({ sessionId }) => sessionId)).size).toBe(12);
    const few = statementsOf(w, () => newestChanges(w.db, rules.slice(0, 1)));
    expect(statementsOf(w, () => newestChanges(w.db, rules))).toBe(few);
  });

  it("find a path by any text it can have", () => {
    const w = world();
    const names = [
      'src/odd/"q".ts',
      "src/odd/b\\\\s.ts",
      "src/odd/\u{1f33f}.ts",
      "src/odd/caf\u00e9 $[1].ts",
      "src/odd/\tx.ts",
    ];
    const rule = w.rule(["src/odd/**"]);
    w.session(names);
    buildProjections(w.store);
    const held = all<{ key: string }>(w.db, "SELECT path_key AS key FROM path_stats WHERE path_key LIKE 'src/odd/%'");
    expect(held).toHaveLength(names.length);
    expect(laterChanges(w.db, [rule]).get(rule)![0]!.paths).toEqual(held.map(({ key }) => key).sort());
  });
});

describe("the breadth of what an answer flags", () => {
  /** More flagged rules than one section of a context shows, and a window a third of whose Sessions one of them covers. */
  function flaggedWorld() {
    const w = world();
    const rules = Array.from({ length: 12 }, (_, i) => w.rule([`lib/${i}/**`]));
    buildProjections(w.store);
    rules.forEach((_, i) => w.session([`lib/${i}/A.ts`, `lib/${i % 3}/b.ts`, `${w.root}/lib/0/c.ts`]));
    buildProjections(w.store);
    return { ...w, rules };
  }
  const FOCUSES = [
    {},
    { task: "orchard ladder" },
    { paths: ["lib/1/A.ts"] },
    { task: "orchard ladder", paths: ["lib/1/A.ts"] },
  ];
  const windowReads = (db: DatabaseSync, read: () => unknown) =>
    [...withReadProbe(db, read).totals.bySql]
      .filter(([sql]) => sql.startsWith("SELECT changed_files_json FROM sessions"))
      .reduce((sum, [, { executions }]) => sum + executions, 0);
  const contextOf = (w: World, focus = {}) => {
    const answer = w.store.getContext(w.root, focus);
    if (answer.outcome !== "context") throw new Error(answer.outcome);
    return { ...answer, clock: undefined };
  };
  const broadOf = (w: World) =>
    contextOf(w).recentKnowledge.flatMap(({ id, staleReason }) => (staleReason === "broad_applies_to" ? [id] : []));

  it("costs the first list after a change the same after one or twenty, for one rule or twelve, and later ones less", () => {
    const w = flaggedWorld();
    // As many flagged rules as the page has rows.
    const listed = (pageSize: number) => {
      const { totals } = withReadProbe(w.db, () => {
        const answer = w.store.searchKnowledge({ projectRoot: w.root, possiblyStale: true, pageSize });
        if (answer.outcome !== "knowledge") throw new Error(answer.outcome);
        expect(answer.items.filter(({ possiblyStale }) => possiblyStale)).toHaveLength(pageSize);
      });
      const flags = [...totals.bySql].filter(([sql]) => sql.includes("w.latest_walk_seq, s.id AS session_id"));
      return { all: totals.executions, flags: flags.reduce((sum, [, { executions }]) => sum + executions, 0) };
    };
    const costs = [1, 20].flatMap((writes) =>
      [1, 12].map((pageSize) => {
        for (let n = 0; n < writes; n += 1) w.session([`lib/${n % 12}/A.ts`]);
        buildProjections(w.store);
        return { first: listed(pageSize), next: listed(pageSize) };
      }),
    );
    expect(costs).toEqual(costs.map(() => costs[0]));
    const { first, next } = costs[0]!;
    expect([first.flags, next.flags]).toEqual([1, 0]);
    expect(next.all).toBeLessThan(first.all);
  });

  it("reads the project's newest Sessions once for the data as it is, whatever is read of it", () => {
    const w = flaggedWorld();
    const reads = () => FOCUSES.map((focus) => windowReads(w.db, () => w.store.getContext(w.root, focus)));
    expect(reads()).toEqual([1, 0, 0, 0]);
    expect(windowReads(w.db, () => w.store.searchKnowledge({ projectRoot: w.root }))).toBe(0);
    w.session(["lib/0/A.ts"]);
    buildProjections(w.store);
    expect(reads()).toEqual([1, 0, 0, 0]);
  });

  it("reads them once for the first page of a review, which takes the request in the same transaction", () => {
    const w = flaggedWorld();
    const review = (idempotencyKey: string) => {
      const asked = w.store.requestAgentReview({ projectRoot: w.root, idempotencyKey });
      if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
      let shown = 0;
      const reads = windowReads(w.db, () => {
        const page = w.store.getAgentReviewContext({ requestId: asked.request.id });
        if (page.outcome !== "agent_review_context") throw new Error(page.outcome);
        shown = page.items.length;
      });
      w.store.cancelAgentReviewRequest(asked.request.id);
      return { shown, reads };
    };
    const { shown, reads } = review("first");
    // The items of a page are read in batches, each twice the last.
    expect(shown).toBeGreaterThan(3);
    expect(reads).toBe(1);
    expect(review("second").reads).toBe(1);
  });

  it("is the same as read for each section", () => {
    const w = flaggedWorld();
    for (const focus of FOCUSES) {
      const shared = contextOf(w, focus);
      const unshared = [
        vi.spyOn(ReadScope.prototype, "mapOf").mockReturnValue(undefined),
        vi.spyOn(DataRevisionCache.prototype, "currentRevision").mockReturnValue(undefined),
      ];
      expect(windowReads(w.db, () => w.store.getContext(w.root, focus))).toBeGreaterThan(0);
      const each = contextOf(w, focus);
      for (const spy of unshared) spy.mockRestore();
      expect(JSON.stringify(shared)).toBe(JSON.stringify(each));
    }
    expect(broadOf(w).sort()).toEqual(w.rules.slice(0, 3).sort());
  });

  it("is of each project by itself", () => {
    const w = flaggedWorld();
    const other = join(w.directory, "other");
    mkdirSync(other);
    const { id } = w.store.addProject("other", other);
    w.store.updateProject(id, { status: "tracked" });
    const saved = w.store.recordKnowledge(
      {
        projectRoot: other,
        idempotencyKey: "other-rule",
        kind: "gotcha",
        title: "Meadow gate",
        body: "Meadow gate.",
        appliesTo: ["lib/0/**"],
      },
      "agent",
    );
    if (saved.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    w.store.finalizeSession({
      projectRoot: other,
      idempotencyKey: "other-session",
      title: "Meadow",
      summary: "Meadow.",
      changedFiles: ["lib/0/c.ts"],
      completedAt: "2031-02-01T00:00:00.000Z",
    });
    // As a list stored before the root was cut from it.
    w.db
      .prepare("UPDATE sessions SET changed_files_json = ? WHERE project_id = ?")
      .run(JSON.stringify([`${other}/lib/0/c.ts`]), id);
    buildProjections(w.store);
    const windows = new BreadthWindows(w.db);
    const asked = [...w.rules, saved.knowledge.id];
    const apart = newestChanges(w.db, asked);
    expect(apart.get(saved.knowledge.id)!.appliesToBreadth).toEqual({ share: 1, sessions: 1, windowLimit: 200 });
    expect([newestChanges(w.db, asked, windows), newestChanges(w.db, asked, windows)]).toEqual([apart, apart]);
    expect(windowReads(w.db, () => newestChanges(w.db, asked, windows))).toBe(0);
  });

  it("holds nothing for the next answer or for a write", () => {
    const w = flaggedWorld();
    expect(broadOf(w)).toHaveLength(3);
    for (let i = 0; i < 30; i += 1) w.session(["elsewhere.ts"]);
    const saved = w.store.recordKnowledge(
      {
        projectRoot: w.root,
        idempotencyKey: "after",
        kind: "gotcha",
        title: "Orchard after",
        body: "Orchard ladder.",
        appliesTo: ["elsewhere.ts"],
      },
      "agent",
    );
    expect(saved).toMatchObject({
      warnings: [expect.stringContaining("70% of this project's newest Sessions (43 compared")],
    });
    buildProjections(w.store);
    if (saved.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    // The first rule is no longer among the newest shown; what covered 5 of 13 Sessions covers 5 of 43.
    expect(broadOf(w)).toEqual([saved.knowledge.id]);
  });
});
