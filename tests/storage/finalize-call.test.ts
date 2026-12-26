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
  reviewDataState,
  snapshotStatements,
  splitCall,
  statementsSince,
} from "../../packages/storage/bench/lib/finalize-call.mjs";
import { workGrowth } from "../../packages/storage/bench/lib/work-gates.mjs";
import {
  KNOWLEDGE_IN_DOUBT_CREATED_AT,
  TEMPLATE_COMPLETED_AT,
} from "../../packages/storage/bench/lib/synthetic-scale.mjs";
import { finalizeSessionInputSchema } from "../../packages/schema/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { ledgerKeyProblems } from "../helpers/ledger-key.js";
import { buildProjections } from "../helpers/build-projections.js";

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
  reviewKnowledgeId: "review",
};

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-finalize-call-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** A path no case fills: a field the call's schema has is covered when some call of the benchmark gives it a value. */
function uncoveredByAll(cases: readonly unknown[]): string[] {
  const sets = cases.map((value) => uncovered(FINALIZE_SCHEMA, value, "$"));
  return [...sets[0]!].filter((path) => sets.every((set) => set.has(path))).sort();
}

const BLOCK = "<private>FICTIONAL-VALUE</private>";

/**
 * The call that completes a start record in place (#675): the benchmark's input, with a summary that holds one private
 * block and the selection of it against the revision the start record's receipt gave. A new record cannot carry a
 * selection (it has no revision to name), so this call is the only one that fills `privateSelection`.
 */
function completionInput(root: string, references: typeof REFERENCES, revision: string) {
  const input = finalizeInput(root, 0, references);
  const summary = `${input.summary} ${BLOCK}`;
  const start = summary.indexOf(BLOCK);
  return {
    ...input,
    summary,
    privateSelection: { baseVersion: revision, blocks: [{ field: "summary", start, end: start + BLOCK.length }] },
  };
}

describe("the write benchmark's finalize input", () => {
  it("fills every field of finalizeSessionInputSchema, optional and inner ones included, between its two calls", () => {
    const newRecord = finalizeInput("/synthetic/root", 0, REFERENCES);
    const completion = completionInput("/synthetic/root", REFERENCES, "revision");
    expect(finalizeSessionInputSchema.safeParse(newRecord).success).toBe(true);
    expect(finalizeSessionInputSchema.safeParse(completion).success).toBe(true);
    expect(uncoveredByAll([newRecord, completion])).toEqual([]);
    // The selection is what the new record leaves out, and the completion fills the whole schema alone.
    expect([...uncovered(FINALIZE_SCHEMA, newRecord, "$")]).toEqual(["$.privateSelection"]);
    expect([...uncovered(FINALIZE_SCHEMA, completion, "$")]).toEqual([]);
  });

  it("reports a field the input leaves out (the check finds what it is for)", () => {
    const whole = () => completionInput("/synthetic/root", REFERENCES, "revision");
    const { resolvedOutstandingItemIds: _resolved, ...input } = whole();
    const withEmpty = { ...whole(), git: { branch: "b", commitSha: "c".repeat(40) } };
    const decisions = whole();
    decisions.workSummary.decisions = ["only a string"];
    const { privateSelection: _selection, ...withoutSelection } = whole();
    expect(uncoveredByAll([input])).toEqual(["$.resolvedOutstandingItemIds"]);
    expect(uncoveredByAll([withEmpty])).toEqual(["$.git.dirty"]);
    expect(uncoveredByAll([decisions])).toEqual(["$.workSummary.decisions[]|1"]);
    // Without the completion call, the selection is left out: the two calls are what covers it.
    expect(uncoveredByAll([withoutSelection, finalizeInput("/synthetic/root", 0, REFERENCES)])).toEqual([
      "$.privateSelection",
    ]);
  });

  it("completes a start record in place with the selection, taken against the start record's revision", () => {
    const root = join(directory, "in-place");
    mkdirSync(root, { recursive: true });
    const store = new WorkIntelligenceStore(join(directory, "in-place.sqlite"));
    try {
      store.updateProject(store.addProject("Synthetic", root).id, { status: "tracked" });
      const references = prepareFinalizeReferences(store, root, 0);
      // As the app's sweep does: the Knowledge hint reads the path tables.
      buildProjections(store);
      const full = finalizeInput(root, 0, references);
      const started = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: full.idempotencyKey,
        title: full.title,
        summary: full.summary,
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "in_progress" },
      });
      if (started.outcome !== "finalized") throw new Error(`Expected a start record, got ${started.outcome}.`);
      const revision = started.session.writeRevision;
      expect(revision).toMatch(/^[0-9a-f]{8}\.\d+$/);
      const result = store.finalizeSession(completionInput(root, references, revision!));
      if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session, got ${result.outcome}.`);
      // The block was hidden: the selection took effect, not only parsed.
      expect(result.session.id).toBe(started.session.id);
      expect(result.session.summary).not.toContain("FICTIONAL-VALUE");
      expect(result.session.summary).toContain("[REDACTED:private_block]");
      expect(result.privateTagWarnings).toBeUndefined();
    } finally {
      store.close();
    }
  });

  it("finalizes with every reference it names taken: items resolved, superseded and continued, Knowledge in doubt", () => {
    const root = join(directory, "project");
    mkdirSync(root, { recursive: true });
    const store = new WorkIntelligenceStore(join(directory, "finalize-call.sqlite"));
    try {
      store.updateProject(store.addProject("Synthetic", root).id, { status: "tracked" });
      const references = prepareFinalizeReferences(store, root, 0);
      // As the app's sweep does: the Knowledge hint reads the path tables.
      buildProjections(store);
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

  it("puts in doubt Knowledge created before the project's oldest Session and listed by the call", () => {
    // The walk back starts at max(created_at, last confirmation), so a created_at before the oldest Session (the
    // template's, at every tier) makes it read the whole project; the call listing the Knowledge shows it was inside
    // the review's newest-by-updated_at window, which is why updated_at keeps its write time.
    const root = join(directory, "long-ago");
    mkdirSync(root, { recursive: true });
    const store = new WorkIntelligenceStore(join(directory, "long-ago.sqlite"));
    try {
      store.updateProject(store.addProject("Long ago", root).id, { status: "tracked" });
      const references = prepareFinalizeReferences(store, root, 0);
      // As the app's sweep does: the Knowledge hint reads the path tables.
      buildProjections(store);
      const times = store.databaseHandle
        .prepare("SELECT created_at, updated_at FROM knowledge WHERE id = ?")
        .get(references.reviewKnowledgeId) as { created_at: string; updated_at: string };
      expect(times.created_at).toBe(KNOWLEDGE_IN_DOUBT_CREATED_AT);
      expect(KNOWLEDGE_IN_DOUBT_CREATED_AT < TEMPLATE_COMPLETED_AT).toBe(true);
      expect(times.updated_at > TEMPLATE_COMPLETED_AT).toBe(true);
      const result = store.finalizeSession(finalizeInput(root, 0, references));
      if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session, got ${result.outcome}.`);
      expect(reviewDataState(store.databaseHandle, references, result)).toEqual([]);
      // Wrong states: Knowledge written just before the call (the walk reads only the Sessions after it), and a call
      // that did not list it (outside the window, so the walk never ran for it).
      expect(reviewDataState(store.databaseHandle, references, { knowledgeToReview: [] })).toEqual([
        "The call did not list the Knowledge in doubt, so its walk back was not measured.",
      ]);
      store.databaseHandle
        .prepare("UPDATE knowledge SET created_at = updated_at WHERE id = ?")
        .run(references.reviewKnowledgeId);
      expect(reviewDataState(store.databaseHandle, references, result)).toEqual([
        `The Knowledge in doubt was created at ${times.updated_at}, not before the project's oldest Session (${
          (
            store.databaseHandle
              .prepare("SELECT MIN(completed_at) AS oldest FROM sessions WHERE voided_at IS NULL")
              .get() as { oldest: string }
          ).oldest
        }).`,
      ]);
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

  it("leaves the transaction out of the rest, so its fixed work cannot hide growth of the rest", () => {
    const write = "INSERT INTO sessions VALUES (?)";
    const reminder = "SELECT * FROM knowledge_pages WHERE project_id = ?";
    /** The probe's totals at BEGIN, at COMMIT and at the return of one call whose reminder costs `reminderSteps`. */
    const call = (reminderSteps: number) => {
      const atBegin = snapshotStatements(new Map([[reminder, totals(1, 50, 1)]]));
      const atCommit = snapshotStatements(
        new Map([
          [reminder, totals(1, 50, 1)],
          [write, totals(60, 10_000, 0)],
        ]),
      );
      const whole = new Map([
        [reminder, totals(2, 50 + reminderSteps, 2)],
        [write, totals(60, 10_000, 0)],
      ]);
      return { whole, outside: statementsSince(whole, statementsSince(atCommit, atBegin)) };
    };
    const [small, large] = [call(750), call(2_750)];
    expect([...small.outside]).toEqual([[reminder, totals(2, 800, 2)]]);
    const rest = (bySql: Map<string, ReturnType<typeof totals>>) => splitCall(bySql, {}).cases[0]!;
    // 800 -> 2,800 VM steps outside the transaction is past 1.25 x 800 + 500; with the transaction's 10,000 inside the
    // case, 10,800 -> 12,800 stays under 1.25 x 10,800 + 500 (red team statfree 2, L-1).
    expect(workGrowth(rest(small.outside), rest(large.outside))).toMatch(/^VM steps 800 -> 2800/);
    expect(workGrowth(rest(small.whole), rest(large.whole))).toBeUndefined();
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

  it("lists only texts whose normalized form keeps their meaning: no -- comment, no whitespace in a quote", () => {
    for (const [name, sql] of Object.entries(CALL_STATEMENTS)) expect(ledgerKeyProblems(sql), name).toEqual([]);
    // Joined to one line, the comment swallows the condition after it, so the key would name another statement.
    expect(ledgerKeyProblems("SELECT id FROM t WHERE a = ? -- the first OR b = ?")).toEqual(["has a -- comment"]);
    expect(ledgerKeyProblems("SELECT id FROM t WHERE a = 'x  y'")).toEqual(["has whitespace inside 'x  y'"]);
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
