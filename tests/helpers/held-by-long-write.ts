import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import { announceLongWrite } from "../../packages/storage/src/database-open.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { finalize } from "./long-write.js";

/** Longer than any answer takes that waits for no lock, and shorter than the 5 s a connection waits for one. */
export const ANSWERS_WITHIN_MS = 1_000;
/** The same where every wait would be the whole 5 s: a slow machine takes over a second for a route that waits for none. */
export const NO_LOCK_WAITED_MS = 4_000;

/** Leaves the work that reads do in passing: index rows to write, and a request that stalled. */
export function leaveUpkeep(store: WorkIntelligenceStore, projectRoot: string): void {
  finalize(store, projectRoot, "not indexed yet");
  const requested = store.requestKnowledgeCandidates(projectRoot);
  if (!("request" in requested)) throw new Error(JSON.stringify(requested));
  store.databaseHandle
    .prepare("UPDATE knowledge_candidate_requests SET status = 'processing', started_at = '2026-01-01T00:00:00.000Z'")
    .run();
}

/** Another connection holds the write lock of a long write it announced, until `release`. */
export function holdLongWrite(databasePath: string): { release(): void } {
  const announcement = announceLongWrite(databasePath, 0);
  if (!announcement) throw new Error("The long write was not announced.");
  const db = new DatabaseSync(databasePath);
  db.exec("BEGIN IMMEDIATE");
  let held = true;
  return {
    release: () => {
      if (!held) return;
      held = false;
      db.exec("ROLLBACK");
      db.close();
      announcement.close();
    },
  };
}

/** The wait each `BEGIN IMMEDIATE` of `db` was allowed, in ms. */
export function watchWriteLocks(db: DatabaseSync): number[] {
  const waits: number[] = [];
  const exec = DatabaseSync.prototype.exec;
  vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
    if (this === db && sql.startsWith("BEGIN IMMEDIATE")) {
      waits.push(Number(db.prepare("PRAGMA busy_timeout").get()?.timeout));
    }
    return exec.call(this, sql);
  });
  return waits;
}
