// The report draws a day twice: from its own Sessions, and in the trend chapter from the timeline's day counts. Work
// still in progress is in neither, so one day reads the same in both.
import { expect, it } from "vitest";
import { fixture } from "../helpers/repro-fixture.js";

type Span = { from: string; to: string };
type Bars = Array<{ counts: { passed: number; partial: number; failed: number; none: number } | null }>;
// The Web's own two functions. The path is held in a `string` so this project's type check, which resolves imports as
// Node does, does not follow them into sources written for the bundler.
const webChart: string = "../../apps/web/src/utils/report-trend.ts";

it("counts a day with a start record still in progress the same way in both charts", async () => {
  const { sessionBars, trendBars } = (await import(webChart)) as {
    sessionBars: (periods: Span[], sessions: readonly unknown[], timeZone: string) => Bars;
    trendBars: (periods: Span[], requests: Span[], answers: readonly unknown[]) => Bars;
  };
  const f = fixture();
  const project = f.project("one");
  const results = [
    { status: "passed" },
    { status: "passed", gaps: ["Not tried on a phone."] },
    { status: "failed" },
    { status: "not_run" },
    { status: "in_progress" },
    { status: "in_progress" },
  ] as const;
  results.forEach((verification, hour) => {
    const id = f.finalize(project, `k${hour}`, { completedAt: `2026-01-06T0${hour}:00:00.000Z`, files: ["a.ts"] });
    f.db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(JSON.stringify(verification), id);
  });
  const range = { from: "2026-01-05", to: "2026-01-11" };
  const days = ["2026-01-05", "2026-01-06"].map((date) => ({ from: date, to: date }));

  const answer = f.store.getReport({ language: "zh-TW", period: "week", ...range, timeZone: "UTC" });
  const page = f.store.getTimeline({ ...range, timeZone: "UTC" });
  if (answer.outcome !== "report" || page.outcome !== "timeline") throw new Error("Expected both answers.");

  const own = sessionBars(days, answer.sessions, "UTC").map((bar) => bar.counts);
  const trend = trendBars(days, [range], [page.totals!.days]).map((bar) => bar.counts);
  expect(answer.inProgress.total).toBe(2);
  expect(own[1]).toEqual({ passed: 1, partial: 1, failed: 1, none: 1 });
  expect(trend).toEqual(own);
});
