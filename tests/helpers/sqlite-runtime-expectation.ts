import { assessSqliteWalResetFix } from "../../packages/shared/src/sqlite-version.js";

/**
 * The SQLite status the API reports for the SQLite this test process runs. Derived, not fixed to "patched", so the
 * suite also runs on the supported Node.js minimum, whose bundled SQLite predates the WAL-reset fix.
 */
export function expectedSqliteStatus(): { version: string; walResetFixed: boolean; fixedIn?: string } {
  const assessment = assessSqliteWalResetFix(process.versions.sqlite ?? "");
  return {
    version: assessment.version,
    walResetFixed: !assessment.affected,
    ...(assessment.fixedIn ? { fixedIn: assessment.fixedIn } : {}),
  };
}
