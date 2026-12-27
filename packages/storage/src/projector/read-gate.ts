/*
 * What a reader of projections does (#659): one bounded try to catch up before its transaction, then, inside it, what
 * the rows it reads in the same snapshot may be told as. The answer is complete only when every projection has applied
 * every change of its types and passed over nothing of the projects asked about.
 */
import type { DatabaseSync } from "node:sqlite";
import { COMPLETE, combineCompleteness, type Completeness, type PendingReason } from "@work-intelligence/core";
import { runReadUpkeep } from "../read-upkeep.js";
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
): void {
  if (readOnly) return;
  if (db.isTransaction) throw new Error("A projection is caught up before the transaction that reads it.");
  const deadline = now() + SWEEP_SLICE_MS;
  // A file this process cannot write now can still be read, and the answer then says it is behind.
  runReadUpkeep(() => {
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
