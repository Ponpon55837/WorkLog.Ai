// What an Agent is answered about a report, byte for byte. Recorded before the Web could read past its first page
// (#659), and again when each Session row came to say where it was made (#706), which left the full report as it was.
// The pages were recorded once more when a passed check with gaps came to say so (`partiallyVerified`) in every list.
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
      "6806c45f021e9ce1648e00fbab88918a7c958c5196df800d23743acb7bebfadd",
      "08c02c771d545e844f6ebe643e64f7faecca6c26c24cf2c5330083276cb7b2b4",
      "f3c623d5fd3b6aab5a132f287f3a3506dd17678c49e2fa791e84555b12ed914b",
    ],
    [
      201,
      "723baa1672118ed3bd1fba31ab3bff3984cfdf91bbed386f82b296075d13796f",
      "125a806f287be0f6f53325012490d1c275bd1903e474ccbe663a885a3085b66b",
      "228ae00da05634c550217c0623abf74aabe7538e49520f1586b0d0adcae27433",
    ],
    [
      450,
      "1f3d0f090b1fd298ec91fcfa164e1e79432ff0b4a72c1e384d3d1ee2d5849e12",
      "16e7e8b5817dd981df73109a4ee7c9ee6ebee555035036e1435872c6d2a25811",
      "646770bd64be64f8cbedc48e4c213aaca39e2c19b5e4480932c2c958cdeafaf0",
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
      "16456e967045148d7ef87ea306527c0e4d92b256788c5446bea7ec4c394c796d",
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
