import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CEILING_MEASURES, STAT_STATES, readKnownViolations, toleranceBand } from "./lib/work-gates.mjs";

const REPORT_BEGIN = "=====BEGIN SCALE REPORT JSON=====";
const REPORT_END = "=====END SCALE REPORT JSON=====";
const FLOOR_MS = 2;
const REGRESSION_FACTOR = 1.25;
const STAMP = /^\S+Z /;

/** Reads a report from a JSON file, from a job log that carries the BEGIN/END block, or from the case tables of an older log. */
export function parseReport(text) {
  const lines = text.split("\n").map((line) => line.replace(STAMP, "").replace(/\r$/, ""));
  const begin = lines.findIndex((line) => line.trim() === REPORT_BEGIN);
  const end = lines.findIndex((line) => line.trim() === REPORT_END);
  if (begin >= 0 && end > begin) return JSON.parse(lines.slice(begin + 1, end).join("\n"));
  if (text.trimStart().startsWith("{")) return JSON.parse(text);
  const results = {};
  const reported = [];
  const failures = [];
  let tier;
  for (const line of lines) {
    const tierLine = /^Tier ([SML]): generated/.exec(line);
    if (tierLine) {
      tier = tierLine[1];
      results[tier] ??= { cases: [], finalize: undefined };
      continue;
    }
    const row = /^(\S.*?)\s{2,}([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(\d+)(?:\s+(\d+|-))?$/.exec(line);
    if (row && tier) {
      const entry = {
        name: row[1],
        medianMs: Number(row[2]),
        p90Ms: Number(row[3]),
        statements: Number(row[4]),
        rows: Number(row[5]),
        bytes: Number(row[6]),
        ...(row[7] && row[7] !== "-" ? { vmSteps: Number(row[7]) } : {}),
      };
      const cases = results[tier].cases;
      const at = cases.findIndex((candidate) => candidate.name === entry.name);
      if (at >= 0) cases[at] = entry;
      else cases.push(entry);
      continue;
    }
    const write = /^finalizeSession transaction\s+([\d.]+)\s+([\d.]+)$/.exec(line);
    if (write && tier) results[tier].finalize = { medianMs: Number(write[1]), p90Ms: Number(write[2]) };
    const known = /^known violation: (.+) \((\w+)\): (.*)$/.exec(line);
    if (known) reported.push({ name: known[1], gate: known[2], detail: known[3] });
    const failure = /^FAIL (.*)$/.exec(line);
    if (failure) failures.push(failure[1]);
  }
  if (Object.keys(results).length === 0) throw new Error("No scale report found in the input.");
  return { tiers: Object.keys(results), results, knownViolationsReported: reported, failures };
}

const byName = (tier) => new Map((tier?.cases ?? []).map((entry) => [entry.name, entry]));
const floor = (value) => Math.max(value, FLOOR_MS);

/** The report's name for each work-baseline measure a scale case carries. */
const SAME_DATA_MEASURES = [
  ["statements", "executions"],
  ["vmSteps", "vmSteps"],
  ["rows", "rows"],
  ["aggregatedRows", "aggregatedRows"],
];

/**
 * Why a case did more SQL work after than before on the same tier, or undefined. The same tier is the same seeded data,
 * so this is the work baseline's comparison and takes its tolerance (lib/work-gates.mjs, BASELINE_TOLERANCE: counts
 * exact, VM steps 2% capped at 5,000, plus 50), not the growth rule between two tiers. A measure only one report has
 * (VM steps before Node 26.8, older reports) is skipped.
 */
export function workRegression(was, now) {
  const grew = [];
  for (const [field, measure] of SAME_DATA_MEASURES) {
    if (was[field] === undefined || now[field] === undefined) continue;
    const { high } = toleranceBand(measure, was[field]);
    if (now[field] > high) grew.push(`${measure} ${was[field]} -> ${now[field]} (allowed up to ${high})`);
  }
  return grew.length > 0 ? grew.join(", ") : undefined;
}

/** Per-case table rows and the list of problems; an empty `problems` list means the comparison passes. */
export function compareReports(before, after, { knownViolations = {}, phase } = {}) {
  const problems = [];
  const rows = [];
  const tiers = ["S", "M", "L"].filter((tier) => before.results[tier] && after.results[tier]);
  const largest = tiers.includes("L") ? "L" : tiers.includes("M") ? "M" : undefined;
  for (const name of [...byName(after.results[largest ?? "S"]).keys()]) {
    const row = { name, cells: {} };
    for (const tier of tiers) {
      const was = byName(before.results[tier]).get(name);
      const now = byName(after.results[tier]).get(name);
      if (!was || !now) continue;
      row.cells[tier] = {
        before: was.p90Ms,
        after: now.p90Ms,
        rowsBefore: was.rows,
        rowsAfter: now.rows,
        bytesBefore: was.bytes,
        bytesAfter: now.bytes,
        vmStepsBefore: was.vmSteps,
        vmStepsAfter: now.vmSteps,
      };
      // Reads are judged by work; p90 is printed only. The write transaction below stays a time contract.
      // Both planner-statistics states when both reports have the analyzed pass (older reports have one state).
      const regression = workRegression(was, now);
      if (regression) problems.push(`${name}: work at ${tier} regressed, ${regression}`);
      const analyzed = was.analyzed && now.analyzed ? workRegression(was.analyzed, now.analyzed) : undefined;
      if (analyzed) problems.push(`${name}: work at ${tier} after ANALYZE regressed, ${analyzed}`);
    }
    rows.push(row);
  }
  for (const tier of tiers) {
    const was = before.results[tier].finalize?.p90Ms;
    const now = after.results[tier].finalize?.p90Ms;
    if (was !== undefined && now !== undefined && now > REGRESSION_FACTOR * floor(was))
      problems.push(`finalizeSession: transaction p90 at ${tier} regressed ${was} -> ${now} ms`);
  }
  const keyOf = (entry) => `${entry.name}|${entry.gate}`;
  const beforeKeys = new Set((before.knownViolationsReported ?? []).map(keyOf));
  const afterKeys = new Set((after.knownViolationsReported ?? []).map(keyOf));
  // A violation that left the list because a budget now exempts the case from the rows formula is not fixed: it is
  // listed apart, with the formula's numbers, so removing the known entry cannot read as a repair.
  const exemptKeys = new Set((after.exempted ?? []).map(keyOf));
  const gone = [...beforeKeys].filter((key) => !afterKeys.has(key));
  const moved = {
    fixed: gone.filter((key) => !exemptKeys.has(key)),
    exempted: gone.filter((key) => exemptKeys.has(key)),
    added: [...afterKeys].filter((key) => !beforeKeys.has(key)),
  };
  for (const key of moved.added) problems.push(`${key.replace("|", " (")}): a gate moved from passing to violated`);
  for (const message of after.failures ?? []) problems.push(`after run failed: ${message}`);
  if (phase !== undefined) {
    for (const [name, entries] of Object.entries(knownViolations))
      for (const entry of entries)
        if (entry.phase <= phase) {
          if (afterKeys.has(`${name}|${entry.gate}`))
            problems.push(`${name}: the ${entry.gate} violation attributed to phase ${entry.phase} is still reported`);
          else
            problems.push(
              `${name}: the ${entry.gate} entry for phase ${entry.phase} is still listed in scale-known-violations.json`,
            );
        }
  }
  return { rows, tiers, problems, moved };
}

/**
 * Writes each known growth, rows, aggregated or budget violation's ceiling (`at[tier][state]`: the measures its gate compares,
 * lib/work-gates.mjs CEILING_MEASURES) from a report, for every tier above S the report has, in the directions the work baseline allows: a lower value is written, a raise
 * inside the band keeps the recorded value, and a raise beyond it needs `reason` and `issue` and adds a `raised` entry.
 * A case the report does not have keeps its ceilings. Returns the updated entries and the refusals.
 */
export function recordCeilings(report, knownViolations, { reason, issue } = {}) {
  const refusals = [];
  const explained = Boolean(reason?.trim()) && /^#\d+$/.test(issue ?? "");
  const updated = JSON.parse(JSON.stringify(knownViolations));
  for (const tier of ["M", "L"]) {
    const cases = byName(report.results[tier]);
    if (cases.size === 0) continue;
    for (const [name, entries] of Object.entries(updated)) {
      const entry = cases.get(name);
      if (!entry) continue;
      for (const known of entries) {
        if (known.gate === "write") continue;
        const at = (known.at ??= {});
        const recorded = (at[tier] ??= {});
        for (const state of STAT_STATES) {
          const work = state === "no-stats" ? entry : entry.analyzed;
          if (!work) continue;
          const was = recorded[state] ?? {};
          const next = {};
          for (const [field, measure] of CEILING_MEASURES[known.gate] ?? []) {
            const value = work[field];
            if (value === undefined) {
              if (was[field] !== undefined) next[field] = was[field];
              continue;
            }
            if (was[field] === undefined || value <= was[field]) next[field] = value;
            else if (value <= toleranceBand(measure, was[field]).high) next[field] = was[field];
            else if (!explained)
              refusals.push(
                `${name} (${known.gate}) at ${tier} (${state}): ${measure} ${was[field]} -> ${value} is a raise; pass --reason and --issue=#n`,
              );
            else {
              next[field] = value;
              (known.raised ??= []).push({
                tier,
                state,
                measure,
                from: was[field],
                to: value,
                issue,
                reason: reason.trim(),
              });
            }
          }
          recorded[state] = next;
        }
      }
    }
  }
  return { knownViolations: updated, refusals };
}

function format(result) {
  const lines = [];
  const cell = (value) => (value === undefined ? "-" : String(value));
  lines.push(
    [
      "case",
      ...result.tiers.map((tier) => `p90 ${tier} before->after`),
      "rows L before->after",
      "bytes L before->after",
      "VM steps L before->after",
    ].join("  |  "),
  );
  for (const row of result.rows) {
    const last = row.cells[result.tiers[result.tiers.length - 1]];
    lines.push(
      [
        row.name,
        ...result.tiers.map((tier) =>
          row.cells[tier] ? `${row.cells[tier].before} -> ${row.cells[tier].after}` : "-",
        ),
        last ? `${cell(last.rowsBefore)} -> ${cell(last.rowsAfter)}` : "-",
        last ? `${cell(last.bytesBefore)} -> ${cell(last.bytesAfter)}` : "-",
        last ? `${cell(last.vmStepsBefore)} -> ${cell(last.vmStepsAfter)}` : "-",
      ].join("  |  "),
    );
  }
  lines.push(
    `gates fixed: ${result.moved.fixed.length}   exempted by a budget (not fixed): ${result.moved.exempted.length}   gates newly violated: ${result.moved.added.length}   problems: ${result.problems.length}`,
  );
  for (const key of result.moved.fixed) lines.push(`fixed: ${key.replace("|", " (")}) now passes its rule`);
  for (const key of result.moved.exempted)
    lines.push(`exempted, not fixed: ${key.replace("|", " (")}) still fails the rows formula; its budget decides now`);
  for (const problem of result.problems) lines.push(`PROBLEM ${problem}`);
  return lines.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  const files = args.filter((argument) => !argument.startsWith("--"));
  const here = dirname(fileURLToPath(import.meta.url));
  const knownPath = join(here, "scale-known-violations.json");
  if (args.includes("--record-ceilings")) {
    if (files.length !== 1)
      throw new Error("Usage: scale-compare.mjs --record-ceilings <report> [--reason=... --issue=#n]");
    const valueOf = (name) => args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
    const { knownViolations, refusals } = recordCeilings(
      parseReport(readFileSync(files[0], "utf8")),
      readKnownViolations(readFileSync(knownPath, "utf8")),
      { reason: valueOf("reason"), issue: valueOf("issue") },
    );
    for (const refusal of refusals) console.error(`REFUSED ${refusal}`);
    if (refusals.length > 0) process.exitCode = 1;
    else {
      writeFileSync(knownPath, `${JSON.stringify(knownViolations, null, 2)}\n`);
      console.log(`Recorded the known violations' ceilings in ${knownPath}.`);
    }
    return;
  }
  if (files.length !== 2)
    throw new Error("Usage: scale-compare.mjs <before> <after> [--phase=<n>]  (JSON report or job log)");
  const phaseArgument = args.find((argument) => argument.startsWith("--phase="));
  const phase = phaseArgument ? Number(phaseArgument.slice(8)) : undefined;
  const knownViolations = readKnownViolations(readFileSync(knownPath, "utf8"));
  const result = compareReports(
    parseReport(readFileSync(files[0], "utf8")),
    parseReport(readFileSync(files[1], "utf8")),
    { knownViolations, phase },
  );
  console.log(format(result));
  if (result.problems.length > 0) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "The comparison failed.");
    process.exitCode = 1;
  }
}
