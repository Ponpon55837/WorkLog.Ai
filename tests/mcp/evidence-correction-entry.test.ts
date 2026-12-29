import { describe, expect, it } from "vitest";
import { carry, entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const WRONG = "CI 通過";
const RIGHT = "CI 失敗";
const REASON = "摘要誤抄。";

/** Which of the two texts the Session, the report and the graph take for valid evidence. */
async function shown(c: EntryComputer, sessionId: string) {
  const { evidence } = await c.person("GET", `/sessions/${sessionId}`);
  const report = await c.person("GET", "/reports/lists/evidence?period=day&date=2030-01-01");
  const graph = await c.person("GET", `/graph?projectId=${await c.projectId()}`);
  const texts = [WRONG, RIGHT];
  const said = (value: unknown) => texts.filter((text) => JSON.stringify(value).includes(text));
  return {
    session: (evidence as Answered[]).filter((item) => !item.voided).map((item) => item.summary as string),
    report: said((report.items as Answered[]).map((source) => source.evidence)),
    graph: said(graph.nodes),
  };
}
const only = (...texts: string[]) => ({ session: texts, report: texts, graph: texts });

/** A failed Session whose evidence says that its CI run passed, voided by a person. */
async function setup() {
  const c = await entryComputer();
  const sessionId = await c.finalize("run", { verification: { status: "failed" } });
  const request = { sessionId, kind: "test", reference: "https://example.invalid/ci/run/42" };
  const attach = (more: object) => {
    tick();
    return c.agent("work_attach_evidence", { ...request, ...more });
  };
  const { evidence } = await attach({ summary: WRONG });
  expect(await attach({ summary: WRONG })).toMatchObject({ duplicate: true, evidence: { id: evidence.id } });
  expect(await shown(c, sessionId)).toEqual(only(WRONG));
  tick();
  await c.person("PATCH", `/evidence/${evidence.id}/void`, { voided: true, reason: REASON });
  return { c, sessionId, request, attach, id: evidence.id as string };
}

/** Sends the right text as the refusal of a plain one says to. */
async function correct({ attach }: Pick<Awaited<ReturnType<typeof setup>>, "attach">) {
  const refused = await attach({ summary: RIGHT });
  expect(refused.outcome).toBe("evidence_voided");
  const correction = { summary: RIGHT, correctsVoidedAt: refused.evidence.voidedAt };
  return { correction, answer: await attach(correction) };
}

describe("evidence voided for a wrong summary", () => {
  it("is corrected under its own reference, and the Session keeps both texts and the reason", async () => {
    const world = await setup();
    const { c, sessionId, id, request } = world;
    expect(await shown(c, sessionId)).toEqual(only());
    expect((await correct(world)).answer).toMatchObject({
      outcome: "evidence_attached",
      duplicate: false,
      evidence: { id },
    });
    expect(await shown(c, sessionId)).toEqual(only(RIGHT));
    const detail = await c.person("GET", `/sessions/${sessionId}`);
    expect(detail.evidence).toMatchObject([{ id, reference: request.reference, summary: RIGHT }]);
    const history = JSON.stringify(detail.events);
    for (const text of [WRONG, REASON, RIGHT]) expect(history).toContain(text);
  });

  it("is not revived by the first request, and the correction sent again names the same record", async () => {
    const world = await setup();
    const { c, sessionId, attach, id } = world;
    expect(await attach({ summary: WRONG })).toMatchObject({ outcome: "evidence_voided" });
    expect(await shown(c, sessionId)).toEqual(only());
    const { correction } = await correct(world);
    expect(await attach(correction)).toMatchObject({
      outcome: "evidence_attached",
      duplicate: true,
      evidence: { id },
    });
    expect((await attach({ summary: WRONG })).outcome).not.toBe("evidence_attached");
    expect(await shown(c, sessionId)).toEqual(only(RIGHT));
  });

  it("does not stand in the way of evidence of another run", async () => {
    const { c, sessionId, attach } = await setup();
    const reference = "https://example.invalid/ci/run/43";
    expect(await attach({ reference, summary: RIGHT })).toMatchObject({ outcome: "evidence_attached" });
    expect(await shown(c, sessionId)).toEqual(only(RIGHT));
  });

  it("reads the same on another computer, where a resend changes nothing", async () => {
    const world = await setup();
    const { c, sessionId, request, id } = world;
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    expect(await shown(other, sessionId)).toEqual(only());
    const { correction } = await correct(world);
    await carry(c, other);
    expect(await shown(other, sessionId)).toEqual(only(RIGHT));
    expect(await other.agent("work_attach_evidence", { ...request, ...correction })).toMatchObject({
      outcome: "evidence_attached",
      duplicate: true,
      evidence: { id },
    });
    const late = await other.agent("work_attach_evidence", { ...request, summary: WRONG });
    expect(late.outcome).not.toBe("evidence_attached");
    await carry(other, c);
    for (const computer of [c, other]) expect(await shown(computer, sessionId)).toEqual(only(RIGHT));
  });
});
