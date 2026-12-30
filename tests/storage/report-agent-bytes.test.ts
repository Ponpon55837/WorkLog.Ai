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
      "2f6c03f171ee4d1646e955d41d807f2cea528bc6492ad25406897d946f29aeef",
      "27bf4f76186434526fa77bc2b05b6dd6a82228c6f60147122e6099dec9ded6b1",
      "d4c81474a328111a9c5d9fc84794025169e7c78e6ab6fa60655136146f618667",
    ],
    [
      200,
      "5dacd93d900d26bdd4fe2f16f4c74447fdf70459b0341aca71393151fdd3d2e2",
      "e413bee7d6df4c4466c52d181d85e0dc12a3fe8bb0747ad1e910c556647ff102",
      "43f85fa5cfd5ec2a94c3dc01e76f2ce747b4975ad52380da0f36b6f5bead4479",
    ],
    [
      201,
      "609fc7facdc3842b69d082ab5292e339db27e45cc88bc670eb82c9484010e0c4",
      "8de14980b0abfa45359d405bc0a4712ba8faa00fad4e406e2681654499c6f698",
      "2fe2db09b0ba26e273a647332906cf548843ecce4a5005306650fc17a32b62b6",
    ],
    [
      450,
      "94275575531abd5a919ace9a4c866a291dec8aafa49e3fd8aefca71a9aca17ea",
      "442c2797b2c668424c9012332ee30a70a9e3f88c187bfb20162788a3104f9221",
      "84ec564c6f9d30f2fd8d7b6ec56b5449a635dacd869e5f542062ce2c771f877e",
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
      "c081f73ef8bb297a8343fbd5a46a7da7d940be5fb4e54f6d49a77f71bb954f18",
    );
  });

  it.each([200, 201, 450])("name the newest decisions of all %i Sessions, as the page and the export do", (total) => {
    const f = fixture();
    seedPeriod(f, total);
    noteOnTheOldest(f);
    const page = f.store.getReportPage(JANUARY);
    if (page.outcome !== "report") throw new Error(page.outcome);
    expect(page.decisions[0]).toMatchObject({ sessionId: "s-0", summary: "Said last." });
    const file = f.store.exportReport({ ...JANUARY, format: "json" });
    if (!("content" in file)) throw new Error(file.outcome);
    const exported = JSON.parse(file.content) as WorkReport;
    const [report] = agentPages(f);
    const { decisions } = page;
    expect(report).toMatchObject({ decisions });
    expect(synthesisContext(f)).toMatchObject({ report: { decisions } });
    expect(exported.decisions).toEqual(decisions);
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
