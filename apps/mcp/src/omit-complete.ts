/** MCP carries `completeness` only when the answer is not complete; no field means complete (decision D3). Storage and REST always carry it. */
export function omitWhenComplete<T extends object>(result: T): T {
  const completeness = (result as { completeness?: { state?: string } }).completeness;
  if (completeness === undefined || completeness.state !== "complete") return result;
  const { completeness: _complete, ...rest } = result as T & { completeness?: unknown };
  return rest as T;
}
