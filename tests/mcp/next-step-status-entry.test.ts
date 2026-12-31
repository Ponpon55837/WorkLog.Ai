import { beforeEach, describe, expect, it } from "vitest";
import type { NextStepStatus, SessionDetail } from "../../packages/core/src/index.js";
import { carry, entryComputer, tick, workSummary, type EntryComputer } from "../helpers/entry-computer.js";

/** The web's own modules, loaded by path: this project's type check does not resolve the imports in them. */
const web = (module: string): Promise<unknown> =>
  import(new URL(`../../apps/web/src/utils/${module}.ts`, import.meta.url).href);
const { sessionMarkdown } = (await web("session-markdown")) as { sessionMarkdown(detail: SessionDetail): string };
const { nextStepStatusVisual } = (await web("status")) as {
  nextStepStatusVisual: Record<Status, { label: string }>;
};

type Status = NextStepStatus["status"];
const STEPS = ["Run the fictional check.", "Update the fictional template.", "Link the fictional report."];
let c: EntryComputer;
let session: string;
/** The items of `STEPS`, by place. */
let ids: string[];

/** The detail the panel reads, and the copied Markdown's line of each step. */
async function shown(at: EntryComputer, id: string) {
  const detail = (await at.person("GET", `/sessions/${id}`)) as unknown as SessionDetail;
  const lines = sessionMarkdown(detail).split("\n");
  expect(detail.session.workSummary?.nextSteps).toEqual(STEPS);
  return {
    statuses: detail.nextStepStatuses?.map(({ status }) => status),
    lines: STEPS.map((step) => lines.find((line) => line.includes(step))),
  };
}
const set = async (position: number, status: string): Promise<void> => {
  tick();
  await c.person("PATCH", `/outstanding-items/${ids[position]}`, { status });
};
const reads = (...statuses: Status[]) => ({
  statuses,
  lines: statuses.map((status) => expect.stringContaining(nextStepStatusVisual[status].label)),
});

beforeEach(async () => {
  c = await entryComputer();
  session = await c.finalize("source", workSummary({ nextSteps: STEPS }));
  const { items } = await c.agent("work_list_outstanding_items", { projectRoot: c.root });
  ids = STEPS.map((step) => items.find((item: { text: string }) => item.text === step).id);
});

describe("the next steps of a Session where a person reads it (#627)", () => {
  it("say what became of each, and that a reopened one is pending again, here and on another computer", async () => {
    expect(await shown(c, session)).toEqual(reads("pending", "pending", "pending"));
    await set(0, "completed");
    await set(1, "not_needed");
    expect(await shown(c, session)).toEqual(reads("completed", "not_needed", "pending"));
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    expect(await shown(other, session)).toEqual(reads("completed", "not_needed", "pending"));
    await set(0, "pending");
    expect(await shown(c, session)).toEqual(reads("pending", "not_needed", "pending"));
    await carry(c, other);
    expect(await shown(other, session)).toEqual(reads("pending", "not_needed", "pending"));
  });

  it("follow the Agent that closed one or put another in its place", async () => {
    tick();
    await c.finalize("after", {
      resolvedOutstandingItemIds: [ids[2]],
      supersededOutstandingItemIds: [ids[0]],
      ...workSummary({ nextSteps: ["Run both fictional checks."] }),
    });
    expect(await shown(c, session)).toEqual(reads("not_needed", "pending", "completed"));
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    expect(await shown(other, session)).toEqual(reads("not_needed", "pending", "completed"));
  });

  it("say unknown where the database holds the item in other words, as an older one can", async () => {
    c.store.databaseHandle.prepare("UPDATE outstanding_items SET text = 'Older words.' WHERE text = ?").run(STEPS[1]!);
    expect(await shown(c, session)).toEqual(reads("pending", "unknown", "pending"));
  });
});
