/** Fields that carry a Completeness: the answer's own and the candidate overlap scan (#551). */
const COMPLETENESS_FIELDS = ["completeness", "overlapScan"] as const;

function isComplete(value: unknown): boolean {
  return (value as { state?: string } | undefined)?.state === "complete";
}

/** An embedded list page `{ items, completeness }` (for example Knowledge history and feedback). */
function isPage(value: unknown): value is { items: unknown[]; completeness: unknown } {
  return typeof value === "object" && value !== null && Array.isArray((value as { items?: unknown }).items);
}

/**
 * MCP carries a completeness only when the answer is not complete; no field means complete (decision D3), also inside an
 * embedded list page. Storage and REST always carry it.
 */
export function omitWhenComplete<T extends object>(result: T): T {
  const rest = { ...result } as Record<string, unknown>;
  let changed = false;
  for (const [field, value] of Object.entries(rest)) {
    if ((COMPLETENESS_FIELDS as readonly string[]).includes(field) && isComplete(value)) {
      delete rest[field];
      changed = true;
    } else if (isPage(value) && isComplete(value.completeness)) {
      const { completeness: _complete, ...page } = value;
      rest[field] = page;
      changed = true;
    }
  }
  return changed ? (rest as T) : result;
}
