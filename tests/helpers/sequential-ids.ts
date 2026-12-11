import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { afterAll, beforeAll } from "vitest";

/**
 * Record ids in creation order, for tests that hold two reads to the same cost (two pages, two history sizes, before and
 * after a change), VM steps included.
 *
 * Why: a seek's VM steps depend on where its key sits in the B-tree. The index's last key ends the scan at the end of the
 * tree, one step short of the key comparison every other key needs (measured on Node 26: of 240 random Session ids, the
 * largest seeks in 29 steps, the other 239 in 30). With random ids, whether a compared read holds an index's last key is
 * chance, so two reads of the same shape differ by a step now and then (#699 card 3a; report-source-context's deep page,
 * 1,405 against 1,404).
 *
 * Invariant: every id `randomUUID` returns while this is active is larger than every id it returned before, so in each
 * index keyed by an id the last key is the newest row. A test that compares reads arranges that the compared reads hold
 * the newest rows alike: none of them holds an index's last key (pages away from the end, a history added before the
 * row read), or all of them hold it in the same place (the row read is the newest in both). The ids keep the UUID layout
 * (version 4, variant 10) and start at 10000000-..., above the all-zero ids a test writes itself to sort first
 * (scope-work's added projects); the same test makes the same ids on every run.
 *
 * It replaces node:crypto's `randomUUID`, which every store module imports by name; those bindings follow
 * `syncBuiltinESMExports`, so no module mock is needed (the read-paths bench seeds ids the same way).
 */
export function sequentialIds(): () => void {
  const original = crypto.randomUUID;
  let next = 0;
  crypto.randomUUID = () => {
    next += 1;
    return `10000000-0000-4000-8000-${next.toString(16).padStart(12, "0")}` as ReturnType<typeof crypto.randomUUID>;
  };
  syncBuiltinESMExports();
  return () => {
    crypto.randomUUID = original;
    syncBuiltinESMExports();
  };
}

/** `sequentialIds` for a whole test file: call it at the top level, before any fixture is built. */
export function useSequentialIds(): void {
  let restore: (() => void) | undefined;
  beforeAll(() => {
    restore = sequentialIds();
  });
  afterAll(() => restore?.());
}
