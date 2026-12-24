// One upgrade of one file by one variant of the product, through the product's own entry point.
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { load, restoredIndexes } from "./product.mjs";

// The two runs of a pair must write the same clock and the same ids, so both are fixed here: ids are numbered from 1 in
// each upgrade, and the clock stands still. Nothing else of the product is replaced.
const RealDate = Date;
const NOW = RealDate.UTC(2032, 0, 2, 3, 4, 5, 678);
globalThis.Date = class extends RealDate {
  constructor(...given) {
    super(...(given.length === 0 ? [NOW] : given));
  }
  static now() {
    return NOW;
  }
};
let ids = 0;
crypto.randomUUID = () => {
  ids += 1;
  return `00000000-0000-4000-8000-${String(ids).padStart(12, "0")}`;
};
syncBuiltinESMExports();

/** Upgrades the file in place. `prepare` gets the connection first (a counter, a kill). Throws what the product throws. */
export async function upgrade(variant, path, { readings, prepare, options = {} } = {}) {
  const { initializeWorkIntelligenceDatabase } = await load(variant);
  const db = new DatabaseSync(path, options);
  ids = 0;
  restoredIndexes.length = 0;
  try {
    const finish = prepare?.(db);
    const started = performance.now();
    initializeWorkIntelligenceDatabase(
      db,
      path,
      { directory: join(dirname(path), "backups") },
      readings ? { instantReadings: readings } : undefined,
    );
    const milliseconds = performance.now() - started;
    return { milliseconds, restored: [...restoredIndexes], ...finish?.(db) };
  } finally {
    db.close();
  }
}

/** The owner of a backup as the product computes it (apps/server/src/database-preflight.ts, readLineageId). */
export function lineage(db) {
  const row = db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version LIMIT 1").get();
  return crypto.createHash("sha256").update(`${row.version}|${row.name}|${row.applied_at}`).digest("hex");
}
