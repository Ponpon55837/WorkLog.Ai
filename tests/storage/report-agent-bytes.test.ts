// What an Agent is answered about a report, byte for byte. Recorded before the Web could read past its first page
// (#659), and again when each Session row came to say where it was made (#706), which left the full report as it was.
// The pages were recorded once more when a passed check with gaps came to say so (`partiallyVerified`) in every list.
// All were recorded again when the period summary came to count file changes, not `檔案變更 metadata` (#724): with those
// words put back, every answer has the bytes recorded before. The report of no Session counts none, so it is unchanged.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ReportSpanningSessions, WorkReport } from "../../packages/core/src/index.js";
import {
  agentContextFrameLength,
  agentReportFrameLength,
  agentSourceWeight,
  toAgentReport,
  toAgentReportContext,
} from "../../packages/storage/src/report-agent-view.js";
import { JANUARY, seedPeriod, type PeriodSeed } from "../helpers/report-period.js";
import { fixture, type Fixture } from "../helpers/repro-fixture.js";

const CAPACITY = 24_000;

const isUuid = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(value);

/** A note later than every other of the month, on its oldest Session: past the newest 200 of 201. */
function noteOnTheOldest(f: Fixture): void {
  f.db
    .prepare("INSERT INTO work_events (id, session_id, type, summary, occurred_at) VALUES (?, ?, 'note', ?, ?)")
    .run("late", "s-0", "Said last.", "2030-01-31T23:59:59.000Z");
}

/** `answers` without what every run makes anew: record ids, cursors (they hold the database's identity) and the clock. */
function digest(answers: unknown, { projects }: PeriodSeed): string {
  const text = projects.reduce(
    (all, project, index) => all.replaceAll(project.id, `project-${index}`),
    JSON.stringify(answers, (key, value: unknown) => {
      if (key === "nextCursor" || key === "requestId" || (key === "id" && isUuid(value))) return "made anew";
      return typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) && !/^(2029|2030)/.test(value)
        ? "the clock"
        : value;
    }),
  );
  return createHash("sha256").update(text).digest("hex");
}

function agentPages(f: Fixture): unknown[] {
  const pages: unknown[] = [];
  const sources = f.store.sessionSources();
  let cursor: string | undefined;
  do {
    const result = f.store.getReportSources({
      ...JANUARY,
      cursor,
      limit: 167,
      budget: {
        capacity: CAPACITY,
        frame: (frame) => agentReportFrameLength(frame, CAPACITY, sources),
        weigh: agentSourceWeight,
      },
    });
    if (result.outcome !== "report_sources") throw new Error(result.outcome);
    pages.push(toAgentReport(result, CAPACITY, sources));
    cursor = "nextCursor" in result.completeness ? result.completeness.nextCursor : undefined;
  } while (cursor);
  return pages;
}

function synthesisContext(f: Fixture): unknown {
  const requested = f.store.requestReportSynthesis({
    period: "month",
    date: JANUARY.date,
    timeZone: "UTC",
    idempotencyKey: "bytes",
  });
  if (requested.outcome !== "report_synthesis_request") throw new Error(requested.outcome);
  const sources = f.store.sessionSources();
  const context = f.store.getReportSynthesisContext({
    requestId: requested.request.id,
    budget: {
      capacity: CAPACITY,
      frame: (frame) => agentContextFrameLength(frame, CAPACITY, sources),
      weigh: agentSourceWeight,
    },
  });
  return toAgentReportContext(context, CAPACITY, sources);
}

describe("an Agent's report answers", () => {
  it.each([
    [
      0,
      "08db650803d8d95147103fee4ab7339710ba71a0a53622cabe29cd4148cc1db5",
      "8c7089c8b32d70f040b4b7ad156ed7311e0049321debf3fd309ca4393331f9a6",
      "77ed4fd6d32c0cffa86e89962c00b4bde5a5ac785d936f42d7b197853693209f",
    ],
    [
      200,
      "bf7e980b094977b8ef3c5e58700f8c6241afc14868bd9f94a8c847e1742efac5",
      "3e3894559d4631ea8fbe95fce365fee62c2a9d9eb7c1661a58b0ad549bc84a27",
      "793b36c7902d00901cfb95487e13239cc0c8e06f77794ca0ee5fd75f1ed99b43",
    ],
    [
      201,
      "527268ff8922cdebc2585da58920747ee3c8ea566c2e701d0a5e2c103bdac542",
      "c2ae20ba73118cdce3fb4badfdce800d6364d026cac4c2ccdb55ef3b24369f8c",
      "d35bec1440090da686c5ee2ac14705fe5a471f1b4f5aa8e5ae77ecb00296c82d",
    ],
    [
      450,
      "db3c779a2060d4ae5eb0cc389c1226155220833dea3e9afe29ab5ae119d3e8b2",
      "cf247b4480f2881b45fb494931b9dd5cda9d63ee5a688cc8fbb650052ca0b233",
      "35357f1dbe9988e2c31b3ad6560fc45819457fc8b6be3807676825704701a5fa",
    ],
  ])("are the bytes recorded for %i Sessions", (total, paged, full, context) => {
    const f = fixture();
    const seed = seedPeriod(f, total, { beside: 20 });
    expect({
      paged: digest(agentPages(f), seed),
      full: digest(f.store.getReport(JANUARY), seed),
      context: digest(synthesisContext(f), seed),
    }).toEqual({ paged, full, context });
  });

  it("are the bytes recorded when the oldest of 200 Sessions has the newest note", () => {
    const f = fixture();
    const seed = seedPeriod(f, 200);
    noteOnTheOldest(f);
    expect(digest([agentPages(f), synthesisContext(f)], seed)).toBe(
      "98d795171c0f1cccbdeba51e4b96d665df121325711b004463ad4d14396f00cf",
    );
  });

  it.each([200, 201, 450])("name the newest notes of all %i Sessions, as the page and the export do", (total) => {
    const f = fixture();
    seedPeriod(f, total);
    noteOnTheOldest(f);
    const page = f.store.getReportPage(JANUARY);
    if (page.outcome !== "report") throw new Error(page.outcome);
    expect(page.notes[0]).toMatchObject({ sessionId: "s-0", summary: "Said last." });
    const file = f.store.exportReport({ ...JANUARY, format: "json" });
    if (!("content" in file)) throw new Error(file.outcome);
    const exported = JSON.parse(file.content) as WorkReport;
    const [report] = agentPages(f);
    const { notes } = page;
    expect(report).toMatchObject({ notes });
    expect(synthesisContext(f)).toMatchObject({ report: { notes } });
    expect(exported.notes).toEqual(notes);
  });

  it.each([20, 21, 45])("say how many of %i Sessions each spanning list has when it is cut", (beside) => {
    const f = fixture();
    seedPeriod(f, 60, { beside });
    const cut = { startedEarlier: beside, continuedLater: beside, updatedInPeriod: beside };
    const [paged] = agentPages(f) as Array<{ spanning: ReportSpanningSessions }>;
    const context = synthesisContext(f) as { report: { spanning: ReportSpanningSessions } };
    const full = f.store.getReport(JANUARY);
    if (full.outcome !== "report") throw new Error(full.outcome);
    for (const { total, ...lists } of [paged!.spanning, context.report.spanning, full.spanning]) {
      expect(Object.values(lists).map((list) => list.length)).toEqual([20, 20, 20]);
      expect(total).toEqual(beside > 20 ? cut : undefined);
    }
  });
});
