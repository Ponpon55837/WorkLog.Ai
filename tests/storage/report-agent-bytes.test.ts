// What an Agent is answered about a report, byte for byte as before the Web could read past its first page (#659).
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { WorkReport } from "../../packages/core/src/index.js";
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
  let cursor: string | undefined;
  do {
    const result = f.store.getReportSources({
      ...JANUARY,
      cursor,
      limit: 167,
      budget: {
        capacity: CAPACITY,
        frame: (frame) => agentReportFrameLength(frame, CAPACITY),
        weigh: agentSourceWeight,
      },
    });
    if (result.outcome !== "report_sources") throw new Error(result.outcome);
    pages.push(toAgentReport(result, CAPACITY));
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
  const context = f.store.getReportSynthesisContext({
    requestId: requested.request.id,
    budget: {
      capacity: CAPACITY,
      frame: (frame) => agentContextFrameLength(frame, CAPACITY),
      weigh: agentSourceWeight,
    },
  });
  return toAgentReportContext(context, CAPACITY);
}

describe("an Agent's report answers", () => {
  it.each([
    [
      0,
      "dd13b631da5029c3c9d161a4277dbb74a80601a10e3051f806b4d434067d85ad",
      "e294aab894e9da549539dfd7e7da0c678aa5bc61f43b54dc6ddbb88adf4552ea",
      "e464c06d29c50723253f1643d6c5374d02c59da97e4c2af671f51e57148366be",
    ],
    [
      200,
      "2b8b52b87a6a870bcf88f76fb88dac1f5454897605d079782d97cc68df3d92ce",
      "ba85966ae893a9083736110285daa8949922d46fc7d360b8233be2572bc99e90",
      "775a39dfaafe32ed5bdaf7439127dcfa062dbfdd6e93026fbfdcd5218b4faa9d",
    ],
    [
      201,
      "526ca318c1f0f12a3bd564868a88bb82fcf4028d2d920540dd4c600d28d46ce6",
      "c8416adbe47692986c12670638b27a8fa8256a6746dfa33944270f661f485434",
      "2988ec9b392af59f71a75c58537f10577d997dfafedcbbb7aca5d32901063972",
    ],
    [
      450,
      "228e6dafb3d7715632908ce99ca98d3804657190be7f2a6534f1229dc274b667",
      "6131f722abddef17cbb7bd0f331296448231bc8313b010c6f563cf27a63579fa",
      "7515bb3a47498f157bd9c757a12e4a18bb0ddacfad2b56f8b38d023e580b418b",
    ],
  ])("are the bytes recorded before the change for %i Sessions", (total, paged, full, context) => {
    const f = fixture();
    const seed = seedPeriod(f, total, { beside: 25 });
    expect({
      paged: digest(agentPages(f), seed),
      full: digest(f.store.getReport(JANUARY), seed),
      context: digest(synthesisContext(f), seed),
    }).toEqual({ paged, full, context });
  });

  it("are the bytes recorded before the change when the oldest of 200 Sessions has the newest note", () => {
    const f = fixture();
    const seed = seedPeriod(f, 200);
    noteOnTheOldest(f);
    expect(digest([agentPages(f), synthesisContext(f)], seed)).toBe(
      "10552fcfcd21b6350e0dfc3c22548a348ce4c2fd7217e444f6baaa98a45c3310",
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
});
