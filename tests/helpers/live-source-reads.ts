import type { DatabaseSync } from "node:sqlite";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";

/** How often `run` asks whether a source Session is live, and its answer. */
export function liveSourceReads<T>(db: DatabaseSync, run: () => T): { value: T; reads: number } {
  const { value, totals } = withReadProbe(db, run);
  const asked = [...totals.bySql].filter(([sql]) =>
    /^SELECT 1 FROM sessions s .*WHERE s\.id = \? AND s\.project_id = \? AND s\.voided_at IS NULL$/.test(sql),
  );
  return { value, reads: asked.reduce((sum, [, { executions }]) => sum + executions, 0) };
}
