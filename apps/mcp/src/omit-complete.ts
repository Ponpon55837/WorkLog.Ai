/** Fields that carry a Completeness: the answer's own, and the candidate overlap scan (#551). */
const COMPLETENESS_FIELDS = ["completeness", "overlapScan"] as const;

/** MCP carries a completeness only when the answer is not complete; no field means complete (decision D3). Storage and REST always carry it. */
export function omitWhenComplete<T extends object>(result: T): T {
  const fields = result as Record<string, { state?: string } | undefined>;
  const complete = COMPLETENESS_FIELDS.filter((field) => fields[field]?.state === "complete");
  if (complete.length === 0) return result;
  const rest = { ...result } as Record<string, unknown>;
  for (const field of complete) delete rest[field];
  return rest as T;
}
