// Knowledge recorded directly follows the source rule of a candidate: a voided Session backs nothing new (#605).
import { expect, it } from "vitest";
import { entryComputer, tick, type Answered } from "../helpers/entry-computer.js";

async function world() {
  const c = await entryComputer();
  const sessionId = await c.finalize("source", {});
  tick();
  const body = (key: string) => ({
    projectRoot: c.root,
    idempotencyKey: key,
    kind: "decision",
    title: "Prune in winter",
    body: `The trees are pruned while dormant (${key}).`,
    sessionId,
  });
  const record = (key: string, extra: object = {}): Promise<Answered> =>
    c.agent("work_record_knowledge", { ...body(key), ...extra });
  const setVoid = (voided: boolean) => c.store.setSessionVoid({ sessionId, voided, reason: "Recorded by mistake." });
  return { c, body, record, setVoid };
}

it("refuses a voided source and writes nothing, for an Agent and for a person", async () => {
  const { c, body, record, setVoid } = await world();
  const old = (await record("old")).knowledge.id as string;
  setVoid(true);
  const refused = { outcome: "skipped", cause: "session_voided", projectStatus: "tracked" };
  expect(await record("after")).toMatchObject(refused);
  expect(await record("instead", { supersedesId: old })).toMatchObject(refused);
  expect(await c.person("POST", "/knowledge", body("by hand"))).toMatchObject({
    ...refused,
    reason: expect.stringContaining("已作廢"),
  });
  expect(await c.person("POST", "/knowledge?locale=en-US", body("by hand"))).toMatchObject({
    ...refused,
    reason: expect.stringContaining("The source Session is voided."),
  });
  expect(await c.knowledge("active")).toMatchObject([{ id: old }]);

  setVoid(false);
  expect(await record("after")).toMatchObject({ outcome: "knowledge_recorded", duplicate: false });
});

it("answers a record sent again after its source was voided, and takes one that names no source", async () => {
  const { record, setVoid } = await world();
  const first = await record("sent twice");
  setVoid(true);
  expect(await record("sent twice")).toMatchObject({
    outcome: "knowledge_recorded",
    duplicate: true,
    knowledge: { id: first.knowledge.id },
  });
  expect(await record("no source", { sessionId: undefined })).toMatchObject({ outcome: "knowledge_recorded" });
});
