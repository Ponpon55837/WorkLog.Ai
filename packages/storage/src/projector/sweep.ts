/*
 * The sweep of a process (#659): the one thing that runs projector slices. It is a pure step (state, what it can see and
 * do) → state, wired to one unref'ed timer. A tick reads one signal, "has anyone written since I last looked"
 * (`PRAGMA data_version` for other connections, `total_changes()` for this one, triggers included), looks in one read
 * snapshot for work only when it has not yet shown there is none, and runs one slice of one item:
 *
 *   signal unchanged and nothing pending  → again in T, having run the one signal statement
 *   else pending, the signal recorded first, then the work list; empty is the only thing that clears pending
 *   else the first item from `turn` on, then `turn` past it (also when it was busy or failed)
 *
 * The next tick after a slice is g = max(g0, last lock hold) away, so another writer finds the lock free at least half
 * the time; when every item of the list has failed in turn it is T. Opening starts pending, so nothing has to happen for
 * a backlog to be taken up. A write of this process reaches the signal too, so it needs no wake-up of its own.
 */
import type { DatabaseSync } from "node:sqlite";
import { hasSqliteBusyCode } from "../sqlite-errors.js";
import { isDatabaseSchemaChangedError } from "../schema-write-gate.js";
import { runReadTransaction } from "../sqlite-transaction.js";
import {
  hasReclaimableRows,
  runProjectionSlice,
  PROJECTION_WORK,
  runReclaimSlice,
  type ProjectionDefinition,
  type ProjectionWork,
  type SliceResult,
} from "./projector.js";

/** T: how often an idle sweep looks, the same beat as the API's event poll. */
export const SWEEP_IDLE_MS = 2_000;
// g0, τ and N were measured on real data and kept (#659). They bound a sweep's share of the thread, not a request's wait.
const SWEEP_MIN_GAP_MS = 20;
/** @internal test-only until a reader uses the read gate. */
export const SWEEP_SLICE_MS = 50;
/** @internal test-only until a reader uses the read gate. */
export const SWEEP_MAX_UNITS = 500;

/** @internal test-only: the pure step is tested with a made-up world. */
export interface SweepState {
  readonly pending: boolean;
  /** The signal recorded at the last look; absent until the first. */
  readonly seen?: string;
  /** The next item index to take, so that a failing item does not hold the others back. */
  readonly turn: number;
  readonly fails: number;
  /** When the next tick is due. */
  readonly at: number;
  /** How long the last slice held the lock. */
  readonly hold: number;
}

/** @internal test-only: the pure step is tested with a made-up world. */
export interface SweepWorld {
  now(): number;
  /** A foreground write is open on this connection: a slice now would join its transaction. */
  inTransaction(): boolean;
  signal(): string;
  /** The indices of the items that have work, ascending. */
  look(): readonly number[];
  run(item: number): SliceResult;
}

/** At least as long as the lock was held, so others find it free half the time; at most T, whatever the clock does. */
export function gapAfter(hold: number): number {
  return Math.min(SWEEP_IDLE_MS, Math.max(SWEEP_MIN_GAP_MS, hold));
}

/** @internal test-only: the pure step is tested with a made-up world. */
export function initialSweepState(now: number): SweepState {
  return { pending: true, turn: 0, fails: 0, at: now, hold: 0 };
}

/**
 * One tick; "stop" when another process has upgraded the schema, after which this process writes nothing more.
 *
 * @internal test-only: the pure step is tested with a made-up world.
 */
export function sweepTick(state: SweepState, world: SweepWorld): SweepState | "stop" {
  const now = world.now();
  const gap = gapAfter(state.hold);
  if (world.inTransaction()) return { ...state, at: now + gap };
  let next = state;
  let items = 0;
  try {
    const seen = world.signal();
    if (!state.pending && seen === state.seen) return { ...state, at: now + SWEEP_IDLE_MS };
    next = { ...state, pending: true, seen };
    const work = world.look();
    if (work.length === 0) return { ...next, pending: false, at: world.now() + SWEEP_IDLE_MS };
    items = work.length;
    const item = work.find((index) => index >= next.turn) ?? work[0]!;
    next = { ...next, turn: item + 1 };
    const started = world.now();
    const result = world.run(item);
    const ended = world.now();
    if (result.busy) return { ...next, at: ended + gap };
    const hold = ended - started;
    return { ...next, fails: 0, hold, at: ended + gapAfter(hold) };
  } catch (error) {
    if (isDatabaseSchemaChangedError(error)) return "stop";
    if (hasSqliteBusyCode(error)) return { ...next, at: world.now() + gap };
    // A full or read-only disk or a damaged page: every item meets it, so after one round the sweep slows to T.
    const fails = next.fails + 1;
    return { ...next, fails, at: world.now() + (fails >= items ? SWEEP_IDLE_MS : gap) };
  }
}

/** Item 3i + w is work w of `PROJECTION_WORK` for projection i (a build is a walk), and 3n only reclaims. */
const KINDS = PROJECTION_WORK.length;

function lookForWork(db: DatabaseSync, projections: readonly ProjectionDefinition[]): number[] {
  return runReadTransaction(db, () => {
    const states = new Map(
      (
        db.prepare("SELECT name, version, last_revision, owed_segments FROM projection_state").all() as Array<{
          name: string;
          version: number;
          last_revision: number;
          owed_segments: string | null;
        }>
      ).map((row) => [row.name, row]),
    );
    const walking = new Set(
      (db.prepare("SELECT DISTINCT name FROM projection_walks").all() as Array<{ name: string }>).map(
        (row) => row.name,
      ),
    );
    const head = (db.prepare("SELECT MAX(revision) AS r FROM record_changes").get() as { r: number | null }).r ?? 0;
    const items: number[] = [];
    projections.forEach((projection, index) => {
      const state = states.get(projection.name);
      const item = (work: ProjectionWork) => KINDS * index + PROJECTION_WORK.indexOf(work);
      if (!state || state.version < projection.version) items.push(item("walk"));
      // A projection stored at a higher version is not ours to write: it is no work, or the sweep would never go idle.
      else if (state.version === projection.version) {
        if (state.last_revision < head) items.push(item("changes"));
        if (walking.has(projection.name)) items.push(item("walk"));
        if (state.owed_segments !== null) items.push(item("purge"));
      }
    });
    if (hasReclaimableRows(db)) items.push(KINDS * projections.length);
    return items;
  });
}

/**
 * Starts the sweep of a process over `projections` on its main connection; the returned function stops it, which must
 * come before the connection closes.
 */
export function startSweep(db: DatabaseSync, projections: readonly ProjectionDefinition[]): () => void {
  const signal = db.prepare(
    "SELECT (SELECT data_version FROM pragma_data_version) AS dataVersion, total_changes() AS changes",
  );
  const reclaimItem = KINDS * projections.length;
  const world: SweepWorld = {
    now: Date.now,
    inTransaction: () => db.isTransaction,
    signal: () => {
      const row = signal.get() as { dataVersion: number; changes: number };
      return `${row.dataVersion}:${row.changes}`;
    },
    look: () => lookForWork(db, projections),
    run: (item) => {
      if (item === reclaimItem) return runReclaimSlice(db, SWEEP_MAX_UNITS);
      const projection = projections[Math.floor(item / KINDS)]!;
      return runProjectionSlice(db, projection, PROJECTION_WORK[item % KINDS]!, {
        maxEntities: SWEEP_MAX_UNITS,
        budgetMs: SWEEP_SLICE_MS,
      });
    },
  };
  let state = initialSweepState(world.now());
  let timer: NodeJS.Timeout | undefined;
  // A tick is synchronous, so a stop can only fall between two of them.
  const arm = (): void => {
    timer = setTimeout(
      () => {
        const next = sweepTick(state, world);
        if (next === "stop") return;
        state = next;
        arm();
      },
      Math.max(0, state.at - world.now()),
    );
    timer.unref();
  };
  arm();
  return () => clearTimeout(timer);
}
