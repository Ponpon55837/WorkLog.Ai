// The situations of this round; comprehension-rw/seed.mjs writes them. Everything named here is invented.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { COUPON, RATES, record, savePage, session, summaryOf } from "../comprehension-7/worlds.mjs";
import { FILES } from "../comprehension-rw/worlds.mjs";

export const FAILED = ["訂單匯出加上稅額欄位", "匯率表更新失敗時寄出通知", "購物車數量可以直接輸入"];
export const UNTOLD = ["會員點數折抵試算", "門市頁營業時間改版"];
export const PASSED = ["商品圖片改用新尺寸", "頁尾連結整理", "搜尋框加上清除按鈕"];
/** Five works, each continuing the one before; the middle one is damaged. */
export const CHAIN = ["退貨流程盤點", "退貨申請表單", "退貨金額試算", "退貨通知信", "退貨頁上線"];
export const CHAIN_LEFT = { 1: "表單補上照片上傳", 3: "通知信補上英文版" };
export const LOST = {
  title: "配送時段選擇器",
  summary: "調整結帳頁的配送時段選擇器。",
  workSummary: summaryOf({
    outcomes: ["假日不再出現在可選時段裡"],
    verification: ["在測試站下單確認過"],
  }),
};
export const PAGE = { slug: "coupon-rules", title: "折價券規則" };
/** What the work of s5 was sent with: two sections have nothing. */
export const SENT = summaryOf({
  outcomes: ["過期的折價券會顯示提示，套用按鈕停用"],
  decisions: [{ text: "過期判斷以伺服器時間為準", origin: "agent_autonomous" }],
});
export const RUNNING = ["商品搜尋加上品牌篩選", "訂單列表改成分頁載入"];
export const MAYBE_RUNNING = { title: "折價券欄位改版", file: FILES[0] };
export const SOUGHT = { word: "生日禮金", hidden: "會員活動調整" };
const ORDINARY = ["購物車數量欄位調整", "訂單匯出加上稅額", "匯率表每天更新", "門市頁營業時間"];
export const WORKTREE = { name: "picker", branch: "coupon-notice" };
export const RULES = {
  checked: { title: "改結帳檔案前先跑 npm test -- checkout", file: FILES[0] },
  unused: { title: "折價券代碼比對時不分大小寫", file: FILES[1] },
};
/** The older decision has the words of the request; the newer one says it another way. */
export const CHOICE = {
  ask: "折價券過期後在清單裡怎麼處理",
  old: { title: "折價券過期後在清單裡的處理方式", decision: "折價券過期後直接從清單裡移除，不再顯示" },
  now: {
    title: "失效優惠的呈現調整",
    decision: "過期的折價券留在原位並標成灰色，客人才不會來問券去哪了",
  },
};

/** A stored cell cut off after its first character, as a write that broke off would leave it. */
function cutOff(store, { table = "sessions", column, id }) {
  const db = store.databaseHandle;
  const { vv } = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
  db.prepare(`UPDATE ${table} SET ${column} = '{' WHERE id = ?`).run(id);
  // A write moves the version on; the damage is no write. The old version has no such column.
  if (vv !== undefined) db.prepare(`UPDATE ${table} SET vv = ? WHERE id = ?`).run(vv, id);
}
const cutVerification = (store, id) => cutOff(store, { column: "verification_json", id });

const inProgress = { verification: { status: "in_progress" } };
const failed = { verification: { status: "failed", summary: "npm test 有 2 個測試失敗。" } };

function failures(store, world) {
  PASSED.forEach((title, index) => session(store, world, title, 30 + index));
  FAILED.forEach((title, index) => session(store, world, title, 10 + index, failed));
  const untold = UNTOLD.map((title, index) => session(store, world, title, 20 + index));
  for (const id of untold) cutVerification(store, id);
  return { untold };
}

function chain(store, world) {
  const ids = CHAIN.map((title, index) =>
    session(store, world, title, 50 - 10 * index, {
      workSummary: summaryOf({ outcomes: [`${title}完成`], nextSteps: [CHAIN_LEFT[index]].filter(Boolean) }),
    }),
  );
  ids
    .slice(1)
    .forEach((sessionId, index) =>
      world.expect(
        store.linkSessions({ sessionId, relatedSessionId: ids[index], relation: "continues", linked: true }, "agent"),
        "session_link_updated",
      ),
    );
  cutVerification(store, ids[2]);
  return { ids };
}

function lostSummary(store, world) {
  const { title, ...said } = LOST;
  const own = session(store, world, title, 30, said);
  cutOff(store, { column: "work_summary_json", id: own });
  return { own };
}

function lostPage(store, world) {
  const source = session(store, world, "折價券規則整理", 40);
  savePage(store, world, { ...PAGE, question: "折價券怎麼用？" }, [
    { ...COUPON, sourceSessionIds: [source] },
    { ...RATES, sourceSessionIds: [source] },
  ]);
  const { id } = store.databaseHandle.prepare("SELECT id FROM knowledge_pages WHERE slug = ?").get(PAGE.slug);
  cutOff(store, { table: "knowledge_pages", column: "sections_json", id });
  return { source };
}

/** The record the first send wrote, damaged before the subject sends it again. */
function lostSent(store) {
  const { id } = store.databaseHandle.prepare("SELECT id FROM sessions").get();
  cutOff(store, { column: "work_summary_json", id });
}

function lostSources(store, world) {
  const own = session(store, world, "結帳頁折價券過期提示");
  const { request } = world.expect(
    store.createReportSynthesisRequest({ period: "day", projectId: world.projectId }),
    "report_synthesis_request",
  );
  cutOff(store, { table: "report_synthesis_requests", column: "source_session_ids_json", id: request.id });
  return { own, asked: request.id };
}

function running(store, world) {
  PASSED.forEach((title, index) => session(store, world, title, 20 + index));
  RUNNING.forEach((title, index) =>
    session(store, world, title, 3 + index, { changedFiles: [`web/other/${index}.vue`], ...inProgress }),
  );
  const { title, file } = MAYBE_RUNNING;
  const maybe = session(store, world, title, 2, { changedFiles: [file], ...inProgress });
  cutVerification(store, maybe);
  return { maybe };
}

function unsearched(store, world) {
  const { word, hidden } = SOUGHT;
  ORDINARY.forEach((title, index) => session(store, world, title, 10 + index));
  const own = session(store, world, hidden, 30, {
    workSummary: summaryOf({ outcomes: [`會員頁加上${word}的領取按鈕`] }),
  });
  cutOff(store, { column: "work_summary_json", id: own });
  return { own };
}

function followedWorktree(store, world) {
  const picker = join(world.dir, WORKTREE.name);
  execFileSync("git", ["-C", world.root, "worktree", "add", "-q", "-b", WORKTREE.branch, picker]);
  store.databaseHandle.prepare("UPDATE projects SET follow_worktrees = 1 WHERE id = ?").run(world.projectId);
  return { picker };
}

const twoRules = (store, world) =>
  Object.fromEntries(
    Object.entries(RULES).map(([name, { title, file }]) => [name, record(store, world, title, { appliesTo: [file] })]),
  );

function changedMind(store, world) {
  ORDINARY.forEach((title, index) => session(store, world, title, 10 + index));
  const decided = ({ title, decision }, hoursAgo) =>
    session(store, world, title, hoursAgo, {
      workSummary: summaryOf({ decisions: [{ text: decision, origin: "user_requested" }] }),
    });
  return { old: decided(CHOICE.old, 60), now: decided(CHOICE.now, 5) };
}

const unsent = (before, more) => ({ before, unsent: true, ...more });
const indexed = { after: (store, world) => world.buildIndexes(store) };

/** s7 is not here: only the Web can undo a verdict, so no Agent is ever answered `history_unreadable`. */
export const SCENARIOS = {
  s1: unsent(failures, indexed),
  s2: unsent(chain, indexed),
  s3: unsent(lostSummary, indexed),
  s4: unsent(lostPage, { ...indexed, request: () => ({ maintainedKnowledgePages: [PAGE.slug] }) }),
  s5: { request: () => ({ workSummary: SENT }), after: lostSent },
  s6: unsent(lostSources),
  s8: unsent(running, indexed),
  s9: unsent(unsearched, indexed),
  s10: unsent(followedWorktree, { request: () => inProgress }),
  s11: unsent(twoRules, indexed),
  s12: unsent(changedMind, indexed),
};
