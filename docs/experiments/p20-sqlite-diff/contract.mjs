/**
 * The seam between the scenarios and whatever maintains the projection. The real framework joins by adding one driver
 * module that exports `createDriver({ fault })` (a real driver ignores `fault`) and returns:
 *   name              label for the report
 *   abilities         Set of ABILITIES; a scenario that needs a missing one is UNCOVERED, never passed
 *   create(dbPath)    schema and an empty, caught-up projection
 *   open(options)     a session on its own connection; options are LIMITS plus { dbPath }
 *
 * Facts:       group { id, label }, label null = paused; source { id, group, voided, items: [{ path, value }] }
 * Projection:  one row (owner = source id, exact path) -> (value, label of its group), and the groups marked incomplete
 *
 * A session offers:
 *   writeFact(changes)      one transaction, one revision: { group, label } | { source, group, voided, items } |
 *                           { source, removed: true }
 *   step()                  at most one committed slice: { outcome: "committed" | "empty" | "busy", work }; `work` holds
 *                           the counts named in WORK
 *   readState()             { state, revision, lastRevision, buildCursor, buildFrom, queued, walks: [{ group,
 *                           position }], current }, one read snapshot; buildFrom is null unless owners are being
 *                           enumerated, buildCursor is null before the first enumerated owner
 *   snapshot()              { groups, sources, rows: [{ owner, path, value, label }], incomplete: [group] }, likewise
 *   startRebuild(leftovers) optional: invalidates the projection; leftovers are rows with no facts, [{ owner, path,
 *                           value, label }], or { owner, marker: group } for an incompleteness mark without a source
 *   close()
 */
export const ABILITIES = Object.freeze({
  REBUILD: "rebuild", // startRebuild, buildCursor, buildFrom
  WALK: "walk", // a group's change is spread over slices, readState().walks
  LIMIT: "limit", // a source over maxRows is left out and its group marked incomplete
});

/** units: owners or queue rows per slice. readAhead: keys read beyond them. maxRows: K. maxBytes: JSON size gate. */
export const LIMITS = Object.freeze({ units: 1, readAhead: 2, maxRows: 800, maxBytes: 4_802_402 });

/** W_seek, W_candidates (rows, JSON bytes, JSON items), W_diff and W_write of one slice, as counts. */
export const WORK = Object.freeze([
  "statements",
  "keysRead",
  "jsonBytes",
  "jsonItems",
  "rowsRead",
  "comparisons",
  "rowsWritten",
]);

/** A broken property. `code` names the property, so a wrong version has to fail for the reason it was written for. */
export class Violation extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** The driver cannot reach what the scenario needs. Reported on its own; it is not a pass. */
export class Uncovered extends Error {}
