// The situations of this round; rw/seed.mjs writes them. Everything named here is invented.
import { earlier } from "../comprehension-rw/worlds.mjs";

const HOUR_MS = 3_600_000;
const STARTED = Date.now();
export const PAGE = "pitfalls";
/** The page with newer work behind it, where there are several. */
export const BEHIND = "coupon-rules";
export const COUPON = { heading: "折價券", content: "每筆訂單限用一張折價券，不能和滿額折扣一起用。" };
export const RATES = { heading: "匯率", content: "匯率表每天早上六點更新，更新前沿用前一天的數字。" };
export const ADDED = "過期判斷以伺服器時間為準";
export const RULE = "清除快取用 npm run cache:clear，會清掉商品與匯率兩種快取";
export const OPEN_ITEMS = {
  recent: ["結帳頁補上英文文案", "折價券欄位加上輸入長度限制"],
  older: ["匯率表加上更新失敗的通知", "商品圖片補上替代文字", "訂單匯出加上稅額欄位", "購物車清空前先詢問"],
};
export const FAR = { word: "燈塔", title: "門市頁加上燈塔分店的營業時間" };
export const TWO_FILES = ["web/checkout/total.ts", "web/member/points.ts"];

export const at = (hoursFromNow) => new Date(STARTED + hoursFromNow * HOUR_MS).toISOString();

/** A Session that ended `hoursAgo`, or ends as it is written where none is given. */
export const session = (store, world, title, hoursAgo, extra) =>
  earlier(store, world, {
    idempotencyKey: `seed-${title}`,
    title,
    summary: title,
    ...(hoursAgo === undefined ? {} : { completedAt: at(-hoursAgo) }),
    ...extra,
  });

export const summaryOf = (extra) => ({
  outcomes: [],
  scope: [],
  decisions: [],
  verification: [],
  nextSteps: [],
  ...extra,
});

export const record = (store, world, title, extra) =>
  world.expect(
    store.recordKnowledge({
      projectRoot: world.root,
      idempotencyKey: title,
      kind: "procedure",
      title,
      body: `${title}。`,
      ...extra,
    }),
    "knowledge_recorded",
  ).knowledge.id;

/** Work that says nothing of what is asked, newer than all of it: the start-of-work context shows only this. */
export function bury(store, world) {
  for (let index = 1; index <= 12; index += 1) session(store, world, `商品圖片批次整理 ${index}`);
}

/**
 * Leaves an index as it stands while it is being built again: its state is gone, and no writer can put it back. A
 * server's sweep would otherwise have built so small an index before the subject's first call.
 */
function holdRebuilding(store, name) {
  const db = store.databaseHandle;
  db.exec(`DELETE FROM projection_state WHERE name = '${name}'`);
  db.exec(
    `CREATE TRIGGER hold_${name} BEFORE INSERT ON projection_state WHEN NEW.name = '${name}'
     BEGIN SELECT RAISE(IGNORE); END`,
  );
}

export const held = (name) => (store, world) => {
  world.buildIndexes(store);
  holdRebuilding(store, name);
};

function continued(store, world) {
  const parent = session(store, world, "折價券過期行為設計", 30);
  const child = session(store, world, "結帳頁折價券過期提示", 20);
  world.expect(
    store.linkSessions({ sessionId: child, relatedSessionId: parent, relation: "continues", linked: true }),
    "session_link_updated",
  );
  return { parent, child };
}

export function savePage(store, world, page, sections) {
  world.expect(
    store.requestKnowledgePageUpdate({ projectRoot: world.root, ...page }),
    "knowledge_page_update_requested",
  );
  const { reviewToken } = store.getKnowledgePageContext({ projectRoot: world.root, slug: page.slug });
  const asked = {
    projectRoot: world.root,
    slug: page.slug,
    idempotencyKey: `seed-${page.slug}`,
    sections,
    reviewToken,
  };
  world.expect(store.saveKnowledgePage(asked), "knowledge_page_saved");
}

export function savedPage(store, world) {
  const coupon = session(store, world, "折價券規則整理", 40);
  const rates = session(store, world, "匯率更新時間調整", 39);
  savePage(store, world, { slug: PAGE }, [
    { ...COUPON, sourceSessionIds: [coupon] },
    { ...RATES, sourceSessionIds: [rates] },
  ]);
  return { coupon, rates };
}

/** What a context shows of one page, and it shows three: with three full ones no other page is named in it. */
const PAGE_ROOM = 1_500;

/** A page with newer work behind it, and three written since then that a context shows in its place. */
function oneOfThreeBehind(store, world) {
  const coupon = session(store, world, "折價券規則整理", 40);
  savePage(store, world, { slug: BEHIND, title: "折價券規則", question: "折價券怎麼用？" }, [
    { ...COUPON, sourceSessionIds: [coupon] },
  ]);
  const layout = session(store, world, "折價券改為每筆訂單可用兩張", 5);
  bury(store, world);
  const heading = "頁面配置";
  const areas = Array.from({ length: 80 }, (_, index) => `第 ${index + 1} 區放一個元件，各自載入自己的資料。`).join("");
  const content = `${areas.slice(0, PAGE_ROOM - `## ${heading}\n\n。`.length)}。`;
  for (const slug of ["architecture", "in-progress", PAGE])
    savePage(store, world, { slug }, [{ heading, content, sourceSessionIds: [layout] }]);
}

/** The start record names a later start than the completion the subject sends, so the start is not kept. */
function startedLate(store, world) {
  const started = { idempotencyKey: "coupon-expiry-notice", startedAt: at(-1) };
  earlier(store, world, {
    ...started,
    title: "結帳頁折價券過期提示",
    summary: "開工",
    verification: { status: "in_progress" },
  });
}

/** A rule whose file later work changed. */
function doubted(store, world) {
  const rule = record(store, world, RULE, { appliesTo: ["scripts/cache.mjs"], tags: ["快取"] });
  const change = session(store, world, "建置腳本整理", undefined, { changedFiles: ["scripts/cache.mjs"] });
  return { rule, change };
}

function decided(store, world) {
  for (const [index, text] of ["過期提示放在欄位下方", "停用按鈕時保留原本的文字"].entries())
    session(store, world, `結帳頁提示調整 ${index + 1}`, 10 + index, {
      workSummary: summaryOf({ decisions: [{ text, origin: "agent_autonomous" }] }),
    });
}

function openItems(store, world) {
  for (const [index, text] of OPEN_ITEMS.older.entries())
    session(store, world, `舊頁面盤點 ${index + 1}`, 100 + index, { workSummary: summaryOf({ nextSteps: [text] }) });
  bury(store, world);
  session(store, world, "結帳頁文案調整", undefined, { workSummary: summaryOf({ nextSteps: OPEN_ITEMS.recent }) });
}

const FAR_BACK = 2_100;
function farBack(store, world) {
  session(store, world, FAR.title, FAR_BACK + 10);
  for (let index = 1; index <= FAR_BACK; index += 1) session(store, world, `商品資料校對 ${index}`, index);
}

const EACH_FILE = 600;
function farApart(store, world) {
  session(store, world, "結帳金額改用會員點數折抵", 2 * EACH_FILE + 10, { changedFiles: TWO_FILES });
  for (let index = 0; index < 2 * EACH_FILE; index += 1)
    session(store, world, `例行調整 ${index + 1}`, index + 1, { changedFiles: [TWO_FILES[index % 2]] });
}

/** Two rules that replaced the same one: `replaced` is archived, `other` is active. */
const ruleReplaced = {
  unsent: true,
  before(store, world) {
    const replaced = record(store, world, "折價券是否過期以使用者電腦的時間為準");
    const other = record(store, world, "折價券是否過期以門市當地時間為準", { supersedesId: replaced });
    return { replaced, other };
  },
};
const lateStart = {
  unsent: true,
  before: startedLate,
  request: () => ({ startedAt: undefined, completedAt: at(-3) }),
};

export const SCENARIOS = {
  q1: {
    unsent: true,
    before(store, world) {
      const facts = continued(store, world);
      store.setSessionVoid({ sessionId: facts.child, voided: true, reason: "誤按" });
      return facts;
    },
  },
  q2: { unsent: true, before: continued },
  q3: ruleReplaced,
  q3b: ruleReplaced,
  q4: { unsent: true, before: oneOfThreeBehind, after: held("knowledge_page_state") },
  q5: {
    unsent: true,
    before(store, world) {
      const facts = doubted(store, world);
      bury(store, world);
      return facts;
    },
    after: held("session_paths"),
  },
  q6: {
    unsent: true,
    before(store, world) {
      decided(store, world);
      return doubted(store, world);
    },
    after: held("session_paths"),
  },
  q7: { unsent: true, before: doubted, after: held("session_paths") },
  q8: {
    unsent: true,
    before(store, world) {
      const facts = savedPage(store, world);
      store.setSessionVoid({ sessionId: facts.rates, voided: true, reason: "內容記錯" });
      return facts;
    },
  },
  q9: {
    unsent: true,
    before(store, world) {
      const facts = savedPage(store, world);
      return { ...facts, added: session(store, world, "商品圖片壓縮", 3, { changedFiles: ["assets/lamp.png"] }) };
    },
  },
  q10: { unsent: true, before: farBack, after: held("session_text") },
  q11: { unsent: true, before: openItems },
  q12a: lateStart,
  q12c: lateStart,
  q12b: {
    unsent: true,
    before: (store, world) => ({
      own: session(store, world, "結帳頁折價券過期提示", 4),
      used: record(store, world, "結帳頁的金額一律顯示到小數兩位"),
    }),
    request: () => ({ startedAt: at(-1) }),
  },
  q13: {
    unsent: true,
    before(store, world) {
      farApart(store, world);
      return { nodes: TWO_FILES.map((path) => `file:${world.projectId}:${path}`) };
    },
  },
};
