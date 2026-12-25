// The timeline reads a Session's verification by the one definition: an unreadable one is `not_supplied` there too.
import { expect, it } from "vitest";
import { fixture } from "../helpers/repro-fixture.js";

it("answers a period that holds a Session whose stored verification cannot be read", () => {
  const f = fixture();
  const project = f.project("one");
  const stored = ["{", '{"status":"passed","gaps":["One."]}', '{"status":"passed"}', '{"status":"failed"}'];
  const ids = stored.map((json, i) => {
    const id = f.finalize(project, `k${i}`, { completedAt: `2026-01-02T0${i}:00:00.000Z`, files: ["a.ts"] });
    f.db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(json, id);
    return id;
  });

  const page = f.store.getTimeline({ from: "2026-01-02", to: "2026-01-02", timeZone: "UTC" });

  if (page.outcome !== "timeline") throw new Error(page.outcome);
  expect(page.totals!.days).toEqual([{ date: "2026-01-02", sessions: 4, passed: 2, failed: 1, partial: 1 }]);
  expect(
    page.sessions.map(({ id, verificationStatus, partiallyVerified }) => [id, verificationStatus, partiallyVerified]),
  ).toEqual([
    [ids[3], "failed", undefined],
    [ids[2], "passed", undefined],
    [ids[1], "passed", true],
    [ids[0], "not_supplied", undefined],
  ]);
});
