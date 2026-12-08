import { omitWhenComplete } from "@work-intelligence/core";

/**
 * Added to every result that reports an ID miss: an Agent that shortened an ID otherwise only learns that it "does not exist".
 *
 * @internal test-only (exported so tests compare the exact sentence)
 */
export const ID_RULE = "IDs match whole; a prefix or short form is not accepted.";

/** Outcomes that say a given ID matched nothing (in this project or this request). */
const ID_MISS_OUTCOMES: ReadonlySet<unknown> = new Set(["not_found", "invalid_link", "invalid_sources"]);

/** Whether a result reports an ID that matched nothing: the outcome itself, an evidence issue, or one verdict's result. */
function reportsIdMiss(result: {
  outcome?: unknown;
  reason?: unknown;
  evidenceIssues?: unknown;
  results?: unknown;
}): boolean {
  if (ID_MISS_OUTCOMES.has(result.outcome)) return true;
  if (
    result.reason === "invalid_evidence" &&
    Array.isArray(result.evidenceIssues) &&
    result.evidenceIssues.some((issue: { code?: unknown }) => issue?.code === "not_found_or_other_project")
  ) {
    return true;
  }
  return (
    Array.isArray(result.results) &&
    result.results.some((entry: { outcome?: unknown }) => entry?.outcome === "not_in_request")
  );
}

/** The Agent's form of an operation result: complete completeness dropped at its known places, and the ID rule on an ID miss. */
export function agentForm(result: unknown): unknown {
  if (typeof result !== "object" || result === null) return result;
  const shaped = omitWhenComplete(result);
  return reportsIdMiss(shaped) ? { ...shaped, idRule: ID_RULE } : shaped;
}
