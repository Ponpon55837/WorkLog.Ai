import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareReports, parseReport, recordCeilings } from "../../packages/storage/bench/scale-compare.mjs";
import { execBounded, spawnBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const script = fileURLToPath(new URL("../../packages/storage/bench/scale-compare.mjs", import.meta.url));

function report(
  overrides: {
    sP90?: number;
    lP90?: number;
    lRows?: number;
    lStatements?: number;
    lVmSteps?: number;
    lFinalize?: { p90Ms?: number; rows?: number; vmSteps?: number };
    violations?: string[];
  } = {},
) {
  const entry = (p90: number, rows: number, statements = 2, vmSteps = 4000) => ({
    name: "recall",
    p90Ms: p90,
    medianMs: p90,
    rows,
    bytes: rows * 10,
    statements,
    vmSteps,
  });
  return {
    tiers: ["S", "L"],
    results: {
      S: { cases: [entry(overrides.sP90 ?? 5, 20)], finalize: { p90Ms: 3, rows: 29, vmSteps: 3300 } },
      L: {
        cases: [entry(overrides.lP90 ?? 50, overrides.lRows ?? 400, overrides.lStatements, overrides.lVmSteps)],
        finalize: { p90Ms: 8, rows: 29, vmSteps: 3300, ...overrides.lFinalize },
      },
    },
    knownViolationsReported: (overrides.violations ?? []).map((gate) => ({
      name: "recall",
      gate,
      tier: "L",
      detail: "",
    })),
    failures: [],
  };
}

describe("scale-compare", () => {
  let directory = "";
  beforeEach(() => {
    directory = makeTemporaryDirectory("wi-scale-compare-");
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const run = (before: unknown, after: unknown, extra: string[] = []) => {
    writeFileSync(join(directory, "before.json"), JSON.stringify(before));
    writeFileSync(join(directory, "after.json"), JSON.stringify(after));
    return spawnBounded(process.execPath, [
      script,
      join(directory, "before.json"),
      join(directory, "after.json"),
      ...extra,
    ]);
  };

  it("passes when nothing regressed and reports fixed gates", () => {
    const result = run(report({ violations: ["growth"] }), report({ lP90: 40, lRows: 300 }));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("gates fixed: 1");
  });

  it(
    "judges reads by work: exits non-zero when executions or VM steps grow, not when only p90 does",
    commands(4),
    () => {
      expect(run(report(), report({ lP90: 80 })).status).toBe(0);
      const executions = run(report(), report({ lStatements: 5 }));
      expect(executions.status).toBe(1);
      expect(executions.stdout).toContain("executions 2 -> 5");
      const steps = run(report(), report({ lVmSteps: 9000 }));
      expect(steps.status).toBe(1);
      expect(steps.stdout).toContain("vmSteps 4000 -> 9000");
      expect(run(report(), report({ lVmSteps: 4130 })).status).toBe(0);
    },
  );

  it(
    "judges the finalize transaction by its work: rows exact and VM steps within the tolerance, not its p90",
    commands(3),
    () => {
      expect(run(report(), report({ lFinalize: { p90Ms: 80 } })).status).toBe(0);
      const rows = run(report(), report({ lFinalize: { rows: 30 } }));
      expect(rows.status).toBe(1);
      expect(rows.stdout).toContain("finalizeSession: transaction work at L regressed, rows 29 -> 30");
      expect(run(report(), report({ lFinalize: { vmSteps: 9000 } })).status).toBe(1);
    },
  );

  it("compares the same tier with the work baseline's tolerance, not the growth rule between tiers", () => {
    // 24% more VM steps passed the growth rule (1.25 x + 500); the same data allows 2% + 50 (red team F8).
    expect(compareReports(report(), report({ lVmSteps: 4960 })).problems).toEqual([
      "recall: work at L regressed, vmSteps 4000 -> 4960 (allowed up to 4130)",
    ]);
    expect(compareReports(report(), report({ lStatements: 3 })).problems).toEqual([
      "recall: work at L regressed, executions 2 -> 3 (allowed up to 2)",
    ]);
  });

  it("lists a rows violation a budget now exempts as exempted, not fixed", () => {
    const before = report({ violations: ["rows"] });
    const after = {
      ...report(),
      exempted: [{ name: "recall", gate: "rows", tier: "L", detail: "rows 20 at S, 400 at L" }],
    };
    const result = compareReports(before, after);
    expect(result.moved).toEqual({ fixed: [], exempted: ["recall|rows|L"], added: [] });
    const output = run(before, after).stdout;
    expect(output).toContain("exempted by a budget (not fixed): 1");
    expect(output).toContain("exempted, not fixed: recall (rows) at L");
    expect(compareReports(report({ violations: ["rows"] }), report()).moved.fixed).toEqual(["recall|rows|L"]);
  });

  it(
    "exits non-zero when rows at the largest tier grow, a gate becomes violated, or the phase entry is still listed",
    commands(2),
    () => {
      expect(run(report(), report({ lRows: 500 })).status).toBe(1);
      expect(run(report(), report({ violations: ["growth"] })).status).toBe(1);
      expect(
        compareReports(report(), report(), {
          knownViolations: { recall: [{ gate: "growth", excuse: [{ to: { phase: 1 }, issue: "#659", reason: "x" }] }] },
          phase: 1,
        }).problems,
      ).toHaveLength(1);
    },
  );

  // The comparison judges every tier on its own, as the scale bench does (red team ledger-impl, the same class as
  // scale-gates): a case only the middle tier has, a regression at M under a clean L, and a violation fixed at one tier
  // and still reported at the other.
  it("judges each tier on its own: a case or a regression only M shows, and a violation fixed at M but not at L", () => {
    const entry = (name: string, vmSteps: number, statements = 2) => ({
      name,
      p90Ms: 5,
      medianMs: 5,
      rows: 20,
      bytes: 200,
      statements,
      vmSteps,
    });
    const tiered = (m: ReturnType<typeof entry>[], l: ReturnType<typeof entry>[], reported: string[] = []) => ({
      tiers: ["S", "M", "L"],
      results: {
        S: { cases: [entry("recall", 4000)], finalize: { p90Ms: 3, rows: 29, vmSteps: 3300 } },
        M: { cases: m, finalize: { p90Ms: 3, rows: 29, vmSteps: 3300 } },
        L: { cases: l, finalize: { p90Ms: 3, rows: 29, vmSteps: 3300 } },
      },
      knownViolationsReported: reported.map((tier) => ({ name: "recall", gate: "growth", tier, detail: "" })),
      failures: [],
    });
    const clean = tiered([entry("recall", 4000), entry("onlyM", 100)], [entry("recall", 4000)]);
    expect(compareReports(clean, clean).problems).toEqual([]);
    // Only M regresses, and "onlyM" is a case L does not have: the old comparison listed the cases of L alone.
    const worse = tiered([entry("recall", 4000), entry("onlyM", 9000)], [entry("recall", 4000)]);
    expect(compareReports(clean, worse).problems).toEqual([
      "onlyM: work at M regressed, vmSteps 100 -> 9000 (allowed up to 152)",
    ]);
    const m = tiered([entry("recall", 9000), entry("onlyM", 100)], [entry("recall", 4000)]);
    expect(compareReports(clean, m).problems).toEqual([
      "recall: work at M regressed, vmSteps 4000 -> 9000 (allowed up to 4130)",
    ]);
    // The same case violated at M and L before; at M only after: M is fixed, L is not.
    const both = tiered([entry("recall", 4000)], [entry("recall", 4000)], ["M", "L"]);
    const onlyL = tiered([entry("recall", 4000)], [entry("recall", 4000)], ["L"]);
    expect(compareReports(both, onlyL).moved).toEqual({ fixed: ["recall|growth|M"], exempted: [], added: [] });
    expect(compareReports(onlyL, both).problems).toEqual([
      "recall (growth) at M: a gate moved from passing to violated",
    ]);
  });

  it("records a known violation's ceiling as events: none inside the band, one beyond it, each with a reason", () => {
    const known = { recall: [{ gate: "growth", excuse: [{ to: { phase: 3 }, issue: "#659", reason: "x" }] }] };
    const at = (result: { knownViolations: Record<string, Array<Record<string, unknown>>> }) =>
      result.knownViolations.recall?.[0]?.at;
    expect(recordCeilings(report(), known).refusals).toEqual([
      "recall (growth) at L: executions, vmSteps moved beyond the band; pass --reason and --issue=#n",
    ]);
    const first = recordCeilings(report(), known, { reason: "the hotspot scan", issue: "#659" });
    expect(first.refusals).toEqual([]);
    // Only the measures the growth gate compares (red team gates round 4, L6).
    expect(at(first)).toEqual({
      L: [{ to: { executions: 2, vmSteps: 4000 }, issue: "#659", reason: "the hotspot scan" }],
    });
    const inBand = recordCeilings(report({ lVmSteps: 4100 }), first.knownViolations);
    expect(at(inBand)).toEqual(at(first));
    expect(recordCeilings(report({ lVmSteps: 9000 }), first.knownViolations).refusals).toEqual([
      "recall (growth) at L: vmSteps moved beyond the band; pass --reason and --issue=#n",
    ]);
    const raised = recordCeilings(report({ lVmSteps: 9000 }), first.knownViolations, {
      reason: "reads every hotspot",
      issue: "#659",
    });
    expect((at(raised) as { L: unknown[] }).L.at(-1)).toEqual({
      to: { vmSteps: 9000 },
      issue: "#659",
      reason: "reads every hotspot",
    });
    // Down the same way (#699 card 3c): inside the band the ceiling stays, beyond it a lowering needs a reason, and the
    // raise before it stays in the log.
    const back = raised.knownViolations;
    expect(at(recordCeilings(report({ lVmSteps: 8900 }), back))).toEqual(at(raised));
    expect(recordCeilings(report(), back).refusals).toHaveLength(1);
    const lowered = recordCeilings(report(), back, { reason: "reads one hotspot again", issue: "#699" });
    expect((at(lowered) as { L: unknown[] }).L).toEqual([
      { to: { executions: 2, vmSteps: 4000 }, issue: "#659", reason: "the hotspot scan" },
      { to: { vmSteps: 9000 }, issue: "#659", reason: "reads every hotspot" },
      { to: { vmSteps: 4000 }, issue: "#699", reason: "reads one hotspot again" },
    ]);
  });

  it("reads the JSON block of a timestamped job log and the case tables of an older log", () => {
    const block = JSON.stringify(report(), null, 2)
      .split("\n")
      .map((line) => `2026-11-30T10:00:00.0000000Z ${line}`);
    const log = [
      "2026-11-30T10:00:00.0000000Z =====BEGIN SCALE REPORT JSON=====",
      ...block,
      "2026-11-30T10:00:00.0000000Z =====END SCALE REPORT JSON=====",
    ].join("\n");
    expect(parseReport(log).results.L?.cases[0]?.rows).toBe(400);
    // A job log interleaves the stderr of the run into the block (the bench's FAIL lines, stamped like the rest).
    const stamped = (line: string) => `2026-11-30T10:00:00.0000000Z ${line}`;
    const interleaved = [
      stamped("=====BEGIN SCALE REPORT JSON====="),
      ...block.slice(0, 7),
      stamped("FAIL recall: the known growth violation is below its recorded ceiling at L"),
      ...block.slice(7, 30),
      stamped("FAIL recall: another line of stderr"),
      ...block.slice(30),
      stamped("=====END SCALE REPORT JSON====="),
    ].join("\n");
    expect(parseReport(interleaved)).toEqual(parseReport(log));
    expect(parseReport(log)).toEqual(report());
    const old = [
      "Tier S: generated in 2 s, index drained in 2.3 s, file 85.7 MiB, RSS 338 MiB",
      "case                                  median       p90  stmts     rows      bytes",
      "recall                                  1.00      2.00      2       20        200",
      "finalizeSession transaction             2.49      3.59",
      "known violation: recall (growth): p90 1 ms",
    ].join("\n");
    const parsed = parseReport(old);
    expect(parsed.results.S?.cases[0]?.p90Ms).toBe(2);
    expect(parsed.results.S?.finalize?.p90Ms).toBe(3.59);
    expect(parsed.knownViolationsReported?.[0]?.gate).toBe("growth");
    expect(() => parseReport("nothing here")).toThrow(/No scale report/);
  });

  // RT3-L2: a log cut off between the markers is an incomplete report, not an older log to read the tables of.
  it("refuses a report opened and not closed, or closed and never opened, instead of reading the tables", () => {
    const json = JSON.stringify(report(), null, 2);
    const tables = "recall                                  1.00      2.00      2       20        200";
    expect(() => parseReport(`=====BEGIN SCALE REPORT JSON=====\n${json.slice(0, 40)}\n${tables}`)).toThrow(
      /opened but not closed/,
    );
    expect(() => parseReport(`${json}\n=====END SCALE REPORT JSON=====\n${tables}`)).toThrow(/closed but never opened/);
  });

  // The two commands that write or judge files of the checkout, run as a person runs them, on a temporary git repository
  // holding a known-violations file (the history R2b reads is the repository's): output shape and exit code.
  describe("the command line", () => {
    const KNOWN = "packages/storage/bench/scale-known-violations.json";
    const known = { recall: [{ gate: "growth", excuse: [{ to: { phase: 3 }, issue: "#659", reason: "x" }] }] };
    const repository = () => {
      const root = join(directory, "repository");
      mkdirSync(join(root, "packages", "storage", "bench"), { recursive: true });
      writeFileSync(join(root, KNOWN), `${JSON.stringify(known, null, 2)}\n`);
      const git = (...args: string[]) =>
        execBounded("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
          cwd: root,
          stdio: "ignore",
        });
      git("init", "-q", "-b", "main");
      git("add", "-A");
      git("commit", "-q", "-m", "known violations");
      return root;
    };
    const record = (root: string, ...extra: string[]) => {
      writeFileSync(join(directory, "report.json"), JSON.stringify(report()));
      return spawnBounded(process.execPath, [
        script,
        "--record-ceilings",
        join(directory, "report.json"),
        `--repo=${root}`,
        ...extra,
      ]);
    };

    it(
      "--record-ceilings refuses a ceiling without a reason and writes nothing, then appends the event with one",
      commands(5),
      () => {
        const root = repository();
        const before = readFileSync(join(root, KNOWN), "utf8");
        const refused = record(root);
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain("REFUSED recall (growth) at L: executions, vmSteps moved beyond the band");
        expect(readFileSync(join(root, KNOWN), "utf8")).toBe(before);
        const written = record(root, "--reason=the hotspot scan", "--issue=#659");
        expect(written.status).toBe(0);
        expect(written.stdout).toContain("Recorded the known violations' ceilings in");
        expect(JSON.parse(readFileSync(join(root, KNOWN), "utf8")).recall[0].at).toEqual({
          L: [{ to: { executions: 2, vmSteps: 4000 }, issue: "#659", reason: "the hotspot scan" }],
        });
      },
    );

    it(
      "--record-ceilings and the comparison are usage errors without their files, with one line and exit 1",
      commands(2),
      () => {
        const noReport = spawnBounded(process.execPath, [script, "--record-ceilings"]);
        expect(noReport.status).toBe(1);
        expect(noReport.stderr).toMatch(/^Usage: scale-compare.mjs --record-ceilings <report>/);
        const oneReport = spawnBounded(process.execPath, [script, join(directory, "report.json")]);
        expect(oneReport.status).toBe(1);
        expect(oneReport.stderr).toMatch(/^Usage: scale-compare.mjs <before> <after>/);
      },
    );
  });
});
