import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT_DATA_IMPORT_STRATEGIES, type ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { attentionPage, shownReminders } from "../helpers/attention-pages.js";

const undo: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-03-01T02:00:00.000Z") });
});
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
  vi.useRealTimers();
});

function pair() {
  const directory = mkdtempSync(join(tmpdir(), "wi-import-attention-"));
  undo.push(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "orchard");
  mkdirSync(root);
  const [here, there] = [new WorkIntelligenceStore(":memory:"), new WorkIntelligenceStore(":memory:")];
  undo.push(
    () => here.close(),
    () => there.close(),
  );
  const projectId = here.addProject("Orchard", root).id;
  here.updateProject(projectId, { status: "tracked" });
  let steps = 0;
  const pass = () => vi.setSystemTime(Date.now() + 60_000);
  const addStep = (store: WorkIntelligenceStore) => {
    pass();
    steps += 1;
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `step-${steps}`,
      title: `Fictional Session ${steps}`,
      summary: "Fictional work.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [`Fictional step ${steps}`] },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a Session");
  };
  const reminder = (store: WorkIntelligenceStore) => {
    for (const view of [undefined, "suppressed"] as const) {
      const [item] = shownReminders(attentionPage(store, { projectId, kind: "outstanding", view }).items);
      if (item) return item;
    }
    throw new Error("Expected a reminder");
  };
  const choose = (store: WorkIntelligenceStore, action: "hide" | "snooze" | "restore") => {
    pass();
    const { sourceId, sourceRevision, preference } = reminder(store);
    store.updateAttentionPreference({
      projectId,
      kind: "outstanding",
      sourceId,
      sourceRevision,
      expectedRevision: preference!.revision,
      action,
    });
  };
  const carry = (
    from: WorkIntelligenceStore,
    to: WorkIntelligenceStore,
    strategy: ProjectDataImportStrategy = "newer-wins",
  ) => {
    const input = { bundle: from.exportProjectData({ type: "all" }), strategy };
    const preview = to.previewProjectDataImport(input);
    const result = to.importProjectData(input);
    to.updateProject(projectId, { status: "tracked" });
    return { preview, result };
  };
  addStep(here);
  return { here, there, addStep, reminder, choose, carry };
}

describe("importing reminder preferences", () => {
  it.each(["hide", "snooze"] as const)("%s: content put off only on the other computer is shown here", (action) => {
    const { here, there, addStep, reminder, choose, carry } = pair();
    choose(here, action);
    carry(here, there);
    addStep(there);
    choose(there, action);
    carry(there, here);
    expect(reminder(here)).toMatchObject({ count: 2, preference: { state: "visible" } });
  });

  it("keeps the choice made here when the other computer chose later about older content", () => {
    const { here, there, addStep, reminder, choose, carry } = pair();
    choose(here, "restore");
    carry(here, there);
    addStep(here);
    choose(here, "hide");
    choose(there, "restore");
    carry(there, here);
    expect(reminder(here).preference).toEqual({ state: "hidden", revision: 2 });
  });

  it.each(["hide", "snooze"] as const)("%s: a row this computer does not hold arrives shown", (action) => {
    const { here, there, reminder, choose, carry } = pair();
    choose(here, action);
    const { result } = carry(here, there);
    expect(result.additions.attention_preferences).toBe(1);
    expect(reminder(there).preference).toEqual({ state: "visible", revision: 1 });
  });

  it.each(PROJECT_DATA_IMPORT_STRATEGIES)("%s: a choice each computer made by itself is no conflict", (strategy) => {
    const { here, there, reminder, choose, carry } = pair();
    carry(here, there);
    choose(here, "hide");
    choose(there, "snooze");
    const { preview, result } = carry(there, here, strategy);
    for (const { additions, updates, conflicts, skipped } of [preview, result]) {
      expect([additions, updates, conflicts, skipped].map((counts) => counts.attention_preferences)).toEqual([
        0, 0, 0, 1,
      ]);
    }
    expect(reminder(here).preference).toEqual({ state: "hidden", revision: 1 });
  });
});
