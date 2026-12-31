// A decision that left the list and came back must not be told as done by what an earlier list said of it.
import { afterAll, describe, expect, it, vi } from "vitest";
import type { WorkSummaryDecisionInput } from "../../../packages/core/src/index.js";
import { importChoosing } from "../../helpers/import-choices.js";
import { cleanup, fileOf, first, twin, type Pc } from "../rt-p4-core/world.js";

vi.mock("node:crypto", async (original) => (await import("../rt-p4-core/ids.js")).ordered(await original()));

afterAll(cleanup);
const TOTALS = "Show the true total on every list.";
const OTHER = "Keep the header short.";
const STEP = "Give the exported list its total.";
const DONE = { places: [{ place: "The report" }] };
const user = (said: Partial<WorkSummaryDecisionInput> = {}, text = TOTALS): WorkSummaryDecisionInput => ({
  text,
  origin: "user_requested",
  ...said,
});
let sent = 0;

function save(
  pc: Pc,
  workSummary: { decisions?: WorkSummaryDecisionInput[]; nextSteps?: string[] },
  by: "agent" | "web" = "agent",
) {
  const sessionId = String(pc.db.prepare("SELECT id FROM sessions WHERE title GLOB 'Title*'").get()!.id);
  const key = { sessionId, idempotencyKey: `back-${(sent += 1)}`, mode: "patch" as const };
  const result = pc.store.updateSessionWorkSummary({ ...key, workSummary }, by);
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
}

function stateOf(pc: Pc, text: string): string | undefined {
  const page = pc.store.listSessionDecisions({ origin: "user_requested", status: "all" });
  if (page.outcome !== "session_decisions") throw new Error(page.outcome);
  return page.items.find((item) => item.text === text)?.followUp?.state;
}

describe("a decision that comes back to the list", () => {
  it("control: one that stayed on the list is not done once the list gains open work", () => {
    const pc = first("A");
    save(pc, { decisions: [user(DONE)], nextSteps: [] });
    expect(stateOf(pc, TOTALS)).toBe("done");
    save(pc, { nextSteps: [STEP] });
    expect(stateOf(pc, TOTALS)).toBe("unknown");
  });

  it("is not done where the list gained open work while it was off", () => {
    const pc = first("A");
    save(pc, { decisions: [user(DONE)], nextSteps: [] });
    // A person adds a decision of their own, so the list is no longer the Agent's.
    save(pc, { decisions: [user(), user({}, OTHER)] }, "web");
    expect(stateOf(pc, TOTALS)).toBe("done");
    save(pc, { decisions: [user({}, "Another decision.")] });
    save(pc, { nextSteps: [STEP] });
    // The receipt told the Agent it had replaced the person's list, so it puts the words back.
    save(pc, { decisions: [user(), user({}, OTHER)] });
    expect(stateOf(pc, TOTALS)).toBe("unknown");
  });

  it("says the same on both computers where no open work came while it was off", () => {
    const a = first("A");
    save(a, { decisions: [user(DONE)], nextSteps: [] });
    const b = twin(a, "B");
    save(b, { decisions: [user({}, "Another decision.")] });
    save(b, { decisions: [user()] });
    const strategy = "newer-wins" as const;
    const bundle = fileOf(b);
    const { planDigest } = a.store.previewProjectDataImport({ bundle, strategy });
    importChoosing(a.store, { bundle, strategy, expectedPlanDigest: planDigest }, "undecided");
    a.store.updateProject(a.projectId, { status: "tracked" });
    expect(stateOf(a, TOTALS)).toBe(stateOf(b, TOTALS));
  });
});
