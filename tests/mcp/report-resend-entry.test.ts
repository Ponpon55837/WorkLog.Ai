import { describe, expect, it } from "vitest";
import { carry, entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const summaryOf = (requestId: string, text: string, sources: string[]) => ({
  requestId,
  title: text,
  executiveSummary: `${text}.`,
  highlights: [{ title: "Outcome", detail: "Done.", sourceSessionIds: sources }],
  risks: [],
  decisions: [],
  nextSteps: [],
  sourceSessionIds: sources,
  generatedByAgent: "test",
  promptVersion: "4",
});

/** Every version of the day's report, by its text: whether it is the current one and what it was made from. */
async function versions(c: EntryComputer) {
  const listed = await c.person("GET", "/reports/summaries?period=day&currentOnly=false");
  const rows = (listed.summaries as Answered[]).map((s) => [
    s.title,
    { id: s.id as string, isCurrent: s.isCurrent as boolean, sources: [...s.sourceSessionIds].sort() as string[] },
  ]);
  expect(new Set(rows.map(([title]) => title)).size).toBe(rows.length);
  return Object.fromEntries(rows) as Record<string, { id: string; isCurrent: boolean; sources: string[] }>;
}

/** Report A of one Session, then report B of the same day, of that Session and a later one. */
async function twoReports() {
  const c = await entryComputer();
  const publish = async (text: string, sources: string[]) => {
    const body = { period: "day", date: "2030-01-01", projectId: await c.projectId() };
    const { request } = await c.person("POST", "/reports/synthesis-requests", body);
    const sent = summaryOf(request.id, text, sources);
    const saved = await c.agent("work_save_report_summary", sent);
    expect(saved).toMatchObject({ outcome: "report_summary_saved", duplicate: false });
    tick();
    return sent;
  };
  const one = await c.finalize("one");
  const a = await publish("Report A", [one]);
  const two = await c.finalize("two");
  const b = await publish("Report B", [one, two]);
  return { c, a, b, publish, one, two };
}

describe("a finished report sent again over MCP", () => {
  it("is answered with its own version, and the later report stays current", async () => {
    const { c, a, one, two } = await twoReports();
    const before = await versions(c);
    expect(before).toMatchObject({
      "Report A": { isCurrent: false, sources: [one] },
      "Report B": { isCurrent: true, sources: [one, two].sort() },
    });
    const again = await c.agent("work_save_report_summary", a);
    expect(again).toMatchObject({ outcome: "report_summary_saved", duplicate: true });
    expect(JSON.stringify(again)).toContain(before["Report A"]!.id);
    expect(await versions(c)).toEqual(before);
  });

  it("is a duplicate right away too, and a new request still makes the next version", async () => {
    const { c, b, publish, one, two } = await twoReports();
    const before = await versions(c);
    expect(await c.agent("work_save_report_summary", b)).toMatchObject({ duplicate: true });
    expect(await versions(c)).toEqual(before);
    await publish("Report C", [one, two]);
    expect(await versions(c)).toMatchObject({
      "Report A": { isCurrent: false },
      "Report B": { isCurrent: false },
      "Report C": { isCurrent: true },
    });
  });

  it("does not bring back a version a person deleted, and says that it was published before", async () => {
    const { c, a } = await twoReports();
    await c.person("DELETE", `/reports/summaries/${(await versions(c))["Report A"]!.id}`);
    const before = await versions(c);
    expect(Object.keys(before)).toEqual(["Report B"]);
    expect(await c.agent("work_save_report_summary", a)).toMatchObject({
      outcome: "report_summary_request_not_ready",
      status: "completed",
    });
    expect(await versions(c)).toEqual(before);
  });

  it("is answered the same after another computer's file was imported", async () => {
    const { c, a } = await twoReports();
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    await other.finalize("elsewhere");
    await carry(other, c);
    const before = await versions(c);
    expect(await c.agent("work_save_report_summary", a)).toMatchObject({ duplicate: true });
    expect(await versions(c)).toEqual(before);
  });
});
