import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { ledgerConflicts } from "./lib/ledger-history.mjs";
import {
  LEDGER_FILES,
  liveViolations,
  readKnownViolations,
  recordCeilingMoves,
  repositoryTolerance,
  scopeOf,
  toleranceBand,
} from "./lib/work-gates.mjs";
import { isMainModule } from "../../../scripts/main-module.mjs";

/**
 * @typedef {import("./lib/work-gates.mjs").Tolerance} Tolerance
 * @typedef {import("./lib/work-gates.mjs").KnownViolations} KnownViolations
 * @typedef {{ name: string, p90Ms: number, medianMs?: number, rows: number, bytes: number, statements?: number, vmSteps?: number }} ScaleCase
 * @typedef {{ cases: ScaleCase[], finalize?: { p90Ms: number, medianMs?: number, rows?: number, vmSteps?: number } }} ScaleTier
 * @typedef {{ name: string, gate: string, tier?: string, detail: string }} Reported
 * @typedef {{ tiers?: string[], results: Record<string, ScaleTier>, knownViolationsReported?: Reported[], exempted?: Reported[], failures?: string[] }} ScaleReport
 * @typedef {{ statements?: number, vmSteps?: number, rows?: number, aggregatedRows?: number }} Work
 * @typedef {{ before: number, after: number, rowsBefore: number, rowsAfter: number, bytesBefore: number, bytesAfter: number, vmStepsBefore?: number, vmStepsAfter?: number }} Cell the p90, rows, bytes and VM steps of a case at one tier, before and after
 * @typedef {{ name: string, cells: Record<string, Cell> }} Row
 * @typedef {{ rows: Row[], tiers: string[], problems: string[], moved: { fixed: string[], exempted: string[], added: string[] } }} Comparison
 */

const REPORT_BEGIN = "=====BEGIN SCALE REPORT JSON=====";
const REPORT_END = "=====END SCALE REPORT JSON=====";
const STAMP = /^\S+Z /;

/**
 * A line of the report block that JSON.stringify(report, null, 2) wrote: the opening `{`, the closing `}`, or a line
 * indented by at least two spaces. Every other line of the block is another stream's (a job log interleaves stderr, such
 * as the bench's FAIL lines, into the block): a column-0 line that is neither brace. O(lines).
 */
/** @param {string} line */
const isReportLine = (line) => line === "{" || line === "}" || line.startsWith("  ");

/**
 * Reads a report from a JSON file, from a job log that carries the BEGIN/END block, or, when the log has no such marker
 * at all, from the case tables of an older log. A block with only one of its two markers is an error, never the tables.
 * @param {string} text
 * @returns {ScaleReport}
 */
export function parseReport(text) {
  const lines = text.split("\n").map((line) => line.replace(STAMP, "").replace(/\r$/, ""));
  const begin = lines.findIndex((line) => line.trim() === REPORT_BEGIN);
  const end = lines.findIndex((line) => line.trim() === REPORT_END);
  // A block that was opened and not closed (a job killed while it wrote the report), or closed and never opened, is no
  // report: reading the case tables of the same log instead would return a report without its verdicts and owed items.
  if ((begin >= 0 || end >= 0) && !(begin >= 0 && end > begin))
    throw new Error(
      `The scale report block is ${begin >= 0 ? "opened but not closed" : "closed but never opened"}: ${begin >= 0 ? REPORT_BEGIN : REPORT_END} without its pair, so the run did not finish writing its report.`,
    );
  if (begin >= 0)
    return JSON.parse(
      lines
        .slice(begin + 1, end)
        .filter(isReportLine)
        .join("\n"),
    );
  if (text.trimStart().startsWith("{")) return JSON.parse(text);
  /** @type {Record<string, any>} */
  const results = {};
  /** @type {Array<{ name: string, gate: string, detail: string }>} */
  const reported = [];
  /** @type {string[]} */
  const failures = [];
  /** @type {string | undefined} */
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
      const at = cases.findIndex((/** @type {ScaleCase} */ candidate) => candidate.name === entry.name);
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

/**
 * A violation's key `case|gate|tier`, as text.
 * @param {string} key
 */
const describe = (key) => {
  const [name, gate, tier] = key.split("|");
  return `${name} (${gate})${tier ? ` at ${tier}` : ""}`;
};

/** @param {ScaleTier | undefined} tier */
const byName = (tier) => new Map((tier?.cases ?? []).map((entry) => [entry.name, entry]));

/** The report's name for each work-baseline measure a scale case carries. */
const SAME_DATA_MEASURES = /** @type {Array<[keyof Work, import("./lib/work-gates.mjs").WorkMeasure]>} */ ([
  ["statements", "executions"],
  ["vmSteps", "vmSteps"],
  ["rows", "rows"],
  ["aggregatedRows", "aggregatedRows"],
]);

/**
 * Why a case did more SQL work after than before on the same tier, or undefined. The same tier is the same seeded data,
 * so this is the work baseline's comparison and takes its tolerance (the `(tolerance)` sequence of work-baseline.json:
 * counts exact, VM steps 2% capped at 5,000, plus 50), not the growth rule between two tiers. A measure only one report
 * has (VM steps before Node 26.8, older reports) is skipped.
 * @param {Work} was
 * @param {Work} now
 * @param {Tolerance} [tolerance]
 * @returns {string | undefined}
 */
export function workRegression(was, now, tolerance = repositoryTolerance()) {
  const grew = [];
  for (const [field, measure] of SAME_DATA_MEASURES) {
    if (was[field] === undefined || now[field] === undefined) continue;
    const { high } = toleranceBand(measure, was[field], tolerance);
    if (now[field] > high) grew.push(`${measure} ${was[field]} -> ${now[field]} (allowed up to ${high})`);
  }
  return grew.length > 0 ? grew.join(", ") : undefined;
}

/**
 * Per-case table rows and the list of problems; an empty `problems` list means the comparison passes. Every tier is
 * judged on its own, as the scale bench judges every tier above S (lib/scale-gates.mjs): a case is compared at each tier
 * both reports have it, and a reported violation is the item (case, gate, tier), not the case and gate.
 * @param {ScaleReport} before
 * @param {ScaleReport} after
 * @param {{ knownViolations?: KnownViolations, phase?: number }} [options]
 * @returns {Comparison}
 */
export function compareReports(before, after, { knownViolations = {}, phase } = {}) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Row[]} */
  const rows = [];
  const tiers = ["S", "M", "L"].filter((tier) => before.results[tier] && after.results[tier]);
  for (const name of new Set(tiers.flatMap((tier) => [...byName(after.results[tier]).keys()]))) {
    /** @type {Row} */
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
      // Reads are judged by work; p90 is printed only. So is the write transaction below.
      const regression = workRegression(was, now);
      if (regression) problems.push(`${name}: work at ${tier} regressed, ${regression}`);
    }
    rows.push(row);
  }
  for (const tier of tiers) {
    const was = before.results[tier].finalize;
    const now = after.results[tier].finalize;
    const regression = was?.rows !== undefined && now?.rows !== undefined ? workRegression(was, now) : undefined;
    if (regression) problems.push(`finalizeSession: transaction work at ${tier} regressed, ${regression}`);
  }
  const keyOf = (/** @type {Reported} */ entry) => `${entry.name}|${entry.gate}|${entry.tier ?? ""}`;
  const beforeKeys = new Set((before.knownViolationsReported ?? []).map(keyOf));
  const afterKeys = new Set((after.knownViolationsReported ?? []).map(keyOf));
  const afterGates = new Set((after.knownViolationsReported ?? []).map((entry) => `${entry.name}|${entry.gate}`));
  // A violation that left the list because a budget now exempts the case from the rows formula is not fixed: it is
  // listed apart, with the formula's numbers, so removing the known entry cannot read as a repair.
  const exemptKeys = new Set((after.exempted ?? []).map(keyOf));
  const gone = [...beforeKeys].filter((key) => !afterKeys.has(key));
  const moved = {
    fixed: gone.filter((key) => !exemptKeys.has(key)),
    exempted: gone.filter((key) => exemptKeys.has(key)),
    added: [...afterKeys].filter((key) => !beforeKeys.has(key)),
  };
  for (const key of moved.added) problems.push(`${describe(key)}: a gate moved from passing to violated`);
  for (const message of after.failures ?? []) problems.push(`after run failed: ${message}`);
  if (phase !== undefined) {
    for (const [name, entries] of Object.entries(knownViolations))
      for (const entry of entries) {
        const attributed = scopeOf(entry).phase;
        if (attributed !== undefined && attributed <= phase) {
          if (afterGates.has(`${name}|${entry.gate}`))
            problems.push(`${name}: the ${entry.gate} violation attributed to phase ${attributed} is still reported`);
          else
            problems.push(
              `${name}: the ${entry.gate} entry for phase ${attributed} is still listed in scale-known-violations.json; retire it`,
            );
        }
      }
  }
  return { rows, tiers, problems, moved };
}

/**
 * The events a report owes each known growth, rows, aggregated or budget violation (lib/work-gates.mjs,
 * recordCeilingMoves), for every tier above S the report has: the measures of its gate that left the band of the
 * ceiling's last event, appended to the tier's log with `reason` and `issue`. A case the report does not have keeps its
 * ceilings. Returns the updated entries and the refusals.
 * @param {ScaleReport} report
 * @param {KnownViolations} knownViolations
 * @param {{ reason?: string, issue?: string, conflicts?: Set<string> }} [options]
 * @returns {{ knownViolations: KnownViolations, refusals: string[] }}
 */
export function recordCeilings(report, knownViolations, { reason, issue, conflicts } = {}) {
  const tiers = (/** @type {string} */ name) =>
    Object.fromEntries(
      ["M", "L"].flatMap((tier) => {
        const entry = byName(report.results[tier]).get(name);
        return entry ? [[tier, entry]] : [];
      }),
    );
  return recordCeilingMoves(knownViolations, tiers, { reason, issue, conflicts });
}

/** @param {Comparison} result */
function format(result) {
  const lines = [];
  const cell = (/** @type {number | undefined} */ value) => (value === undefined ? "-" : String(value));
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
  for (const key of result.moved.fixed) lines.push(`fixed: ${describe(key)} now passes its rule`);
  for (const key of result.moved.exempted)
    lines.push(`exempted, not fixed: ${describe(key)} still fails the rows formula; its budget decides now`);
  for (const problem of result.problems) lines.push(`PROBLEM ${problem}`);
  return lines.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  const files = args.filter((argument) => !argument.startsWith("--"));
  const valueOf = (/** @type {string} */ name) =>
    args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
  // The checkout whose known violations and history are read and written: this one, or `--repo=<dir>` (the tests').
  const repository = valueOf("repo") ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const knownPath = join(repository, LEDGER_FILES[1].path);
  if (args.includes("--record-ceilings")) {
    if (files.length !== 1)
      throw new Error("Usage: scale-compare.mjs --record-ceilings <report> [--reason=... --issue=#n] [--repo=<dir>]");
    const known = readKnownViolations(readFileSync(knownPath, "utf8"));
    const { knownViolations, refusals } = recordCeilings(parseReport(readFileSync(files[0], "utf8")), known, {
      reason: valueOf("reason"),
      issue: valueOf("issue"),
      // R2b, as the history check judges it: a ceiling whose value events of the history leave undecided is written again.
      conflicts: ledgerConflicts(repository, LEDGER_FILES[1], known),
    });
    for (const refusal of refusals) console.error(`REFUSED ${refusal}`);
    if (refusals.length > 0) process.exitCode = 1;
    else {
      writeFileSync(knownPath, `${JSON.stringify(knownViolations, null, 2)}\n`);
      console.log(`Recorded the known violations' ceilings in ${knownPath}.`);
    }
    return;
  }
  if (files.length !== 2)
    throw new Error("Usage: scale-compare.mjs <before> <after> [--phase=<n>] [--repo=<dir>]  (JSON report or job log)");
  const phaseArgument = args.find((argument) => argument.startsWith("--phase="));
  const phase = phaseArgument ? Number(phaseArgument.slice(8)) : undefined;
  const knownViolations = liveViolations(readKnownViolations(readFileSync(knownPath, "utf8")));
  const result = compareReports(
    parseReport(readFileSync(files[0], "utf8")),
    parseReport(readFileSync(files[1], "utf8")),
    { knownViolations, phase },
  );
  console.log(format(result));
  if (result.problems.length > 0) process.exitCode = 1;
}

if (isMainModule(import.meta)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "The comparison failed.");
    process.exitCode = 1;
  }
}
