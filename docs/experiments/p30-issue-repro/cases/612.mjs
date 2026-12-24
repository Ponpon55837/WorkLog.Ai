// #612: a Knowledge that covers a path is returned whatever its place among the newer ones.
import assert from "node:assert/strict";
import { seeded, startCase, tick, World } from "../harness.mjs";
import { knowledgeForPath } from "../truth.mjs";

const PATH = "src/special/widget.ts";

/** The target first, so it is the oldest; `newer` unrelated records after it. Built once per size and copied. */
const built = new Map();
function filled(newer, { pattern = "src/special/**", archivedOrBare = false } = {}) {
  const shape = `${pattern}|${archivedOrBare}`;
  let chain = built.get(shape);
  if (!chain) {
    const world = new World();
    world.project("alpha");
    world.knowledge("alpha", "target", { appliesTo: [pattern] });
    tick();
    chain = { world, count: 0, at: new Map() };
    built.set(shape, chain);
  }
  if (!chain.at.has(newer)) {
    if (newer < chain.count) throw new Error(`Sizes are built in rising order; ${newer} came after ${chain.count}.`);
    for (; chain.count < newer; chain.count += 1)
      chain.world.knowledge("alpha", `noise${chain.count}`, {
        // `bare` records have no appliesTo, so they take no place in the window the reads cut.
        ...(archivedOrBare ? {} : { appliesTo: [`docs/other-${chain.count}/**`] }),
      });
    chain.at.set(newer, chain.world.snapshot());
  }
  return new World(chain.at.get(newer)).namesFrom(chain.world);
}

const named = (world, ids) => ids.map((id) => world.nameOf(id)).sort();

/** The four reads of the issue. */
function read(world) {
  const projectRoot = world.root("alpha");
  const recall = world.store.recall({ projectRoot, paths: [PATH] });
  const context = world.store.getContext(projectRoot, { paths: [PATH] });
  const search = world.store.searchKnowledgeForAgent({ projectRoot, query: PATH });
  const history = world.store.getFileHistory({ projectRoot, paths: [PATH] });
  return {
    answer: {
      recall: named(world, recall.hits.filter((hit) => hit.type === "knowledge").map((hit) => hit.id)),
      context: named(world, (context.relevant?.knowledge ?? []).map((item) => item.id)),
      search: named(world, [...search.items, ...(search.relaxedMatches ?? [])].map((item) => item.id)),
      history: named(world, history.knowledge.map((item) => item.id)),
    },
    disclosed: [recall, context, search, history].map((result) => result.completeness?.state ?? "none"),
  };
}

const everywhere = (names) => ({ recall: names, context: names, search: names, history: names });

function ask(newer, shape) {
  const world = filled(newer, shape);
  try {
    const { answer, disclosed } = read(world);
    const truth = everywhere(named(world, knowledgeForPath(world.facts(), world.projectId("alpha"), PATH)));
    return { answer, truth, ask: { newer, disclosed } };
  } finally {
    world.close();
  }
}

const scenario = (kind, name, newer, shape) => ({
  kind,
  name,
  expected: everywhere(["target"]),
  run: () => ask(newer, shape),
});

export const case612 = {
  issue: 612,
  contract:
    "有效的 Knowledge 的 appliesTo 命中查詢路徑 ⟹ 召回、開工脈絡、Agent 知識搜尋、檔案歷史都回傳它，與它在有 appliesTo 的知識中的新舊名次無關。",
  wrong: [
    ["只標示 partial（今天的行為）", ({ answer }) => answer],
    ["把上限加一（2,001）", ({ truth, answer, ask }) => (ask.newer <= 2000 ? truth : answer)],
    ["只修召回一個入口", ({ truth, answer }) => ({ ...answer, recall: truth.recall })],
    ["每次多塞一筆無關知識", ({ truth }) => everywhere([...truth.recall, "noise0"].sort())],
  ],
  scenarios: [
    scenario("control", "名次 1,999", 1998),
    scenario("control", "名次 2,000", 1999),
    scenario("repro", "名次 2,001", 2000),
    scenario("repro", "名次 2,101", 2100),
    scenario("control", "較新的 2,100 筆沒有 appliesTo", 2100, { archivedOrBare: true }),
  ],
  random: () => {
    // Sizes are drawn once and asked in rising order, so each pattern's database is built once.
    const next = seeded(1);
    const sizes = Array.from({ length: 3 }, () => 1990 + next(30)).sort((a, b) => a - b);
    let differ = 0;
    let first;
    let asked = 0;
    for (const pattern of ["src/special/widget.ts", "src/**/widget.ts"])
      for (const newer of sizes) {
        const { answer, truth } = ask(newer, { pattern });
        asked += 1;
        try {
          assert.deepStrictEqual(answer, truth);
        } catch {
          differ += 1;
          // Sizes rise, so the first difference of a pattern is its smallest asked one.
          first ??= { seed: 1, steps: [{ newer, pattern }], answer, right: truth };
        }
      }
    return { asked, differ, first };
  },
};

startCase(import.meta, case612);
