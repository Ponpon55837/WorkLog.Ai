/**
 * The seam between the scenarios and whatever advances the projection. A scenario touches the database only through a
 * driver (plus one raw connection that holds the write lock), so the real framework joins by adding one driver module.
 *
 * A driver module exports `createDriver({ fault })`; a real driver ignores `fault`. It returns:
 *   name                     label for the report
 *   steps: Set<string>       the STEPS below it can stop at; a scenario that needs a missing one is UNCOVERED, never passed
 *   batch: number            B, the most units (queue rows or rebuilt owners) one slice may process
 *   extraBuildSlices         slices a rebuild may spend beyond ceil(U / B), e.g. 1 when the header has its own transaction
 *   rebuild(facts, version)  the independent answer, Map<owner, value>, from raw facts only; it must not call the code
 *                            under test
 *   create(dbPath)           schema and an empty projection
 *   open({ dbPath, codeVersion, onStep, cachePages })  a session: one connection and one process's scheduler memory
 *
 * A session offers:
 *   writeFacts(changes)      one transaction = one revision group; { id, owner, value } puts, { id } deletes; returns the
 *                            revision. The owners in the group are the old and the new owner of each changed fact
 *   tick()                   one scheduler tick, { outcome, error? }, outcome one of
 *                            idle (no attempt) | empty (attempted, no work) | busy | failed | committed (one slice)
 *   readState()              { checkpoint, batchCursor, buildCursor, storedVersion, state, current }, one snapshot
 *   facts(), projection()    raw facts [{ id, owner, value }], projected rows Map<owner, value>
 *   plantOrphan(owner)       optional: a projected row with no facts and no queue row
 *   close()
 */

/** Named points of one tick, in order. `onStep(name)` runs synchronously there; it may write from elsewhere or block. */
export const STEPS = Object.freeze({
  BASELINE: "wake:baseline", // data_version read, queue not yet checked
  CHECKED: "wake:checked", // queue checked, nothing decided yet
  BEFORE_LOCK: "lock:before", // work seen, BEGIN IMMEDIATE not yet issued
  ROW: "slice:row", // inside the transaction, after each projected row
  BEFORE_COMMIT: "slice:before-commit", // everything written, COMMIT not yet issued
  COMMITTED: "slice:committed", // COMMIT returned, scheduler memory not yet updated
});

/** A broken property. `code` names the property, so a mutant has to fail for the reason it was written for. */
export class Violation extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** The driver cannot reach what the scenario needs. Reported on its own; it is not a pass. */
export class Uncovered extends Error {}

export function ensure(condition, code, detail) {
  if (!condition) throw new Violation(code, detail);
}
