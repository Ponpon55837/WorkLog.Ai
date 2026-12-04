import { describe, expect, it } from "vitest";
import { upgradeRunAllowed } from "../../packages/schema/src/upgrade-fence.js";

const RUN = "synthetic-upgrade-run-0123456789-schema";

function journal(...runs: Array<{ id: string; revoked: boolean } | null>): string {
  return JSON.stringify({
    records: runs.map((run) => ({ upgradeRun: run && { ...run, databasePath: "/synthetic/work.sqlite" } })),
  });
}

describe("upgradeRunAllowed (B32 round 3, M-1)", () => {
  it("allows a run the journal records and has not revoked", () => {
    expect(upgradeRunAllowed(journal(null, { id: RUN, revoked: false }), RUN)).toBe(true);
  });

  it("refuses a revoked run, a run the journal does not name, a missing or unreadable journal", () => {
    expect(upgradeRunAllowed(journal({ id: RUN, revoked: true }), RUN)).toBe(false);
    expect(upgradeRunAllowed(journal({ id: RUN, revoked: false }, { id: RUN, revoked: true }), RUN)).toBe(false);
    expect(upgradeRunAllowed(journal({ id: `${RUN}-other`, revoked: false }), RUN)).toBe(false);
    expect(upgradeRunAllowed(undefined, RUN)).toBe(false);
    expect(upgradeRunAllowed("{ not json", RUN)).toBe(false);
    expect(upgradeRunAllowed(JSON.stringify({ records: "nope" }), RUN)).toBe(false);
  });
});
