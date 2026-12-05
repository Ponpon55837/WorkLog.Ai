import { describe, expect, it } from "vitest";
import { upgradeRunVerdict } from "../../packages/schema/src/upgrade-fence.js";

const RUN = "synthetic-upgrade-run-0123456789-schema";

function journal(...runs: Array<{ id: string; revoked: boolean } | null>): string {
  return JSON.stringify({
    records: runs.map((run) => ({ upgradeRun: run && { ...run, databasePath: "/synthetic/work.sqlite" } })),
  });
}

describe("upgradeRunVerdict (B32 round 3, M-1; round 4, S-c)", () => {
  it("allows a run the journal records and has not revoked", () => {
    expect(upgradeRunVerdict(journal(null, { id: RUN, revoked: false }), RUN)).toBe("allowed");
  });

  it("refuses as revoked a run the journal revoked or no longer names (a later run of the operation replaced it)", () => {
    expect(upgradeRunVerdict(journal({ id: RUN, revoked: true }), RUN)).toBe("revoked");
    expect(upgradeRunVerdict(journal({ id: RUN, revoked: false }, { id: RUN, revoked: true }), RUN)).toBe("revoked");
    expect(upgradeRunVerdict(journal({ id: `${RUN}-other`, revoked: false }), RUN)).toBe("revoked");
  });

  // S-c: a journal that could not be read says nothing about the run, so it is not reported as a revocation.
  it("refuses as unconfirmed when the journal is missing, unreadable or not a journal", () => {
    expect(upgradeRunVerdict(undefined, RUN)).toBe("unconfirmed");
    expect(upgradeRunVerdict("{ not json", RUN)).toBe("unconfirmed");
    expect(upgradeRunVerdict(JSON.stringify({ records: "nope" }), RUN)).toBe("unconfirmed");
  });
});
