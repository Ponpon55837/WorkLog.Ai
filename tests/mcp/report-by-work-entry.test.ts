import { beforeEach, describe, expect, it } from "vitest";
import { entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

let c: EntryComputer;

const block = (title: string, ...sourceSessionIds: string[]) => ({ title, detail: `${title} text.`, sourceSessionIds });
/** Asks for the day's report, reads it, and sends the works as an Agent of `promptVersion` writes them. */
const write = async (promptVersion: string, sources: string[], sections: object) => {
  tick();
  const body = { period: "day", date: "2030-01-01", timeZone: "UTC", projectId: await c.projectId() };
  const { request } = await c.person("POST", "/reports/synthesis-requests", body);
  await c.agent("work_get_report_context", { requestId: request.id });
  const empty = {
    themes: [],
    highlights: [],
    verification: [],
    comparison: [],
    risks: [],
    decisions: [],
    nextSteps: [],
  };
  const report = { requestId: request.id, title: "Day", executiveSummary: "Fictional.", generatedByAgent: "test" };
  return (sent: object = sections): Promise<Answered> =>
    c.agent("work_save_report_summary", { ...report, promptVersion, sourceSessionIds: sources, ...empty, ...sent });
};
const shown = (id: string): Promise<Answered> => c.person("GET", `/reports/summaries/${id}/presentation`);
const copied = async (id: string, more = ""): Promise<string> =>
  (await c.person("GET", `/reports/summaries/${id}/presentation/export?revision=0&locale=en-US${more}`)).content;

beforeEach(async () => {
  c = await entryComputer();
});

describe("a report written by work (#734)", () => {
  it("states each work once, says what was finished after it, and loses no source", async () => {
    const steps = { workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Check."] } };
    const [open, done, left] = [await c.finalize("open", steps), await c.finalize("done"), await c.finalize("left")];
    const save = await write("report-synthesis-v5", [open, done, left], {});
    const twice = await save({ highlights: [block("Gate", open), block("Fence", done, open)] });
    expect(twice).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      invalidSources: { in_two_blocks: [open] },
    });
    const saved = await save({ highlights: [block("Gate", open), block("Fence", done)] });
    expect(saved.outcome).toBe("report_summary_saved");
    const { id } = saved.summary;
    expect((await shown(id)).works).toMatchObject({
      works: [
        { ordinal: 0, state: "open", openItems: ["Check."], later: [] },
        { ordinal: 1, state: "done", later: [] },
      ],
      others: [{ sessionId: left }],
      sourceCount: 3,
    });

    const item = (await c.person("GET", `/outstanding-items?projectId=${await c.projectId()}&status=pending`)).items[0];
    tick();
    const later = await c.finalize("later", { resolvedOutstandingItemIds: [item.id] });
    await c.agent("work_link_sessions", {
      sessionId: later,
      relatedSessionId: open,
      relation: "continues",
      linked: true,
    });
    const { works } = await shown(id);
    expect(works.works[0]).toMatchObject({ state: "done", openItems: [], later: [{ sessionId: later, when: "new" }] });

    const forPerson = await copied(id, "&sources=count");
    for (const source of [open, done, left]) expect(forPerson).not.toContain(source);
    expect(forPerson).toContain("Gate text.");
  });

  it("leaves a report of the seven sections as it was written", async () => {
    const a = await c.finalize("a");
    const sections = { themes: [block("Theme", a)], highlights: [block("Point", a)], nextSteps: [block("Next", a)] };
    const save = await write("4", [a], sections);
    const { id } = (await save()).summary;
    expect((await shown(id)).works).toBeUndefined();
    const content = await copied(id);
    for (const title of ["Theme", "Point", "Next"]) expect(content.split(`${title} text.`)).toHaveLength(2);
  });
});
