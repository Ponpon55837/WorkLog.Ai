// The scale bench's verdicts by tier and by set (packages/storage/bench/lib/scale-gates.mjs; #659 ledger card, red team
// "Scale acceptance"): every tier above S is judged against S, and a run is accepted only when the items it owes
// (case, gate, tier, measure) are all among the items it judged without failure. The wrong versions these tests are
// written against: a runner that compares only the largest tier (an M that grew passes in a run of S,M,L), and a run
// of S,M that is taken for one of S,L (the items that exist only at L are never judged).
import { describe, expect, it } from "vitest";
import {
  acceptanceProblems,
  comparedTiers,
  evaluateScale,
  requiredScaleItems,
  type ScaleCase,
  type ScaleTierResult,
} from "../../packages/storage/bench/lib/scale-gates.mjs";
import { toleranceOf } from "../../packages/storage/bench/lib/work-gates.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const tolerance = toleranceOf(
  JSON.parse(
    readFileSync(fileURLToPath(new URL("../../packages/storage/bench/work-baseline.json", import.meta.url)), "utf8"),
  ),
);
const issue = "#659";
const event = (to: Record<string, number>) => ({ to, issue, reason: "recorded for the test" });
const known = (entries: Record<string, object[]>) => entries as never;

const flat = (name: string, extra: Partial<ScaleCase> = {}): ScaleCase => ({
  name,
  statements: 5,
  vmSteps: 1000,
  rows: 20,
  aggregatedRows: 20,
  ...extra,
});
const tierOf = (cases: ScaleCase[]): ScaleTierResult => ({ cases, finalize: { rows: 29, vmSteps: 3000 } });
/** S, M and L of three cases: a bounded one, one with a budget, one that exists to show the L-only items. */
const clean = () => ({
  S: tierOf([flat("list"), flat("page", { budget: "page" }), flat("graph")]),
  M: tierOf([flat("list"), flat("page", { budget: "page" }), flat("graph")]),
  L: tierOf([flat("list"), flat("page", { budget: "page" }), flat("graph")]),
});
const judge = (results: ReturnType<typeof clean>, tiers: string[], knownEntries: Record<string, object[]> = {}) =>
  evaluateScale(results as never, tiers, {
    known: known(knownEntries),
    budgetViolation: () => undefined,
    tolerance,
  });
const owedBy = (tiers: string[]) => requiredScaleItems(clean().S.cases, tiers);

describe("scale verdicts by tier", () => {
  it("judges every tier above S, not only the largest", () => {
    expect(comparedTiers(["S", "M", "L"])).toEqual(["M", "L"]);
    expect(comparedTiers(["M"])).toEqual([]);
    const results = clean();
    results.M.cases[0]!.vmSteps = 9_000;
    const { failures, verdicts } = judge(results, ["S", "M", "L"]);
    expect(failures).toEqual([expect.stringContaining("list: growth gate failed")]);
    expect(failures[0]).toContain("from S to M");
    expect(verdicts.find((v) => v.name === "list" && v.gate === "growth" && v.tier === "M")?.outcome).toBe("fail");
    expect(verdicts.find((v) => v.name === "list" && v.gate === "growth" && v.tier === "L")?.outcome).toBe("pass");
  });

  it("owes the same items as it judges when nothing is skipped", () => {
    for (const tiers of [
      ["S", "M"],
      ["S", "L"],
      ["S", "M", "L"],
    ]) {
      const { verdicts } = judge(clean(), tiers);
      expect(acceptanceProblems(owedBy(tiers), verdicts)).toEqual([]);
    }
  });

  it("owes the budget at every tier and not the rows gate of a case with a budget", () => {
    const owed = owedBy(["S", "M"]);
    expect(owed).toContain("page|budget|S|rows");
    expect(owed).toContain("page|budget|M|bytes");
    expect(owed).toContain("list|growth|M|vmSteps");
    expect(owed).toContain("finalizeSession|write|M|vmSteps");
    expect(owed).not.toContain("page|rows|M|rows");
    expect(owed).not.toContain("list|growth|S|vmSteps");
  });

  it("does not accept a run of S,M for the items of S,L: the L-only items are not judged", () => {
    const { verdicts } = judge(clean(), ["S", "M"]);
    const problems = acceptanceProblems(owedBy(["S", "L"]), verdicts);
    expect(problems).toEqual([expect.stringContaining("not judged or failed")]);
    expect(problems[0]).toContain("|L|");
    // And the run of both judges M and L, so an event that owes both is covered by one run, or by two.
    expect(acceptanceProblems(owedBy(["S", "M", "L"]), judge(clean(), ["S", "M", "L"]).verdicts)).toEqual([]);
  });

  it("does not accept a verdict list that left a tier or a case out, or one that failed", () => {
    const { verdicts } = judge(clean(), ["S", "M", "L"]);
    const owed = owedBy(["S", "M", "L"]);
    expect(
      acceptanceProblems(
        owed,
        verdicts.filter((verdict) => verdict.tier !== "M"),
      ),
    ).toHaveLength(1);
    expect(
      acceptanceProblems(
        owed,
        verdicts.filter((verdict) => verdict.name !== "graph"),
      ),
    ).toHaveLength(1);
    const failed = verdicts.map((verdict) =>
      verdict.name === "graph" && verdict.gate === "rows" && verdict.tier === "L"
        ? { ...verdict, outcome: "fail" as const }
        : verdict,
    );
    expect(acceptanceProblems(owed, failed)).toEqual([expect.stringContaining("graph|rows|L|rows")]);
  });

  it("holds an onlyAt L entry to L: it is not judged stale at M, and stale at L when the case passes", () => {
    const entry = {
      gate: "rows",
      excuse: [{ to: { phase: 3, onlyAt: "L" }, issue, reason: "shown at L only" }],
      at: { M: [event({ rows: 25 })], L: [event({ rows: 500 })] },
    };
    const results = clean();
    results.L.cases[2]!.rows = 500;
    results.L.cases[2]!.aggregatedRows = 20;
    const atM = judge(results, ["S", "M"], { graph: [entry] });
    expect(atM.failures).toEqual([]);
    const atL = judge(results, ["S", "L"], { graph: [entry] });
    expect(atL.failures).toEqual([]);
    expect(atL.verdicts.find((v) => v.name === "graph" && v.gate === "rows" && v.tier === "L")?.outcome).toBe("known");
    const fixed = judge(clean(), ["S", "L"], { graph: [entry] });
    expect(fixed.failures).toEqual([
      expect.stringContaining("graph: known violation for the rows gate now passes at L"),
    ]);
  });

  it("bounds a listed violation at the tier it was seen at, in a run with several tiers", () => {
    const entry = {
      gate: "rows",
      excuse: [{ to: { phase: 3 }, issue, reason: "listed" }],
      at: { M: [event({ rows: 400 })], L: [event({ rows: 400 })] },
    };
    const results = clean();
    for (const tier of ["M", "L"] as const) results[tier].cases[2]!.rows = 400;
    expect(judge(results, ["S", "M", "L"], { graph: [entry] }).failures).toEqual([]);
    results.M.cases[2]!.rows = 4_000;
    expect(judge(results, ["S", "M", "L"], { graph: [entry] }).failures).toEqual([
      expect.stringContaining("grew past its recorded ceiling at M"),
    ]);
  });

  it("fails a finalize write that grows at M even when L holds", () => {
    const results = clean();
    results.M.finalize = { rows: 29, vmSteps: 3100 };
    expect(judge(results, ["S", "M", "L"]).failures).toEqual([expect.stringContaining("finalizeSession: write gate")]);
  });
});
