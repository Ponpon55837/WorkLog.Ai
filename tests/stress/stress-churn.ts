// The part of the stress load that leaves work for the projections (#659): Sessions deleted for good, and one commit
// that queues more Sessions than a slice takes. Both are of a project of their own, beside the writers' numbered ones.
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { type ProjectionDefinition, resetProjection } from "../../packages/storage/src/projector/projector.js";
import { SWEEP_IDLE_MS, SWEEP_MAX_UNITS, startSweep } from "../../packages/storage/src/projector/sweep.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { betweenPolls } from "../helpers/waits.js";

/** Sessions one bulk change queues: more than the sweep gives a slice, whatever its time budget. */
export const BACKLOG_SESSIONS = SWEEP_MAX_UNITS + 100;

/** The keys of the Sessions beside the writers' numbered ones. */
export const CHURN_KEY_PREFIX = "churn-";
const KEPT_KEY = `${CHURN_KEY_PREFIX}kept-`;
const IN_BACKLOG = `idempotency_key LIKE '${KEPT_KEY}%'`;

function addChurnSession(store: WorkIntelligenceStore, projectRoot: string, idempotencyKey: string): string {
  const saved = store.finalizeSession({
    projectRoot,
    idempotencyKey,
    title: "Churn",
    summary: "A Session of the churn load.",
    changedFiles: [],
    git: { branch: "stress" },
  });
  if (saved.outcome !== "finalized") throw new Error(`churn write: ${saved.outcome}`);
  return saved.session.id;
}

export function seedBacklog(store: WorkIntelligenceStore, projectRoot: string): void {
  for (let index = 0; index < BACKLOG_SESSIONS; index += 1) {
    addChurnSession(store, projectRoot, `${KEPT_KEY}${index}`);
  }
}

/** One commit that changes every Session of the backlog. */
export function queueBacklog(db: DatabaseSync, mark: string): void {
  runImmediateTransaction(db, () => {
    db.prepare(`UPDATE sessions SET title = ? WHERE ${IN_BACKLOG}`).run(`Churn ${mark}`);
  });
}

function deleteSessionWhere(db: DatabaseSync, condition: string, ...values: string[]): void {
  runImmediateTransaction(db, () => {
    db.prepare(`DELETE FROM sessions WHERE id = (SELECT MIN(id) FROM sessions WHERE ${condition})`).run(...values);
  });
}

/**
 * Writes a Session and deletes its row. Not the product's deletion, which also backs up and rewrites the file: here
 * that would starve the other writers, and the queue row is the same.
 */
export function addAndDelete(store: WorkIntelligenceStore, projectRoot: string, key: string): void {
  const sessionId = addChurnSession(store, projectRoot, `${CHURN_KEY_PREFIX}${key}`);
  deleteSessionWhere(store.databaseHandle, "id = ?", sessionId);
}

/**
 * Queues a backlog and a deletion, then holds the write lock until every running sweep has met it, and lets go with
 * nothing committed: from there on no signal tells a sweep that there is work, only its own memory of it.
 */
export async function releaseLockIntoSilence(db: DatabaseSync): Promise<void> {
  deleteSessionWhere(db, IN_BACKLOG);
  queueBacklog(db, "before the silence");
  db.exec("BEGIN IMMEDIATE");
  await sleep(1.5 * SWEEP_IDLE_MS);
  db.exec("ROLLBACK");
}

export function deletedRowsLeft(db: DatabaseSync): number {
  return Number(db.prepare("SELECT COUNT(*) AS n FROM record_changes WHERE op <> 'upsert'").get()!.n);
}

/**
 * Turns off the projections of `all` that are not in `running` (no state row), deletes a Session and lets a sweep of
 * `running` work for at most `withinMs`. Returns the deleted queue rows still there: none, or the disabled ones hold them.
 */
export async function deletedRowsLeftWithDisabled(
  db: DatabaseSync,
  all: readonly ProjectionDefinition[],
  running: readonly ProjectionDefinition[],
  withinMs: number,
): Promise<number> {
  runImmediateTransaction(db, () => {
    for (const projection of all) if (!running.includes(projection)) resetProjection(db, projection);
  });
  deleteSessionWhere(db, IN_BACKLOG);
  const stop = startSweep(db, running);
  try {
    const deadline = Date.now() + withinMs;
    while (deletedRowsLeft(db) > 0 && Date.now() < deadline) await betweenPolls(20);
    return deletedRowsLeft(db);
  } finally {
    stop();
  }
}
