import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { announceLongWrite, databaseName, isLongWriteAnnounced } from "../../packages/storage/src/database-open.js";
import {
  DATABASE_BUSY_MESSAGE,
  databaseUnavailableMessage,
  databaseUnavailableReason,
  maintainDatabase,
  redactDatabase,
  SAVE_WAIT_MS,
  withWaitDeadline,
  type WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { oweFileRewrite } from "../../packages/storage/src/file-rewrite.js";
import { waitLeft } from "../../packages/storage/src/long-write.js";
import { LongWriteInProgressError } from "../../packages/storage/src/sqlite-errors.js";
import { busyTimeout, finalize, LongWriteWorld } from "../helpers/long-write.js";

/*
 * What another process sees of a long write (#659):
 *
 *   long(w) => U before the write lock, given back last
 *   wait(save) = busy and announced ? until min(the lock is free, D) : its connection's own wait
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

function failureOf(run: () => unknown): { error: unknown; ms: number } {
  const started = performance.now();
  try {
    run();
  } catch (error) {
    return { error, ms: performance.now() - started };
  }
  throw new Error("It did not fail.");
}

const count = (store: WorkIntelligenceStore): unknown =>
  store.databaseHandle.prepare("SELECT count(*) AS n FROM sessions").get()?.n;

describe("a save while another process writes for long", () => {
  it("outlasts its connection's own wait, and is saved once the long write ends", async () => {
    const { made, store, root } = world();
    busyTimeout(store.databaseHandle, 100);
    await made.worker({ type: "hold", announced: true, forMs: 1_500 });
    const started = performance.now();
    expect(finalize(store, root, "waited")).toMatchObject({ outcome: "finalized" });
    expect(performance.now() - started).toBeGreaterThan(1_000);
    expect(count(store)).toBe(1);
  });

  it("goes on at once when the process that announced it dies", async () => {
    const { made, store, root } = world();
    const holder = await made.worker({ type: "hold", announced: true });
    busyTimeout(store.databaseHandle, 50);
    expect(failureOf(() => withWaitDeadline(300, () => finalize(store, root, "refused"))).error).toBeInstanceOf(
      LongWriteInProgressError,
    );
    holder.child.kill("SIGKILL");
    await holder.exited;
    const started = performance.now();
    finalize(store, root, "after");
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("waits no longer than its own wait when nobody announced one", async () => {
    const { made, store, root } = world();
    busyTimeout(store.databaseHandle, 200);
    await made.worker({ type: "hold", announced: false });
    const { error, ms } = failureOf(() => finalize(store, root, "refused"));
    expect(error).not.toBeInstanceOf(LongWriteInProgressError);
    expect(databaseUnavailableReason(error)).toBe("busy");
    expect(databaseUnavailableMessage("busy", error)).toBe(DATABASE_BUSY_MESSAGE);
    expect(ms).toBeGreaterThan(150);
    expect(ms).toBeLessThan(2_000);
  });

  it("answers at its limit what is running and that the same key can be sent again, which saves one record", async () => {
    const { made, store, root } = world();
    const holder = await made.worker({ type: "hold", announced: true });
    const { error, ms } = failureOf(() => withWaitDeadline(700, () => finalize(store, root, "again")));
    expect(databaseUnavailableReason(error)).toBe("busy");
    const message = databaseUnavailableMessage("busy", error);
    expect(message).toBe(new LongWriteInProgressError().message);
    expect(message).toMatch(/升級.*刪除.*整理/);
    expect(message).toContain("idempotencyKey");
    expect(ms).toBeGreaterThan(600);
    expect(ms).toBeLessThan(2_000);

    holder.go();
    await holder.exited;
    finalize(store, root, "again");
    expect(finalize(store, root, "again")).toMatchObject({ duplicate: true });
    expect(count(store)).toBe(1);
  });

  it("shares one limit among everything it waits for, also after an await", async () => {
    const { made, store, root } = world();
    await made.worker({ type: "hold", announced: true });
    const started = performance.now();
    await withWaitDeadline(600, async () => {
      failureOf(() => finalize(store, root, "one"));
      await Promise.resolve();
      failureOf(() => finalize(store, root, "two"));
      // A limit inside another never moves it.
      withWaitDeadline(SAVE_WAIT_MS, () => failureOf(() => finalize(store, root, "three")));
      expect(waitLeft(SAVE_WAIT_MS)).toBe(0);
    });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(waitLeft(SAVE_WAIT_MS)).toBe(SAVE_WAIT_MS);
  });

  it("keeps the limit below what an Agent's client gives a call", () => {
    expect(SAVE_WAIT_MS).toBe(45_000);
  });

  it("gives its connection's own wait back after it", async () => {
    const { made, store, root } = world();
    const own = () => store.databaseHandle.prepare("PRAGMA busy_timeout").get()?.timeout;
    const before = own();
    await made.worker({ type: "hold", announced: true });
    failureOf(() => withWaitDeadline(200, () => finalize(store, root, "refused")));
    expect(own()).toBe(before);
  });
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
    const bundle = store.exportProjectData({ type: "all" });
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

  it("waits for another's announcement before it takes any lock, and says so at the limit", () => {
    const { made, store, id } = world();
    const other = announceLongWrite(made.databasePath, 0);
    const seen: string[] = [];
    const exec = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (this === store.databaseHandle) seen.push(sql);
      return exec.call(this, sql);
    });
    try {
      const { error } = failureOf(() => withWaitDeadline(300, () => store.deleteProject(id, "apiary")));
      expect(databaseUnavailableMessage("busy", error)).toBe(new LongWriteInProgressError().message);
      expect(seen.filter((sql) => sql.startsWith("BEGIN IMMEDIATE"))).toEqual([]);
    } finally {
      other?.close();
    }
    expect(store.getProjectById(id)).toBeDefined();
  });
});
