import { describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { carry, entryComputer, idsOf, tick, type EntryComputer, type Page } from "../helpers/entry-computer.js";

const HANDOFF = "# Handoff\n## Gotcha\nA fictional failure and its fix.";
const VOIDED = { voided: true, reason: "A fictional mistake." };

const setVoid = (c: EntryComputer, sessionId: string, body: object = VOIDED) => {
  tick();
  return c.person("PATCH", `/sessions/${sessionId}/void`, body);
};
const inForce = async (c: EntryComputer) => (await c.knowledge("active")).map((item) => item.title as string).sort();
const waiting = async (c: EntryComputer) =>
  (await c.person("GET", `/knowledge/candidates?${c.project}&status=proposed`)) as Page;
const accept = (c: EntryComputer, id: string) =>
  c.person("POST", `/knowledge/candidates/${id}/decision`, { decision: "accept" });

/** Two Sessions an Agent has read for candidates. */
async function read() {
  const c = await entryComputer();
  const a = await c.finalize("a", { handoffContent: HANDOFF });
  const b = await c.finalize("b", { handoffContent: HANDOFF });
  const { request } = await c.agent("work_request_knowledge_candidates", { projectRoot: c.root });
  const context = await c.agent("work_get_knowledge_candidate_context", { requestId: request.id });
  expect(JSON.stringify(context)).toContain(a);
  const batch = [a, b].map((sourceSessionId, index) => ({
    sourceSessionId,
    kind: "gotcha",
    title: index === 0 ? "From A" : "From B",
    body: "A fictional rule.",
    rationale: "Reusable.",
  }));
  const submit = () => c.agent("work_submit_knowledge_candidates", { requestId: request.id, candidates: batch });
  return { c, a, b, submit };
}

/** The two candidates, waiting to be decided on. */
async function submitted() {
  const world = await read();
  await world.submit();
  const { items } = await waiting(world.c);
  const idOf = (title: string) => items.find((item) => item.title === title)!.id as string;
  return { ...world, fromA: idOf("From A"), fromB: idOf("From B") };
}

describe("Knowledge candidates whose source Session is voided", () => {
  it("keeps the others of the batch and names the one it left out", async () => {
    const { c, a, submit } = await read();
    await setVoid(c, a);
    const answer = await submit();
    // Both are keyed by the position in the request.
    expect(answer).toMatchObject({
      outcome: "knowledge_candidates_submitted",
      candidates: { 1: { status: "proposed" } },
      skippedCandidates: { skipped_source_voided: [0] },
    });
    expect((await waiting(c)).items.map((item) => item.title)).toEqual(["From B"]);
    expect(await submit()).toMatchObject({ duplicate: true });
    expect((await waiting(c)).items).toHaveLength(1);
  });

  it("is not accepted by a person until the source is restored, and then once", async () => {
    const { c, a, fromA, fromB } = await submitted();
    await setVoid(c, a);
    expect(await accept(c, fromA)).toMatchObject({ outcome: "skipped_source_voided" });
    expect(await accept(c, fromB)).toMatchObject({ outcome: "knowledge_candidate_decided" });
    expect(await inForce(c)).toEqual(["From B"]);
    expect(idsOf(await waiting(c))).toEqual([]);
    await setVoid(c, a, { voided: false });
    expect(await inForce(c)).toEqual(["From B"]);
    expect(idsOf(await waiting(c))).toEqual([fromA]);
    expect(await accept(c, fromA)).toMatchObject({ outcome: "knowledge_candidate_decided" });
    await accept(c, fromA);
    expect(await inForce(c)).toEqual(["From A", "From B"]);
  });

  it("is skipped by a review opened before the source was voided, and is in the next one once it is restored", async () => {
    const { c, a, fromA, fromB } = await submitted();
    buildProjections(c.store);
    const open = async (idempotencyKey: string) => {
      const { request } = await c.agent("work_request_agent_review", { projectRoot: c.root, idempotencyKey });
      const { items } = (await c.agent("work_get_agent_review_context", { requestId: request.id })) as Page;
      return (ids: string[]) =>
        c.agent("work_submit_agent_review_verdicts", {
          requestId: request.id,
          idempotencyKey: `${idempotencyKey} verdicts`,
          verdicts: ids.map((itemId) => ({
            itemKind: "candidate",
            itemId,
            seen: items.find((item) => item.id === itemId)!.seen,
            verdict: "accept",
            reason: "Reusable.",
          })),
        });
    };
    const first = await open("first");
    await setVoid(c, a);
    expect(await first([fromA, fromB])).toMatchObject({ results: { skipped_stale: [0], applied: [1] } });
    expect(await inForce(c)).toEqual(["From B"]);
    expect(idsOf(await waiting(c))).toEqual([]);
    await setVoid(c, a, { voided: false });
    expect(idsOf(await waiting(c))).toEqual([fromA]);
    const second = await open("second");
    expect(await second([fromA])).toMatchObject({ results: { applied: [0] } });
    expect(await inForce(c)).toEqual(["From A", "From B"]);
    expect(idsOf(await waiting(c))).toEqual([]);
  });

  it("is not accepted where another computer's file brought the void", async () => {
    const { c, a, fromA, fromB } = await submitted();
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    await setVoid(other, a);
    await carry(other, c);
    expect(await accept(c, fromA)).toMatchObject({ outcome: "skipped_source_voided" });
    expect(await accept(other, fromA)).toMatchObject({ outcome: "skipped_source_voided" });
    await accept(c, fromB);
    expect([await inForce(c), await inForce(other)]).toEqual([["From B"], []]);
  });
});
