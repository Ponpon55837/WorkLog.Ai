/*
 *   Behind(submit) ⟹ Stored(submit) at the first call, whether the commits land before it or between its catch-up and
 *   its lock, as long as the commits end
 *   the catch-up cannot be written ⟹ the verdict says so at once, unless it is stored already
 *
 * A verdict rests on the index of what Sessions touched. Another process's Session puts that index behind, and the
 * verdict then has nothing to be checked against until it is caught up.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { databaseUnavailableReason } from "../../packages/storage/src/sqlite-errors.js";
import { buildProjections } from "../helpers/build-projections.js";
import { contradictDirectly } from "../helpers/doubt-knowledge.js";
import { UNWRITABLE } from "../helpers/unwritable.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A review of one record in doubt, and another process that stores Sessions of `files` files. */
function reviewed(files: number) {
  const base = makeTemporaryDirectory("work-intelligence-verdict-behind-");
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const projectRoot = join(base, "orchard");
  mkdirSync(projectRoot);
  const open = () => {
    const store = new WorkIntelligenceStore(join(base, "work.sqlite"));
    cleanups.push(() => store.close());
    return store;
  };
  const store = open();
  const db = store.databaseHandle;
  store.updateProject(store.addProject("Orchard", projectRoot).id, { status: "tracked" });
  const recorded = store.recordKnowledge(
    {
      projectRoot,
      idempotencyKey: "rule",
      kind: "pattern",
      title: "Water in the morning",
      body: "Water the fictional trees before noon.",
      // Without files to apply to, no later Session matters and the index is not asked.
      appliesTo: ["src/water/**"],
    },
    "agent",
  );
  if (!("knowledge" in recorded)) throw new Error("Expected a stored record.");
  const itemId = recorded.knowledge.id;
  contradictDirectly(store, db, projectRoot, itemId);
  buildProjections(store);
  const asked = store.requestAgentReview({ projectRoot, idempotencyKey: "review" });
  if (!("request" in asked)) throw new Error("Expected a request.");
  const requestId = asked.request.id;
  store.getAgentReviewContext({ requestId });

  const other = open();
  let stored = 0;
  const commit = () => {
    stored += 1;
    const changedFiles = Array.from({ length: files }, (_, file) => `src/area-${stored}/file-${file}.ts`);
    other.finalizeSession({
      projectRoot,
      idempotencyKey: `s-${stored}`,
      title: "Elsewhere",
      summary: "Fictional.",
      changedFiles,
    });
  };
  const submit = () =>
    store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId,
        idempotencyKey: "verdict",
        verdicts: [{ itemKind: "knowledge", itemId, verdict: "confirm", reason: "Still true of the orchard." }],
      }),
    );
  return { db, commit, submit };
}

const applied = { duplicate: false, results: [expect.objectContaining({ outcome: "applied" })] };

describe("a verdict whose index another process puts behind", () => {
  it.each([
    [1, 100],
    [1, 1_000],
    [10, 1_000],
  ])("is stored by the first call after %i Session(s) of %i files", (sessions, files) => {
    const { commit, submit } = reviewed(files);
    for (let n = 0; n < sessions; n += 1) commit();
    expect(submit()).toMatchObject(applied);
  });

  it.each([
    [1, 100],
    [1, 1_000],
    [10, 1_000],
  ])("is stored by the first call when %i Session(s) of %i files land just before its lock", (sessions, files) => {
    const { db, commit, submit } = reviewed(files);
    const exec = db.exec.bind(db);
    let left = sessions;
    // A catch-up never waits for the lock, so the transaction that does is the verdict's own.
    const waits = () => (db.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout > 0;
    db.exec = (sql) => {
      if (sql === "BEGIN IMMEDIATE" && left > 0 && waits()) {
        left -= 1;
        commit();
      }
      exec(sql);
    };
    expect(submit()).toMatchObject(applied);
    expect(left).toBe(0);
    expect(submit()).toMatchObject({ ...applied, duplicate: true });
  });

  it("says that the disk is full without trying for five seconds", () => {
    const { db, commit, submit } = reviewed(1_000);
    commit();
    const exec = db.exec.bind(db);
    let taken = 0;
    db.exec = (sql) => {
      if (sql === "BEGIN IMMEDIATE") taken += 1;
      exec(sql);
    };
    let thrown: unknown;
    try {
      UNWRITABLE.disk_full(db, submit);
    } catch (error) {
      thrown = error;
    }
    expect(databaseUnavailableReason(thrown)).toBe("disk_full");
    expect(taken).toBeLessThanOrEqual(3);
  });

  it("is answered on a full disk when it is stored already", () => {
    const { db, commit, submit } = reviewed(1_000);
    expect(submit()).toMatchObject(applied);
    commit();
    expect(UNWRITABLE.disk_full(db, submit)).toMatchObject({ ...applied, duplicate: true });
  });
});
