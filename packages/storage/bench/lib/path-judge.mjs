/*
 * The verdict on one public path answer against the unbudgeted truth, and the totals of a group of answers.
 * A "complete" answer states a fact: found with the shortest length, or no path at all. A found path, complete or not,
 * must be a chain of relations the data holds.
 */
import { related, truthDistance } from "./path-truth.mjs";

/** @type {Record<string, string>} */
const WINDOW_CAUSES = {
  "graph.pathSearch": "candidates",
  "graph.pathSearch.scan": "scan",
  "graph.pathDerived": "derivedCut",
};

/** @param {{ unresumable?: { window: string }, alsoUnresumable?: ReadonlyArray<{ window: string }> }} completeness */
function partialCause(completeness) {
  const windows = [completeness.unresumable, ...(completeness.alsoUnresumable ?? [])].map((item) => {
    const cause = WINDOW_CAUSES[item?.window ?? ""];
    if (!cause) throw new Error(`Unknown partial window ${item?.window}`);
    return cause;
  });
  return windows.length > 1 ? "both" : windows[0];
}

/**
 * @param {import("./path-truth.mjs").PathModel} model
 * @param {{ from: string, to: string, projectId?: string, includeDerived?: boolean }} query
 * @param {import("@work-intelligence/core").GraphPathResult} answer
 */
export function judgeAnswer(model, query, answer) {
  if (answer.outcome !== "graph_path") throw new Error(`The search did not answer: ${answer.outcome}`);
  // A projection's "pending" is no answer of today's search; a run that meets one has to be taught what it means.
  if (answer.completeness.state === "pending") throw new Error("The search answered pending.");
  const truth = truthDistance(model, query.from, query.to, query);
  const complete = answer.completeness.state === "complete";
  let at = query.from;
  const chained = answer.steps.every((step) => {
    const follows = step.from.id === at && related(model, step.from.id, step.to.id, query);
    at = step.to.id;
    return follows;
  });
  return {
    truth,
    complete,
    found: answer.found,
    steps: answer.found ? answer.steps.length : null,
    cause: answer.completeness.state === "complete" ? null : partialCause(answer.completeness),
    wrongComplete: complete && (answer.found ? answer.steps.length !== truth : truth !== null),
    invalidPath: answer.found && (!chained || at !== query.to),
  };
}

/**
 * @param {number[]} values
 * @param {number} fraction
 */
function percentile(values, fraction) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)].toFixed(2));
}

/** @param {Array<number | null | undefined>} values */
function spread(values) {
  const known = values.flatMap((value) => (typeof value === "number" ? [value] : []));
  return { p50: percentile(known, 0.5), p90: percentile(known, 0.9), max: percentile(known, 1) };
}

/** @param {Array<Record<string, any>>} results one judged answer per distinct question */
export function summarizeGroup(results, { timeoutMs = Number.POSITIVE_INFINITY } = {}) {
  const outcomes = { shortest: 0, noPath: 0, partialFound: 0, partialMissing: 0, timeout: 0 };
  const partialCauses = { candidates: 0, scan: 0, both: 0, derivedCut: 0 };
  const truthDistances = {};
  for (const result of results) {
    const slow = result.ms > timeoutMs;
    const outcome = slow
      ? "timeout"
      : result.complete
        ? result.found
          ? "shortest"
          : "noPath"
        : result.found
          ? "partialFound"
          : "partialMissing";
    outcomes[outcome] += 1;
    if (!result.complete) partialCauses[result.cause] += 1;
    const distance = result.truth === null ? "none" : String(result.truth);
    truthDistances[distance] = (truthDistances[distance] ?? 0) + 1;
  }
  const partial = results.filter((result) => !result.complete).length;
  return {
    questions: results.length,
    outcomes,
    partialRate: Number((partial / results.length).toFixed(4)),
    partialCauses,
    wrongComplete: results.filter((result) => result.wrongComplete).length,
    invalidPath: results.filter((result) => result.invalidPath).length,
    truthDistances,
    candidates: spread(results.map((result) => result.candidates)),
    scannedSessions: spread(results.map((result) => result.scanned)),
    sqlRows: spread(results.map((result) => result.rows)),
    latencyMs: spread(results.map((result) => result.ms)),
    latencyCompleteMs: spread(results.filter((result) => result.complete).map((result) => result.ms)),
  };
}

/** The reasons a run is red. @param {Record<string, ReturnType<typeof summarizeGroup>>} groups */
export function violationsOf(groups) {
  return Object.entries(groups).flatMap(([name, group]) => [
    ...(group.wrongComplete ? [`${name}: ${group.wrongComplete} complete answer(s) differ from the truth`] : []),
    ...(group.invalidPath ? [`${name}: ${group.invalidPath} path(s) are not paths of the data`] : []),
  ]);
}
