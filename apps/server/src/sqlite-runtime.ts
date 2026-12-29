import { createRequire } from "node:module";
import type { SqliteRuntimeStatus } from "@work-intelligence/core";
import { assessSqliteWalResetFix, searchRankingDrifts } from "@work-intelligence/shared/sqlite-version";

let runningVersion: string | undefined;

/** node:sqlite is required lazily so importing this module never throws. */
function runningSqliteVersion(): string {
  if (runningVersion !== undefined) return runningVersion;
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    runningVersion = String((db.prepare("SELECT sqlite_version() AS version").get() as { version: unknown }).version);
  } finally {
    db.close();
  }
  return runningVersion;
}

/**
 * The one verdict on this SQLite, the WAL-reset bug and the search ranking, that `/api/health`, `/api/system/status` and `pnpm check` report. The version defaults to
 * the SQLite this process runs; doctor passes the version it already read, and tests pass an affected one.
 */
export function getSqliteRuntimeStatus(version = runningSqliteVersion()): SqliteRuntimeStatus {
  const assessment = assessSqliteWalResetFix(version);
  return {
    version: assessment.version,
    walResetFixed: !assessment.affected,
    ...(assessment.fixedIn ? { fixedIn: assessment.fixedIn } : {}),
    ...(searchRankingDrifts(version) ? { searchRankingDrifts: true as const } : {}),
  };
}
