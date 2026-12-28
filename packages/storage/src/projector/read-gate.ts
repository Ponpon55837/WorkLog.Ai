/*
 * What a reader of projections does (#659): one bounded try to catch up before its transaction, then, inside it, what
 * the rows it reads in the same snapshot may be told as. The answer is complete only when every projection has applied
 * every change of its types and passed over nothing of the projects asked about.
 */
import type { DatabaseSync } from "node:sqlite";
import {
  COMPLETE,
  combineCompleteness,
  type Completeness,
  type PendingReason,
  type ScanCompleteness,
} from "@work-intelligence/core";
import { DEFAULT_BUSY_TIMEOUT_MS } from "../database-open.js";
import { runReadUpkeep, type GaveUp } from "../read-upkeep.js";
import { isDatabaseBusyError } from "../sqlite-errors.js";
import {
  projectionStanding,
  runProjectionSlice,
  unreadableReason,
  type ProjectionDefinition,
  type ProjectionRead,
  type ProjectionStanding,
  type ProjectsAsked,
} from "./projector.js";
import { SWEEP_MAX_UNITS, SWEEP_SLICE_MS } from "./sweep.js";

export interface CatchUpOptions {
  /** A read-only store writes nothing. */
  readonly readOnly: boolean;
  readonly now?: () => number;
}

/** A second projection's read made by the reader of a first one: one catch-up and one snapshot serve both. */
export interface BesideRead<T> extends ProjectionRead {
  /** In the transaction, where it judges the state of its own projection. */
  read(): T;
}

export interface ProjectionReadState {
  /** False: the stored rows of one of them must not be read. */
  readonly readable: boolean;
  readonly completeness: Completeness;
}

/** How many answers read on a connection said a projection was behind or being built. It only grows. */
const passingAnswers = new WeakMap<DatabaseSync, Map<ProjectionDefinition, number>>();

/** Nothing was read from the stored rows: an empty answer says nothing about the records. */
export function isIndexUnreadable(completeness: Completeness): boolean {
  return (
    completeness.state === "pending" &&
    (completeness.reason === "rebuilding" || completeness.reason === "newer_version")
  );
}

function pendingReason(
  standing: ProjectionStanding | undefined,
  projection: ProjectionDefinition,
): PendingReason | undefined {
  const unreadable = unreadableReason(standing, projection);
  if (unreadable) return unreadable;
  if (standing?.behind) return "behind";
  return standing?.skipped ? "skipped" : undefined;
}

/** The sweep ends these two by itself; a skipped record or a newer index stays until someone acts. */
function passesByItself(reason: PendingReason | undefined): boolean {
  return reason === "behind" || reason === "rebuilding";
}

function countPassingAnswer(db: DatabaseSync, projection: ProjectionDefinition): void {
  const counts = passingAnswers.get(db) ?? new Map<ProjectionDefinition, number>();
  counts.set(projection, (counts.get(projection) ?? 0) + 1);
  passingAnswers.set(db, counts);
}

/** Per projection, how many answers of this connection said it was behind or being built. Runs no statement. */
export function passingAnswerCounts(db: DatabaseSync): ReadonlyMap<ProjectionDefinition, number> {
  return passingAnswers.get(db) ?? new Map();
}

/** Whether asking again can get past "behind" and "being built". One statement. */
export function hasCaughtUp(db: DatabaseSync, projection: ProjectionDefinition): boolean {
  return !passesByItself(pendingReason(projectionStanding(db, { projection }), projection));
}

/** One read of each projection, of all that `reads` read of it. */
function readsByProjection(reads: readonly ProjectionRead[]): Iterable<ProjectionRead> {
  const merged = new Map<ProjectionDefinition, ProjectionRead>();
  for (const read of reads) {
    const { projection, types } = read;
    const held = merged.get(projection);
    const all = held && (!held.types || !types);
    merged.set(
      projection,
      !held ? read : all ? { projection } : { projection, types: [...new Set([...held.types!, ...types!])] },
    );
  }
  return merged.values();
}

/**
 * Applies queued changes to the readable projections that are behind for what is read of them, for at most one sweep
 * slice's budget in all (past it by at most one revision). It never waits for the write lock, never begins a build, and
 * gives up where the file cannot be written (full disk, read-only); a read-only store has nothing to write. Inside a
 * transaction it could change nothing the caller's snapshot shows, so a call there is a mistake of the caller and throws.
 * Once no change is queued it takes the walks of input groups, which are resumable; the walk over all owners, a build,
 * is left to the sweep.
 */
export function catchUpForRead(
  db: DatabaseSync,
  reads: readonly ProjectionRead[],
  { readOnly, now = () => performance.now() }: CatchUpOptions,
): GaveUp {
  if (readOnly) return undefined;
  if (db.isTransaction) throw new Error("A projection is caught up before the transaction that reads it.");
  const deadline = now() + SWEEP_SLICE_MS;
  // A file this process cannot write now can still be read, and the answer then says it is behind.
  return runReadUpkeep(() => {
    for (const read of readsByProjection(reads)) {
      const { projection } = read;
      for (;;) {
        const standing = projectionStanding(db, read);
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
 * reads the rows, so no commit can land between the two.
 */
export function projectionReadState(
  db: DatabaseSync,
  reads: readonly ProjectionRead[],
  projects: ProjectsAsked,
): ProjectionReadState {
  if (!db.isTransaction) throw new Error("A projection's state is read in the transaction that reads its rows.");
  const parts = reads.map((read): ScanCompleteness => {
    const { projection } = read;
    const reason = pendingReason(projectionStanding(db, read, projects), projection);
    if (passesByItself(reason)) countPassingAnswer(db, projection);
    return reason ? { state: "pending", projection: projection.name, reason } : COMPLETE;
  });
  return { readable: !parts.some(isIndexUnreadable), completeness: combineCompleteness(COMPLETE, parts) };
}
