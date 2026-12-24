import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  setAppliesToBudgetProbe,
  setAppliesToWorkCounter,
  type AppliesToBudget,
} from "../../packages/storage/src/applies-to-match.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";

// #659 mcp-a round 5, M1 (advice-p1-closeout 1.4): what a path read spends today when the two newest Knowledge rows
// hold 100 globs of 4,096 characters each that match nothing. Each such row costs about 10.66 million units, so two use
// up the 20 million unit budget before the Knowledge that applies to the path, whatever single path is asked. The
// target (that Knowledge found, the read complete) is tests/redesign/open/issue-659-applies-to-budget.test.ts.
// Phase 3 deletes this file: knowledge_applies reads no stored list on a path read. Synthetic data only.
//
// Keep this the first test of its own file: it is measured with the module caches cold, as in a new process.

const ROOT = "/wi-fixture/applies-to-budget-m1";
const globs = (salt: string) =>
  Array.from({ length: 100 }, (_, entry) => `docs/${salt}${entry}/${"a".repeat(4_096)}`.slice(0, 4_090) + "/*.md");

function seeded(): { store: WorkIntelligenceStore; db: DatabaseSync; normal: string } {
  const store = new WorkIntelligenceStore(":memory:");
  buildProjections(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const project = store.addProject("Synthetic M1", ROOT);
  store.updateProject(project.id, { status: "tracked" });
  const record = (key: string, appliesTo: string[]) => {
    const recorded = store.recordKnowledge({
      projectRoot: ROOT,
      idempotencyKey: key,
      kind: "gotcha",
      title: `Synthetic rule ${key}`,
      body: "Synthetic.",
      appliesTo,
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error(`Could not record ${key}.`);
    return recorded.knowledge.id;
  };
  const normal = record("normal", ["src/a.ts"]);
  db.prepare("UPDATE knowledge SET updated_at = ? WHERE id = ?").run("2031-03-01T00:00:00.000Z", normal);
  for (const row of [0, 1]) {
    db.prepare("UPDATE knowledge SET applies_to_json = ?, updated_at = ? WHERE id = ?").run(
      JSON.stringify(globs(`m1${row}-`)),
      `2031-03-0${2 + row}T00:00:00.000Z`,
      record(`big-${row}`, ["docs/x.md"]),
    );
  }
  return { store, db, normal };
}

type Read = "fileHistory" | "context" | "recall";

/** One read of `path` on a new store: whether it found the normal Knowledge, its completeness and what it spent. */
function measure(read: Read, path: string) {
  const { store, db, normal } = seeded();
  const budgets: AppliesToBudget[] = [];
  const counter = { examined: 0 };
  setAppliesToBudgetProbe(budgets);
  setAppliesToWorkCounter(counter);
  try {
    const { value, totals } = withReadProbe(db, (): { ids: string[]; completeness: unknown } => {
      if (read === "fileHistory") {
        const result = store.getFileHistory({ projectRoot: ROOT, paths: [path] }) as unknown as {
          knowledge?: Array<{ id: string }>;
          completeness?: unknown;
        };
        return { ids: (result.knowledge ?? []).map((item) => item.id), completeness: result.completeness };
      }
      if (read === "context") {
        const result = store.getContext(ROOT, { paths: [path] }) as unknown as {
          relevant?: { knowledge?: Array<{ id: string }> };
          completeness?: unknown;
        };
        return { ids: (result.relevant?.knowledge ?? []).map((item) => item.id), completeness: result.completeness };
      }
      const result = store.recall({ projectRoot: ROOT, paths: [path], limit: 8 }) as unknown as {
        hits?: Array<{ id: string }>;
        completeness?: unknown;
      };
      return { ids: (result.hits ?? []).map((hit) => hit.id), completeness: result.completeness };
    });
    return {
      found: value.ids.includes(normal),
      completeness: value.completeness,
      units: budgets.reduce((total, budget) => total + budget.units, 0),
      budgets: budgets.length,
      steps: counter.examined,
      executions: totals.executions,
      rows: totals.rows,
    };
  } finally {
    setAppliesToBudgetProbe(undefined);
    setAppliesToWorkCounter(undefined);
    store.close();
  }
}

const CUT = {
  state: "partial",
  reason: "work_budget",
  unresumable: { window: "knowledge.appliesTo.scan", examined: 2, limit: 2000 },
};

describe("M1 today: two rows of long globs use up a path read's match budget (Phase 3 deletes this file)", () => {
  it("spends the same units whichever single path is asked, and stops after the two rows", () => {
    for (const read of ["fileHistory", "context", "recall"] as const) {
      const first = measure(read, "src/a.ts");
      const other = measure(read, "lib/zz/other-module.ts");
      expect(first.found, read).toBe(false);
      expect(first.completeness, read).toEqual(CUT);
      expect(other.completeness, read).toEqual(CUT);
      expect(first.units, read).toBeGreaterThan(19_900_000);
      expect(other.units, read).toBe(first.units);
      expect(other.steps, read).toBe(first.steps);
      if (process.env.WI_M1_OUT) console.log(JSON.stringify({ read, first, other }));
    }
  }, 120_000);
});
