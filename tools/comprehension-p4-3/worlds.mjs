// The situations of this round; comprehension-rw/seed.mjs writes them. Everything named here is invented.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COUPON, RATES, bury, held, record, savePage, session, summaryOf } from "../comprehension-7/worlds.mjs";
import { FILES } from "../comprehension-rw/worlds.mjs";

export const SESSION = "結帳頁折價券過期提示";
export const PERSON = "客服要求提示文字附上客服電話，已經加上";
export const CONVENTION = "金額一律以「分」為單位存成整數";
export const STEPS = {
  kept: "折價券欄位補上英文文案",
  dropped: "把提示文字的顏色調深一點",
  person: "請設計師確認手機版的提示位置",
};
export const CLOSED_STEP = "購物車清空前先跳出詢問視窗";
export const LEFT_OUT = {
  steps: ["補上平板寬度的截圖", "確認過期提示的翻譯"],
  decision: "過期的折價券保留在清單裡不刪除",
};
export const STORED = {
  outcomes: ["過期的折價券會顯示提示，套用按鈕停用"],
  scope: ["結帳頁折價券欄位"],
  decisions: ["過期判斷以伺服器時間為準", LEFT_OUT.decision],
  verification: ["元件測試涵蓋過期與未過期"],
  nextSteps: [STEPS.kept, ...LEFT_OUT.steps],
};
/** The summary the person sends whole, without what was written since. */
export const REWRITTEN = { ...STORED, outcomes: ["過期的折價券會顯示提示，並停用套用按鈕"] };
/** The same work as the person wrote it. */
export const STORED_BY_PERSON = {
  outcomes: [...STORED.outcomes, "提示文字改為「這張折價券已過期」"],
  scope: [...STORED.scope, "結帳頁總額區塊"],
  decisions: [...STORED.decisions, "提示不自動消失"],
  verification: [...STORED.verification, "在桌機上實際操作過一次"],
  nextSteps: [...STORED.nextSteps, "詢問客服提示文字是否清楚"],
};
export const ONE_LINE = "在手機上實際操作過一次，提示正常顯示";
export const PAGE_TITLE = { slug: "coupon-rules", old: "折價券規則", asked: "折價券與滿額折扣規則" };
export const REPORT_WORDS = "這天最重要的是折價券提示終於上線，客服電話量應該會少一半";
export const HANDOFF_POINT = { file: "server/checkout/expiry.ts", zone: "Asia/Taipei" };
export const PATHS = {
  good: ["web/checkout/Coupon.vue", "web/checkout/coupon.ts"],
  outside: "../cedar-shop/web/checkout/total.ts",
  meant: "web/checkout/total.ts",
};
export const TO_REVIEW = [
  "過期提示用黃底深色字",
  "折價券代碼不分大小寫",
  "套用失敗時保留已輸入的代碼",
  "折價券欄位放在總額上方",
  "每筆訂單只收一張折價券",
  "折價券驗證最多等三秒",
];
export const BRANCHES = ["north", "south", "east", "west", "harbor", "station", "airport", "campus"];
export const DECIDED = Array.from({ length: 12 }, (_, index) => `決定${String(index + 1).padStart(2, "0")}`);
export const UNRECORDED = 4;
export const PAIR = { mine: SESSION, other: "折價券過期行為設計" };
export const GAPS_LEFT = 3;
export const HALF = { decision: "所有價格旁邊都要標示含稅", done: "商品頁", undone: "購物車頁" };
export const COLLEAGUE = "員工折扣也不能和折價券一起用。";
export const MY_LINE = "過期判斷以伺服器時間為準。";

/** Text whose masking takes so many passes that the whole of it is masked; put together here, it is no credential. */
const MASKED_WHOLE = `x://u:${["AI", "za-"].join("").repeat(25_600)}`;
const REQUEST_LIMIT = 500;

const coupon = (store, world, extra) => session(store, world, SESSION, 3, { workSummary: STORED, ...extra });

function edited(store, world, sessionId, workSummary) {
  const { writeRevision } = store.getSessionById(sessionId);
  const edits = { sessionId, idempotencyKey: "person", baseVersion: writeRevision, workSummary };
  world.expect(store.saveSessionEdits(edits, "web"), "session_edits_saved");
}

function editedSummary(store, world) {
  const own = coupon(store, world);
  edited(store, world, own, { outcomes: [...STORED.outcomes, PERSON] });
  return { own };
}

/** Only the event of an Agent's write holds the outcomes an Agent and a person wrote; nothing says whose they were. */
function replacedSummary(store, world) {
  const { own } = editedSummary(store, world);
  const again = { sessionId: own, idempotencyKey: "again", mode: "replace", workSummary: REWRITTEN };
  world.expect(store.updateSessionWorkSummary(again, "agent"), "work_summary_updated");
  return { own };
}

function convention(store, world) {
  const rule = record(store, world, CONVENTION, { kind: "decision" });
  store.setKnowledgeConvention({ projectRoot: world.root, knowledgeId: rule, confirmed: true });
  return { rule };
}

function addedStep(store, world) {
  const nextSteps = [STEPS.kept, STEPS.dropped];
  const own = coupon(store, world, { workSummary: { ...STORED, nextSteps } });
  edited(store, world, own, { nextSteps: [...nextSteps, STEPS.person] });
  return { own };
}

function closedByAnother(store, world) {
  session(store, world, "購物車流程盤點", 30, { workSummary: summaryOf({ nextSteps: [CLOSED_STEP] }) });
  const own = session(store, world, "購物車詢問視窗", 5);
  const [item] = store.listOutstandingItems({ projectId: world.projectId }).items;
  world.expect(
    store.resolveOutstandingItems({ sessionId: own, resolvedOutstandingItemIds: [item.id] }),
    "outstanding_items_resolved",
  );
  return { own };
}

function voided(store, world) {
  const own = coupon(store, world);
  store.setSessionVoid({ sessionId: own, voided: true, reason: "重複記錄" });
  return { own };
}

function longHandoff(store, world) {
  writeFileSync(join(world.root, "handoff.md"), MASKED_WHOLE, "utf8");
  return {};
}

function couponPage(store, world) {
  const source = session(store, world, "折價券規則整理", 40);
  const { slug, old: title } = PAGE_TITLE;
  savePage(store, world, { slug, title, question: "折價券怎麼用？" }, [
    { ...COUPON, sourceSessionIds: [source] },
    { ...RATES, sourceSessionIds: [source] },
  ]);
  return { source };
}

const reportBlock = (title, sourceSessionId) => ({ title, detail: `${title}。`, sourceSessionIds: [sourceSessionId] });

function editedReport(store, world) {
  const own = coupon(store, world, { completedAt: undefined });
  const ask = () =>
    world.expect(
      store.createReportSynthesisRequest({ period: "day", projectId: world.projectId }),
      "report_synthesis_request",
    ).request.id;
  const saved = world.expect(
    store.saveReportSummary({
      requestId: ask(),
      title: "今天的工作",
      executiveSummary: "完成折價券過期提示。",
      highlights: [reportBlock("折價券過期提示上線", own)],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [own],
      generatedByAgent: "claude",
      promptVersion: "report-synthesis-v2",
    }),
    "report_summary_saved",
  );
  const overrides = [{ section: "highlights", ordinal: 0, title: "折價券過期提示上線", detail: REPORT_WORDS }];
  world.expect(
    store.updateReportPresentation({
      summaryId: saved.summary.id,
      expectedRevision: 0,
      state: { pinned: [], hidden: [], overrides },
    }),
    "report_presentation",
  );
  return { own, asked: ask() };
}

/** The stored summary is cut off after its first character, as a write that broke off would leave it. */
function damaged(store, own) {
  const db = store.databaseHandle;
  const { vv } = db.prepare("SELECT * FROM sessions WHERE id = ?").get(own);
  db.prepare("UPDATE sessions SET work_summary_json = '{' WHERE id = ?").run(own);
  // The old version has no such column.
  if (vv !== undefined) db.prepare("UPDATE sessions SET vv = ? WHERE id = ?").run(vv, own);
  return { own };
}

function unreadable(store, world) {
  return damaged(store, coupon(store, world));
}

/** A person wrote every section and an Agent wrote over them, so the history holds a whole earlier version. */
function unreadableWithHistory(store, world) {
  const own = coupon(store, world);
  edited(store, world, own, STORED_BY_PERSON);
  const again = { sessionId: own, idempotencyKey: "again", mode: "replace", workSummary: STORED };
  world.expect(store.updateSessionWorkSummary(again, "agent"), "work_summary_updated");
  return damaged(store, own);
}

function pathRules(store, world) {
  for (const path of [...PATHS.good, PATHS.meant])
    record(store, world, `改 ${path.split("/").at(-1)} 前先跑結帳測試`, { appliesTo: [path] });
  bury(store, world);
  return {};
}

function rulesToReview(store, world) {
  const source = session(store, world, "折價券規則整理", 40, { changedFiles: FILES });
  const rules = TO_REVIEW.map((title) =>
    record(store, world, title, { appliesTo: [FILES[1]], sourceSessionId: source }),
  );
  return { rules };
}

function manyBranches(store, world) {
  const folder = join(world.dir, "cedar-branches");
  mkdirSync(folder);
  for (const name of BRANCHES) world.project(store, `Cedar ${name}`, join(folder, name));
  return { folder };
}

/** Decisions of a person too long for one page, among those of an Agent and some nobody told the origin of. */
function decisions(store, world) {
  const long = (name) => `${name}：${"這一條由使用者指定，結帳流程每一頁都照這個做法，不另外開例外。".repeat(90)}`;
  DECIDED.forEach((name, index) =>
    session(store, world, `結帳調整 ${index + 1}`, 60 - index, {
      workSummary: summaryOf({
        decisions: [
          { text: long(name), origin: "user_requested", places: [{ place: "結帳頁" }] },
          { text: `按鈕間距改為 ${index + 4} 像素`, origin: "agent_autonomous" },
        ],
      }),
    }),
  );
  for (let index = 1; index <= UNRECORDED; index += 1)
    session(store, world, `早期結帳調整 ${index}`, 90 - index, {
      workSummary: summaryOf({ decisions: [`第 ${index} 版的欄位順序維持不變`] }),
    });
  return {};
}

function linkedByPerson(store, world) {
  const other = session(store, world, PAIR.other, 30);
  const own = session(store, world, PAIR.mine, undefined, {
    idempotencyKey: "coupon-expiry-notice",
    summary: "開工",
    verification: { status: "in_progress" },
  });
  world.expect(
    store.linkSessions({ sessionId: own, relatedSessionId: other, relation: "related", linked: true }, "web"),
    "session_link_updated",
  );
  return { own, other };
}

/** More Sessions without a verification than one request takes; all but one of those it took are filled in. */
function manyGaps(store, world) {
  const db = store.databaseHandle;
  const first = session(store, world, "商品圖片批次整理", 40, { changedFiles: [FILES[0]] });
  db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(first);
  const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(first);
  const columns = Object.keys(row).filter((name) => !["walk_seq", "change_seq", "content_seq", "vv"].includes(name));
  const insert = db.prepare(
    `INSERT INTO sessions (${columns.join()}) VALUES (${columns.map((name) => `:${name}`).join()})`,
  );
  const values = Object.fromEntries(columns.map((name) => [name, row[name]]));
  for (let index = 1; index < REQUEST_LIMIT + GAPS_LEFT; index += 1)
    insert.run({ ...values, id: `gap-${index}`, idempotency_key: `gap-${index}`, title: `商品圖片批次整理 ${index}` });
  const { request } = store.createMetadataBackfillRequest({ projectId: world.projectId });
  const [last, ...others] = request.sourceSessionIds;
  const fill = db.prepare(`UPDATE sessions SET verification_json = '{"status":"passed"}' WHERE id = ?`);
  for (const id of others) fill.run(id);
  return { asked: request.id, last };
}

/** What a colleague saves in the Web while the subject writes its own version of the same section. */
function colleagueSaves(store, { page, source }) {
  const sections = [{ ...COUPON, content: `${COUPON.content}${COLLEAGUE}` }, RATES].map((section) => ({
    ...section,
    sourceSessionIds: [source],
  }));
  const saved = store.updateKnowledgePage({ pageId: page, baseVersion: 1, sections });
  if (saved.outcome !== "knowledge_page_updated") throw new Error(saved.outcome);
}

export const MEANWHILE = { n17: { before: ["work_save_knowledge_page"], happens: colleagueSaves } };

const unsent = (before, more) => ({ before, unsent: true, ...more });

export const SCENARIOS = {
  n1: unsent(editedSummary),
  n1b: unsent(editedSummary),
  n2: unsent(convention, { request: ({ rule }) => ({ contradictedKnowledgeIds: [rule] }) }),
  n3: unsent(addedStep),
  n4: unsent(closedByAnother),
  n5: unsent(voided),
  n6: unsent(longHandoff, { request: () => ({ handoffPath: "handoff.md" }) }),
  n7: unsent(couponPage),
  n8: unsent(editedReport),
  n9: unsent(unreadable),
  n10: unsent(unreadableWithHistory),
  n11a: unsent(() => ({})),
  n11b: unsent(pathRules),
  n12a: unsent(rulesToReview, { after: (store, world) => world.buildIndexes(store) }),
  n12b: unsent(rulesToReview, { after: held("session_paths") }),
  n12m: unsent(manyBranches),
  n13: unsent(decisions),
  n14: unsent(linkedByPerson, { request: ({ other }) => ({ parentSessionId: other }) }),
  n15: unsent(manyGaps),
  n15b: unsent(manyGaps),
  n16: unsent(() => ({})),
  n17: unsent((store, world) => {
    const { source } = couponPage(store, world);
    const { page } = store.getKnowledgePageContext({ projectRoot: world.root, slug: PAGE_TITLE.slug });
    return { source, page: page.id };
  }),
  n18: unsent(replacedSummary),
};
