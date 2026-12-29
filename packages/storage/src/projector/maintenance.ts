/*
 * What the command line does with projections (#659): the read-only report `doctor` prints and the rebuild of
 * `projections rebuild`. Both take the projections to act on; the product passes `PROJECTIONS`.
 */
import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { inEachLanguage, LanguageError } from "@work-intelligence/shared/language-error";
import { openDatabaseConnection } from "../database-connection.js";
import { DATABASE_STOP, DATABASE_STOP_WITH } from "../database-error-text.js";
import { owesFileRewrite, rewriteFile } from "../file-rewrite.js";
import { duringLongWrite } from "../long-write.js";
import { getAppliedSchemaVersions, LATEST_SCHEMA_VERSION } from "../schema-migrations.js";
import { SchemaWriteGate } from "../schema-write-gate.js";
import {
  pause,
  runImmediateTransaction,
  runReadTransaction,
  setImmediateTransactionGate,
  withoutBusyWait,
} from "../sqlite-transaction.js";
import { hasSqliteBusyCode, isDatabaseBusyError } from "../sqlite-errors.js";
import {
  isProjectionCurrent,
  owesPurge,
  projectionStanding,
  queuedAbove,
  resetProjection,
  runProjectionSlice,
  unreadableReason,
  type ProjectionDefinition,
  type ProjectionWork,
  type SliceResult,
} from "./projector.js";
import { gapAfter } from "./sweep.js";

/** What the stored state of one projection proves. How long anything has waited is stored nowhere. */
export interface ProjectionStatus {
  readonly name: string;
  /** Absent for a projection with a state row that this build does not run. */
  readonly codeVersion?: number;
  /** Absent for a projection with no state row: it is to be built. */
  readonly state?: {
    readonly version: number;
    /** `data_revision - last_revision`: a distance in revisions, neither a number of records nor a time. */
    readonly revisionGap: number;
  };
  /** Only for a projection this build runs, stored at its version. */
  readonly current?: boolean;
  /** The lowest revision of a queue row of its types above its checkpoint. */
  readonly pendingRevision?: number;
  /** The walk over all owners, while it stands, and where. */
  readonly build?: { readonly position: string | null };
  readonly groupWalks: number;
  readonly skipped: number;
  /** Its checkpoint is the reclaim bound: queue rows of deleted entities above it stay. */
  readonly holdsReclaim: boolean;
}

/**
 * The report of one snapshot: the projections given, and any other that has a state row.
 *
 * @internal test-only: the product reads it through `inspectProjections`.
 */
export function readProjectionStatus(
  db: DatabaseSync,
  projections: readonly ProjectionDefinition[],
): ProjectionStatus[] {
  return runReadTransaction(db, () => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'projection_state'").get()) return [];
    const rows = db.prepare("SELECT name, version, last_revision FROM projection_state ORDER BY name").all() as Array<{
      name: string;
      version: number;
      last_revision: number;
    }>;
    const { data_revision: head } = db
      .prepare("SELECT data_revision FROM change_revisions WHERE singleton = 1")
      .get() as { data_revision: number };
    const bound = Math.min(...rows.map((row) => row.last_revision));
    const names = [...new Set([...projections.map(({ name }) => name), ...rows.map(({ name }) => name)])];
    const read = new Map<string, number | undefined>();
    /** Read once for the projections of the same types and the same checkpoint. */
    const pendingAbove = (revision: number, types: ProjectionDefinition["entityTypes"]): number | undefined => {
      const key = JSON.stringify([revision, ...types]);
      if (!read.has(key)) {
        const found = db
          .prepare(
            `SELECT revision FROM record_changes
             WHERE ${queuedAbove(types, "?")}
             ORDER BY revision LIMIT 1`,
          )
          .get(revision, ...types) as { revision: number } | undefined;
        read.set(key, found?.revision);
      }
      return read.get(key);
    };
    return names.map((name) => {
      const definition = projections.find((projection) => projection.name === name);
      const row = rows.find((candidate) => candidate.name === name);
      const runs = definition !== undefined && row?.version === definition.version;
      const walk = db.prepare("SELECT position FROM projection_walks WHERE name = ? AND entity_type = ''").get(name) as
        { position: string | null } | undefined;
      const count = (sql: string) => (db.prepare(sql).get(name) as { n: number }).n;
      const pending = runs ? pendingAbove(row.last_revision, definition.entityTypes) : undefined;
      return {
        name,
        ...(definition ? { codeVersion: definition.version } : {}),
        ...(row ? { state: { version: row.version, revisionGap: head - row.last_revision } } : {}),
        ...(runs ? { current: isProjectionCurrent(db, definition) } : {}),
        ...(pending === undefined ? {} : { pendingRevision: pending }),
        ...(walk ? { build: walk } : {}),
        groupWalks: count("SELECT COUNT(*) AS n FROM projection_walks WHERE name = ? AND entity_type <> ''"),
        skipped: count("SELECT COUNT(*) AS n FROM projection_skips WHERE name = ?"),
        holdsReclaim: row?.last_revision === bound,
      };
    });
  });
}

/** `readProjectionStatus` on a read-only connection of its own. */
export function inspectProjections(
  databasePath: string,
  projections: readonly ProjectionDefinition[],
): ProjectionStatus[] {
  const db = openDatabaseConnection(databasePath, { readOnly: true });
  try {
    return readProjectionStatus(db, projections);
  } finally {
    db.close();
  }
}

export interface ProjectionRebuildResult {
  readonly name: string;
  /** False for a projection a newer build stored: it is left as it is. */
  readonly rebuilt: boolean;
}

/** How long the loops below go on finding the database busy before they give up, in pauses of this length. */
const BUSY_PAUSE_MS = 50;
const REBUILD_BUSY_PAUSES = 600;
/** A person waits for the answer to a deletion: as long as a statement of the connection waits for a writer. */
const PURGE_BUSY_PAUSES = 100;
/** How long one slice may hold the write lock, one owner or one merge step past it. */
const SLICE = { maxEntities: 500, budgetMs: 50 };

/** The units of the first `attempt` that did not find the database busy; undefined after `pauses` pauses. */
function untilFree(attempt: () => SliceResult, pauses: number): number | undefined {
  for (let paused = 0; ; paused += 1) {
    const result = attempt();
    if (!result.busy) return result.units;
    if (paused === pauses) return undefined;
    pause(BUSY_PAUSE_MS);
  }
}

/** One slice, then as long without the lock as it was held: taking it again at once would leave others no turn. */
function sliceAndGap(
  db: DatabaseSync,
  projection: ProjectionDefinition,
  work: ProjectionWork,
  alone = false,
): SliceResult {
  const started = performance.now();
  const result = runProjectionSlice(db, projection, work, SLICE);
  if (!result.busy && !alone) pause(gapAfter(performance.now() - started));
  return result;
}

/**
 * Resets the named projections (all of those given when none is named) and runs their slices until each can be read. It
 * takes no maintenance lock: other processes go on writing, and a slice that finds the write lock taken is tried again.
 */
export function rebuildProjections({
  databasePath,
  projections,
  name,
  backupDirectory,
}: {
  databasePath: string;
  projections: readonly ProjectionDefinition[];
  name?: string;
  backupDirectory?: string;
}): ProjectionRebuildResult[] {
  const selected = projections.filter((projection) => name === undefined || projection.name === name);
  if (name !== undefined && selected.length === 0) {
    const known = projections.map((each) => each.name);
    throw new LanguageError(inEachLanguage((language) => DATABASE_STOP_WITH.projectionUnknown[language](name, known)));
  }
  if (selected.length === 0) return [];
  if (!existsSync(databasePath)) throw new LanguageError(DATABASE_STOP.projectionsMissing);
  const db = openDatabaseConnection(databasePath, { backupDirectory });
  try {
    // The gate's own message asks for a restart, which is wrong for a database older than this build.
    if (Math.max(0, ...getAppliedSchemaVersions(db)) < LATEST_SCHEMA_VERSION) {
      throw new LanguageError(DATABASE_STOP.projectionsNeedMigration);
    }
    const gate = new SchemaWriteGate(db, LATEST_SCHEMA_VERSION);
    setImmediateTransactionGate(db, () => gate.assertCompatible());
    return selected.map((projection) => ({ name: projection.name, rebuilt: rebuildProjectionOn(db, projection) }));
  } finally {
    db.close();
  }
}

/**
 * Resets one projection on an open database and runs its slices until the walk over every owner has ended, which is when
 * its rows can be read; false when a newer build holds it. The work is bounded by the owners there are, however fast
 * others write: what they write meanwhile is queued above the checkpoint the reset took, and is the sweep's, like any
 * other change. `alone`: the caller keeps every other process out, so no slice waits for them to have a turn.
 */
export function rebuildProjectionOn(
  db: DatabaseSync,
  projection: ProjectionDefinition,
  { alone = false }: { alone?: boolean } = {},
): boolean {
  const reset = (): SliceResult => {
    try {
      withoutBusyWait(db, () => runImmediateTransaction(db, () => resetProjection(db, projection, { zeroed: alone })));
      return { busy: false, units: 1 };
    } catch (error) {
      if (!hasSqliteBusyCode(error)) throw error;
      return { busy: true };
    }
  };
  const insist = (attempt: () => SliceResult): void => {
    if (untilFree(attempt, REBUILD_BUSY_PAUSES) === undefined) throw new LanguageError(DATABASE_STOP.projectionsBusy);
  };
  insist(reset);
  for (;;) {
    const reason = unreadableReason(projectionStanding(db, { projection }), projection);
    if (reason !== "rebuilding") return reason === undefined;
    for (const work of ["changes", "walk"] as const) insist(() => sliceAndGap(db, projection, work, alone));
  }
}

/**
 * Merges away what the full-text tables owe (`owed_segments`), in slices that leave other processes their turn. False
 * when something is left: the database stayed busy, or a newer build has taken a projection over, which this one does
 * not write; the sweep goes on with it.
 */
function purgeOwed(db: DatabaseSync, projections: readonly ProjectionDefinition[]): boolean {
  for (const projection of projections) {
    while (owesPurge(db, projection)) {
      const steps = untilFree(() => sliceAndGap(db, projection, "purge"), PURGE_BUSY_PAUSES);
      if (steps === undefined) return false;
      // No step: an older index was reset, which leaves nothing owed, or a newer build's is not ours to write.
      if (steps === 0) break;
    }
  }
  return !projections.some((projection) => owesPurge(db, projection));
}

/**
 * What follows a committed permanent deletion or masking, so that nothing it removed is left in the file: what the
 * full-text tables owe, then the rewrite of the file. True only when both finished; a failure is an answer, never
 * thrown. `projections`: those the caller applied its deletions to; none after `clearDerived`.
 */
export function finishDeletion(db: DatabaseSync, projections: readonly ProjectionDefinition[]): boolean {
  try {
    return purgeOwed(db, projections) && rewriteFile(db);
  } catch {
    return false;
  }
}

type PermanentDeletion<T> = T extends { readonly outcome: "skipped" } ? T : T & { fileRewritten: boolean };

/**
 * A permanent deletion, announced from before its backup and first lock until the file is rewritten. `remove` owes the
 * rewrite in its own transaction (`applyDeletions`), so a process that ends after it leaves the debt, not a half answer.
 * A `remove` that was refused its project deleted nothing, and nothing is rewritten.
 */
export function deletePermanently<T extends { readonly outcome: string }>(
  db: DatabaseSync,
  projections: readonly ProjectionDefinition[],
  remove: () => T,
): PermanentDeletion<T> {
  return duringLongWrite(db, () => {
    const result = remove();
    if (result.outcome === "skipped") return result as PermanentDeletion<T>;
    return { ...result, fileRewritten: finishDeletion(db, projections) } as PermanentDeletion<T>;
  });
}

/**
 * Pays what an interrupted deletion left owed: false when the file still owes a rewrite. It does not wait for another
 * process's long write, which is often the one that pays.
 */
export function finishOwedDeletion(db: DatabaseSync, projections: readonly ProjectionDefinition[]): boolean {
  if (!owesFileRewrite(db)) return true;
  try {
    // Asked again: another process may have paid while the announcement was taken.
    return duringLongWrite(db, () => !owesFileRewrite(db) || finishDeletion(db, projections), { waitMs: 0 });
  } catch (error) {
    if (!isDatabaseBusyError(error)) throw error;
    return false;
  }
}
