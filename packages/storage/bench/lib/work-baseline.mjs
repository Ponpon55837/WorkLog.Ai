// The work mode of read-paths.bench.mjs (`--work`): each case's SQL work, compared with the committed baseline
// (bench/work-baseline.json) or written to it. docs/testing.md, "讀取工作量".
import console from "node:console";
import crypto from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { BASELINE_MEASURES, compareToBaseline, toleranceBand } from "./work-gates.mjs";

/**
 * Replaces node:crypto's randomUUID with a seeded generator for the whole process. Every module of the store imports
 * it by name, and those bindings follow syncBuiltinESMExports, so ids keep their random order (and the B-trees their
 * shape) but are the same on every run.
 */
export function seedRandomUuids(seed = 0x5eed) {
  let state = seed >>> 0;
  const next = () => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  crypto.randomUUID = () => {
    const bytes = Array.from({ length: 16 }, () => Math.floor(next() * 256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  syncBuiltinESMExports();
}

/**
 * Starts the process clock at a fixed instant that then advances with real elapsed time, so reads relative to "now"
 * (windows, staleness, the fixture's own `new Date()`) see the same dates on every day the check runs. A run takes
 * minutes; starting at noon keeps every day boundary out of reach. SQL never reads the clock (no 'now' in storage).
 */
export function pinClock(startIso = "2026-12-01T12:00:00.000Z") {
  const RealDate = Date;
  const start = RealDate.parse(startIso);
  const origin = performance.now();
  const now = () => start + Math.floor(performance.now() - origin);
  class PinnedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(now());
      else super(...args);
    }
    static now() {
      return now();
    }
  }
  globalThis.Date = PinnedDate;
}

/** One case's work: warm once, then one run under the process-wide probe and the appliesTo budget probe. */
export async function measureCaseWork({ run, before, probe, setAppliesToBudgetProbe }) {
  before?.();
  await run();
  before?.();
  const budgets = [];
  setAppliesToBudgetProbe(budgets);
  try {
    const { totals } = await probe(run);
    return {
      executions: totals.executions,
      rows: totals.rows,
      bytes: totals.bytes,
      ...(totals.vmSteps === undefined ? {} : { vmSteps: totals.vmSteps }),
      appliesToUnits: budgets.reduce((sum, budget) => sum + budget.units, 0),
    };
  } finally {
    setAppliesToBudgetProbe(undefined);
  }
}

export function readBaseline(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function engine() {
  return { node: process.version, sqlite: process.versions.sqlite };
}

/**
 * `--check`: the run must use the Node the baseline was measured with (VM steps follow the bundled SQLite, so another
 * version would fail or pass for the wrong reason), and every case must stay inside its band. Returns the failures.
 */
export function checkAgainstBaseline(baseline, measured) {
  const failures = [];
  const now = engine();
  if (now.node !== baseline.measuredWith.node || now.sqlite !== baseline.measuredWith.sqlite)
    failures.push(
      `The baseline was measured with Node ${baseline.measuredWith.node} (SQLite ${baseline.measuredWith.sqlite}); this run uses Node ${now.node} (SQLite ${now.sqlite}). Run the work check on that exact Node, or move the baseline with --update-baseline --reason --issue.`,
    );
  if (Object.values(measured).some((entry) => entry.vmSteps === undefined))
    failures.push(`VM steps were not measured: Node ${now.node} has no StatementSync.stat (Node 26.8+).`);
  const { regressions, stale, missing } = compareToBaseline(baseline.cases, measured);
  failures.push(...regressions.map((line) => `regression: ${line}`));
  failures.push(
    ...stale.map((line) => `stale baseline: ${line}; lower it in this commit (--update-baseline) so it guards again`),
  );
  failures.push(...missing.map((line) => `missing: ${line}`));
  return failures;
}

/**
 * `--update-baseline`: writes the measured values. A lower value is written as is. A value above its band needs
 * `reason` and `issue`, and adds `{ measure, from, to, issue, reason }` to the case's `raised`; a raised entry whose
 * measure went back to its `from` or below is dropped. A new case needs no reason. A case marked `pending` keeps the
 * mark. Moving to another Node or SQLite also needs a reason. Returns the refusals; nothing is written when there are any.
 */
export function updateBaseline(baseline, measured, { reason, issue }) {
  const refusals = [];
  const explained = Boolean(reason?.trim()) && /^#\d+$/.test(issue ?? "");
  const now = engine();
  const moved = baseline.measuredWith.node !== now.node || baseline.measuredWith.sqlite !== now.sqlite;
  if (moved && !explained)
    refusals.push(
      `moving the baseline from Node ${baseline.measuredWith.node} to ${now.node} needs --reason and --issue=#n`,
    );
  const cases = {};
  for (const [name, values] of Object.entries(measured)) {
    const was = baseline.cases[name];
    const raised = [...(was?.raised ?? [])];
    for (const measure of BASELINE_MEASURES) {
      if (values[measure] === undefined || was?.[measure] === undefined || was.pending) continue;
      if (values[measure] > toleranceBand(measure, was[measure]).high) {
        if (!explained)
          refusals.push(
            `${name}: ${measure} ${was[measure]} -> ${values[measure]} is a raise; pass --reason and --issue=#n`,
          );
        else raised.push({ measure, from: was[measure], to: values[measure], issue, reason: reason.trim() });
      }
    }
    const kept = raised.filter((entry) => values[entry.measure] === undefined || values[entry.measure] > entry.from);
    cases[name] = {
      ...(was?.pending ? { pending: was.pending } : {}),
      ...values,
      ...(kept.length > 0 ? { raised: kept } : {}),
    };
  }
  if (refusals.length > 0) return { refusals };
  return {
    refusals,
    baseline: { ...baseline, measuredWith: now, cases },
  };
}

export function writeBaseline(path, baseline) {
  writeFileSync(path, `${JSON.stringify(baseline, null, 2)}\n`);
}

export function printWork(measured, baseline) {
  for (const [name, values] of Object.entries(measured)) {
    const was = baseline?.cases?.[name];
    const cells = BASELINE_MEASURES.map((measure) =>
      values[measure] === undefined
        ? `${measure} -`
        : `${measure} ${values[measure]}${was?.[measure] !== undefined && was[measure] !== values[measure] ? ` (baseline ${was[measure]})` : ""}`,
    );
    console.log(`${name}: ${cells.join(", ")}${was?.pending ? ` [pending: ${was.pending}]` : ""}`);
  }
}
