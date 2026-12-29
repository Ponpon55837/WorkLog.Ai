import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const PATH = "src/fixture.ts";
const DAY = 86_400_000;
let c: EntryComputer;
let rule: string;

const listed = async (view = ""): Promise<Answered[]> =>
  (await c.person("GET", `/attention?projectId=${await c.projectId()}&kind=knowledge${view}`)).items;
const shown = async (): Promise<string[]> => (await listed()).map((item) => item.sourceId);
const put = async (action: "hide" | "snooze"): Promise<void> => {
  tick();
  const [{ kind, sourceId, sourceRevision, preference }] = (await listed()) as [Answered];
  const source = { projectId: await c.projectId(), kind, sourceId, sourceRevision };
  await c.person("PATCH", "/attention/preferences", { ...source, expectedRevision: preference.revision, action });
  expect(await shown()).toEqual([]);
};
const work = (key: string, changedFiles: string[]): Promise<string> => {
  tick();
  return c.finalize(key, { changedFiles });
};
const edit = (change: object): Promise<Answered> => {
  tick();
  return c.person("PATCH", `/knowledge/${rule}`, { projectRoot: c.root, ...change });
};

beforeEach(async () => {
  c = await entryComputer();
  buildProjections(c.store);
  const input = { projectRoot: c.root, idempotencyKey: "rule", kind: "gotcha", title: "Rule", body: "A rule." };
  rule = (await c.agent("work_record_knowledge", { ...input, appliesTo: [PATH] })).knowledge.id;
  await work("change", [PATH]);
  expect(await shown()).toEqual([rule]);
});

describe("a hidden reminder of Knowledge that may be out of date (#725)", () => {
  it.each(["hide", "snooze"] as const)(
    "stays away for unrelated work, and not for related work (%s)",
    async (action) => {
      await put(action);
      for (let index = 0; index < 3; index += 1) {
        await work(`unrelated-${index}`, ["docs/other.md"]);
        expect(await shown()).toEqual([]);
        expect((await listed("&view=suppressed")).map((item) => item.sourceId)).toEqual([rule]);
      }
      await work("related", [PATH]);
      expect(await shown()).toEqual([rule]);
    },
  );

  it("comes back when its snooze ends, though nothing else happened", async () => {
    await put("snooze");
    tick(6 * DAY);
    expect(await shown()).toEqual([]);
    tick(DAY);
    expect(await shown()).toEqual([rule]);
  });

  it("comes back when the rule's text or its review state changes", async () => {
    await put("hide");
    await edit({ body: "Another rule." });
    await work("after the edit", [PATH]);
    expect(await shown()).toEqual([rule]);
    await put("hide");
    tick();
    await c.finalize("doubt", { contradictedKnowledgeIds: [rule] });
    expect(await shown()).toEqual([rule]);
  });
});
