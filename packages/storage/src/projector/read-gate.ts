/*
 * What a reader of projections does (#659): one bounded try to catch up before its transaction, then, inside it, what
 * the rows it reads in the same snapshot may be told as. The answer is complete only when every projection has applied
 * every change of its types and passed over nothing of the projects asked about.
 */
import type { DatabaseSync } from "node:sqlite";
import { COMPLETE, combineCompleteness, type Completeness, type PendingReason } from "@work-intelligence/core";
import { DEFAULT_BUSY_TIMEOUT_MS } from "../database-open.js";
import { runReadUpkeep, type GaveUp } from "../read-upkeep.js";
import { isDatabaseBusyError } from "../sqlite-errors.js";
import {
  projectionStanding,
  runProjectionSlice,
  unreadableReason,
  type ProjectionDefinition,
  type ProjectsAsked,
} from "./projector.js";
import { SWEEP_MAX_UNITS, SWEEP_SLICE_MS } from "./sweep.js";

export interface CatchUpOptions {
  /** A read-only store writes nothing. */
  readonly readOnly: boolean;
  readonly now?: () => number;
}

/** A second projection's read made by the reader of a first one: one catch-up and one snapshot serve both. */
export interface BesideRead<T> {
  readonly projection: ProjectionDefinition;
  /** In the transaction, where it judges the state of its own projection. */
  read(): T;
}

export interface ProjectionReadState {
  /** False: the stored rows of one of them must not be read. */
  readonly readable: boolean;
  readonly completeness: Completeness;
}

/** Nothing was read from the stored rows: an empty answer says nothing about the records. */
export function isIndexUnreadable(completeness: Completeness): boolean {
  return (
    completeness.state === "pending" &&
    (completeness.reason === "rebuilding" || completeness.reason === "newer_version")
  );
}

/**
 * Applies queued changes to the readable projections that are behind, for at most one sweep slice's budget in all (past
 * it by at most one revision). It never waits for the write lock, never begins a build, and gives up where the file cannot
 * be written (full disk, read-only); a read-only store has nothing to write. Inside a transaction it could change nothing
 * the caller's snapshot shows, so a call there is a mistake of the caller and throws. Once no change is queued it takes the
 * walks of input groups, which are resumable; the walk over all owners, a build, is left to the sweep.
 */
export function catchUpForRead(
  db: DatabaseSync,
  projections: readonly ProjectionDefinition[],
  { readOnly, now = () => performance.now() }: CatchUpOptions,
): GaveUp {
  if (readOnly) return undefined;
  if (db.isTransaction) throw new Error("A projection is caught up before the transaction that reads it.");
  const deadline = now() + SWEEP_SLICE_MS;
  // A file this process cannot write now can still be read, and the answer then says it is behind.
  return runReadUpkeep(() => {
    for (const projection of projections) {
      for (;;) {
        const standing = projectionStanding(db, projection);
        if (unreadableReason(standing, projection) || !standing?.behind) break;
        const budgetMs = deadline - now();
        if (budgetMs <= 0) return;
        const options = { maxEntities: SWEEP_MAX_UNITS, budgetMs, now, mayBuild: false };
        const changes = runProjectionSlice(db, projection, "changes", options);
        if (changes.busy) return;
        if (changes.units > 0) continue;
        if (runProjectionSlice(db, projection, "walk", options).busy) return;
      }
    }
  });
}

/** What a write was prepared with, and what stopped the catch-up before it. */
export interface CaughtUp<Ahead> {
  readonly ahead: Ahead;
  readonly gaveUp: GaveUp;
}

/*
 *   again ⟺ behind ∧ ¬gaveUp ∧ now < deadline       deadline = start + DEFAULT_BUSY_TIMEOUT_MS, as long as any write waits
 *   gaveUp ⟺ the catch-up met a file that cannot be written (full disk, read-only, another schema), not a busy one
 *   longest hold = max(one slice, one write)
 *
 * A write that rests on a projection finds it behind when another process commits between the catch-up and the lock.
 * Catching up under the lock would add a slice to its hold, so the write gives the lock back and both are done again.
 * `isBehind` is true only of an answer that stored nothing and that a catch-up can change. What the catch-up gave up on
 * is thrown only after a write was tried: a repeated call is answered on a full disk too.
 */
export function writeWhenCurrent<Ahead, T>(
  catchUp: () => CaughtUp<Ahead>,
  write: (ahead: Ahead) => T,
  isBehind: (answer: T) => boolean,
  now: () => number = () => performance.now(),
): T {
  const deadline = now() + DEFAULT_BUSY_TIMEOUT_MS;
  for (;;) {
    const { ahead, gaveUp } = catchUp();
    const answer = write(ahead);
    if (!isBehind(answer)) return answer;
    if (gaveUp && !isDatabaseBusyError(gaveUp)) throw gaveUp;
    if (now() >= deadline) return answer;
  }
}

/**
 * For the projects the answer is about, one statement per projection. It runs in the caller's transaction, the one that
 * reads the rows, so no commit can land between the two. `rowsOf`: the owner type whose rows the answer reads, when it is
 * one alone.
 */
export function projectionReadState(
  db: DatabaseSync,
  projections: readonly ProjectionDefinition[],
  projects: ProjectsAsked,
  rowsOf?: string,
): ProjectionReadState {
  if (!db.isTransaction) throw new Error("A projection's state is read in the transaction that reads its rows.");
  let readable = true;
  const parts = projections.map((projection) => {
    const pending = (reason: PendingReason) => ({ state: "pending" as const, projection: projection.name, reason });
    const standing = projectionStanding(db, projection, projects, rowsOf);
    const unreadable = unreadableReason(standing, projection);
    if (unreadable) {
      readable = false;
      return pending(unreadable);
    }
    if (standing?.behind) return pending("behind");
    return standing?.skipped ? pending("skipped") : COMPLETE;
  });
  return { readable, completeness: combineCompleteness(COMPLETE, parts) };
}
