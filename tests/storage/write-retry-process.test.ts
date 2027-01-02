import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PROJECTIONS, type WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { finishDeletion } from "../../packages/storage/src/projector/maintenance.js";
import { BarrierSandbox, REPOSITORY_ROOT, type Waiter } from "../helpers/old-writer-barrier.js";
import { expectCaughtUpProjections, factsOf, factsWithoutIdsAndTimes } from "../helpers/retry-facts.js";
import { watchWrites } from "../helpers/write-faults.js";
import { FlowBase } from "../helpers/write-retry-contract.js";
import { DELETION_FLOWS, WRITE_FLOWS } from "../helpers/write-retry-flows.js";
import { REVIEW_FLOWS } from "../helpers/write-retry-flows-reviews.js";
import type { RecordedCall } from "../helpers/write-retry-worker.js";
import { letPass } from "../helpers/waits.js";

const WORKER = join(REPOSITORY_ROOT, "tests/helpers/write-retry-worker.ts");
const RUNS = 20;
const PARALLEL = 4;

const flowNamed = (name: string) => [...WRITE_FLOWS, ...DELETION_FLOWS, ...REVIEW_FLOWS].find((f) => f.name === name)!;

/** The store method a flow calls, and with what, without calling it. */
function recordedCall(base: FlowBase): RecordedCall {
  let recorded: RecordedCall | undefined;
  const recorder = new Proxy({} as WorkIntelligenceStore, {
    get:
      (_target, method: string) =>
      (...args: unknown[]) =>
        (recorded = { method, args }),
  });
  void base.calls.send(recorder);
  return recorded!;
}

function prepared(name: string): { base: FlowBase; call: RecordedCall } {
  vi.useFakeTimers({ toFake: ["Date"] });
  const base = new FlowBase(flowNamed(name));
  vi.useRealTimers();
  return { base, call: recordedCall(base) };
}

const sandbox = new BarrierSandbox();
const bases: FlowBase[] = [];

afterEach(() => {
  for (const base of bases) base.closeCopies();
});

afterAll(async () => {
  await sandbox.stopAll();
  for (const base of bases) base.remove();
});

describe.each(["record a rule", "save an editor's edits", "delete a Session"])(
  "%s, in a process killed after a write step",
  (name) => {
    it(`holds nothing or everything, and one successful call once it is sent again (${RUNS} kills)`, async () => {
      const { base, call } = prepared(name);
      bases.push(base);
      const once = base.open();
      const watched = watchWrites(once.databaseHandle);
      await base.calls.send(once);
      const steps = watched.steps.length;
      const commit = watched.steps.indexOf("COMMIT") + 1;
      const onceFacts = factsWithoutIdsAndTimes(once);
      const untouched = factsOf(base.open());
      // Every step in turn, or evenly spread from the first to the last when there are more than the runs.
      const killSteps = Array.from({ length: RUNS }, (_, run) =>
        steps <= RUNS ? (run % steps) + 1 : 1 + Math.round((run * (steps - 1)) / (RUNS - 1)),
      );
      expect(killSteps.some((step) => step < commit)).toBe(true);
      expect(killSteps.some((step) => step >= commit)).toBe(true);

      const killedAt = async (step: number) => {
        const path = base.copy();
        const worker = sandbox.spawnIpc(WORKER, [path, call.method, JSON.stringify(call.args), String(step)]);
        await worker.waitFor("held");
        worker.markKilled();
        worker.child.kill("SIGKILL");
        await worker.exited;

        const store = base.openAt(path);
        const at = `killed after step ${step} of ${watched.steps.join(" | ")}`;
        if (step < commit) {
          expect(factsOf(store), at).toEqual(untouched);
          expect(await base.calls.send(store), at).toMatchObject(base.calls.stored);
        } else {
          if (base.flow.writesAfterCommit) expect(finishDeletion(store.databaseHandle, PROJECTIONS), at).toBe(true);
          expect(factsWithoutIdsAndTimes(store), at).toEqual(onceFacts);
          const again = base.calls.again;
          if ("refusedWith" in again)
            expect(() => base.calls.send(store), at).toThrow(expect.objectContaining({ code: again.refusedWith }));
          else expect(await base.calls.send(store), at).toMatchObject(again);
        }
        expect(factsWithoutIdsAndTimes(store), at).toEqual(onceFacts);
        expect(store.databaseHandle.prepare("PRAGMA integrity_check").get(), at).toEqual({ integrity_check: "ok" });
        expectCaughtUpProjections(store);
      };
      for (let run = 0; run < RUNS; run += PARALLEL)
        await Promise.all(killSteps.slice(run, run + PARALLEL).map(killedAt));
    }, 60_000);
  },
);

describe("two processes that send one key at once", () => {
  let workers: Waiter[];

  beforeAll(() => {
    workers = [sandbox.spawnIpc(WORKER), sandbox.spawnIpc(WORKER)];
  });

  const answered = (type: string) =>
    Promise.all(workers.map((worker) => worker.waitFor<{ type: string; answer: unknown }>(type)));
  const each = (type: string, message: Record<string, unknown>) => {
    for (const worker of workers) worker.send(message);
    return answered(type);
  };

  it.each(["record a rule", "save an editor's edits", "submit cleanup proposals"])(
    `%s: one stores it, the other is answered as a resend (${RUNS} races)`,
    async (name) => {
      const { base, call } = prepared(name);
      bases.push(base);
      const once = base.open();
      await base.calls.send(once);
      const onceFacts = factsWithoutIdsAndTimes(once);

      for (let run = 0; run < RUNS; run += 1) {
        const path = base.copy();
        await each("ready", { type: "open", path });
        // Both wait for this lock inside their call, so neither has seen what the other stores when it starts.
        const holder = new DatabaseSync(path);
        holder.exec("BEGIN IMMEDIATE");
        await each("calling", { type: "send", ...call });
        await letPass(20, "both calls have reached the lock, which a blocked process cannot report");
        holder.exec("ROLLBACK");
        holder.close();
        const replies = await answered("answered");
        await each("closed", { type: "close" });

        const answers = replies.map((reply) => reply.answer) as Array<{ duplicate: boolean }>;
        answers.sort((a, b) => Number(a.duplicate) - Number(b.duplicate));
        expect(answers, `race ${run}`).toMatchObject([base.calls.stored, base.calls.again]);
        const store = base.openAt(path);
        expect(factsWithoutIdsAndTimes(store), `race ${run}`).toEqual(onceFacts);
      }
    },
    60_000,
  );
});
