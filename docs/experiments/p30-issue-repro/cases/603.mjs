// #603: a report whose Session is voided stops counting, and comes back when the Session is restored.
import { compareRandomly, startCase, tick, World } from "../harness.mjs";
import { trustOf } from "../truth.mjs";

/**
 * K covers src/fixture.ts and L covers nothing. A changes the file; B reports K applied and L contradicted. `steps`
 * then act on B (or on the other names they give).
 */
const BASE = [{ op: "A" }, { op: "B" }];

function apply(world, step) {
  if (step.op === "A") world.session("alpha", "A", { files: ["src/fixture.ts"] });
  if (step.op === "B")
    world.session("alpha", "B", {
      appliedKnowledgeIds: [world.idOf("K")],
      contradictedKnowledgeIds: [world.idOf("L")],
    });
  if (step.op === "C") world.session("alpha", "C", { appliedKnowledgeIds: [world.idOf("K")] });
  if (step.op === "manual") {
    tick();
    const result = world.store.updateKnowledge({
      projectRoot: world.root("alpha"),
      knowledgeId: world.idOf("K"),
      confirm: true,
    });
    if (result.outcome !== "knowledge_updated") throw new Error(result.outcome);
  }
  if (step.op === "void" || step.op === "restore") {
    let id;
    try {
      id = world.idOf(step.session ?? "B");
    } catch {
      return; // A shrunk history may name a Session it no longer makes.
    }
    tick();
    world.store.setSessionVoid({ sessionId: id, voided: step.op === "void", reason: "Synthetic." });
  }
}

function read(world) {
  const found = world.store.searchKnowledge({ projectRoot: world.root("alpha") }).items;
  const view = (name) => {
    const item = found.find((each) => each.id === world.idOf(name));
    return {
      stale: item.possiblyStale !== undefined,
      confirmed: item.evidence?.confirmed ?? 0,
      contradicted: item.evidence?.contradicted ?? 0,
      review: item.review !== undefined,
    };
  };
  return { K: view("K"), L: view("L") };
}

function truthOf(world) {
  const facts = world.facts();
  return { K: trustOf(facts, world.idOf("K")), L: trustOf(facts, world.idOf("L")) };
}

function ask(steps) {
  const world = new World();
  try {
    world.project("alpha");
    world.knowledge("alpha", "K", { appliesTo: ["src/fixture.ts"] });
    world.knowledge("alpha", "L");
    for (const step of steps) apply(world, step);
    return { answer: read(world), truth: truthOf(world), ask: { steps } };
  } finally {
    world.close();
  }
}

const trust = (stale, confirmed, contradicted, review) => ({ stale, confirmed, contradicted, review });
const untouched = trust(false, 0, 0, false);
const scenario = (kind, name, steps, K, L) => ({ kind, name, expected: { K, L }, run: () => ask(steps) });

export const case603 = {
  issue: 603,
  contract:
    "Knowledge 的有效回報＝未撤回且來源 Session 未作廢的回報；確認數、反駁數、複查狀態與「可能過時」都只由有效回報決定，作廢再還原回到原值。",
  wrong: [
    ["什麼都不改（今天的行為）", ({ answer }) => answer],
    [
      "只從計數扣掉作廢來源",
      ({ answer, truth }) => ({
        K: { ...answer.K, confirmed: truth.K.confirmed, contradicted: truth.K.contradicted },
        L: { ...answer.L, confirmed: truth.L.confirmed, contradicted: truth.L.contradicted },
      }),
    ],
    ["只把 K 的可能過時修回來", ({ answer, truth }) => ({ ...answer, K: { ...answer.K, stale: truth.K.stale } })],
    [
      "作廢時刪掉回報，還原後回不來",
      ({ truth, ask }) =>
        ask.steps.some((step) => step.op === "restore" && !step.session)
          ? { K: trust(true, 0, 0, false), L: untouched }
          : truth,
    ],
    [
      "一有作廢就丟掉全部確認",
      ({ truth, ask }) =>
        ask.steps.some((step) => step.op === "void") ? { ...truth, K: { ...truth.K, confirmed: 0 } } : truth,
    ],
  ],
  scenarios: [
    scenario("control", "1. A 改檔之後", [{ op: "A" }], trust(true, 0, 0, false), untouched),
    scenario("control", "2. B 確認 K、反駁 L", BASE, trust(false, 1, 0, false), trust(false, 0, 1, true)),
    scenario("repro", "3. 作廢 B", [...BASE, { op: "void" }], trust(true, 0, 0, false), untouched),
    scenario(
      "control",
      "4. 還原 B",
      [...BASE, { op: "void" }, { op: "restore" }],
      trust(false, 1, 0, false),
      trust(false, 0, 1, true),
    ),
    scenario(
      "repro",
      "另有 C 的確認時，作廢 B 只少一票",
      [...BASE, { op: "C" }, { op: "void" }],
      trust(false, 1, 0, false),
      untouched,
    ),
    scenario(
      "repro",
      "另有手動確認時，作廢 B 後仍不過時",
      [...BASE, { op: "manual" }, { op: "void" }],
      trust(false, 1, 0, false),
      untouched,
    ),
    scenario(
      "control",
      "作廢沒有回報的 A",
      [...BASE, { op: "void", session: "A" }],
      trust(false, 1, 0, false),
      trust(false, 0, 1, true),
    ),
  ],
  random: () =>
    compareRandomly({
      seeds: 12,
      generate: (next) => {
        const ops = [...BASE];
        for (let count = next(6); count > 0; count -= 1)
          ops.push(
            [
              { op: "C" },
              { op: "manual" },
              { op: "void", session: "B" },
              { op: "restore", session: "B" },
              { op: "void", session: "A" },
              { op: "void", session: "C" },
              { op: "restore", session: "A" },
            ][next(7)],
          );
        // C is written once.
        return ops.filter((step, index) => step.op !== "C" || ops.findIndex((other) => other.op === "C") === index);
      },
      compare: (steps) => {
        const { answer, truth } = ask(steps);
        return { answer, right: truth };
      },
    }),
};

startCase(import.meta, case603);
