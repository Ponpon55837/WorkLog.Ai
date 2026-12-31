import type { DatabaseSync } from "node:sqlite";
import { SESSION_STANDS_SQL } from "../../packages/storage/src/query/validity.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";

/** How often `run` asks whether a source Session is live, and its answer. */
export function liveSourceReads<T>(db: DatabaseSync, run: () => T): { value: T; reads: number } {
  const { value, totals } = withReadProbe(db, run);
  const asked = [...totals.bySql].filter(
    ([sql]) =>
      sql.startsWith("SELECT 1 FROM sessions s ") &&
      sql.endsWith(`WHERE s.id = ? AND s.project_id = ? AND ${SESSION_STANDS_SQL("s")}`),
  );
  return { value, reads: asked.reduce((sum, [, { executions }]) => sum + executions, 0) };
}
