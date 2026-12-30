import { DatabaseSync } from "node:sqlite";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import { describeFinalizeRetries, type Entry } from "../helpers/finalize-retry-contract.js";
import { RetryBase, SHAPES } from "../helpers/finalize-retry-world.js";
import { BarrierSandbox, REPOSITORY_ROOT } from "../helpers/old-writer-barrier.js";
import { expectProjectionsMatchFacts } from "../helpers/projection-truth.js";
import { factsOf, factsWithoutIdsAndTimes } from "../helpers/retry-facts.js";

const HELD_WORKER = join(REPOSITORY_ROOT, "tests/helpers/finalize-held-at-commit.ts");
/** Rows this long do not fit in the free part of the pages in use, so storing them asks the disk for room. */
const LONGER_THAN_A_PAGE = "Fictional words. ".repeat(1_000);

async function openEntry(databasePath: string): Promise<Entry> {
  const store = new WorkIntelligenceStore(databasePath);
  return {
    store,
    send: async (input) => {
      try {
        return { answer: { ...store.finalizeSession(input) } };
      } catch (refused) {
        return { refused };
      }
    },
    close: async () => store.close(),
  };
}

describeFinalizeRetries("the store", openEntry);

describe("a finalize without the parts only the store lets a caller leave out", () => {
  it("answers the follow-ups for the missing parts again, and writes nothing", async () => {
    const base = new RetryBase();
    const { store, send, close } = await openEntry(base.copy());
    try {
      const { projectRoot, idempotencyKey, title, summary } = base.requests.minimal;
      const bare = { projectRoot, idempotencyKey, title, summary };
      const first = await send(bare);
      const required = { required: true };
      expect(first).toMatchObject({
        answer: { verificationFollowUp: required, changedFilesFollowUp: required, workSummaryFollowUp: required },
      });
      const before = factsOf(store);

      expect(await send(bare)).toEqual({ answer: { ...("answer" in first && first.answer), duplicate: true } });
      expect(factsOf(store)).toEqual(before);
    } finally {
      await close();
      base.remove();
    }
  });
});

describe("a finalize that meets the real failure", () => {
  let base: RetryBase;
  const stores: WorkIntelligenceStore[] = [];
  const sandboxes: BarrierSandbox[] = [];

  const openStore = (path: string) => {
    const store = new WorkIntelligenceStore(path);
    stores.push(store);
    return store;
  };

  beforeAll(() => {
    base = new RetryBase();
  });
  afterEach(async () => {
    for (const store of stores.splice(0)) store.close();
    for (const sandbox of sandboxes.splice(0)) {
      await sandbox.stopAll();
      rmSync(sandbox.root, { recursive: true, force: true });
    }
  });
  afterAll(() => base.remove());

  it.each(SHAPES)("stores nothing until the disk has room for all of it (%s)", (shape) => {
    const store = openStore(base.copy());
    const db = store.databaseHandle;
    const input = { ...base.requests[shape], summary: LONGER_THAN_A_PAGE };
    const once = openStore(base.copy());
    once.finalizeSession(input);
    const before = fingerprintConnection(db);
    const { page_count: pages } = db.prepare("PRAGMA page_count").get() as { page_count: number };
    const tryWith = (spare: number) => {
      db.exec(`PRAGMA max_page_count = ${pages + spare}`);
      try {
        return store.finalizeSession(input);
      } catch (error) {
        expect(error).toMatchObject({ errcode: 13 });
        expect(fingerprintConnection(db)).toEqual(before);
        return undefined;
      }
    };

    let spare = 0;
    let result = tryWith(spare);
    while (!result) result = tryWith((spare += 1));

    expect(spare).toBeGreaterThan(0);
    expect(result).toMatchObject({ outcome: "finalized", duplicate: false });
    db.exec("PRAGMA max_page_count = 1000000");
    expect(factsWithoutIdsAndTimes(store)).toEqual(factsWithoutIdsAndTimes(once));
  });

  it("stores nothing while another connection holds the write lock, and all of it afterwards", () => {
    const path = base.copy();
    const store = openStore(path);
    store.databaseHandle.exec("PRAGMA busy_timeout = 0");
    const before = fingerprintConnection(store.databaseHandle);
    const holder = new DatabaseSync(path);
    try {
      holder.exec("BEGIN IMMEDIATE");
      expect(() => store.finalizeSession(base.requests.whole)).toThrow(/locked/);
      expect(fingerprintConnection(store.databaseHandle)).toEqual(before);
      holder.exec("ROLLBACK");
    } finally {
      holder.close();
    }
    expect(store.finalizeSession(base.requests.whole)).toMatchObject({ outcome: "finalized", duplicate: false });
  });

  describe.each(SHAPES)("in a process killed at its COMMIT (%s)", (shape) => {
    /** The database file a killed process leaves, opened again. */
    const killedAt = async (side: "before" | "after") => {
      const path = base.copy();
      const sandbox = new BarrierSandbox();
      sandboxes.push(sandbox);
      const worker = sandbox.spawnIpc(HELD_WORKER, [path, side, JSON.stringify(base.requests[shape])]);
      await worker.waitFor("held");
      worker.markKilled();
      worker.child.kill("SIGKILL");
      await worker.exited;
      return openStore(path);
    };
    const untouched = () => factsOf(openStore(base.copy()));
    const onceStored = () => {
      const store = openStore(base.copy());
      store.finalizeSession(base.requests[shape]);
      return factsWithoutIdsAndTimes(store);
    };

    it("holds nothing of a call that had not committed, and stores it once when it is sent again", async () => {
      const store = await killedAt("before");
      expect(factsOf(store)).toEqual(untouched());

      expect(store.finalizeSession(base.requests[shape])).toMatchObject({ outcome: "finalized", duplicate: false });
      expect(factsWithoutIdsAndTimes(store)).toEqual(onceStored());
    });

    it("holds all of a call that had committed, and writes nothing when it is sent again", async () => {
      const store = await killedAt("after");
      expect(factsWithoutIdsAndTimes(store)).toEqual(onceStored());
      const before = factsOf(store);

      expect(store.finalizeSession(base.requests[shape])).toMatchObject({ outcome: "finalized", duplicate: true });
      expect(factsOf(store)).toEqual(before);
      buildProjections(store);
      expectProjectionsMatchFacts(store.databaseHandle);
    });
  });
});
