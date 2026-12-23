// The contract as predicates over plain rows and the table of states. Nothing here imports the product.
//
// A row is { id, key, projectId, status, requestedAt, startedAt, completedAt, reason, content }; times are canonical ISO
// text, so text order is time order. `content` is what completing wrote into the row itself. A result is what completing
// stored beside it: { id, requestId } of a verdict, an examined item, a candidate or a summary.

import { holdsLevel, rankOf, retriedAs, scopeOf } from "../exit-open-requests/merge.mjs";
import { misjoined as misjoinedRows } from "../exit-open-requests/truth.mjs";
export { uncompleted } from "../exit-open-requests/truth.mjs";

export { rankOf, scopeOf };
/** Two questions, both answered by the level: does it take the place of its scope, and can a call under its id do so. */
export const holdsPlace = (table, row) => holdsLevel(table.open, row.status);
export const canRetry = (table, row) => retriedAs(table.open, table.transitions, row.status) !== undefined;
export const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
export const byId = (rows) => new Map(rows.map((row) => [row.id, row]));

/** The number of results follows from the results, which are united: it is not part of which copy was kept. */
export function misjoined(table, before, after, file, strategy) {
  const told = (rows) => (table.counts ? rows.map((row) => ({ ...row, content: null })) : rows);
  return misjoinedRows(told(before), told(after), told(file), strategy);
}

/** Completed requests that hold another number than that of their results. */
export function miscounted(table, rows, results) {
  if (!table.counts) return [];
  const held = Map.groupBy(results, ({ requestId }) => requestId);
  return rows
    .filter((row) => row.status === "completed" && row.content !== (held.get(row.id)?.length ?? 0))
    .map((row) => `${row.id}: ${row.content} of ${held.get(row.id)?.length ?? 0}`);
}

/** The projects that hold more than one open request, for a table whose contract is at most one. */
export function doubledScopes(table, rows) {
  if (!table.oneOpen) return [];
  const open = rows.filter((row) => holdsPlace(table, row)).map(scopeOf);
  return [...new Set(open.filter((scope, index) => open.indexOf(scope) !== index))];
}

/** The requests whose retry under the same id would give a project a second open one. */
export function doublingRetries(table, rows) {
  if (!table.oneOpen) return [];
  return rows
    .filter((row) => canRetry(table, row))
    .filter((row) => {
      const status = retriedAs(table.open, table.transitions, row.status);
      const retried = rows.map((other) => (other === row ? { ...row, status } : other));
      return doubledScopes(table, retried).includes(scopeOf(row));
    })
    .map((row) => `${row.id}: ${row.status}`);
}

/** Closed before a step and open after it. */
export function revived(table, before, after) {
  const now = byId(after);
  return before
    .filter((row) => !holdsPlace(table, row) && now.has(row.id) && holdsPlace(table, now.get(row.id)))
    .map((row) => `${row.id}: ${row.status} -> ${now.get(row.id).status}`);
}

/** Open requests an import wrote: one that is open after it is the row that was here before it. */
export function carried(table, before, after) {
  const was = byId(before);
  return after
    .filter((row) => holdsPlace(table, row) && !(was.has(row.id) && same(was.get(row.id), row)))
    .map((row) => `${row.id}: ${was.get(row.id)?.status ?? "(none)"} -> ${row.status}`);
}

/** Results of the file that an import did not add although their request is here, where results are rows of their own. */
export function ununited(table, after, results, fileResults) {
  if (!table.unites) return [];
  const [here, kept] = [byId(after), byId(results)];
  return fileResults.filter(({ id, requestId }) => here.has(requestId) && !kept.has(id)).map(({ id }) => id);
}

/** What an upgrade left other than: the request of a scope created last as it was, the other open ones closed, no time. */
export function misconsolidated(table, before, after) {
  const now = byId(after);
  const open = before.filter((row) => holdsPlace(table, row));
  const later = (left, right) =>
    left.requestedAt === right.requestedAt ? left.id > right.id : left.requestedAt > right.requestedAt;
  return open
    .filter((row) => {
      const newest = open.every((other) => other === row || scopeOf(other) !== scopeOf(row) || later(row, other));
      const left = now.get(row.id);
      return newest ? !same(left, row) : holdsPlace(table, left) || left.completedAt !== null;
    })
    .map((row) => `${row.id}: ${row.status} -> ${now.get(row.id).status}`);
}

/** Closed rows an import left as neither the copy here nor a closed copy of the file (one that gained a result may). */
export function mixed(table, before, after, file) {
  const [now, theirs] = [byId(after), byId(file)];
  return before
    .filter((row) => !holdsPlace(table, row) && now.has(row.id) && !same(row, now.get(row.id)))
    .filter((row) => {
      const [left, copy] = [now.get(row.id), theirs.get(row.id)];
      if (table.publishes && left.status === "completed") return false;
      return !(copy && !holdsPlace(table, copy) && same(copy, left));
    })
    .map((row) => row.id);
}

/** Open requests that started again here and that an older open copy of the file changed. */
export function undoneReopenings(table, before, after, file) {
  const [now, theirs] = [byId(after), byId(file)];
  return before
    .filter((row) => {
      const copy = theirs.get(row.id);
      if (!copy || !holdsPlace(table, row) || !holdsPlace(table, copy) || rankOf(copy) >= rankOf(row)) return false;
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
 * After an import each way: the requests closed on either side that the two machines disagree on. Each is on both; with
 * newer-wins both hold the same row. A request open on both is each machine's own work and may differ.
 * Two requests under one key (both machines retried the same report) can never be on one machine: not counted.
 */
export function unsettled(table, left, right, strategy) {
  const sides = [byId(left), byId(right)];
  const keys = [left, right].map((rows) => new Map(rows.map((row) => [row.key, row.id])));
  const found = [];
  for (const id of new Set([...sides[0].keys(), ...sides[1].keys()])) {
    const copies = sides.map((side) => side.get(id));
    const known = copies.filter(Boolean);
    if (known.every((row) => holdsPlace(table, row))) continue;
    if (known.length === 1) {
      const { key } = known[0];
      const taken = key !== null && keys[copies[0] ? 1 : 0].has(key);
      if (!taken) found.push(`${id}: on one machine only`);
    } else if (strategy === "newer-wins" && !same(...copies)) {
      found.push(`${id}: ${copies.map((row) => row.status).join(" / ")}`);
    }
  }
  return found;
}
