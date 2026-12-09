// The scale bench's write case (packages/storage/bench/lib/finalize-call.mjs, docs/testing.md "寫入成本"): its input
// fills every optional field of finalize's schema, and its whole call is split into cases by exact statement text.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  CALL_SAMPLE,
  CALL_STATEMENTS,
  callSample,
  finalizeInput,
  prepareFinalizeReferences,
  splitCall,
} from "../../packages/storage/bench/lib/finalize-call.mjs";
import { finalizeSessionInputSchema } from "../../packages/schema/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/** A zod schema as this check reads it: its definition (zod 4's `_zod.def`) and `safeParse`. */
type Schema = { _zod: { def: Def }; safeParse(value: unknown): { success: boolean } };
type Def = {
  type: string;
  shape?: Record<string, Schema>;
  innerType?: Schema;
  in?: Schema;
  element?: Schema;
  options?: Schema[];
};
const FINALIZE_SCHEMA = finalizeSessionInputSchema as unknown as Schema;

/**
 * The paths of `schema` that `value` leaves without a value: a field missing or empty (an empty string, list or
 * object), at any depth. A list covers its element when its items together do, so each path is reported only if no
 * item fills it; a union is covered when some value takes each of its options.
 */
function uncovered(schema: Schema, value: unknown, path: string): Set<string> {
  const def = schema._zod.def;
  switch (def.type) {
    case "optional":
    case "default":
      return value === undefined ? new Set([path]) : uncovered(def.innerType!, value, path);
    case "pipe":
      return uncovered(def.in!, value, path);
    case "object": {
      if (typeof value !== "object" || value === null) return new Set([path]);
      const record = value as Record<string, unknown>;
      return new Set(
        Object.entries(def.shape!).flatMap(([key, child]) => [...uncovered(child, record[key], `${path}.${key}`)]),
      );
    }
    case "array": {
      if (!Array.isArray(value) || value.length === 0) return new Set([path]);
      const each = value.map((item) => uncovered(def.element!, item, `${path}[]`));
      return new Set([...each[0]!].filter((missing) => each.every((set) => set.has(missing))));
    }
    case "union": {
      const options = def.options!;
      const taken = options.findIndex((option) => option.safeParse(value).success);
      if (taken < 0) return new Set([path]);
      return new Set([
        ...uncovered(options[taken]!, value, `${path}|${taken}`),
        ...options.flatMap((_, index) => (index === taken ? [] : [`${path}|${index}`])),
      ]);
    }
    case "string":
      return typeof value === "string" && value.trim() !== "" ? new Set() : new Set([path]);
    case "record":
      return typeof value === "object" && value !== null && Object.keys(value).length > 0 ? new Set() : new Set([path]);
    default:
      return value === undefined ? new Set([path]) : new Set();
  }
}

const REFERENCES = {
  parentSessionId: "parent",
  relatedSessionId: "related",
  resolvedItemId: "resolved",
  supersededItemId: "superseded",
  appliedKnowledgeId: "applied",
  contradictedKnowledgeId: "contradicted",
  reviewPath: "src/bench/review-0.ts",
};

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-finalize-call-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("the write benchmark's finalize input", () => {
  it("fills every field of finalizeSessionInputSchema, optional and inner ones included", () => {
    const input = finalizeInput("/synthetic/root", 0, REFERENCES);
    expect(finalizeSessionInputSchema.safeParse(input).success).toBe(true);
    expect([...uncovered(FINALIZE_SCHEMA, input, "$")]).toEqual([]);
  });

  it("reports a field the input leaves out (the check finds what it is for)", () => {
    const { resolvedOutstandingItemIds: _resolved, ...input } = finalizeInput("/synthetic/root", 0, REFERENCES);
    const withEmpty = { ...finalizeInput("/synthetic/root", 0, REFERENCES), git: { branch: "b", commitSha: "c" } };
    const decisions = finalizeInput("/synthetic/root", 0, REFERENCES);
    decisions.workSummary.decisions = ["only a string"];
    expect([...uncovered(FINALIZE_SCHEMA, input, "$")]).toEqual(["$.resolvedOutstandingItemIds"]);
    expect([...uncovered(FINALIZE_SCHEMA, withEmpty, "$")]).toEqual(["$.git.dirty"]);
    expect([...uncovered(FINALIZE_SCHEMA, decisions, "$")]).toEqual(["$.workSummary.decisions[]|1"]);
  });

  it("finalizes with every reference it names taken: items resolved, superseded and continued, Knowledge in doubt", () => {
    const root = join(directory, "project");
    mkdirSync(root, { recursive: true });
    const store = new WorkIntelligenceStore(join(directory, "finalize-call.sqlite"));
    try {
      store.updateProject(store.addProject("Synthetic", root).id, { status: "tracked" });
      const references = prepareFinalizeReferences(store, root, 0);
      const result = store.finalizeSession(finalizeInput(root, 0, references));
      if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session, got ${result.outcome}.`);
      expect(result.resolvedOutstandingItemIds).toEqual([references.resolvedItemId]);
      expect(result.supersededOutstandingItemIds).toEqual([references.supersededItemId]);
      expect(result.continuedOutstandingItems?.items.map((item) => item.text).sort()).toEqual([
        "Continue the parent step",
        "Continue the related step",
      ]);
      expect(result.knowledgeToReview?.map((hint) => hint.path)).toEqual([references.reviewPath]);
    } finally {
      store.close();
    }
  });
});

describe("the whole call by statement", () => {
  const listed = "SELECT id FROM sessions WHERE project_id = ?";
  const totals = (executions: number, vmSteps: number, rows: number) => ({
    executions,
    vmSteps,
    rows,
    aggregatedRows: 0,
    bytes: rows * 10,
    ms: 1,
  });

  it("puts a statement in a listed case only when its whole text is listed, not one that starts the same", () => {
    const bySql = new Map([
      [listed, totals(1, 900, 30)],
      [`${listed} AND voided_at IS NULL`, totals(1, 700, 20)],
      ["SELECT * FROM projects WHERE id = ?", totals(2, 40, 2)],
    ]);
    const { cases, missing } = splitCall(bySql, { walk: listed });
    expect(missing).toEqual([]);
    expect(cases).toEqual([
      {
        name: "finalizeSession (call)",
        statements: 3,
        vmSteps: 740,
        rows: 22,
        aggregatedRows: 0,
        bytes: 220,
        ms: 2,
      },
      {
        name: "finalizeSession (call): walk",
        statements: 1,
        vmSteps: 900,
        rows: 30,
        aggregatedRows: 0,
        bytes: 300,
        ms: 1,
      },
    ]);
  });

  it("names a listed statement the call did not run, so a rewritten statement cannot leave its case empty", () => {
    const bySql = new Map([[`${listed} LIMIT 1`, totals(1, 20, 1)]]);
    const { cases, missing } = splitCall(bySql, { walk: listed });
    expect(missing).toEqual(["walk"]);
    expect(cases.map((entry) => entry.name)).toEqual(["finalizeSession (call)"]);
  });

  it("lists statements by their normalized text: one space between words, nothing around", () => {
    for (const sql of Object.values(CALL_STATEMENTS)) expect(sql).toBe(sql.replace(/\s+/g, " ").trim());
  });

  it("gives every listed statement a known growth violation with a phase, and the rest of the call none", () => {
    const known = JSON.parse(
      readFileSync(new URL("../../packages/storage/bench/scale-known-violations.json", import.meta.url), "utf8"),
    ) as Record<string, Array<{ gate: string; phase: number }>>;
    const callEntries = Object.keys(known).filter((name) => name.startsWith("finalizeSession (call)"));
    expect(callEntries.sort()).toEqual(
      Object.keys(CALL_STATEMENTS)
        .map((name) => `finalizeSession (call): ${name}`)
        .sort(),
    );
    for (const name of callEntries) expect(known[name]!.some((entry) => entry.gate === "growth")).toBe(true);
  });

  it("takes the call from one fixed sample, whatever the number of runs", () => {
    const samples = (runs: number) => Array.from({ length: runs }, (_, index) => ({ index }));
    expect(callSample(samples(3))).toEqual({ index: CALL_SAMPLE });
    expect(callSample(samples(15))).toEqual(callSample(samples(3)));
    expect(() => callSample([])).toThrow();
  });
});
