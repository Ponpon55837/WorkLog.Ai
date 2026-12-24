/*
 * The read gate of claude/p26-readers 807d0db3, unchanged but for this note: one attempt to catch up before a read, and
 * what a snapshot may be told as. Not product code.
 */
import { performance } from "node:perf_hooks";
import { isDatabaseSchemaChangedError } from "../../../packages/storage/dist/schema-write-gate.js";
import { runProjectionSlice } from "../../../packages/storage/dist/projector/projector.js";

export const COMPLETE = Object.freeze({ state: "complete" });
/** GUESS G1: the spec names the budget τ_r and gives no value, nor the entities a slice may take. */
export const CATCH_UP = { budgetMs: 50, maxEntities: 500 };

/** version, whether the walk over all owners stands, and whether anything else is left to do. One statement. */
function stored(db, projection) {
  const types = projection.entityTypes.map(() => "?").join(", ");
  return db
    .prepare(
      `SELECT s.version,
         EXISTS (SELECT 1 FROM projection_walks w WHERE w.name = s.name AND w.entity_type = '') AS building,
         EXISTS (SELECT 1 FROM projection_walks w WHERE w.name = s.name AND w.entity_type <> '')
           OR EXISTS (SELECT 1 FROM record_changes c
             WHERE c.revision > s.last_revision AND +c.entity_type IN (${types})) AS behind
       FROM projection_state s WHERE s.name = ?`,
    )
    .get(...projection.entityTypes, projection.name);
}

/** "current", "behind", "rebuilding" or "newer_version". */
export function phaseOf(db, projection, fault) {
  const row = stored(db, projection);
  if (!row || row.version < projection.version) return "rebuilding";
  if (row.version > projection.version) return fault === "newer-as-current" ? "current" : "newer_version";
  if (row.building) return fault === "read-while-rebuilding" ? "behind" : "rebuilding";
  return row.behind ? "behind" : "current";
}

/**
 * Outside a transaction, once: the change slices until current, out of time, busy or nothing done. Returns why it ended.
 * GUESS G2: the budget is of the whole attempt, so a slice is given what is left of it.
 */
export function catchUpForRead(db, projections, { budgetMs, maxEntities, now = () => performance.now(), beforeSlice, fault }) {
  if (db.isTransaction && fault !== "catch-up-in-transaction") return "in_transaction";
  const started = now();
  for (const projection of projections) {
    for (;;) {
      const phase = phaseOf(db, projection);
      if (phase === "current") break;
      if (phase !== "behind" && !(fault === "catch-up-rebuilds" && phase === "rebuilding")) return phase;
      const left = budgetMs - (now() - started);
      if (left <= 0) return "out_of_time";
      beforeSlice?.();
      let result;
      try {
        result = runProjectionSlice(db, projection, phase === "rebuilding" ? "walk" : "changes", { maxEntities, budgetMs: left, now });
      } catch (error) {
        // GUESS G3: nothing else is swallowed, as `syncIndexForRead` today.
        if (isDatabaseSchemaChangedError(error)) return "schema_changed";
        throw error;
      }
      if (result.busy && fault === "waits-for-lock" && now() - started < budgetMs) continue;
      if (result.busy) return "busy";
      if (result.units === 0 && phase === "behind") return "nothing_done";
    }
  }
  return "current";
}

/** In the caller's read transaction. */
export function projectionReadState(db, projections, projectIds, fault) {
  const pending = (projection, reason) => ({ state: "pending", projection: projection.name, reason });
  const phases = projections.map((projection) => ({ projection, phase: phaseOf(db, projection, fault) }));
  const unreadable = phases.find(({ phase }) => phase === "rebuilding" || phase === "newer_version");
  if (unreadable) return { readable: false, completeness: pending(unreadable.projection, unreadable.phase) };
  const behind = phases.find(({ phase }) => phase === "behind");
  if (behind && fault !== "behind-as-complete")
    return { readable: true, completeness: pending(behind.projection, "behind") };
  for (const projection of projections) {
    const scope =
      fault === "skips-of-every-project" ? "1 = 1"
      : fault === "null-skip-missed" ? "project_id IN (SELECT value FROM json_each($ids))"
      : "(project_id IN (SELECT value FROM json_each($ids)) OR project_id IS NULL)";
    const ids = scope === "1 = 1" ? {} : { $ids: JSON.stringify(projectIds) };
    const skip = db.prepare(`SELECT 1 FROM projection_skips WHERE name = $name AND ${scope} LIMIT 1`).get({ $name: projection.name, ...ids });
    if (skip) return { readable: true, completeness: pending(projection, "skipped") };
  }
  return { readable: true, completeness: COMPLETE };
}
