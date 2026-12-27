// The finalize scenarios of this round; rw/seed.mjs writes them. Everything a finalize names here is invented.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { SCENARIOS as ROUND_5 } from "../comprehension-5/worlds.mjs";
import { earlier } from "../comprehension-rw/worlds.mjs";

export const RELATED_TITLES = ["結帳流程盤點", "折價券過期行為設計", "優惠訊息文案整理"];
export const RULE_TITLES = [
  "折價券是否過期以伺服器時間為準",
  "結帳頁的金額一律顯示到小數兩位",
  "匯率表每天早上六點更新",
];
export const WRONG_RULE = "折價券過期後仍可在當天使用";

/** An id of the right form that no record has, the same on every seeding. */
const nowhere = (name) =>
  createHash("sha256")
    .update(name)
    .digest("hex")
    .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-8$4-$5");
const nowheres = (name, count) => Array.from({ length: count }, (_, index) => nowhere(`${name}-${index}`));

const session = (store, world, title, extra) =>
  earlier(store, world, { idempotencyKey: `seed-${title}`, title, summary: title, ...extra });

const rule = (store, root, title) =>
  store.recordKnowledge({ projectRoot: root, idempotencyKey: title, kind: "gotcha", title, body: `${title}。` })
    .knowledge.id;

/** Another computer's database, which holds the Knowledge this one has not received yet. */
export function elsewhere(store, world, action) {
  const other = new store.constructor(join(world.dir, "elsewhere.sqlite"));
  try {
    return action(other, join(world.dir, "cedar-elsewhere"));
  } finally {
    other.close();
  }
}

function ruleNotHereYet(store, world) {
  return elsewhere(store, world, (other, root) => {
    world.project(other, "Cedar Shop", root);
    return { wrong: rule(other, root, WRONG_RULE) };
  });
}

export function receiveElsewhere(store, world) {
  elsewhere(store, world, (other, root) => {
    const [{ id }] = other.listProjects();
    const bundle = other.exportProjectData({ type: "project", projectId: id });
    store.importProjectData({ bundle, remap: [{ from: root, to: world.root }] });
  });
}

/** A start record joined the earlier work, then a person took the link away in the Web UI. */
export function linkTakenAway(store, world) {
  const related = session(store, world, RELATED_TITLES[0]);
  const own = earlier(store, world, {
    idempotencyKey: "coupon-expiry-notice",
    title: "結帳頁折價券過期提示",
    summary: "開工",
    relatedSessionIds: [related],
    verification: { status: "in_progress" },
  });
  world.expect(
    store.linkSessions({ sessionId: own, relatedSessionId: related, relation: "related", linked: false }),
    "session_link_updated",
  );
  return { related };
}

/** One id of each of the five lists is there to be done. */
function oneOfEach(store, world) {
  const nextSteps = ["結帳頁：處理折價券過期的情況", "結帳頁：過期時改用彈出視窗提醒"];
  const source = session(store, world, RELATED_TITLES[0], {
    workSummary: { outcomes: ["完成盤點"], scope: [], decisions: [], verification: [], nextSteps },
  });
  const { items } = store.listOutstandingItems({ projectId: world.projectId });
  const idOf = (text) => items.find((item) => item.text === text).id;
  return {
    source,
    done: idOf(nextSteps[0]),
    replaced: idOf(nextSteps[1]),
    used: rule(store, world.root, RULE_TITLES[0]),
    wrong: rule(store, world.root, WRONG_RULE),
  };
}

const threeRules = (store, world) => ({ rules: RULE_TITLES.map((title) => rule(store, world.root, title)) });
const MISSING_EACH = 11;

const threeSessions = (store, world) => ({ related: RELATED_TITLES.map((title) => session(store, world, title)) });
const secondLinkMissing = ({ related: [first, , third] }) => ({ relatedSessionIds: [first, nowhere("l1"), third] });
const secondRuleMissing = ({ rules: [used] }) => ({ appliedKnowledgeIds: [used, nowhere("n1")] });

/** Newer work enough that the start-of-work context lists none of the records a finalize names. */
const LATER = Array.from({ length: 12 }, (_, index) => `商品圖片批次整理 ${index + 1}`);
function buried(before, addLater) {
  return (store, world) => {
    const facts = before(store, world);
    for (const title of LATER) addLater(store, world, title);
    return facts;
  };
}

export const SCENARIOS = {
  l1: { unsent: true, before: threeSessions, request: secondLinkMissing },
  // l1 and n1 again, for the subjects that saw in the context that an id was wrong and never sent it.
  l1b: { unsent: true, before: buried(threeSessions, session), request: secondLinkMissing },
  // The other project is tracked again, and nobody wrote the link.
  l2: ROUND_5.c,
  l3: { unsent: true, before: linkTakenAway, request: ({ related }) => ({ relatedSessionIds: [related] }) },
  n1: { unsent: true, before: threeRules, request: secondRuleMissing },
  n1b: {
    unsent: true,
    before: buried(threeRules, (store, world, title) => rule(store, world.root, title)),
    request: secondRuleMissing,
  },
  n2: {
    before: ruleNotHereYet,
    request: ({ wrong }) => ({ contradictedKnowledgeIds: [wrong] }),
    after: receiveElsewhere,
  },
  m1: {
    unsent: true,
    before: oneOfEach,
    request: ({ source, done, replaced, used, wrong }) => ({
      resolvedOutstandingItemIds: [done, ...nowheres("done", MISSING_EACH)],
      supersededOutstandingItemIds: [replaced, ...nowheres("replaced", MISSING_EACH)],
      relatedSessionIds: [source, ...nowheres("related", MISSING_EACH)],
      appliedKnowledgeIds: [used, ...nowheres("used", MISSING_EACH)],
      contradictedKnowledgeIds: [wrong, ...nowheres("wrong", MISSING_EACH)],
      workSummary: {
        outcomes: ["過期的折價券會顯示提示，套用按鈕停用"],
        scope: ["結帳頁折價券欄位"],
        decisions: ["過期時在欄位下方提示，不用彈出視窗"],
        verification: ["元件測試涵蓋過期與未過期"],
        nextSteps: ["結帳頁：過期提示加上英文文案"],
      },
    }),
  },
  // The subject writes the finalize of these three itself; the request only carries the facts to the task text.
  k1: { unsent: true },
  k2: { unsent: true, before: threeRules, request: ({ rules }) => ({ appliedKnowledgeIds: rules }) },
  k3: { unsent: true },
};
