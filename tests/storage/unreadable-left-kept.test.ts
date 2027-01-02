// What a decision left that nobody can read: kept in the history where its row goes, and never taken for nothing left
// where two rows of the same words become one.
import { afterAll, describe, expect, it } from "vitest";
import type { WorkSummaryDecisionInput } from "../../packages/core/src/index.js";
import { importChoosing } from "../helpers/import-choices.js";
import { cleanup, fileOf, first, twin, type Pc } from "./rt-p4-core/world.js";

afterAll(cleanup);
const WORDS = "Show the true total on every list.";
const OTHER = "Keep the order of the list.";
const DAMAGED = '{"zebracorn":1}';
const leaves = (nextStep: number): Partial<WorkSummaryDecisionInput> => ({
  places: [{ place: `List ${nextStep}`, nextStep }],
});
const said = (text: string, more: Partial<WorkSummaryDecisionInput> = {}): WorkSummaryDecisionInput => ({
  text,
  origin: "agent_autonomous",
  ...more,
});

let sent = 0;
function save(pc: Pc, decisions: WorkSummaryDecisionInput[], nextSteps?: string[]): void {
  const sessionId = String(pc.db.prepare("SELECT id FROM sessions WHERE title GLOB 'Title*'").get()!.id);
  const result = pc.store.updateSessionWorkSummary(
    { sessionId, idempotencyKey: `kept-${(sent += 1)}`, mode: "patch", workSummary: { decisions, nextSteps } },
    "agent",
  );
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
}
const leftOf = (pc: Pc, text: string) =>
  pc.db
    .prepare("SELECT left_json FROM session_decisions WHERE text = ? ORDER BY position")
    .all(text)
    .map(({ left_json: left }) => left as string | null);
const keptTexts = (pc: Pc) =>
  pc.db
    .prepare("SELECT json_extract(details_json, '$.previous.unreadable') AS text FROM work_events")
    .all()
    .flatMap(({ text }) => (text === null ? [] : [text]));
function damage(pc: Pc, text: string, position = 0): void {
  const { changes } = pc.db
    .prepare("UPDATE session_decisions SET left_json = ? WHERE text = ? AND position = ?")
    .run(DAMAGED, text, position);
  expect(changes).toBe(1);
}
function take(to: Pc, from: Pc): void {
  const bundle = fileOf(from);
  const { planDigest } = to.store.previewProjectDataImport({ bundle, strategy: "newer-wins" });
  importChoosing(to.store, { bundle, strategy: "newer-wins", expectedPlanDigest: planDigest }, "file");
}

describe("what a decision left that nobody can read", () => {
  it("counts as a part nobody spoke for once one of two decisions of the same words goes", () => {
    const pc = first("A");
    save(pc, [said(WORDS, leaves(0)), said(WORDS, leaves(1))], ["One", "Two"]);
    const [, second] = leftOf(pc, WORDS);
    damage(pc, WORDS);
    save(pc, [said(WORDS)]);
    const [left, ...more] = leftOf(pc, WORDS);
    expect(more).toEqual([]);
    const { items } = JSON.parse(left!) as { items: Array<string | null> };
    expect([...items].sort()).toEqual([...(JSON.parse(second!) as { items: string[] }).items, null].sort());
    expect(keptTexts(pc)).toEqual([DAMAGED]);
  });

  it("stays in the history where an import takes the decision off the list", () => {
    const a = first("A");
    save(a, [said(WORDS), said(OTHER)]);
    const b = twin(a, "B");
    save(a, [said(OTHER)]);
    damage(b, WORDS);
    take(b, a);
    expect(leftOf(b, WORDS)).toEqual([]);
    expect(keptTexts(b)).toEqual([DAMAGED]);
  });
});
