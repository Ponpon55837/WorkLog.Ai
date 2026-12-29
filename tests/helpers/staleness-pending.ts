import type { DatabaseSync } from "node:sqlite";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";

/** How an answer says that what later work put in doubt cannot be told now. */
export const stalenessPending = (reason: "newer_version" | "rebuilding" | "behind" | "skipped") => ({
  state: "pending" as const,
  projection: "session_paths",
  reason,
});

/** Its rows were written by a newer app, so none of them is told, until the returned function puts them back. */
export function withholdStaleness(db: DatabaseSync): () => void {
  const move = (by: number) =>
    db.prepare("UPDATE projection_state SET version = version + ? WHERE name = ?").run(by, SESSION_PATHS.name);
  move(1);
  return () => void move(-1);
}
