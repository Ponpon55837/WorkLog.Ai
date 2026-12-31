// Red team of #747: how many VM steps the list and a save take, and what they grow with.
import { describe, expect, it } from "vitest";
import { vmStepsAvailable } from "../../../packages/storage/src/query/read-probe.js";
import type { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import { fixture } from "../../helpers/repro-fixture.js";
import { observeReads } from "../../helpers/observe-reads.js";

const words = (at: number) => `Step ${at.toString(36)} of ${(at * 7919).toString(36)}`;

/** `sessions` Sessions of 20 decisions, each of `left` items of the Session's 20. */
function world(sessions: number, left: number, others = 0) {
  const { store, db, project } = fixture();
  const save = (root: string, key: string, decisions: object[], nextSteps: string[]) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: "Fictional work.",
      workSummary: { outcomes: [], scope: [], verification: [], decisions, nextSteps },
      changedFiles: [],
      verification: { status: "passed" },
    } as never);
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
  };
  const mine = project("mine");
  const other = project("other");
  const nextSteps = Array.from({ length: 20 }, (_, at) => words(at));
  const decisions = Array.from({ length: 20 }, (_, at) => ({
    text: `Decision ${at}`,
    origin: "user_requested",
    places: [{ place: "Here" }, ...Array.from({ length: left }, (_, nextStep) => ({ place: "There", nextStep }))],
  }));
  const fill = (owner: { root: string }, count: number, name: string) => {
    for (let at = 0; at < count; at += 1) save(owner.root, `${name}${at}`, decisions, nextSteps);
  };
  fill(mine, sessions, "mine");
  fill(other, others, "other");
  return { store, db, projectId: mine.id, count: sessions * 20 };
}
function costOf(store: WorkIntelligenceStore, db: Parameters<typeof observeReads>[0], input: object) {
  const { result, reads } = observeReads(db, () =>
    store.listSessionDecisions({ origin: "user_requested", status: "all", limit: 50, ...input } as never),
  );
  if (result.outcome !== "session_decisions") throw new Error(result.outcome);
  const cursor = "nextCursor" in result.completeness ? (result.completeness.nextCursor as string) : undefined;
  return { steps: reads.reduce((sum, read) => sum + (read.vmSteps ?? 0), 0), total: result.total, cursor };
}
const both = ({ store, db, projectId }: ReturnType<typeof world>, input: object = {}) => {
  const first = costOf(store, db, { projectId, ...input });
  const later = first.cursor ? costOf(store, db, { projectId, ...input, cursor: first.cursor }).steps : 0;
  return { first: first.steps, later, total: first.total };
};

describe.runIf(vmStepsAvailable())("the steps of the list", () => {
  it("do not grow with the Sessions of other projects", () => {
    const [few, many] = [both(world(5, 1, 5)), both(world(5, 1, 50))];
    console.info("other Sessions x10:", few, many);
    expect(Math.abs(many.first - few.first) / few.first).toBeLessThan(0.02);
    expect(Math.abs(many.later - few.later) / few.later).toBeLessThan(0.02);
  });
  it("grow with the items of a decision in a line", () => {
    const [none, one, ten, twenty] = [0, 1, 10, 20].map((left) => both(world(5, left)));
    console.info("items 0, 1, 10, 20:", none, one, ten, twenty);
    const perItem = (twenty!.first - ten!.first) / 10;
    expect(perItem / ((ten!.first - none!.first) / 10)).toBeLessThan(1.2);
  });
  it("read a later page of 10,000 decisions as cheaply as of 200", () => {
    const [small, large] = [world(10, 1), world(500, 1)];
    const costs = [both(small), both(large)] as const;
    console.info("200 and 10,000 decisions:", ...costs);
    expect(costs[1].later / costs[0].later).toBeLessThan(1.1);
    expect(costs[1].first / costs[1].total!).toBeLessThan(costs[0].first / costs[0].total!);
    // The one state nothing has: the page looks at every decision before it is empty.
    large.db.exec('UPDATE session_decisions SET left_json = \'{"items":[],"rule":true}\' WHERE rowid = 1');
    const started = performance.now();
    console.info(
      "open of 10,000:",
      both(large, { followUp: "open" }),
      "rule, a single one:",
      both(large, { followUp: "rule" }),
    );
    console.info(`${Math.round(performance.now() - started)} ms for the three pages`);
  }, 110_000);
});
