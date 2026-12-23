// The contract as predicates over plain rows and the table of states. Nothing here imports the product.
//
// A row is { id, key, projectId, status, requestedAt, startedAt, completedAt, reason, content }; times are canonical ISO
// text, so text order is time order. `content` is what completing wrote into the row itself. A result is what completing
// stored beside it: { id, requestId } of a verdict, an examined item, a candidate or a summary.

export const isOpen = (table, row) => table.levels[0].includes(row.status);
export const rankOf = (row) => [row.requestedAt, row.startedAt ?? "", row.completedAt ?? ""].sort().at(-1);

/** null and a project named "null" must not share a scope. */
export const scopeOf = (row) => JSON.stringify(row.projectId);
export const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
export const byId = (rows) => new Map(rows.map((row) => [row.id, row]));

/** The projects that hold more than one open request, for a table whose contract is at most one. */
export function doubledScopes(table, rows) {
  if (!table.oneOpen) return [];
  const open = rows.filter((row) => isOpen(table, row)).map(scopeOf);
  return [...new Set(open.filter((scope, index) => open.indexOf(scope) !== index))];
}

/** Closed before a step and open after it. */
export function revived(table, before, after) {
  const now = byId(after);
  return before
    .filter((row) => !isOpen(table, row) && now.has(row.id) && isOpen(table, now.get(row.id)))
    .map((row) => `${row.id}: ${row.status} -> ${now.get(row.id).status}`);
}

/** Closed rows an import left as neither the copy here nor a closed copy of the file (one that gained a result may). */
export function mixed(table, before, after, file) {
  const [now, theirs] = [byId(after), byId(file)];
  return before
    .filter((row) => !isOpen(table, row) && now.has(row.id) && !same(row, now.get(row.id)))
    .filter((row) => {
      const [left, copy] = [now.get(row.id), theirs.get(row.id)];
      if (table.publishes && left.status === "completed") return false;
      return !(copy && !isOpen(table, copy) && same(copy, left));
    })
    .map((row) => row.id);
}

/** Open requests that started again here and that an older open copy of the file changed. */
export function undoneReopenings(table, before, after, file) {
  const [now, theirs] = [byId(after), byId(file)];
  return before
    .filter((row) => {
      const copy = theirs.get(row.id);
      if (!copy || !isOpen(table, row) || !isOpen(table, copy) || rankOf(copy) >= rankOf(row)) return false;
      return !same(row, now.get(row.id));
    })
    .map((row) => `${row.id}: ${row.status} -> ${now.get(row.id)?.status}`);
}

/** Requests with a stored result that are not completed, for a table whose results complete the request. */
export function unpublished(table, rows, results) {
  if (!table.publishes) return [];
  const now = byId(rows);
  return results
    .filter(({ requestId }) => now.get(requestId)?.status !== "completed")
    .map(({ requestId }) => `${requestId}: ${now.get(requestId)?.status}`);
}

export const lostResults = (before, after) => {
  const kept = new Set(after.map(({ id }) => id));
  return before.filter(({ id }) => !kept.has(id)).map(({ id }) => id);
};

/** Status changes of a local step that the table does not declare. A new row is no change. */
export function undeclared(table, before, after) {
  const now = byId(after);
  const declared = new Set(table.transitions.map(([from, to]) => `${from} -> ${to}`));
  return before
    .filter((row) => now.has(row.id) && now.get(row.id).status !== row.status)
    .map((row) => `${row.status} -> ${now.get(row.id).status}`)
    .filter((change) => !declared.has(change));
}

export function written(before, after) {
  const [was, now] = [byId(before), byId(after)];
  return {
    added: after.filter((row) => !was.has(row.id)).length,
    updated: after.filter((row) => was.has(row.id) && !same(was.get(row.id), row)).length,
    removed: before.filter((row) => !now.has(row.id)).length,
  };
}

/**
 * After an import each way: the requests the two machines disagree on. A request closed on either side is on both; with
 * newer-wins one that both hold is the same row. Open requests that only one side holds are that machine's own work.
 * Two requests under one key (both machines retried the same report) can never be on one machine: not counted.
 */
export function unsettled(table, left, right, strategy) {
  const sides = [byId(left), byId(right)];
  const keys = [left, right].map((rows) => new Map(rows.map((row) => [row.key, row.id])));
  const [closed, open] = [[], []];
  for (const id of new Set([...sides[0].keys(), ...sides[1].keys()])) {
    const copies = sides.map((side) => side.get(id));
    const known = copies.filter(Boolean);
    const isClosed = known.some((row) => !isOpen(table, row));
    if (known.length === 1) {
      const { key } = known[0];
      const taken = key !== null && keys[copies[0] ? 1 : 0].has(key);
      if (isClosed && !taken) closed.push(`${id}: on one machine only`);
    } else if (strategy === "newer-wins" && !same(...copies)) {
      (isClosed ? closed : open).push(`${id}: ${copies.map((row) => row.status).join(" / ")}`);
    }
  }
  return { closed, open };
}
