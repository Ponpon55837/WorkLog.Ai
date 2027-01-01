// What a person wrote, with the marks that say whose a text is, is stored in one transaction (#747): a process killed
// in the middle leaves all of a write or none of it, and of two processes that write at once each judges what the other
// has left.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { readTextMarks } from "../../packages/storage/src/replaced-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox, REPOSITORY_ROOT, type Waiter } from "../helpers/old-writer-barrier.js";
import { watchWrites } from "../helpers/write-faults.js";
import type { RecordedCall } from "../helpers/write-retry-worker.js";
import { letPass } from "../helpers/waits.js";

const WORKER = join(REPOSITORY_ROOT, "tests/helpers/write-retry-worker.ts");
const RACES = 20;

const sandbox = new BarrierSandbox();
const opened: WorkIntelligenceStore[] = [];
const openAt = (path: string) => {
  const store = new WorkIntelligenceStore(path, { backup: { directory: `${path}.backups` } });
  opened.push(store);
  return store;
};
afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});
afterAll(() => sandbox.stopAll());

let base: string;
let sessionId: string;
let copies = 0;
/** A database of its own whose Session an Agent wrote and a person then changed. */
const copy = () => {
  const path = join(sandbox.root, `copy-${(copies += 1)}.sqlite`);
  copyFileSync(base, path);
  return path;
};

beforeAll(() => {
  base = join(sandbox.root, "base.sqlite");
  const store = new WorkIntelligenceStore(base, { backup: { directory: `${base}.backups` } });
  const project = store.addProject("Orchard", sandbox.projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const saved = store.finalizeSession({
    projectRoot: sandbox.projectRoot,
    idempotencyKey: "work",
    title: "Agent title",
    summary: "Agent summary",
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  sessionId = saved.session.id;
  store.updateSessionSummary({ sessionId, idempotencyKey: "person", summary: "HUMAN one" }, "web");
  store.databaseHandle.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  store.close();
});

const summaryCall = (key: string, summary: string, source: "agent" | "web"): RecordedCall => ({
  method: "updateSessionSummary",
  args: [{ sessionId, idempotencyKey: key, summary }, source],
});
const send = (store: WorkIntelligenceStore, { args }: RecordedCall) =>
  store.updateSessionSummary(...(args as Parameters<WorkIntelligenceStore["updateSessionSummary"]>));

/** The summary, whose it is said to be, and the texts its history keeps. */
function held({ databaseHandle: db }: WorkIntelligenceStore) {
  const row = db.prepare("SELECT summary FROM sessions WHERE id = ?").get(sessionId) as { summary: string };
  const kept = db
    .prepare(
      `SELECT json_extract(details_json, '$.previous') AS text FROM work_events
       WHERE session_id = ? AND json_extract(details_json, '$.field') = 'summary' ORDER BY occurred_at, id`,
    )
    .all(sessionId) as Array<{ text: string }>;
  return {
    summary: row.summary,
    agents: readTextMarks(db, sessionId).summary !== undefined,
    kept: kept.map(({ text }) => text),
  };
}

const TOLD = { replaced: [{ field: "summary" }] };

describe("an Agent's write over a person's summary, in a process killed after a write step", () => {
  it("holds nothing or everything, and is told when it is sent again", async () => {
    const call = summaryCall("agent", "Agent again", "agent");
    const before = { summary: "HUMAN one", agents: false, kept: [] };
    const after = { summary: "Agent again", agents: true, kept: ["HUMAN one"] };
    const once = openAt(copy());
    expect(held(once)).toEqual(before);
    const { steps } = watchWrites(once.databaseHandle);
    expect(send(once, call)).toMatchObject(TOLD);
    expect(held(once)).toEqual(after);
    const commit = steps.indexOf("COMMIT") + 1;
    expect(commit).toBeGreaterThan(3);

    for (let step = 1; step <= commit; step += 1) {
      const path = copy();
      const worker = sandbox.spawnIpc(WORKER, [path, call.method, JSON.stringify(call.args), String(step)]);
      await worker.waitFor("held");
      worker.markKilled();
      worker.child.kill("SIGKILL");
      await worker.exited;

      const store = openAt(path);
      expect(held(store), steps[step - 1]).toEqual(step < commit ? before : after);
      expect(send(store, call), steps[step - 1]).toMatchObject(TOLD);
      expect(held(store), steps[step - 1]).toEqual(after);
    }
  }, 120_000);
});

describe("a person and an Agent that write one summary at once, in two processes", () => {
  let workers: Waiter[];
  beforeAll(() => void (workers = [sandbox.spawnIpc(WORKER), sandbox.spawnIpc(WORKER)]));

  const answered = (type: string) =>
    Promise.all(workers.map((worker) => worker.waitFor<{ type: string; answer: { replaced?: unknown } }>(type)));

  it(`keep every text of the person, whichever is first (${RACES} races)`, async () => {
    for (let run = 0; run < RACES; run += 1) {
      const path = copy();
      for (const worker of workers) worker.send({ type: "open", path });
      await answered("ready");
      // Both wait for this lock inside their call, so neither has seen what the other stores when it starts.
      const holder = new DatabaseSync(path);
      holder.exec("BEGIN IMMEDIATE");
      const calls = [summaryCall("agent", "Agent again", "agent"), summaryCall("later", "HUMAN two", "web")];
      // Each gets the lead by turns; the lock decides.
      const order = run % 2 === 0 ? [0, 1] : [1, 0];
      for (const at of order) {
        workers[at]!.send({ type: "send", ...calls[at]! });
        await workers[at]!.waitFor("calling");
      }
      await letPass(20, "both calls have reached the lock, which a blocked process cannot report");
      holder.exec("ROLLBACK");
      holder.close();
      const [agent] = await answered("answered");
      for (const worker of workers) worker.send({ type: "close" });
      await answered("closed");

      expect(agent!.answer, `race ${run}`).toMatchObject(TOLD);
      const store = openAt(path);
      const agentLast = { summary: "Agent again", agents: true, kept: ["HUMAN two"] };
      const personLast = { summary: "HUMAN two", agents: false, kept: ["HUMAN one"] };
      const now = held(store);
      expect(now, `race ${run}`).toEqual(now.agents ? agentLast : personLast);
      // The next write of the Agent is told exactly where the person was last.
      const next = send(store, summaryCall("next", "Agent once more", "agent"));
      expect("replaced" in next, `race ${run}`).toBe(!now.agents);
    }
  }, 120_000);
});
