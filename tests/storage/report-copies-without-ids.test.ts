import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { reportWorksWorld } from "../helpers/report-works-fixture.js";

const worlds: Array<ReturnType<typeof reportWorksWorld>> = [];
afterEach(() => {
  for (const created of worlds.splice(0)) created.close();
});

/** Three records, one of them changed after the report, with what each way out of the app copies of them. */
function copies(language: "zh-TW" | "en-US") {
  const created = reportWorksWorld();
  worlds.push(created);
  const { store } = created;
  const ids = [created.add("A", 8, "passed"), created.add("B", 9, "partial"), created.add("C", 9, "failed")];
  const block = (sourceSessionId: string) => ({
    title: "Fictional outcome",
    detail: "Fictional detail.",
    sourceSessionIds: [sourceSessionId],
  });
  const agentReport = (promptVersion: string) => {
    const saved = store.saveReportSummary({
      requestId: created.ask().id,
      title: "Fictional week",
      executiveSummary: "Fictional.",
      highlights: [block(ids[0]!)],
      risks: [block(ids[1]!)],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: ids,
      generatedByAgent: "fixture",
      promptVersion,
    });
    if (saved.outcome !== "report_summary_saved") throw new Error(saved.outcome);
    return () => store.exportReportPresentation({ summaryId: saved.summary.id, revision: 0, locale: language }).content;
  };
  const reports = { sections: agentReport("report-synthesis-v4"), works: agentReport("report-synthesis-v5") };
  store.updateSessionMetadata({ sessionId: ids[2]!, verification: { status: "passed" } });
  const basic = store.exportReport({
    language,
    period: "week",
    from: "2026-09-07",
    to: "2026-09-13",
    timeZone: "UTC",
    format: "markdown",
  });
  if (basic.outcome !== "report_export") throw new Error(basic.outcome);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const events = (db.prepare("SELECT id FROM work_events").all() as Array<{ id: string }>).map(({ id }) => id);
  return { ids: [...ids, ...events], basic, sections: reports.sections(), works: reports.works() };
}

describe.each([
  ["zh-TW", "根據 3 筆工作記錄"],
  ["en-US", "Based on 3 work records"],
] as const)("a report copied or downloaded for a person in %s", (language, count) => {
  it.each(["basic", "sections", "works"] as const)("counts its records and names none by id: %s", (outlet) => {
    const made = copies(language);
    const content = outlet === "basic" ? made.basic.content : made[outlet];
    expect(made.ids.length).toBeGreaterThan(3);
    expect(made.ids.filter((id) => content.includes(id))).toEqual([]);
    expect(content.split(count)).toHaveLength(2);
  });
});
