// What an Agent is answered about a report, byte for byte. Recorded before the Web could read past its first page
// (#659), and again when each Session row came to say where it was made (#706), which left the full report as it was.
// The pages were recorded once more when a passed check with gaps came to say so (`partiallyVerified`) in every list.
// All were recorded again when the period summary came to count file changes, not `檔案變更 metadata` (#724): with those
// words put back, every answer has the bytes recorded before. The report of no Session counts none, so it is unchanged.
// All were recorded again when the notes came with their total and an omission came to count against it: the items are
// the same, but the first page of 200 Sessions has room for one pending decision less.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

// Recorded before the month of the report: a synthesis asked for then has none of its Sessions.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2028, 0, 1) }));
afterEach(() => void vi.useRealTimers());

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
      "8d87b1d7c7e5212e309822376960ab58e99f212f69008571d8e5877e6e7f6f57",
      "491dee276d145136b6417fc736e6931e0641c0373815159246f4c3351a1708ea",
      "e890363609cc13b5169babb628a62cac8beb66392aa32fe818415a5a587817aa",
    ],
    [
      200,
      "2514719c647501d49455b24176546eb45e470f222e4476224a6360926e7e555b",
      "2e59d171c159cd48cd67c961f7998319e6db247566c4b24c31881295d130f7dc",
      "7ccec5c6896b411e1feafaedcb2dc2e197c1480317183302ee987c1b2d2d95da",
    ],
    [
      201,
      "feba3a5eea485095fb5d703b2a4fb5f543aa498f5d9e28fce60ad24fd7f992cd",
      "dfe9bf128d20b0603b4440938059a9010e7bf564142ecc46dfe4517f6f60ac3e",
      "99f4fa63ad8e9478768187a7f1176c879499b09dd9406b62d6b88029b73e70ac",
    ],
    [
      450,
      "8cfa2e9d22982e1d39397aaaa293212bc5d000b09bb59c5afd6a931f0a126cca",
      "f1bf98ac6178f858819ed82b5abc58f42da0ba16ff02a65a7f9f65e5e49331a6",
      "f7d5b3ddec0ccb9c3af0c71d326c0e2f302e9074b9db2fe5aba4906f7ea614cd",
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
      "68e095679852935ff247edfccb940e6ec8caf7012d2c5bf1198750bcf7f754a9",
    );
  });

  it.each([200, 201, 450])("name the newest notes of all %i Sessions, as the page and the export do", (total) => {
    const f = fixture();
    seedPeriod(f, total);
    noteOnTheOldest(f);
    const page = f.store.getReportPage(JANUARY);
    if (page.outcome !== "report") throw new Error(page.outcome);
    expect(page.notes.items[0]).toMatchObject({ sessionId: "s-0", summary: "Said last." });
    const file = f.store.exportReport({ ...JANUARY, format: "json" });
    if (!("content" in file)) throw new Error(file.outcome);
    const exported = JSON.parse(file.content) as WorkReport;
    const [report] = agentPages(f);
    const { notes } = page;
    expect(report).toMatchObject({ notes });
    expect(synthesisContext(f)).toMatchObject({ report: { notes } });
    expect(exported.notes.total).toBe(notes.total);
    expect(exported.notes.items.slice(0, notes.items.length)).toEqual(notes.items);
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
