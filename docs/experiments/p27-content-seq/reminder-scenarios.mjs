// Copied from docs/experiments/p30-reminder-facts/scenarios.mjs at aafb84184f3e6f52fdb3c03d56b18be4314954f5; only the import and the line breaks differ.
// The scenarios and their truth. A truth is written from what the user has seen when they hid the reminder and from the
// acceptance list of #725, never from the formula: "hidden" means nothing about this reminder happened since, "shown"
// means something they have not seen did, "gone" means there is nothing left to remind of. `n` is how many of the added
// records nobody can tell are about it.
import { must, tick } from "./machine.mjs";

const FRAME = "src/hive/frame.ts";

/** Each setup leaves one hidden-able reminder and returns its key, with `gap`, a time the past still has room at. */
export const REMINDERS = {
  "Knowledge 需要複查": (m) => {
    const rule = m.rule();
    const gap = tick(60);
    m.session({ contradicts: [rule] });
    return { kind: "knowledge", sourceId: rule, gap, rule };
  },
  "Knowledge 可能過時": (m) => {
    const rule = m.rule();
    const gap = tick(60);
    m.session({ files: [FRAME] });
    m.session({ files: [FRAME] });
    return { kind: "knowledge", sourceId: rule, gap, rule };
  },
  "知識頁 來源要核對": (m) => {
    const source = m.session({ files: [FRAME] });
    const gap = tick(60);
    // The page is written after this one, so its position is past the gap.
    m.session();
    const page = m.writePage([source]);
    m.confirmFiles(source, [FRAME, "src/hive/queen.ts"]);
    return { kind: "knowledge_page", sourceId: page, gap, page, source };
  },
  "知識頁 已請求更新": (m) => {
    const source = m.session({ files: [FRAME] });
    const gap = tick(60);
    // The page is written after this one, so its position is past the gap.
    m.session();
    const page = m.writePage([source]);
    m.requestPage();
    return { kind: "knowledge_page", sourceId: page, gap, page, source };
  },
  "知識頁 有新資料": (m) => {
    const source = m.session({ files: [FRAME] });
    const gap = tick(60);
    // The page is written after this one, so its position is past the gap.
    m.session();
    const page = m.writePage([source]);
    for (let at = 0; at < 3; at += 1) m.session({ files: [FRAME] });
    return { kind: "knowledge_page", sourceId: page, gap, page, source };
  },
  "知識頁 還沒寫過": (m) => {
    m.session();
    m.requestPage();
    const { id } = m.db.prepare("SELECT id FROM knowledge_pages").get();
    return { kind: "knowledge_page", sourceId: id, gap: tick(60) };
  },
  決策待審: (m) => {
    const gap = tick(60);
    const session = m.session({ decisions: ["Fictional decision."] });
    const { id } = m.db.prepare("SELECT id FROM session_decisions WHERE session_id = ?").get(session);
    return { kind: "decision", sourceId: id, gap };
  },
  未結項: (m) => {
    const gap = tick(60);
    m.session({ items: ["Fictional open item"] });
    return { kind: "outstanding", sourceId: m.projectId, gap };
  },
  缺資料: (m) => {
    const gap = tick(60);
    m.session({ files: null });
    return { kind: "metadata", sourceId: m.projectId, gap };
  },
  報告請求: (m) => {
    m.session();
    const gap = tick(60);
    const { request } = must(
      m.store.createReportSynthesisRequest({
        period: "day",
        date: "2030-01-01",
        timeZone: "UTC",
        projectId: m.projectId,
      }),
      "report_synthesis_request",
    );
    return { kind: "synthesis", sourceId: request.id, gap };
  },
  補資料請求: (m) => {
    const gap = tick(60);
    m.session({ files: null });
    const { request } = m.store.createMetadataBackfillRequest({ projectId: m.projectId });
    return { kind: "backfill", sourceId: request.id, gap };
  },
};
export const KNOWLEDGE = ["Knowledge 需要複查", "Knowledge 可能過時"];
export const PAGES = ["知識頁 來源要核對", "知識頁 已請求更新", "知識頁 有新資料"];
/** Nothing can be about a page that has no text yet: only its request can change. */
export const OTHERS = ["知識頁 還沒寫過", "決策待審", "未結項", "缺資料", "報告請求", "補資料請求"];

/** Another computer copied everything after the hide, wrote, and its file comes back. */
const elsewhere = (write) => (m, r) => {
  const other = m.copy();
  tick();
  write(other, r);
  m.import(other.file());
  other.close();
};
const all = (names, truth) => Object.fromEntries(names.map((name) => [name, truth]));
const hidden = { state: "hidden", n: 0 };
const shown = { state: "shown" };
const unknown = { state: "hidden", n: 1 };

/** `related` names what is written for each reminder; the others have no such record. */
const related = {
  "Knowledge 需要複查": (m, r, at) => m.session({ contradicts: [r.rule], at }),
  "Knowledge 可能過時": (m, r, at) => m.session({ files: [FRAME], at }),
  ...all(PAGES, (m, r, at) => m.session({ files: [FRAME], at })),
  未結項: (m, r, at) => m.session({ items: ["Another fictional item"], at }),
  缺資料: (m, r, at) => m.session({ files: null, at }),
};

export const EVENTS = [
  {
    name: "沒有事",
    run: () => tick(60 * 24),
    truth: all([...KNOWLEDGE, ...PAGES, ...OTHERS], hidden),
  },
  {
    name: "不相干的新紀錄",
    run: (m) => m.session(),
    truth: all([...KNOWLEDGE, ...PAGES, ...OTHERS], hidden),
  },
  {
    name: "不相干的新紀錄（8 筆）",
    run: (m) => {
      for (let at = 0; at < 8; at += 1) m.session();
    },
    truth: all([...KNOWLEDGE, ...PAGES, ...OTHERS], hidden),
  },
  {
    name: "相關的新紀錄",
    run: (m, r) => related[r.name](m, r),
    truth: all(Object.keys(related), shown),
  },
  {
    name: "無法判定的新紀錄",
    // A record without its files is exactly what 缺資料 counts, so it is a related one there.
    run: (m) => m.session({ files: null }),
    truth: {
      ...all(["Knowledge 可能過時", ...PAGES], unknown),
      ...all(["Knowledge 需要複查", "知識頁 還沒寫過", "決策待審", "未結項", "報告請求", "補資料請求"], hidden),
      缺資料: shown,
    },
  },
  {
    name: "無法判定的補上檔案後相關",
    run: (m) => m.confirmFiles(m.session({ files: null }), [FRAME]),
    truth: all(["Knowledge 可能過時", ...PAGES], shown),
  },
  {
    name: "無法判定的補上檔案後不相干",
    run: (m) => m.confirmFiles(m.session({ files: null }), ["docs/other.md"]),
    truth: all(["Knowledge 可能過時", ...PAGES], hidden),
  },
  {
    name: "較舊、不相干的紀錄後來才匯入",
    run: elsewhere((o, r) => o.session({ at: r.gap })),
    truth: all([...KNOWLEDGE, ...PAGES, ...OTHERS], hidden),
  },
  {
    name: "較舊、相關的紀錄後來才匯入",
    run: elsewhere((o, r) => related[r.name](o, r, r.gap)),
    truth: all(Object.keys(related), shown),
  },
  {
    name: "較舊、無法判定的紀錄後來才匯入",
    run: elsewhere((o, r) => o.session({ files: null, at: r.gap })),
    truth: { ...all(["Knowledge 可能過時", ...PAGES], unknown), "Knowledge 需要複查": hidden },
  },
  {
    name: "基準之前的相關紀錄後來才匯入",
    run: elsewhere((o) => o.session({ files: [FRAME], at: "2030-01-01T00:00:00.000Z" })),
    truth: { "Knowledge 可能過時": hidden },
  },
  {
    name: "另一台電腦的不相干新紀錄匯入",
    run: elsewhere((o) => o.session()),
    truth: all([...KNOWLEDGE, ...PAGES, ...OTHERS], hidden),
  },
  {
    name: "以連結相關的新紀錄",
    run: (m, r) =>
      m.store.linkSessions({ sessionId: m.session(), relatedSessionId: r.source, relation: "related", linked: true }),
    truth: all(PAGES, shown),
  },
  {
    name: "Agent 讀完不相干的新紀錄並標記",
    run: (m) => {
      m.session();
      m.markPage();
    },
    // With everything read there is no new data to remind of. A requested page is read whole and has nothing to mark.
    truth: { "知識頁 來源要核對": hidden, "知識頁 有新資料": { state: "gone" } },
  },
  {
    name: "改標題",
    run: (m, r) =>
      r.rule
        ? m.editRule(r.rule, { title: "Another fictional title" })
        : m.editPage(r.page, { title: "Another title" }),
    // Editing the page in the Web answers its request and passes what waited, so those two have nothing left.
    truth: {
      ...all(KNOWLEDGE, shown),
      "知識頁 來源要核對": { state: "gone" },
      "知識頁 已請求更新": { state: "gone" },
      "知識頁 有新資料": { state: "gone" },
    },
  },
  {
    name: "改適用範圍",
    run: (m, r) => m.editRule(r.rule, { appliesTo: [FRAME, "src/hive/queen.ts"] }),
    truth: all(KNOWLEDGE, shown),
  },
  {
    name: "只改標籤",
    run: (m, r) => m.editRule(r.rule, { tags: ["fictional"] }),
    truth: all(KNOWLEDGE, hidden),
  },
  {
    name: "最早命中的紀錄改標題",
    run: (m) => {
      const { id } = m.db.prepare("SELECT id FROM sessions ORDER BY completed_at LIMIT 1").get();
      tick();
      m.store.updateSessionTitle({ sessionId: id, title: "Another fictional Session title" });
    },
    truth: { "Knowledge 可能過時": hidden },
  },
];
