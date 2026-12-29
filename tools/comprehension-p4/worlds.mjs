// The situations of this round; rw/seed.mjs writes them. Everything named here is invented.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PAGE, bury, record, savedPage, session, summaryOf } from "../comprehension-7/worlds.mjs";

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
  q10: { unsent: true, before: requestedPage(2) },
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
};
