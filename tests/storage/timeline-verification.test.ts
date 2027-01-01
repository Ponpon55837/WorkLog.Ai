// The timeline reads a Session's verification by the one definition: an unreadable one is named, and counted apart.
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
  expect(page.totals!.days).toEqual([
    { date: "2026-01-02", sessions: 4, passed: 2, failed: 1, partial: 1, unreadable: 1 },
  ]);
  expect(page.sessions.map(({ unreadable }) => unreadable)).toEqual([
    undefined,
    undefined,
    undefined,
    ["verification"],
  ]);
  expect(
    page.sessions.map(({ id, verificationStatus, partiallyVerified }) => [id, verificationStatus, partiallyVerified]),
  ).toEqual([
    [ids[3], "failed", undefined],
    [ids[2], "passed", undefined],
    [ids[1], "passed", true],
    [ids[0], "not_supplied", undefined],
  ]);
});

it("counts the work still in progress on its day and after the range, and leaves the count out where there is none", () => {
  const f = fixture();
  const project = f.project("one");
  const add = (key: string, status: string, startedAt: string, completedAt: string) => {
    const id = f.finalize(project, key, { completedAt, files: ["a.ts"] });
    f.db
      .prepare("UPDATE sessions SET verification_json = ?, started_at = ? WHERE id = ?")
      .run(JSON.stringify({ status }), startedAt, id);
  };
  const day = (date: string, hour: number) => `2026-01-0${date}T0${hour}:00:00.000Z`;
  add("done", "passed", day("2", 0), day("2", 1));
  add("open", "in_progress", day("3", 0), day("3", 1));
  add("open-after", "in_progress", day("3", 0), day("5", 1));
  add("done-after", "failed", day("3", 0), day("5", 2));

  const read = (from: string, to: string) => {
    const page = f.store.getTimeline({ from, to, timeZone: "UTC" });
    if (page.outcome !== "timeline") throw new Error(page.outcome);
    return page.totals!;
  };
  const totals = read("2026-01-02", "2026-01-03");

  const none = { passed: 0, failed: 0, partial: 0 };
  expect(totals.days).toStrictEqual([
    { date: "2026-01-02", sessions: 1, ...none, passed: 1 },
    { date: "2026-01-03", sessions: 1, ...none, inProgress: 1 },
  ]);
  expect(totals.completedAfterRange).toStrictEqual({ sessions: 2, ...none, failed: 1, inProgress: 1 });
  expect(read("2026-01-02", "2026-01-02").completedAfterRange).toStrictEqual({ sessions: 0, ...none });
});
