import { monitorEventLoopDelay } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  announceLongWrite,
  databaseName,
  DEFAULT_BUSY_TIMEOUT_MS,
  isLongWriteAnnounced,
} from "../../packages/storage/src/database-open.js";
import {
  DATABASE_BUSY_MESSAGE,
  databaseUnavailableMessage,
  databaseUnavailableReason,
  maintainDatabase,
  outwaitLongWrite,
  redactDatabase,
  SAVE_WAIT_MS,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { oweFileRewrite } from "../../packages/storage/src/file-rewrite.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { LongWriteInProgressError } from "../../packages/storage/src/sqlite-errors.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { busyTimeout, finalize, LongWriteWorld } from "../helpers/long-write.js";
import { everyProject } from "../helpers/every-project.js";
import { letPass } from "../helpers/waits.js";
import { eventually } from "../helpers/eventually.js";

/*
 * What another process sees of a long write (#659):
 *
 *   long(w) => U before the write lock, given back last
 *   wait(x) = repeat { probe; busy => sleep } until free, or t >= min(D', max(begun(x), last announced(x)) + B)
 *   D' = the request's entry + SAVE_WAIT_MS
 */

const worlds: LongWriteWorld[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const world of worlds.splice(0)) await world.dispose();
});

function world() {
  const made = new LongWriteWorld();
  worlds.push(made);
  const store = made.open();
  return { made, store, ...made.project(store, "apiary"), name: databaseName(made.databasePath) };
}

async function failureOf(run: () => unknown): Promise<{ error: unknown; ms: number }> {
  const started = performance.now();
  try {
    await run();
  } catch (error) {
    return { error, ms: performance.now() - started };
  }
  throw new Error("It did not fail.");
}

/** Milliseconds until `run` is over. */
async function timed(run: () => unknown): Promise<number> {
  const started = performance.now();
  await run();
  return performance.now() - started;
}

/** What a request that writes does: its entry, then the write. */
async function save(store: WorkIntelligenceStore, root: string, key: string, waitMs = SAVE_WAIT_MS) {
  return store.enterWrite(() => finalize(store, root, key), performance.now() + waitMs);
}

const count = (store: WorkIntelligenceStore): unknown =>
  store.databaseHandle.prepare("SELECT count(*) AS n FROM sessions").get()?.n;

describe("a save while another process writes for long", () => {
  it("outlasts its connection's own wait without holding the thread, and is saved once the long write ends", async () => {
    const { made, store, root } = world();
    busyTimeout(store.databaseHandle, 100);
    await made.worker({ type: "hold", announced: true, forMs: 2_500 });
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const started = performance.now();
    expect(await save(store, root, "waited")).toMatchObject({ outcome: "finalized" });
    delay.disable();
    expect(performance.now() - started).toBeGreaterThan(1_500);
    expect(delay.max / 1e6).toBeLessThan(1_000);
    expect(count(store)).toBe(1);
  });

  it("goes on at once when the process that announced it dies", async () => {
    const { made, store, root } = world();
    const holder = await made.worker({ type: "hold", announced: true });
    expect((await failureOf(() => save(store, root, "refused", 300))).error).toBeInstanceOf(LongWriteInProgressError);
    holder.child.kill("SIGKILL");
    await holder.exited;
    expect(await timed(() => save(store, root, "after"))).toBeLessThan(2_000);
  });

  it("waits B on a timer when nobody announced one, then answers busy without a second wait", async () => {
    const { made, store, root } = world();
    await made.worker({ type: "hold", announced: false });
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const { error, ms } = await failureOf(() => save(store, root, "refused"));
    delay.disable();
    expect(error).not.toBeInstanceOf(LongWriteInProgressError);
    expect(databaseUnavailableReason(error)).toBe("busy");
    expect(databaseUnavailableMessage("busy", error)).toBe(DATABASE_BUSY_MESSAGE);
    expect(ms).toBeGreaterThan(DEFAULT_BUSY_TIMEOUT_MS - 100);
    expect(ms).toBeLessThan(DEFAULT_BUSY_TIMEOUT_MS + 1_500);
    expect(delay.max / 1e6).toBeLessThan(1_000);
  }, 20_000);

  it("gives a write B of its own after the request waited longer than B to open the file", async () => {
    const { made, store, root } = world();
    await made.worker({ type: "hold", announced: false, forMs: 500 });
    const enteredTenSecondsAgo = SAVE_WAIT_MS - 10_000;
    expect(await save(store, root, "next", enteredTenSecondsAgo)).toMatchObject({ outcome: "finalized" });
  });

  it("gives no wait more than what is left of the request's time", async () => {
    const { made, store, root } = world();
    await made.worker({ type: "hold", announced: false });
    const { error, ms } = await failureOf(() => save(store, root, "late", 700));
    expect(error).not.toBeInstanceOf(LongWriteInProgressError);
    expect(databaseUnavailableReason(error)).toBe("busy");
    expect(ms).toBeGreaterThan(600);
    expect(ms).toBeLessThan(2_000);
  });

  /** Holds the write lock in this process; `announce` and `unannounce` say whether it is a long write. */
  function holding(databasePath: string) {
    let announcement: DatabaseSync | undefined;
    const db = new DatabaseSync(databasePath);
    db.exec("BEGIN IMMEDIATE");
    return {
      announce: () => (announcement = announceLongWrite(databasePath, 0)),
      unannounce: () => announcement?.close(),
      release: () => db.close(),
    };
  }

  const later = (ms: number, run: () => unknown) => setTimeout(run, ms);

  it("waits on for a long write that is announced while it waits", async () => {
    const { made, store, root } = world();
    const holder = holding(made.databasePath);
    later(2_000, holder.announce);
    later(DEFAULT_BUSY_TIMEOUT_MS + 1_000, () => {
      holder.release();
      holder.unannounce();
    });
    expect(await save(store, root, "announced later")).toMatchObject({ outcome: "finalized" });
  }, 20_000);

  it("does not refuse a late request because the long write it tried against ended before the next look", async () => {
    const { made } = world();
    const announcement = announceLongWrite(made.databasePath, 0);
    let ended = false;
    const attempt = () => {
      if (ended) return "saved";
      ended = true;
      announcement?.close();
      throw Object.assign(new Error("database is locked"), { errcode: 5 });
    };
    const begun = performance.now();
    vi.spyOn(performance, "now")
      .mockReturnValue(begun + DEFAULT_BUSY_TIMEOUT_MS)
      .mockReturnValueOnce(begun);
    expect(await outwaitLongWrite(made.databasePath, begun + SAVE_WAIT_MS, attempt)).toBe("saved");
  });

  // It was B since the wait began, so an announcement that went left at most the rest of it. B is for a wait nobody
  // explains, and the time announced was explained: counted, it left nothing for the short write after an upgrade.
  it("gives a lock left unannounced B from when the announcement went", async () => {
    const { made, store, root } = world();
    const holder = holding(made.databasePath);
    holder.announce();
    later(2_000, holder.unannounce);
    const { error, ms } = await failureOf(() => save(store, root, "left"));
    holder.release();
    expect(error).not.toBeInstanceOf(LongWriteInProgressError);
    expect(databaseUnavailableReason(error)).toBe("busy");
    expect(ms).toBeGreaterThan(2_000 + DEFAULT_BUSY_TIMEOUT_MS - 300);
    expect(ms).toBeLessThan(2_000 + DEFAULT_BUSY_TIMEOUT_MS + 1_500);
  }, 20_000);

  it("ends at the request's deadline while long writes are announced one after another", async () => {
    const { made, store, root } = world();
    const holder = holding(made.databasePath);
    holder.announce();
    const next = [2_000, 4_000, 6_000].map((ms) =>
      later(ms, () => {
        holder.unannounce();
        holder.announce();
      }),
    );
    const { error, ms } = await failureOf(() => save(store, root, "never free", 7_000));
    next.forEach(clearTimeout);
    holder.release();
    holder.unannounce();
    expect(error).toBeInstanceOf(LongWriteInProgressError);
    expect(ms).toBeGreaterThan(6_900);
    expect(ms).toBeLessThan(8_500);
  }, 20_000);

  it("outlasts a short write that follows a long one which ended after B", async () => {
    const { made, store, root } = world();
    const holder = holding(made.databasePath);
    holder.announce();
    later(DEFAULT_BUSY_TIMEOUT_MS + 500, holder.unannounce);
    later(DEFAULT_BUSY_TIMEOUT_MS + 1_000, holder.release);
    expect(await save(store, root, "after both")).toMatchObject({ outcome: "finalized" });
  }, 20_000);

  it("does not wait for a long write that is announced and has not locked the database, as in its backup", async () => {
    const { made, store, root } = world();
    const other = announceLongWrite(made.databasePath, 0);
    try {
      expect(other).toBeDefined();
      expect(await timed(() => save(store, root, "beside"))).toBeLessThan(1_000);
    } finally {
      other?.close();
    }
  });

  it("answers at its limit what is running and that the same key can be sent again, which saves one record", async () => {
    const { made, store, root } = world();
    const holder = await made.worker({ type: "hold", announced: true });
    const { error, ms } = await failureOf(() => save(store, root, "again", 700));
    expect(databaseUnavailableReason(error)).toBe("busy");
    const message = databaseUnavailableMessage("busy", error);
    expect(message).toBe(new LongWriteInProgressError().message);
    expect(message).toMatch(/升級.*刪除.*整理/);
    expect(message).toContain("idempotencyKey");
    expect(ms).toBeGreaterThan(600);
    expect(ms).toBeLessThan(2_000);

    holder.go();
    await holder.exited;
    await save(store, root, "again");
    expect(await save(store, root, "again")).toMatchObject({ duplicate: true });
    expect(count(store)).toBe(1);
  });

  it("gives each request its own limit", async () => {
    const { made, store, root } = world();
    await made.worker({ type: "hold", announced: true });
    const wait = () => failureOf(() => save(store, root, "late", 900));
    const first = wait();
    await letPass(500, "the first caller is waiting before two more ask");
    for (const { error, ms } of await Promise.all([first, wait(), wait()])) {
      expect(error).toBeInstanceOf(LongWriteInProgressError);
      expect(ms).toBeGreaterThan(800);
      expect(ms).toBeLessThan(1_400);
    }
  });

  it("keeps the limit, and one wait of a connection after it, below what an Agent's client gives a call", () => {
    expect(SAVE_WAIT_MS).toBe(45_000);
    expect(SAVE_WAIT_MS + DEFAULT_BUSY_TIMEOUT_MS).toBeLessThan(60_000);
  });

  it("runs a write whose wait is over without holding the thread for a lock, and saves it when the lock is free", async () => {
    const { made, store, root } = world();
    const holder = await made.worker({ type: "hold", announced: true });
    const late = (write: () => unknown) => store.enterWrite(write, performance.now() + 200);
    const held = await late(async () => {
      const { error, ms } = await failureOf(() => finalize(store, root, "held"));
      holder.go();
      await holder.exited;
      return { error, ms, saved: finalize(store, root, "freed") };
    });
    expect(held).toMatchObject({ error: expect.any(LongWriteInProgressError), saved: { outcome: "finalized" } });
    expect((held as { ms: number }).ms).toBeLessThan(1_000);
    expect(count(store)).toBe(1);
  });

  it("leaves its connection without a transaction and with the wait it had", async () => {
    const { made, store, root } = world();
    const own = () => store.databaseHandle.prepare("PRAGMA busy_timeout").get()?.timeout;
    const before = own();
    await store.enterWrite(() => undefined);
    expect(store.databaseHandle.isTransaction).toBe(false);
    await made.worker({ type: "hold", announced: true });
    await failureOf(() => save(store, root, "refused", 200));
    expect(store.databaseHandle.isTransaction).toBe(false);
    expect(own()).toBe(before);
  });

  it("asks nothing of a connection in a transaction, one that only reads, or a database in memory", async () => {
    const { made, store } = world();
    const reader = new WorkIntelligenceStore(made.databasePath, {
      mode: "read-only",
      expectedSchemaVersion: LATEST_SCHEMA_VERSION,
    });
    const memory = new WorkIntelligenceStore(":memory:");
    await made.worker({ type: "hold", announced: true, forMs: 3_000 });
    try {
      expect(await timed(() => reader.enterWrite(() => undefined))).toBeLessThan(1_000);
      expect(await timed(() => memory.enterWrite(() => undefined))).toBeLessThan(1_000);
    } finally {
      reader.close();
      memory.close();
    }
    const db = store.databaseHandle;
    await eventually(() => runImmediateTransaction(db, () => undefined));
    let entered: Promise<void> | undefined;
    const statements = vi.spyOn(DatabaseSync.prototype, "exec");
    runImmediateTransaction(db, () => {
      statements.mockClear();
      entered = store.enterWrite(() => undefined);
      expect(statements).not.toHaveBeenCalled();
    });
    await entered;
  }, 20_000);
});

describe("the order of a long write's two locks", () => {
  /** Whether the write was announced at each statement of `statements`, seen from another connection. */
  function watched(databasePath: string, run: () => unknown): Array<[string, boolean]> {
    const name = databaseName(databasePath);
    const seen: Array<[string, boolean]> = [];
    const exec = DatabaseSync.prototype.exec;
    let looking = false;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (!looking && this.location()?.endsWith("work-intelligence.sqlite")) {
        looking = true;
        seen.push([sql, isLongWriteAnnounced(name)]);
        looking = false;
      }
      return exec.call(this, sql);
    });
    run();
    vi.restoreAllMocks();
    return seen;
  }

  type Write = (store: WorkIntelligenceStore, ids: { project: string; session: string; page: string }) => unknown;

  function makePage(store: WorkIntelligenceStore, projectRoot: string): string {
    const page = { slug: "custom-page", title: "Custom page", question: "How?" };
    const requested = store.requestKnowledgePageUpdate({ projectRoot, ...page });
    if (requested.outcome !== "knowledge_page_update_requested") throw new Error(requested.outcome);
    return requested.page.id;
  }

  it.each<[string, Write]>([
    ["a project's deletion", (store, { project }) => store.deleteProject(project, "apiary")],
    ["a Session's deletion", (store, { session }) => store.deleteSession(session)],
    ["a Knowledge page's deletion", (store, { page }) => store.deleteKnowledgePage(page)],
    ["what a deletion left owed", (store) => store.finishOwedDeletion()],
  ])("announces %s before the write lock and until its last write", (_name, write) => {
    const { made, store, id, root, name } = world();
    const session = finalize(store, root, "one").session.id;
    const page = makePage(store, root);
    store.setSessionVoid({ sessionId: session, voided: true, reason: "Synthetic." });
    oweFileRewrite(store.databaseHandle);
    const seen = watched(made.databasePath, () => write(store, { project: id, session, page })).filter(([sql]) =>
      /^BEGIN|^COMMIT|^VACUUM/.test(sql),
    );
    expect(seen.map(([sql]) => sql)).toContain("VACUUM");
    const first = seen.findIndex(([sql]) => sql === "BEGIN IMMEDIATE");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(seen.slice(first).filter(([, announced]) => !announced)).toEqual([]);
    expect(isLongWriteAnnounced(name)).toBe(false);
  });

  it("announces an import before its backup and until it is written", () => {
    const { made, store, id, root } = world();
    finalize(store, root, "one");
    const bundle = store.exportProjectData(everyProject(store));
    store.deleteProject(id, "apiary");
    const seen = watched(made.databasePath, () => store.importProjectData({ bundle, remap: [] }));
    const [began, ...after] = seen.slice(seen.findIndex(([sql]) => sql === "BEGIN IMMEDIATE"));
    expect(began).toEqual(["BEGIN IMMEDIATE", true]);
    expect(after.find(([sql]) => sql === "COMMIT")).toEqual(["COMMIT", true]);
  });

  it.each<[string, (databasePath: string, directory: string) => unknown]>([
    ["a maintenance", (databasePath, directory) => maintainDatabase({ databasePath, backup: { directory } })],
    ["a masking", (databasePath, directory) => redactDatabase({ databasePath, apply: true, backup: { directory } })],
  ])("announces %s from its exclusive lock until it closes", (_name, write) => {
    const { made, store, root, name } = world();
    finalize(store, root, "one", `password=${"synthetic".repeat(3)}`);
    made.close(store);
    const seen = watched(made.databasePath, () => write(made.databasePath, made.backupDirectory));
    const first = seen.findIndex(([sql]) => sql.endsWith("BEGIN EXCLUSIVE"));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(seen.slice(first).filter(([, announced]) => !announced)).toEqual([]);
    expect(isLongWriteAnnounced(name)).toBe(false);
  });

  it("does not announce an ordinary save", () => {
    const { made, store, root } = world();
    const seen = watched(made.databasePath, () => finalize(store, root, "one"));
    expect(seen.filter(([, announced]) => announced)).toEqual([]);
  });

  it("gives the announcement back when the write fails", () => {
    const { store, name } = world();
    expect(() => store.deleteProject("missing", "apiary")).toThrow();
    expect(isLongWriteAnnounced(name)).toBe(false);
  });

  it("waits for another's announcement as its connection does, before it takes any lock, and says so", async () => {
    const { made, store, id } = world();
    const other = announceLongWrite(made.databasePath, 0);
    const seen: string[] = [];
    const exec = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (this === store.databaseHandle) seen.push(sql);
      return exec.call(this, sql);
    });
    try {
      const { error, ms } = await failureOf(() => store.deleteProject(id, "apiary"));
      expect(ms).toBeGreaterThan(DEFAULT_BUSY_TIMEOUT_MS - 500);
      expect(ms).toBeLessThan(DEFAULT_BUSY_TIMEOUT_MS + 2_000);
      expect(databaseUnavailableMessage("busy", error)).toBe(new LongWriteInProgressError().message);
      expect(seen.filter((sql) => sql.startsWith("BEGIN IMMEDIATE"))).toEqual([]);
    } finally {
      other?.close();
    }
    expect(store.getProjectById(id)).toBeDefined();
  }, 20_000);
});
