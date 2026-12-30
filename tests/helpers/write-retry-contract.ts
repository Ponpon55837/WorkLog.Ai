/*
 * What every write flow holds when it is cut off and sent again. For the k-th write step, k = 1, 2, ... until a call
 * finishes without reaching its k-th step:
 *
 *   the call is refused       =>  the database is as before it, and the same call sent again leaves and answers what one
 *                                 successful call leaves and answers
 *   a batch names failed items =>  it holds what the call without those items holds
 *   the call answers, its data committed, and only the work after the commit was cut off (`worksAfterCommit`)
 *                             =>  it holds what one successful call leaves, and `finishDeletion` finishes
 *   sent again once stored    =>  it writes the tables the flow names, none unless named
 *   other content, same key   =>  refused, nothing is written
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECTIONS, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { finishDeletion } from "../../packages/storage/src/projector/maintenance.js";
import { fingerprintConnection, type DatabaseFingerprint } from "./database-fingerprint.js";
import { holdClock } from "./held-clock.js";
import {
  atFixedTime,
  expectCaughtUpProjections,
  factsOf,
  factsWithoutIdsAndTimes,
  sweepSteps,
  TemplateDatabase,
} from "./retry-facts.js";
import { traceWrites } from "./traced-writes.js";
import { FAULTS, watchWrites, type Fault } from "./write-faults.js";
import type { Calls, Flow } from "./write-retry-flows.js";

const FIRST = Date.UTC(2031, 0, 1);
const AGAIN = FIRST + 60_000;

type Reply = { answer: Record<string, unknown> } | { refusedWith: unknown };

export class FlowBase extends TemplateDatabase {
  public readonly calls: Calls;
  public readonly flow: Flow;
  private readonly stores: WorkIntelligenceStore[] = [];

  public constructor(flow: Flow) {
    super("work-intelligence-write-retry-");
    this.flow = flow;
    vi.setSystemTime(FIRST - 60_000);
    const root = join(this.directory, "orchard");
    mkdirSync(root);
    const store = new WorkIntelligenceStore(this.template);
    try {
      const { id: projectId } = store.addProject("Fictional orchard", root);
      store.updateProject(projectId, { status: "tracked" });
      this.calls = flow.prepare({ store, root, projectId, directory: this.directory });
    } finally {
      store.close();
    }
  }

  public open(): WorkIntelligenceStore {
    return this.openAt(this.copy());
  }

  /** A store on a copy a test has already made. */
  public openAt(path: string): WorkIntelligenceStore {
    const store = new WorkIntelligenceStore(path, { backup: { directory: `${path}.backups` } });
    this.stores.push(store);
    return store;
  }

  public closeCopies(): void {
    for (const store of this.stores.splice(0)) store.close();
  }
}

async function replyOf(send: () => unknown): Promise<Reply> {
  try {
    const answer = JSON.stringify(await send()).replace(/copy-\d+/g, "copy");
    return { answer: JSON.parse(answer) as Record<string, unknown> };
  } catch (error) {
    return { refusedWith: (error as { code?: unknown }).code ?? (error as Error).message };
  }
}

const sendAt = (time: number, send: () => unknown) => atFixedTime(time, () => replyOf(send));

/** A resend that writes makes records of its own, so it takes random ids and not the first call's again. */
function sendLater(send: () => unknown): Promise<Reply> {
  vi.setSystemTime(AGAIN + 60_000);
  return replyOf(send);
}

const matcher = (wanted: Calls["again"]) => ("refusedWith" in wanted ? wanted : { answer: wanted });

/** What is stored, without the revision counters and stamps that follow the order of the writes. */
function contentOf(store: WorkIntelligenceStore): Record<string, string[]> {
  const { change_revisions: _revisions, ...tables } = factsWithoutIdsAndTimes(store);
  const stamp = /"(?:walk_seq|change_seq|content_seq|receipt_revision)":\d+/g;
  return Object.fromEntries(
    Object.entries(tables).map(([table, rows]) => [table, rows.map((row) => row.replace(stamp, "")).sort()]),
  );
}

const changedTables = (before: DatabaseFingerprint, after: DatabaseFingerprint) =>
  Object.keys(after).filter((table) => before[table]?.hash !== after[table]!.hash);

const failedItems = (answer: Record<string, unknown>) =>
  ((answer.failures ?? []) as Array<{ sessionId?: string; sourcePath?: string }>).map(
    (failure) => failure.sessionId ?? failure.sourcePath!,
  );

interface Success {
  reply: Reply;
  facts: DatabaseFingerprint;
  factsButQueue: DatabaseFingerprint;
  steps: readonly string[];
}

export function describeWriteRetries(flows: readonly Flow[]): void {
  describe.each(flows)("$name, cut off and sent again", (flow) => {
    let base: FlowBase;

    /** What one call, sent at `time` to a fresh copy, leaves and answers. */
    const succeed = async (time: number): Promise<Success> => {
      const store = base.open();
      const watched = watchWrites(store.databaseHandle);
      const reply = await sendAt(time, () => base.calls.send(store));
      expect(reply).toMatchObject({ answer: base.calls.stored });
      return {
        reply,
        facts: factsOf(store),
        factsButQueue: factsOf(store, { queue: false }),
        steps: watched.steps,
      };
    };

    const succeeded = async () => {
      const store = base.open();
      await sendAt(FIRST, () => base.calls.send(store));
      return store;
    };

    /** What the batch without `failed` leaves, ids and times aside. */
    const factsWithout = async (failed: readonly string[]) => {
      const { batch } = base.calls;
      const store = base.open();
      const kept = batch!.items.filter((item) => !failed.includes(item));
      await sendAt(FIRST, () => batch!.send(store, kept));
      return factsWithoutIdsAndTimes(store);
    };

    /** One fresh copy whose `step`-th write fails; false when the call had no such step. */
    const failAt = async (step: number, fault: Fault, once: Record<"first" | "again", Success>) => {
      const store = base.open();
      const db = store.databaseHandle;
      const before = fingerprintConnection(db);
      const watched = watchWrites(db, step, fault);
      const reply = await sendAt(FIRST, () => base.calls.send(store));
      if (!watched.fired) return false;
      const at = `${fault} at step ${step} of ${watched.steps.join(" | ")}: ${inspect(reply)}`;

      if ("refusedWith" in reply) {
        expect(fingerprintConnection(db), at).toEqual(before);
        expect(await sendAt(AGAIN, () => base.calls.send(store)), at).toEqual(once.again.reply);
        expect(factsOf(store), at).toEqual(once.again.facts);
      } else if (base.calls.batch && failedItems(reply.answer).length > 0) {
        expect(factsWithoutIdsAndTimes(store), at).toEqual(await factsWithout(failedItems(reply.answer)));
        expect(await sendLater(() => base.calls.send(store)), at).toMatchObject({
          answer: { failures: [] },
        });
        expect(contentOf(store), at).toEqual(contentOf(await succeeded()));
      } else {
        expect(flow.worksAfterCommit, at).toBe(true);
        expect(watched.steps.slice(0, step - 1), at).toContain("COMMIT");
        expect(reply, at).toMatchObject({ answer: base.calls.stored });
        // A cut-off cleanup leaves the file rewrite it owes on record; finishing the deletion pays it.
        expect(finishDeletion(db, PROJECTIONS), at).toBe(true);
        expect(factsOf(store, { queue: false }), at).toEqual(once.first.factsButQueue);
      }
      expectCaughtUpProjections(store);
      return true;
    };

    beforeAll(() => {
      holdClock();
      base = new FlowBase(flow);
      vi.useRealTimers();
    });
    afterAll(() => base.remove());
    beforeEach(() => {
      holdClock();
    });
    afterEach(() => {
      vi.useRealTimers();
      base.closeCopies();
    });

    it("counts every statement that changes rows as a write step", async () => {
      const store = base.open();
      const db = store.databaseHandle;
      let watched: ReturnType<typeof watchWrites> | undefined;
      const traced = await traceWrites(db, () => {
        watched = watchWrites(db);
        return sendAt(FIRST, () => base.calls.send(store));
      });
      expect(traced.untraced).toBe(0);
      expect(watched!.uncounted()).toBe(0);
      expect(traced.sql.length).toBeGreaterThan(0);
      const counted = [...watched!.steps];
      for (const sql of traced.sql) {
        expect(counted).toContain(sql);
        counted.splice(counted.indexOf(sql), 1);
      }
    });

    it.each(FAULTS)(
      "leaves nothing or everything when any write step fails (%s)",
      { timeout: 120_000 },
      async (fault) => {
        const once = { first: await succeed(FIRST), again: await succeed(AGAIN) };
        const failed = await sweepSteps(async (step) => {
          const reached = await failAt(step, fault, once);
          base.closeCopies();
          return reached;
        });
        expect(failed).toBe(once.first.steps.length);
      },
    );

    it("writes only what it names when the same call is sent again, its reply lost", async () => {
      const store = base.open();
      expect(await sendAt(FIRST, () => base.calls.send(store))).toMatchObject({ answer: base.calls.stored });
      const before = factsOf(store);
      expect(await sendLater(() => base.calls.send(store))).toMatchObject(matcher(base.calls.again));
      expect(changedTables(before, factsOf(store))).toEqual(base.calls.againWrites ?? []);
      expectCaughtUpProjections(store);
    });

    if (flow.keyed) {
      it("refuses other content under the same key, and writes nothing", async () => {
        const conflict = base.calls.conflict!;
        const store = base.open();
        await sendAt(FIRST, () => base.calls.send(store));
        const before = factsOf(store);
        expect(await sendLater(() => conflict.send(store))).toMatchObject({ answer: conflict.answers });
        expect(factsOf(store)).toEqual(before);
      });
    }
  });
}
