// The contract as predicates over plain rows, written from the task's formulas. Nothing here imports the product.
//
// A row is { id, key, projectId, status, requestedAt, startedAt, completedAt, reason }; times are canonical ISO text, so
// text order is time order. A scope is a projectId; null (all projects) is a scope like any other.

const OPEN = new Set(["pending", "processing"]);
export const isOpen = (row) => OPEN.has(row.status);

/** null and a project named "null" must not share a scope. */
const scopeOf = (row) => JSON.stringify(row.projectId);

export function openByScope(rows) {
  const scopes = new Map();
  for (const row of rows) {
    if (!isOpen(row)) continue;
    const scope = scopeOf(row);
    scopes.set(scope, [...(scopes.get(scope) ?? []), row]);
  }
  return scopes;
}

/** Contract 1: the scopes that hold more than one open request (none may). */
export const doubledScopes = (rows) => [...openByScope(rows)].filter(([, held]) => held.length > 1).map(([key]) => key);

const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** The requests that were closed before a step and are open after it (none may be). */
export function revived(before, after) {
  const now = byId(after);
  return before.filter((row) => !isOpen(row) && now.has(row.id) && isOpen(now.get(row.id))).map((row) => row.id);
}

/** What a step wrote, by id. */
export function written(before, after) {
  const was = byId(before);
  const now = byId(after);
  return {
    added: after.filter((row) => !was.has(row.id)).map((row) => row.id),
    updated: after.filter((row) => was.has(row.id) && !same(was.get(row.id), row)).map((row) => row.id),
    removed: before.filter((row) => !now.has(row.id)).map((row) => row.id),
  };
}

export const wroteNothing = (before, after) => Object.values(written(before, after)).every((ids) => ids.length === 0);

/**
 * After an import each way, the requests the two machines disagree on. An open request is this machine's own work and is
 * never carried, so only requests closed on at least one side count. `newer-wins`: both hold the same row. `merge` never
 * replaces a row, so both only have to know the request.
 */
export function unsettled(left, right, strategy) {
  const [a, b] = [byId(left), byId(right)];
  const closed = [...left, ...right].filter((row) => !isOpen(row)).map((row) => row.id);
  return [...new Set(closed)].filter((id) =>
    strategy === "merge" ? !a.has(id) || !b.has(id) : !same(a.get(id), b.get(id)),
  );
}
