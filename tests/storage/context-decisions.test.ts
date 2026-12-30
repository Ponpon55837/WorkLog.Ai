import { mkdtempSync, rmSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

function setup() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-context-decisions-"));
  tempDirs.push(root);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Osprey Dock", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2031, 2, 1));
  const finalize = (key: string, title: string, summary: string, decisions: string[]) => {
    vi.setSystemTime(Date.now() + 60_000);
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title,
      summary,
      workSummary: { outcomes: [summary], scope: [], decisions, verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized fixture Session.");
    return result.session;
  };
  return { store, root, finalize };
}

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("context decisions", () => {
  it("gives only the first recent decision of each Session its title and completion time", () => {
    const { store, root, finalize } = setup();
    const older = finalize("osprey-older", "Osprey crane limits", "Crane limits.", [
      "Cap the crane at 40 t.",
      "Log overloads.",
    ]);
    const newer = finalize("osprey-newer", "Osprey berth lights", "Berth lights.", [
      "Dim lights at night.",
      "Keep red markers.",
      "Test monthly.",
    ]);
    const context = store.getContext(root);
    if (context.outcome !== "context") throw new Error("Expected context.");

    expect(context.recentDecisions).toEqual([
      {
        sessionId: newer.id,
        sessionTitle: "Osprey berth lights",
        completedAt: newer.completedAt,
        text: "Dim lights at night.",
      },
      { sessionId: newer.id, text: "Keep red markers." },
      { sessionId: newer.id, text: "Test monthly." },
      {
        sessionId: older.id,
        sessionTitle: "Osprey crane limits",
        completedAt: older.completedAt,
        text: "Cap the crane at 40 t.",
      },
      { sessionId: older.id, text: "Log overloads." },
    ]);
  });

  it("moves the title to the first recent decision still shown after relevant.decisions took the earlier ones", () => {
    const { store, root, finalize } = setup();
    const ranked = finalize(
      "osprey-tide-gauge",
      "Osprey tide gauge calibration",
      "Tide gauge calibration for the tide gauge.",
      Array.from({ length: 5 }, (_, index) => `Tide gauge calibration rule ${index + 1}.`),
    );
    const newest = finalize(
      "osprey-tide-board",
      "Osprey tide board",
      "Tide board layout.",
      Array.from({ length: 10 }, (_, index) => `Board rule ${index + 1}.`),
    );
    const context = store.getContext(root, { task: "tide gauge calibration" });
    if (context.outcome !== "context") throw new Error("Expected context.");

    expect(context.relevant?.decisions.map((decision) => [decision.sessionId, decision.text])).toEqual([
      ...Array.from({ length: 5 }, (_, index) => [ranked.id, `Tide gauge calibration rule ${index + 1}.`]),
      ...Array.from({ length: 7 }, (_, index) => [newest.id, `Board rule ${index + 1}.`]),
    ]);
    expect(context.recentDecisions).toEqual([
      {
        sessionId: newest.id,
        sessionTitle: "Osprey tide board",
        completedAt: newest.completedAt,
        text: "Board rule 8.",
      },
      { sessionId: newest.id, text: "Board rule 9." },
      { sessionId: newest.id, text: "Board rule 10." },
    ]);
  });

  describe("budget without a focus", () => {
    const filler = "The fictional osprey dock keeps its verified berth window and its source notes. ";
    const restoreHeaders = (context: { recentDecisions: Array<Record<string, unknown>> }) => {
      const headers = new Map<unknown, Record<string, unknown>>();
      for (const decision of context.recentDecisions) {
        if (decision.sessionTitle !== undefined) {
          headers.set(decision.sessionId, { sessionTitle: decision.sessionTitle, completedAt: decision.completedAt });
        }
      }
      return JSON.stringify({
        ...context,
        recentDecisions: context.recentDecisions.map(({ sessionId, text, truncated }) => ({
          sessionId,
          ...headers.get(sessionId),
          text,
          ...(truncated ? { truncated } : {}),
        })),
      }).length;
    };
    const seed = (decisionsPerSession: number, title: (index: number) => string) => {
      const { store, root, finalize } = setup();
      for (let index = 0; index < 14; index += 1) {
        finalize(
          `osprey-budget-${index}`,
          title(index),
          filler.repeat(6),
          Array.from({ length: decisionsPerSession }, (_, decision) => `Osprey decision ${index}.${decision}.`),
        );
      }
      for (let index = 0; index < 12; index += 1) {
        store.recordKnowledge(
          {
            projectRoot: root,
            idempotencyKey: `osprey-knowledge-${index}`,
            kind: "pattern",
            title: `Osprey dock pattern ${index}`,
            body: filler.repeat(6),
          },
          "agent",
        );
      }
      const context = store.getContext(root);
      if (context.outcome !== "context") throw new Error("Expected context.");
      return context;
    };

    it("keeps the earlier budget when every Session holds one decision, so nothing more is left out", () => {
      const context = seed(1, (index) => `Osprey dock step ${index}`);
      const length = JSON.stringify(context).length;

      expect(context.recentDecisions.every((decision) => decision.sessionTitle !== undefined)).toBe(true);
      expect(context.omitted?.some((omission) => omission.section === "recentSessions")).toBe(true);
      expect(length).toBeGreaterThan(15_000);
      expect(length).toBeLessThanOrEqual(15_800);
    });

    it("shrinks the budget by the repeated titles it saves, down to 15,000, and keeps every group headed", () => {
      const context = seed(4, (index) => `Osprey dock crane, berth and tide window coordination step ${index}`);
      const seen = new Set<string>();

      expect(JSON.stringify(context).length).toBeLessThanOrEqual(15_000);
      expect(restoreHeaders(context)).toBeLessThanOrEqual(15_800);
      for (const decision of context.recentDecisions) {
        expect(decision.sessionTitle !== undefined, decision.text).toBe(!seen.has(decision.sessionId));
        seen.add(decision.sessionId);
      }
    });
  });
});
