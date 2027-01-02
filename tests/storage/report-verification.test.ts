// The report counts each Session under the one definition of its verification state, so its five columns and
// those whose verification cannot be read add up to the Sessions of the period whatever is stored.
import { expect, it } from "vitest";
import { at, fixture } from "../helpers/repro-fixture.js";

it("adds its verification columns up to the Sessions of the period, whatever is stored", () => {
  const f = fixture();
  const project = f.project("one");
  const stored = [
    '{"status":"passed"}',
    '{"status":"passed","gaps":["One."]}',
    '{"status":"passed","gaps":"not a list"}',
    '{"status":"failed","gaps":["Two."]}',
    '{"status":"not_run"}',
    '{"status":"something else"}',
    '{"status":5}',
    "{}",
    "{",
    "",
    "null",
    '{"status":"in_progress"}',
    null,
  ];
  stored.forEach((json, hour) => {
    const id = f.finalize(project, `k${hour}`, { completedAt: at(5, hour), files: ["a.ts"] });
    f.db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(json, id);
  });

  const report = f.store.getReport({
    language: "zh-TW",
    period: "week",
    from: "2026-01-05",
    to: "2026-01-11",
    timeZone: "UTC",
  });

  if (report.outcome !== "report") throw new Error(report.outcome);
  const { sessions, verification, passedWithGaps, unreadableSessions } = report.totals;
  expect(verification).toEqual({ passed: 2, failed: 1, in_progress: 0, not_run: 1, not_supplied: 3 });
  expect(unreadableSessions).toEqual({ verification: 5 });
  expect(passedWithGaps).toBe(1);
  expect(Object.values(verification).reduce((sum, count) => sum + count, 5)).toBe(sessions);
});
