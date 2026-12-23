import { omitWhenComplete } from "@work-intelligence/core";

/** Added to every result that reports an ID miss: an Agent that shortened an ID otherwise only learns that it "does not exist". */
export const ID_RULE = "IDs match whole; a prefix or short form is not accepted.";

/** The codes that say a given ID matched nothing (in this project or this request), whether of a result or of one entry. */
const ID_MISS_CODES: ReadonlySet<unknown> = new Set([
  "not_found",
  "invalid_link",
  "invalid_sources",
  "not_found_or_other_project",
  "not_in_request",
  "source_not_in_request",
]);

export const isIdMiss = (code: unknown): boolean => ID_MISS_CODES.has(code);

/** The Agent's form of an operation result: complete completeness dropped at its known places, and the ID rule on an ID miss. */
export function agentForm(result: unknown): unknown {
  if (typeof result !== "object" || result === null) return result;
  const shaped: { outcome?: unknown } = omitWhenComplete(result);
  return isIdMiss(shaped.outcome) ? { ...shaped, idRule: ID_RULE } : shaped;
}
