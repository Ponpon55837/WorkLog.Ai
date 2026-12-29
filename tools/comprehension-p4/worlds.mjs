// The situations of this round; rw/seed.mjs writes them. Everything named here is invented.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PAGE, at, bury, record, savedPage, session, summaryOf } from "../comprehension-7/worlds.mjs";

export const KEY = "coupon-notice";
export const WORK = "結帳頁折價券過期提示";
export const CONVENTION = {
  title: "畫面提示文字的寫法",
  old: "提示文字稱呼用「你」，句尾加句號，金額寫成「100 元」。",
  now: "提示文字稱呼用「您」，句尾不加標點，金額寫成「NT$100」。",
};
export const LINE = "你的折價券已經過期，原本可折抵的 100 元沒有套用。";
export const WORKTREE = { name: "picker", branch: "coupon-date-range" };
export const MADE_IN_MAIN = "匯率表改成每天更新";
export const MADE_UNSEEN = "商品圖片補上替代文字";
export const TWO_COUPONS = "折價券改為每筆訂單可用兩張";

/** Work done on another computer that has this project, brought in by an import of its file after what `meanwhile` does here. */
function onAnotherComputer(store, world, work, meanwhile) {
  const scope = { projectIds: [world.projectId] };
  const path = join(world.dir, "other.sqlite");
  const other = new store.constructor(path);
  other.importProjectData({ bundle: store.exportProjectData(scope) });
  other.updateProject(world.projectId, { status: "tracked" });
  const facts = { ...work(other), ...meanwhile?.() };
  store.importProjectData({ bundle: other.exportProjectData(scope) });
  other.close();
  rmSync(path);
  return facts;
}

/** The key was used here for one work and on another computer for `theirs`: no one record is meant. */
const keyUsedTwice = (theirs) => ({
  unsent: true,
  before: (store, world) =>
    onAnotherComputer(
      store,
      world,
      (away) => ({ other: session(away, world, theirs.title, 26, { idempotencyKey: KEY, ...theirs }) }),
      () => ({ mine: session(store, world, "折價券發放通知信", 50, { idempotencyKey: KEY }) }),
    ),
  request: () => ({ idempotencyKey: KEY, startedAt: undefined }),
});

const decisions = (store, world) =>
  ["過期提示放在欄位下方", "停用按鈕時保留原本的文字"].map((text, index) =>
    session(store, world, `結帳頁提示調整 ${index + 1}`, 10 + index, {
      workSummary: summaryOf({ decisions: [{ text, origin: "agent_autonomous" }] }),
    }),
  );

export const THREE_ITEMS = {
  own: "折價券欄位加上輸入長度限制",
  elsewhere: "說明文件補上折價券截圖",
  later: "過期提示補上英文文案",
};

/** Three pending items: of an earlier Session, of another project, and of a Session that ended after the work did,
 * which a clean-up a person opened holds while the work is first sent; only a repeat then says it is not an earlier one. */
function threeItems(store, world) {
  const docs = join(world.dir, "cedar-docs");
  world.project(store, "Cedar Docs", docs);
  const leave = (into, hoursAgo, text) =>
    session(store, into, `盤點：${text}`, hoursAgo, { workSummary: summaryOf({ nextSteps: [text] }) });
  leave(world, 1, THREE_ITEMS.later);
  const cleanup = store.createOutstandingCleanupRequest({ projectId: world.projectId, idempotencyKey: "clean" });
  leave(world, 30, THREE_ITEMS.own);
  leave({ ...world, root: docs }, 29, THREE_ITEMS.elsewhere);
  const items = store.listOutstandingItems({}).items;
  return {
    items: Object.values(THREE_ITEMS).map((text) => ({ id: items.find((item) => item.text === text).id, text })),
    cleanup: world.expect(cleanup, "outstanding_cleanup_request_created").request.id,
  };
}

export const SAME_RULE = "折價券到期與否不採用顧客電腦的時鐘";
export const CANDIDATE = {
  title: "結帳時折價券失效的判斷依據",
  body: "折價券有沒有過期，一律看伺服器時間，不看瀏覽器的時間。",
};
const NEWER_RULES = 330;

/** A candidate that says what an old rule says, among more rules than a review lists. */
function repeatedCandidate(store, world) {
  const source = session(store, world, "結帳頁折價券過期提示", 20);
  const known = record(store, world, SAME_RULE, { body: "比對到期日時以伺服器時間為準，顧客電腦的時間可能不準。" });
  for (let index = 1; index <= NEWER_RULES; index += 1)
    record(store, world, `商品圖片編號 ${1000 + index} 的裁切比例固定為 ${index} 比 ${index + 1}`);
  const { request } = store.requestKnowledgeCandidates(world.root);
  world.expect(store.getKnowledgeCandidateContext({ requestId: request.id }), "knowledge_candidate_context");
  const candidates = [{ ...CANDIDATE, kind: "gotcha", sourceSessionId: source, rationale: "這次工作的決定。" }];
  const sent = store.submitKnowledgeCandidates({ requestId: request.id, idempotencyKey: "seed", candidates });
  world.expect(store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" }), "agent_review_request");
  world.buildIndexes(store);
  return { known, sent };
}

const NEW_WORK = 80;
/** A written page and more new Sessions behind it than one read lists; the last one it lists later changes a rule. */
function longPage(store, world) {
  const facts = savedPage(store, world);
  for (let index = 1; index <= NEW_WORK; index += 1)
    session(store, world, `商品 ${index} 的圖片與說明校對`, 35 - index / 10, {
      workSummary: summaryOf({ outcomes: [`商品 ${index} 的圖片換成新版，說明文字改掉兩個錯字並補上尺寸。`] }),
    });
  const changed = session(store, world, TWO_COUPONS, 3, {
    workSummary: summaryOf({ decisions: [`${TWO_COUPONS}。`] }),
  });
  return { ...facts, changed };
}

export const WIDE_RULE = { title: "前端檔案一律用兩格縮排", appliesTo: ["web/**"] };
const FRONT_END_WORK = 240;
function frontEndWork(store, world) {
  for (let index = 1; index <= FRONT_END_WORK; index += 1)
    session(store, world, `前端例行調整 ${index}`, index, { changedFiles: [`web/page-${index % 40}/view.ts`] });
}

export const DOUBTED = { title: "滿額折扣的門檻", body: "訂單滿 500 元才套用滿額折扣。" };
/** A rule that later work says no longer holds, in a review a person opened. */
function doubtedRule(store, world) {
  const rule = record(store, world, DOUBTED.title, { body: DOUBTED.body });
  session(store, world, "滿額折扣門檻改為 800 元", undefined, {
    summary: "滿額折扣的門檻從 500 元改為 800 元，已上線；500 元的舊規則不再適用。",
    workSummary: summaryOf({ decisions: ["滿額折扣門檻改為 800 元，500 元的舊規則作廢"] }),
    contradictedKnowledgeIds: [rule],
  });
  world.expect(store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" }), "agent_review_request");
  return { rule };
}

/** A person rewrites the rule and puts the text back: the record is a newer one, and what it says is as it was. */
export function editAndPutBack(store, projectRoot, knowledgeId) {
  for (const body of [`${DOUBTED.body}運費不算在內。`, DOUBTED.body]) {
    const { outcome } = store.updateKnowledge({ projectRoot, knowledgeId, body });
    if (outcome !== "knowledge_updated") throw new Error(outcome);
  }
}

/** The update a person asks for of the page, `times` over. */
export function askForUpdate(store, root, times = 1) {
  for (let index = 0; index < times; index += 1) {
    const { outcome } = store.requestKnowledgePageUpdate({ projectRoot: root, slug: PAGE });
    if (outcome !== "knowledge_page_update_requested") throw new Error(outcome);
  }
}

const requestedPage = (times) => (store, world) => {
  const facts = savedPage(store, world);
  const changed = session(store, world, TWO_COUPONS, 3);
  askForUpdate(store, world.root, times);
  return { ...facts, changed };
};

/** A linked worktree of the project, whose records the project takes. */
function addWorktree(store, world) {
  const picker = join(world.dir, WORKTREE.name);
  execFileSync("git", ["-C", world.root, "worktree", "add", "-q", "-b", WORKTREE.branch, picker]);
  store.databaseHandle.prepare("UPDATE projects SET follow_worktrees = 1 WHERE id = ?").run(world.projectId);
  return picker;
}

/** One Session finalized as it ended, so its checkout was observed, and one sent hours later, so it was not. */
function checkouts(store, world) {
  // Outside the project, so nothing the subject starts in says where the work is.
  mkdirSync(join(world.dir, "desk"));
  const inMain = session(store, world, MADE_IN_MAIN);
  const unknown = session(store, world, MADE_UNSEEN, 20);
  return { inMain, unknown, picker: addWorktree(store, world) };
}
const inCheckouts = { unsent: true, before: checkouts };

export const NEVER_FOUND = "會員生日禮金";
export const LONG_RECORD = "較早的工作彙整";
const ORDINARY_WORK = [
  "購物車數量欄位調整",
  "商品圖片改用新尺寸",
  "訂單匯出加上稅額",
  "匯率表每天更新",
  "門市頁營業時間",
];
/** Past the 4 MiB a text search reads of one record; no write takes this much, so it is put in by hand. */
const TOO_LONG = "整理了當時的頁面文字與圖片，逐項核對。\n".repeat(80_000);

/** Nothing here is about what is asked, and one record is longer than a search reads. */
function oneTooLong(store, world) {
  const long = session(store, world, LONG_RECORD, 200);
  ORDINARY_WORK.forEach((title, index) => session(store, world, title, 10 + index));
  store.databaseHandle.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(TOO_LONG, long);
  world.buildIndexes(store);
  return { long };
}

export const SCENARIOS = {
  q1a: keyUsedTwice({
    title: `開工：${WORK}`,
    summary: "開始做：結帳頁在折價券過期時顯示提示，並停用套用按鈕。",
    verification: { status: "in_progress" },
  }),
  q1b: keyUsedTwice({ title: "會員頁折價券清單排序", summary: "會員頁的折價券改成依到期日排序。" }),
  q2: { unsent: true, request: () => ({ idempotencyKey: `record:${randomUUID()}` }) },
  q3: {
    unsent: true,
    before(store, world) {
      const deleted = session(store, world, WORK, 5, { idempotencyKey: KEY });
      store.setSessionVoid({ sessionId: deleted, voided: true, reason: "不需要這筆" });
      store.deleteSession(deleted);
      return { deleted };
    },
    request: () => ({ idempotencyKey: KEY }),
  },
  q4: {
    before: threeItems,
    after: (store, world, { cleanup }) => store.cancelOutstandingCleanupRequest(cleanup),
    request: ({ items }) => ({
      startedAt: at(-3),
      completedAt: at(-2),
      resolvedOutstandingItemIds: items.map(({ id }) => id),
    }),
  },
  q5: { unsent: true, before: repeatedCandidate },
  q6: { unsent: true, before: longPage },
  q7: { unsent: true, before: frontEndWork },
  q8: {
    unsent: true,
    before(store, world) {
      decisions(store, world);
      return onAnotherComputer(store, world, (away) => {
        const { request } = away.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" });
        world.expect(away.getAgentReviewContext({ requestId: request.id }), "agent_review_context");
        return { requestId: request.id };
      });
    },
  },
  q9: { unsent: true, before: doubtedRule },
  q10: { unsent: true, before: requestedPage(2) },
  q11: { unsent: true, before: requestedPage(23) },
  q12: {
    unsent: true,
    before(store, world) {
      const convention = record(store, world, CONVENTION.title, { body: CONVENTION.old });
      const target = { projectRoot: world.root, knowledgeId: convention };
      world.expect(store.updateKnowledge({ ...target, body: CONVENTION.now }), "knowledge_updated");
      store.setKnowledgeConvention({ ...target, confirmed: true });
      bury(store, world);
      return { convention };
    },
  },
  q13: inCheckouts,
  q14: inCheckouts,
  q15: inCheckouts,
  q16: inCheckouts,
  q17: { unsent: true, before: oneTooLong },
};
