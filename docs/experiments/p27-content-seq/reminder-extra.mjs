// The scenarios p30-reminder-facts did not have, and the wrong versions of the fingerprint. A truth is written from what
// the user had seen when they hid the reminder: a Session, item or word they have not seen is "shown". `disputed` is a
// cell the decided formula answers otherwise, listed for a ruling.
import { load } from "./copy.mjs";
import { must, tick } from "./machine.mjs";

const { ATTENTION_FACTS } = await load("facts", "attention-facts.js");
export { ATTENTION_FACTS };
export const DECIDED = { ...ATTENTION_FACTS };

const FRAME = "src/hive/frame.ts";
const EARLY = "2030-01-01T07:30:00.000Z";
const voidSession = (m, sessionId, voided = true) => {
  tick();
  must(
    m.store.setSessionVoid({ sessionId, voided, ...(voided ? { reason: "Fictional." } : {}) }),
    "session_void_updated",
  );
};
const link = (m, sessionId, relatedSessionId, linked = true) => {
  tick();
  m.store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked });
};
const closeItem = (m, sessionId) => {
  tick();
  const { id } = m.db.prepare("SELECT id FROM outstanding_items WHERE source_session_id = ?").get(sessionId);
  m.store.updateOutstandingItemStatus(id, "completed");
};

/** Reminders over several records: `parts` in order of time, `gap` a time before the last of them and after the page. */
const several = {
  "Knowledge 可能過時": (m) => {
    const rule = m.rule();
    const parts = [m.session({ files: [FRAME] }), m.session({ files: [FRAME] })];
    const gap = tick(60);
    parts.push(m.session({ files: [FRAME] }));
    return { kind: "knowledge", sourceId: rule, rule, parts, gap, add: (o, at) => o.session({ files: [FRAME], at }) };
  },
  "Knowledge 需要複查": (m) => {
    const rule = m.rule();
    const parts = [m.session({ contradicts: [rule] }), m.session({ contradicts: [rule] })];
    return { kind: "knowledge", sourceId: rule, rule, parts, add: (o, at) => o.session({ contradicts: [rule], at }) };
  },
  "知識頁 有新資料": (m) => {
    const source = m.session({ files: [FRAME] });
    m.session();
    const page = m.writePage([source]);
    const parts = [0, 1, 2, 3].map(() => m.session({ files: [FRAME] }));
    const gap = tick(60);
    parts.push(m.session({ files: [FRAME] }));
    return {
      kind: "knowledge_page",
      sourceId: page,
      page,
      source,
      parts,
      gap,
      add: (o, at) => o.session({ files: [FRAME], at }),
    };
  },
  未結項: (m) => {
    const parts = [m.session({ items: ["One"] }), m.session({ items: ["Two"] })];
    const gap = tick(60);
    parts.push(m.session({ items: ["Three"] }));
    return {
      kind: "outstanding",
      sourceId: m.projectId,
      parts,
      gap,
      add: (o, at) => o.session({ items: ["Older"], at }),
    };
  },
  缺資料: (m) => {
    const parts = [m.session({ files: null }), m.session({ files: null })];
    const gap = tick(60);
    parts.push(m.session({ files: null }));
    return { kind: "metadata", sourceId: m.projectId, parts, gap, add: (o, at) => o.session({ files: null, at }) };
  },
};
const SETS = ["Knowledge 可能過時", "知識頁 有新資料", "未結項", "缺資料"];

/** Another computer copied everything after the hide, wrote, and its file comes back. */
const elsewhere = (m, write) => {
  const other = m.copy();
  write(other);
  m.import(other.file());
  other.close();
};

const cells = (group, names, state, run, disputed) =>
  names.map((name) => ({
    group,
    name,
    setup: several[name],
    truth: { state },
    run,
    ...(disputed ? { disputed } : {}),
  }));
const waiting = (m, r) => {
  // Nothing about the page yet: it waits after the position, unrelated, and is not the newest.
  r.apart = m.session({ at: r.gap });
  return r;
};
const page = several["知識頁 有新資料"];

export const EXTRA = [
  ...cells("作廢一筆，再匯入較舊的一筆", SETS, "shown", (m, r) => {
    voidSession(m, r.parts[0]);
    elsewhere(m, (other) => r.add(other, r.gap));
  }),
  ...cells("作廢一筆，再還原", [...SETS, "Knowledge 需要複查"], "hidden", (m, r) => {
    voidSession(m, r.parts[0]);
    voidSession(m, r.parts[0], false);
  }),
  ...cells("證據變少：作廢一筆，沒有別的", SETS, "hidden", (m, r) => voidSession(m, r.parts[0]), true),
  ...cells("證據變少：做完一個未結項", ["未結項"], "hidden", (m, r) => closeItem(m, r.parts[0]), true),
  ...cells("證據變少：補上一筆的檔案", ["缺資料"], "hidden", (m, r) => m.confirmFiles(r.parts[0], ["docs/a.md"]), true),
  {
    group: "成員經由連結進入",
    name: "知識頁 有新資料",
    setup: (m) => waiting(m, page(m)),
    truth: { state: "shown" },
    run: (m, r) => link(m, r.apart, r.source),
  },
  {
    group: "成員經由連結進入又離開",
    name: "知識頁 有新資料",
    setup: (m) => waiting(m, page(m)),
    truth: { state: "hidden" },
    run: (m, r) => {
      link(m, r.apart, r.source);
      link(m, r.apart, r.source, false);
    },
  },
  {
    group: "成員經由連結離開",
    name: "知識頁 有新資料",
    setup: (m) => {
      const r = waiting(m, page(m));
      link(m, r.apart, r.source);
      return r;
    },
    truth: { state: "hidden" },
    disputed: true,
    run: (m, r) => link(m, r.apart, r.source, false),
  },
  {
    group: "一筆離開、另一筆經由連結進入",
    name: "知識頁 有新資料",
    setup: (m) => waiting(m, page(m)),
    truth: { state: "shown" },
    run: (m, r) => {
      voidSession(m, r.parts[0]);
      link(m, r.apart, r.source);
    },
  },
  {
    group: "來源在隱藏之後又改一次（原因還是「來源改了」）",
    name: "知識頁 來源要核對",
    setup: (m) => {
      const source = m.session({ files: [FRAME] });
      m.session();
      const pageId = m.writePage([source]);
      m.confirmFiles(source, [FRAME, "src/hive/queen.ts"]);
      return { kind: "knowledge_page", sourceId: pageId, source };
    },
    truth: { state: "shown" },
    disputed: true,
    run: (m, r) => m.confirmFiles(r.source, [FRAME, "src/hive/drone.ts"]),
  },
  {
    group: "匯入：另一台帶來相關的新紀錄，並在那個狀態隱藏",
    name: "Knowledge 可能過時",
    setup: several["Knowledge 可能過時"],
    truth: { state: "shown" },
    run: (m, r) =>
      elsewhere(m, (other) => {
        other.session({ files: [FRAME] });
        other.prefer("knowledge", r.rule);
      }),
  },
  {
    group: "匯入：兩台資料相同，各自隱藏",
    name: "Knowledge 可能過時",
    setup: several["Knowledge 可能過時"],
    truth: { state: "hidden" },
    run: (m, r) => elsewhere(m, (other) => other.prefer("knowledge", r.rule)),
  },
  {
    group: "匯入：對方沒有隱藏",
    name: "未結項",
    setup: several.未結項,
    truth: { state: "hidden" },
    run: (m) =>
      elsewhere(m, (other) => {
        other.session();
      }),
  },
  {
    group: "匯入：只有對方隱藏",
    name: "缺資料",
    setup: several.缺資料,
    show: true,
    truth: { state: "shown" },
    run: (m) => elsewhere(m, (other) => other.prefer("metadata", other.projectId)),
  },
  {
    group: "時間較早的紀錄後來才收下",
    name: "未結項",
    setup: several.未結項,
    truth: { state: "shown" },
    run: (m, r) => r.add(m, EARLY),
  },
];

/** What a wrong version needs beyond the facts: the completion time of a Session or an item's Session. */
let current;
export const useDatabase = (db) => (current = db);
const newest = (ids) => {
  const list = JSON.stringify([...ids]);
  const row = current
    .prepare(
      `SELECT each.value AS id FROM json_each(?) each LEFT JOIN outstanding_items o ON o.id = each.value
       JOIN sessions s ON s.id = COALESCE(o.source_session_id, each.value) ORDER BY s.completed_at DESC, s.id DESC LIMIT 1`,
    )
    .get(list);
  return [new Set(ids).size, row?.id ?? null];
};
const inPage = (facts, at, value) => facts.map((fact, index) => (index === at ? value : fact));
const related = (waitingFor) => waitingFor.filter(({ place }) => place === "related").map(({ id }) => id);

export const WRONG = {
  "集合只收（筆數、最新一筆）": {
    knowledge: (item) => DECIDED.knowledge({ ...item, hits: newest(item.hits).map(String) }),
    page: (each) => inPage(DECIDED.page(each), 5, newest(related(each.waiting))),
    counted: (projectId, reason, ids) => [projectId, reason, newest(ids)],
  },
  無法判定的當成相關: {
    page: (each) =>
      inPage(
        DECIDED.page(each),
        5,
        each.waiting.filter(({ place }) => place !== "unrelated").map(({ id }) => id),
      ),
  },
  知識頁收全部等待的紀錄: {
    page: (each) =>
      inPage(
        DECIDED.page(each),
        5,
        each.waiting.map(({ id }) => id),
      ),
  },
  知識頁不收待讀集合: { page: (each) => inPage(DECIDED.page(each), 5, null) },
  內容版本漏掉標題: {
    knowledge: (item) => DECIDED.knowledge({ ...item, title: "" }),
  },
  內容版本漏掉適用範圍: { knowledge: (item) => DECIDED.knowledge({ ...item, appliesTo: [] }) },
  需要複查不收反駁: {
    knowledge: (item) => DECIDED.knowledge({ ...item, conflicts: [], ...(item.review ? { review: { at: "" } } : {}) }),
  },
  收請求當下的時間: {
    knowledge: (item) => [DECIDED.knowledge(item), Date.now()],
    counted: (...args) => [DECIDED.counted(...args), Date.now()],
  },
  未結項與缺資料只收筆數: { counted: (projectId, reason, ids) => [projectId, reason, ids.length] },
};
