import console from "node:console";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GROWTH } from "./lib/work-gates.mjs";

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

/**
 * Why a case did more SQL work after than before on the same tier, or undefined: the same limits as the growth gate
 * (lib/work-gates.mjs). VM steps only when both reports have them (older reports and Node before 26.8 do not).
 */
function workRegression(was, now) {
  if (
    was.statements !== undefined &&
    now.statements !== undefined &&
    now.statements > was.statements + GROWTH.executionsSlack
  )
    return `executions ${was.statements} -> ${now.statements}`;
  if (
    was.vmSteps !== undefined &&
    now.vmSteps !== undefined &&
    now.vmSteps > GROWTH.vmFactor * was.vmSteps + GROWTH.vmSlack
  )
    return `VM steps ${was.vmSteps} -> ${now.vmSteps}`;
  return undefined;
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
      if (tier === largest && now.rows > was.rows)
        problems.push(`${name}: rows at ${tier} grew ${was.rows} -> ${now.rows}`);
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
  if (files.length !== 2)
    throw new Error("Usage: scale-compare.mjs <before> <after> [--phase=<n>]  (JSON report or job log)");
  const phaseArgument = args.find((argument) => argument.startsWith("--phase="));
  const phase = phaseArgument ? Number(phaseArgument.slice(8)) : undefined;
  const here = dirname(fileURLToPath(import.meta.url));
  const knownViolations = JSON.parse(readFileSync(join(here, "scale-known-violations.json"), "utf8"));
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
