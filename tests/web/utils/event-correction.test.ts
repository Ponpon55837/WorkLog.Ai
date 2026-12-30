import { beforeAll, describe, expect, it } from "vitest";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { eventCorrection } from "../../../apps/web/src/utils/event-correction.js";
import { formatDate } from "../../../apps/web/src/utils/format.js";

const EARLIER = "2026-11-01T10:00:00.000Z";
const LATER = "2026-11-02T12:30:00.000Z";
const git = (commitSha: string | null, branch: string | null) => ({ commitSha, branch });

describe("eventCorrection", () => {
  beforeAll(() => loadCatalog(locale.value));

  it("reads what an evidence summary said, why it was voided and what it says now", () => {
    expect(
      eventCorrection({
        field: "evidence.summary",
        evidenceId: "e1",
        previous: "12 passed",
        next: "11 passed",
        voidReason: "One was skipped",
      }),
    ).toEqual({ previous: "12 passed", next: "11 passed", reason: "One was skipped" });
  });

  it("reads a title, and leaves out a reason that is not there", () => {
    expect(eventCorrection({ field: "title", previous: "Old", next: "New" })).toEqual({ previous: "Old", next: "New" });
    expect(eventCorrection({ field: "evidence.summary", previous: "a", next: "b", voidReason: null })).toEqual({
      previous: "a",
      next: "b",
    });
  });

  it("writes times as the rest of the page does, and says when there was none", () => {
    expect(eventCorrection({ field: "completedAt", previous: EARLIER, next: LATER })).toEqual({
      previous: formatDate(EARLIER),
      next: formatDate(LATER),
    });
    expect(eventCorrection({ field: "startedAt", previous: null, next: LATER })).toEqual({
      previous: t("common.unknown"),
      next: formatDate(LATER),
    });
  });

  it("writes Git as branch and short commit, whichever way the new value is known", () => {
    const previous = { ...git("a".repeat(40), "main"), checkout: "main" };
    for (const known of ["claimed", "observed"]) {
      expect(eventCorrection({ field: "git", previous, [known]: git("b".repeat(40), "topic") })).toEqual({
        previous: "main · aaaaaaa",
        next: "topic · bbbbbbb",
      });
    }
    expect(eventCorrection({ field: "git", previous: git(null, "main") })).toEqual({
      previous: "main",
      next: t("common.unknown"),
    });
  });

  it("says that only the source changed when the same commit is now a claim", () => {
    const previous = { ...git("a".repeat(40), "main"), checkout: "main" };
    expect(eventCorrection({ field: "git", previous, claimed: git("a".repeat(40), "main") })).toEqual({
      previous: `main · aaaaaaa\n${t("session.gitObservedMain")}`,
      next: `main · aaaaaaa\n${t("session.gitNotObserved")}`,
    });
  });

  it("finds no correction in any other event, or in one that does not hold both sides", () => {
    for (const details of [
      undefined,
      {},
      { field: "changedFileChanges", previous: 1, next: 2 },
      { field: "startedAt", source: "server_observed", tool: "work_get_context" },
      { field: "title", next: "New" },
      { field: "title", previous: "Old" },
      { field: "title", previous: { nested: true }, next: "New" },
      { field: "completedAt", previous: "not a time", next: LATER },
      { field: "git", previous: "main" },
    ]) {
      expect(eventCorrection(details)).toBeUndefined();
    }
  });
});
