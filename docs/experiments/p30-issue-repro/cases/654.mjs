// #654: a page with an update request stays in the queue, however many newer pages need nothing.
import assert from "node:assert/strict";
import { compareRandomly, startCase, tick, World } from "../harness.mjs";
import { requestedPages } from "../truth.mjs";

const slug = (index) => `page-${index}`;

function request(world, project, name, index) {
  tick();
  const result = world.store.requestKnowledgePageUpdate({
    projectRoot: world.root(project),
    slug: slug(index),
    title: `Page ${index}`,
    question: "What holds?",
  });
  assert.ok(result.outcome.startsWith("knowledge_page"), result.outcome);
  world.name(result.page.id, name);
}

/** A page that was asked for and written: nothing about it needs attention. */
function finished(world, project, source, index) {
  request(world, project, `done${index}-${project}`, index);
  tick();
  const saved = world.store.saveKnowledgePage({
    projectRoot: world.root(project),
    slug: slug(index),
    idempotencyKey: world.key(),
    sections: [{ heading: "A", content: "Synthetic.", sourceSessionIds: [source] }],
  });
  assert.equal(saved.outcome, "knowledge_page_saved");
}

/** `requested` old pages of alpha, then `newer` finished pages in `where`. */
function build({ requested = 1, newer, where = "beta", pause = false }) {
  const world = new World();
  world.project("alpha");
  world.project(where);
  for (let index = 0; index < requested; index += 1) request(world, "alpha", `asked${index}`, 1000 + index);
  const source = world.session(where, "source", { files: ["src/a.ts"] });
  for (let index = 0; index < newer; index += 1) finished(world, where, source, index);
  if (pause) world.project(where, "paused");
  return world;
}

/** Every page of the queue, as a user would turn them; only the explicit requests. */
function read(world, project) {
  const projectId = project ? world.projectId(project) : undefined;
  const items = [];
  let page = 1;
  let coverage;
  for (;;) {
    const result = world.store.getAttention({
      kind: "knowledge_page",
      page,
      pageSize: 50,
      ...(projectId ? { projectId } : {}),
    });
    items.push(...result.items.filter((item) => item.reason === "requested"));
    coverage = result.groups[0];
    if (!result.pageInfo.hasNext) break;
    page += 1;
  }
  return { ids: items.map((item) => item.sourceId), coverage };
}

const named = (world, ids) => ids.map((id) => world.nameOf(id)).sort();

function ask(shape, project) {
  const world = build(shape);
  try {
    const { ids, coverage } = read(world, project);
    const truth = requestedPages(world.facts(), project && world.projectId(project));
    return { answer: named(world, ids), truth: named(world, truth), ask: { ...shape, project, coverage } };
  } finally {
    world.close();
  }
}

const asked = (count) => Array.from({ length: count }, (_, index) => `asked${index}`).sort();
const scenario = (kind, name, shape, expected, project) => ({ kind, name, expected, run: () => ask(shape, project) });

export const case654 = {
  issue: 654,
  contract: "追蹤中專案的知識頁有待更新請求 ⟹ 它出現在「需要處理」可翻完的清單裡，與較新的正常頁面數量無關。",
  wrong: [
    ["只標示 partial（今天的行為）", ({ answer }) => answer],
    ["把上限改成 201", ({ truth, answer, ask }) => (ask.newer <= 200 ? truth : answer)],
    ["只修選了專案的查詢", ({ truth, answer, ask }) => (ask.project ? truth : answer)],
    ["只回第一頁（50 筆）", ({ truth }) => truth.slice(0, 50)],
    ["清單列出所有頁面", ({ truth, ask }) => (ask.newer > 0 ? [...truth, "done0-beta"].sort() : truth)],
  ],
  scenarios: [
    scenario("control", "199 張較新正常頁（共 200）", { newer: 199 }, asked(1)),
    scenario("repro", "200 張較新正常頁（共 201）", { newer: 200 }, asked(1)),
    scenario("repro", "201 張較新正常頁（共 202）", { newer: 201 }, asked(1)),
    scenario("repro", "260 張較新正常頁", { newer: 260 }, asked(1)),
    scenario("repro", "同一專案 201 張，按專案查", { newer: 200, where: "alpha" }, asked(1), "alpha"),
    scenario("repro", "55 個舊請求加 200 張正常頁", { requested: 55, newer: 200 }, asked(55)),
    scenario("control", "跨專案時選請求所在專案", { newer: 200 }, asked(1), "alpha"),
    scenario("control", "200 張正常頁在已暫停的專案", { newer: 200, pause: true }, asked(1)),
    scenario("control", "55 個請求沒有其他頁", { requested: 55, newer: 0 }, asked(55)),
  ],
  random: () =>
    compareRandomly({
      seeds: 3,
      generate: (next) => [{ requested: 1 + next(4), newer: 190 + next(30) }],
      compare: ([shape]) => {
        if (!shape) return { answer: [], right: [] };
        const { answer, truth } = ask(shape);
        return { answer, right: truth };
      },
    }),
};

startCase(import.meta, case654);
