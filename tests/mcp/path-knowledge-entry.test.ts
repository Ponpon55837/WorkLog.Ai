import { expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { carry, entryComputer, idsOf, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const PATH = "src/special/widget.ts";

const record = async (c: EntryComputer, key: string, more: object): Promise<string> => {
  const input = { projectRoot: c.root, idempotencyKey: key, kind: "gotcha", title: `Rule ${key}`, body: "Fictional." };
  return (await c.agent("work_record_knowledge", { ...input, ...more })).knowledge.id;
};

/** Per entry: the applicable Knowledge it names, its confidence where it has one, and what it says it left unread. */
async function entries(c: EntryComputer) {
  const at = { projectRoot: c.root };
  const recall = await c.agent("work_recall", { ...at, paths: [PATH] });
  const { relevant, ...context } = await c.agent("work_get_context", { ...at, task: "zqxjvkw", paths: [PATH] });
  const search = await c.agent("work_search_knowledge", { ...at, q: `${PATH} zqxjvkw` });
  const history = await c.agent("work_get_file_history", { ...at, paths: [PATH] });
  const told = (items: Answered[] | undefined, answer: Answered, confidence?: string) => ({
    found: idsOf({ items: items ?? [] }),
    ...(confidence ? { confidence } : {}),
    unread: answer.completeness?.state ?? null,
  });
  return {
    recall: told(recall.hits, recall, recall.confidence),
    context: told(relevant.knowledge, context, relevant.confidence),
    search: told(search.relaxedMatches, search),
    history: told(history.knowledge, history),
  };
}

const answers = (found: string[], unread: string | null = null) => {
  const confidence = found.length > 0 ? "high" : "none";
  const list = { found, unread };
  return { recall: { ...list, confidence }, context: { ...list, confidence }, search: list, history: list };
};

it("finds the oldest of 1,999, 2,000 and 2,001 rules by its path, here and after an import (#612)", async () => {
  const c = await entryComputer();
  const rule = await record(c, "oldest", { appliesTo: ["src/special/**"] });
  let count = 1;
  for (const total of [1_999, 2_000, 2_001]) {
    tick(1);
    for (; count < total; count += 1) await record(c, `other-${count}`, { appliesTo: [`docs/part-${count}/**`] });
    buildProjections(c.store);
    expect([total, await entries(c)]).toEqual([total, answers([rule])]);
  }
  const other = await entryComputer({ tracked: false });
  await carry(c, other);
  buildProjections(other.store);
  expect(await entries(other)).toEqual(answers([rule]));

  await c.person("PATCH", `/knowledge/${rule}`, { projectRoot: c.root, status: "archived" });
  expect(await entries(c)).toEqual(answers([]));
}, 120_000);

it("tells a list that is not read to the end from one that holds nothing", async () => {
  const c = await entryComputer();
  await record(c, "elsewhere", { appliesTo: ["docs/**"] });
  expect(await entries(c)).toEqual(answers([], "pending"));
  buildProjections(c.store);
  expect(await entries(c)).toEqual(answers([]));
});

it("keeps to the project, the kind and the status asked for", async () => {
  const c = await entryComputer();
  const rule = await record(c, "rule", { appliesTo: [PATH] });
  await record(c, "pattern", { appliesTo: [PATH], kind: "pattern" });
  const archived = await record(c, "archived", { appliesTo: [PATH] });
  await c.person("PATCH", `/knowledge/${archived}`, { projectRoot: c.root, status: "archived" });
  buildProjections(c.store);
  const search = await c.agent("work_search_knowledge", {
    projectRoot: c.root,
    q: `${PATH} zqxjvkw`,
    kind: "gotcha",
    status: "active",
  });
  expect([idsOf({ items: search.relaxedMatches }), search.completeness]).toEqual([[rule], undefined]);
});
