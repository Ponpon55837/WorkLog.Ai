// #725: a hidden or snoozed "possibly stale" reminder returns only when what it rests on changes.
import assert from "node:assert/strict";
import { compareRandomly, startCase, tick, World } from "../harness.mjs";
import { reminderBasis } from "../truth.mjs";

const DAY = 24 * 60 * 60 * 1000;

function later(days, run) {
  const real = Date.now;
  Date.now = () => real() + days * DAY;
  try {
    return run();
  } finally {
    Date.now = real;
  }
}

function reminders(world, kind) {
  const shown = world.store.getAttention({ kind });
  return { visible: shown.items.length, suppressed: shown.suppressedCount };
}

function prefer(world, kind, action) {
  tick();
  const item = world.store.getAttention({ kind }).items[0];
  assert.ok(item, `No ${kind} reminder to ${action}.`);
  const result = world.store.updateAttentionPreference({
    projectId: item.projectId,
    kind,
    sourceId: item.sourceId,
    sourceRevision: item.sourceRevision,
    expectedRevision: item.preference.revision,
    action,
  });
  assert.equal(result.outcome, "attention_preference");
}

function apply(world, step) {
  if (step === "related") world.session("alpha", `related${world.key()}`, { files: ["src/rule-0.ts"] });
  if (step === "unrelated") world.session("alpha", `unrelated${world.key()}`, { files: ["docs/other.md"] });
  if (step === "noFiles") world.session("alpha", `empty${world.key()}`);
  if (step === "body" || step === "contradicted") {
    tick();
    if (step === "body") {
      const projectRoot = world.root("alpha");
      const result = world.store.updateKnowledge({ projectRoot, knowledgeId: world.idOf("K"), body: "New body." });
      assert.equal(result.outcome, "knowledge_updated");
    }
    else world.session("alpha", `against${world.key()}`, { contradictedKnowledgeIds: [world.idOf("K")] });
  }
}

/** K covers src/rule-0.ts, one Session touched it, the reminder is hidden or snoozed, then `steps`. */
function ask(steps, { action = "hide", days = 0 } = {}) {
  const world = new World();
  try {
    world.project("alpha");
    world.knowledge("alpha", "K", { appliesTo: ["src/rule-0.ts"] });
    apply(world, "related");
    const before = reminderBasis(world.facts(), world.idOf("K"));
    prefer(world, "knowledge", action);
    for (const step of steps) apply(world, step);
    const answer = later(days, () => reminders(world, "knowledge"));
    const changed = reminderBasis(world.facts(), world.idOf("K")) !== before;
    const applies = !changed && (action === "hide" || days < 7);
    return {
      answer,
      truth: applies ? { visible: 0, suppressed: 1 } : { visible: 1, suppressed: 0 },
      ask: { steps, action, days },
    };
  } finally {
    world.close();
  }
}

const hidden = { visible: 0, suppressed: 1 };
const shown = { visible: 1, suppressed: 0 };
const scenario = (kind, name, steps, expected, options) => ({
  kind,
  name,
  expected,
  run: () => ask(steps, options),
});

/** The other kinds of reminder, after the same unrelated write: shown, not judged. */
function sameClass(kind, prepare, step = "unrelated") {
  return () => {
    const world = new World();
    try {
      world.project("alpha");
      prepare(world);
      prefer(world, kind, "hide");
      apply(world, step);
      return { answer: reminders(world, kind) };
    } finally {
      world.close();
    }
  };
}

const summary = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
const requestPage = (world) =>
  world.store.requestKnowledgePageUpdate({ projectRoot: world.root("alpha"), slug: "architecture" });

export const case725 = {
  issue: 725,
  contract:
    "隱藏或稍後提醒後，提醒重新出現 ⟺ 它依據的事實改變（知識內容、審查狀態、碰到適用範圍的紀錄），或稍後提醒到期。",
  wrong: [
    ["指紋含專案比例（今天的行為）", ({ answer }) => answer],
    ["隱藏後永遠不再出現", () => hidden],
    [
      "指紋只剩知識更新時間（漏掉新的相關紀錄）",
      ({ truth, ask }) => (ask.steps.includes("related") && !ask.steps.includes("body") ? hidden : truth),
    ],
    ["稍後提醒永遠不到期", ({ truth, ask }) => (ask.action === "snooze" && ask.days >= 7 ? hidden : truth)],
    [
      "只忽略沒有檔案的紀錄",
      ({ truth, answer, ask }) => (ask.steps.every((step) => step === "noFiles") ? truth : answer),
    ],
  ],
  scenarios: [
    scenario("control", "隱藏後沒有任何寫入", [], hidden),
    scenario("repro", "隱藏後存一筆無關紀錄", ["unrelated"], hidden),
    scenario("repro", "稍後提醒，未到期，存一筆無關紀錄", ["unrelated"], hidden, { action: "snooze", days: 6 }),
    scenario("control", "稍後提醒未到期", [], hidden, { action: "snooze", days: 6 }),
    scenario("control", "稍後提醒到期", [], shown, { action: "snooze", days: 8 }),
    scenario("control", "稍後提醒到期（中間有無關紀錄）", ["unrelated"], shown, { action: "snooze", days: 8 }),
    scenario("control", "又一筆紀錄碰到適用範圍", ["related"], shown),
    scenario("control", "知識內文改變", ["body"], shown),
    scenario("control", "知識被反駁，審查狀態改變", ["contradicted"], shown),
    scenario("control", "存一筆沒有檔案的紀錄", ["noFiles"], hidden),
    {
      kind: "record",
      name: "同類：隱藏「知識頁待更新」後存一筆無關紀錄",
      run: sameClass("knowledge_page", requestPage),
    },
    {
      kind: "record",
      name: "同類：隱藏「未結項」後存一筆沒有未結項的紀錄",
      run: sameClass("outstanding", (world) =>
        world.session("alpha", "open", { workSummary: { ...summary, nextSteps: ["Do a thing."] } }),
      ),
    },
    {
      kind: "record",
      name: "同類：隱藏「缺資料」後存一筆完整紀錄",
      run: sameClass("metadata", (world) =>
        world.session("alpha", "bare", { verification: undefined, changedFilesProvenance: undefined }),
      ),
    },
    {
      kind: "record",
      name: "同類：隱藏「待確認決定」後存一筆沒有決定的紀錄",
      run: sameClass("decision", (world) =>
        world.session("alpha", "decided", { workSummary: { ...summary, decisions: [{ text: "Keep it.", origin: "agent_autonomous" }] } }),
      ),
    },
  ],
  random: () =>
    compareRandomly({
      seeds: 12,
      generate: (next) =>
        Array.from(
          { length: next(4) },
          () => ["unrelated", "noFiles", "related", "body"][next(4)],
        ),
      compare: (steps) => {
        const { answer, truth } = ask(steps);
        return { answer, right: truth };
      },
    }),
};

startCase(import.meta, case725);
