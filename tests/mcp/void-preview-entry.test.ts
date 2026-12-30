import { beforeEach, describe, expect, it } from "vitest";
import { entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

let c: EntryComputer;

const page = async (slug: string, sections: string[][]): Promise<string> => {
  tick();
  await c.person("POST", "/knowledge-pages/update-requests", { projectRoot: c.root, slug });
  const { reviewToken } = await c.agent("work_get_knowledge_page_context", { projectRoot: c.root, slug });
  const saved = await c.agent("work_save_knowledge_page", {
    projectRoot: c.root,
    slug,
    idempotencyKey: `${slug}-${Date.now()}`,
    reviewToken,
    sections: sections.map((sourceSessionIds, index) => ({ heading: `H${index}`, content: "Rule.", sourceSessionIds })),
  });
  expect(saved.outcome).toBe("knowledge_page_saved");
  return slug;
};
/** `projectId`: null for a report of every project. */
const report = async (title: string, period: string, sources: string[], projectId: string | null): Promise<string> => {
  tick();
  const body = { period, date: "2030-01-01", timeZone: "UTC", ...(projectId ? { projectId } : {}) };
  const { request } = await c.person("POST", "/reports/synthesis-requests", body);
  await c.agent("work_get_report_context", { requestId: request.id });
  const saved = await c.agent("work_save_report_summary", {
    requestId: request.id,
    title,
    executiveSummary: "Fictional.",
    highlights: [{ title: "Block", detail: "Done.", sourceSessionIds: sources }],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: sources,
    generatedByAgent: "test",
    promptVersion: "4",
  });
  expect(saved.outcome).toBe("report_summary_saved");
  return saved.summary.id;
};
const preview = (id: string): Promise<Answered> => c.person("GET", `/sessions/${id}/void-impact`);
const titles = (answer: Answered) => ({
  pages: answer.pages.items.map((item: Answered) => item.slug).sort(),
  reports: answer.reports.items.map((item: Answered) => item.title).sort(),
});

beforeEach(async () => {
  c = await entryComputer();
});

describe("what cites a Session about to be voided (#571)", () => {
  it("is named before the void, once each, and is what the void then marks", async () => {
    const [a, b] = [await c.finalize("a"), await c.finalize("b")];
    const projectId = await c.projectId();
    await page("architecture", [[a], [b], [a, b]]);
    await page("in-progress", [[b]]);
    await page("pitfalls", [[a]]);
    await page("pitfalls", [[b]]);
    const reports = {
      "Of a": await report("Of a", "day", [a], projectId),
      "Of b": await report("Of b", "week", [b], projectId),
      "Of all": await report("Of all", "day", [a, b], null),
    };
    const before = await preview(a);
    expect(before).toMatchObject({
      outcome: "session_void_impact",
      pages: { total: 1 },
      reports: { count: 2 },
      knowledge: { items: [], total: 0 },
    });
    expect(titles(before)).toEqual({ pages: ["architecture"], reports: ["Of a", "Of all"] });
    expect((await c.person("GET", `/sessions/${a}`)).session.voided).toBeUndefined();

    tick();
    const added = await report("Added meanwhile", "month", [a], projectId);
    await c.person("PATCH", `/sessions/${a}/void`, { voided: true, reason: "Recorded twice." });
    const marked: string[] = [];
    for (const [title, id] of Object.entries({ ...reports, "Added meanwhile": added })) {
      const { sources } = await c.person("GET", `/reports/summaries/${id}/presentation`);
      if (sources.some((source: Answered) => source.sessionId === a && source.reason === "voided")) marked.push(title);
    }
    expect(marked.sort()).toEqual(["Added meanwhile", "Of a", "Of all"]);
    expect((await preview(a)).outcome).not.toBe("session_void_impact");
  });

  it("lists a report of every project exactly while the report itself can be opened", async () => {
    const a = await c.finalize("a");
    const projectId = await c.projectId();
    const ids = [await report("Of all", "day", [a], null), await report("Of one", "week", [a], projectId)];
    const opened = async () => {
      const answers = await Promise.all(ids.map((id) => c.person("GET", `/reports/summaries/${id}/presentation`)));
      return answers.flatMap((answer) => (answer.outcome ? [answer.summaryId] : [])).sort();
    };
    expect(titles(await preview(a)).reports).toEqual(["Of all", "Of one"]);
    expect(await opened()).toEqual([...ids].sort());
    await c.person("PATCH", `/projects/${projectId}`, { status: "paused" });
    const answer = await preview(a);
    expect(answer.outcome).not.toBe("session_void_impact");
    expect(JSON.stringify(answer)).not.toMatch(/Of (all|one)/);
  });
});
