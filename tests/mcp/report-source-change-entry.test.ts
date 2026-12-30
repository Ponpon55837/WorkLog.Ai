import { beforeEach, describe, expect, it } from "vitest";
import { entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

let c: EntryComputer;

const request = async (): Promise<string> => {
  tick();
  const body = { period: "day", date: "2030-01-01", timeZone: "UTC", projectId: await c.projectId() };
  return (await c.person("POST", "/reports/synthesis-requests", body)).request.id;
};
const read = (requestId: string, more: object = {}): Promise<Answered> => {
  tick();
  return c.agent("work_get_report_context", { requestId, ...more });
};
const save = async (requestId: string, title: string, blocks: string[][]): Promise<string> => {
  tick();
  const saved = await c.agent("work_save_report_summary", {
    requestId,
    title,
    executiveSummary: "Fictional.",
    highlights: blocks.map((sourceSessionIds, index) => ({ title: `${index}`, detail: "Done.", sourceSessionIds })),
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [...new Set(blocks.flat())],
    generatedByAgent: "test",
    promptVersion: "4",
  });
  expect(saved).toMatchObject({ outcome: "report_summary_saved", duplicate: false });
  return saved.summary.id;
};
const correct = async (sessionId: string): Promise<void> => {
  tick();
  await c.agent("work_update_session_metadata", { sessionId, verification: { status: "failed" } });
};
const shown = (summaryId: string): Promise<Answered> => c.person("GET", `/reports/summaries/${summaryId}/presentation`);
const copied = (summaryId: string): Promise<Answered> =>
  c.person("GET", `/reports/summaries/${summaryId}/presentation/export?revision=0&locale=en-US`);

beforeEach(async () => {
  c = await entryComputer();
});

describe("a source of a report changed since its Agent started to read (#567)", () => {
  it.each(["between two pages of the read", "after the report was saved"])(
    "is named when corrected %s",
    async (when) => {
      const [a, b] = [await c.finalize("a"), await c.finalize("b")];
      const requestId = await request();
      const first = await read(requestId, { limit: 1 });
      expect(first.completeness.nextCursor).toBeTypeOf("string");
      if (when.startsWith("between")) await correct(a);
      await read(requestId, { limit: 1, cursor: first.completeness.nextCursor });
      const report = await save(requestId, "Day", [[a, b], [b], [a]]);
      if (when.startsWith("after")) await correct(a);
      expect((await shown(report)).sources).toEqual([{ sessionId: a, reason: "changed" }]);
      const { content } = await copied(report);
      expect(content).toContain("Done.");
      expect(content).toMatch(/changed/i);
    },
  );

  it("is not named for a new Session or a link, and is while voided and once restored", async () => {
    const [a, b] = [await c.finalize("a"), await c.finalize("b")];
    const requestId = await request();
    await read(requestId);
    const report = await save(requestId, "Day", [[a], [b]]);
    const before = (await copied(report)).content;
    tick();
    const late = await c.finalize("late");
    await c.agent("work_link_sessions", { sessionId: a, relatedSessionId: late, relation: "related", linked: true });
    expect((await shown(report)).sources).toEqual([]);
    expect((await copied(report)).content).toBe(before);
    for (const [voided, reason] of [
      [true, "voided"],
      [false, "changed"],
    ] as const) {
      tick();
      await c.person("PATCH", `/sessions/${a}/void`, { voided, reason: "Fixture." });
      expect((await shown(report)).sources).toEqual([{ sessionId: a, reason }]);
    }
  });

  it("is judged by each version's own start, and by nobody while the project is paused", async () => {
    const a = await c.finalize("a");
    const versions: string[] = [];
    for (const title of ["First", "Second"]) {
      const requestId = await request();
      await read(requestId);
      versions.push(await save(requestId, title, [[a]]));
      if (title === "First") await correct(a);
    }
    const [first, second] = versions as [string, string];
    expect((await shown(first)).sources).toEqual([{ sessionId: a, reason: "changed" }]);
    expect((await shown(second)).sources).toEqual([]);
    await c.person("PATCH", `/projects/${await c.projectId()}`, { status: "paused" });
    for (const answer of [await shown(first), await copied(first)]) {
      expect(answer.error, JSON.stringify(answer)).toBeTypeOf("string");
      expect(JSON.stringify(answer)).not.toContain(a);
    }
  });
});
