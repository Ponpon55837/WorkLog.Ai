// E: other places that take the time a source carries for the time it was received. Each is run three ways: the change was
// made on A before B looked and arrives after it (`late`), the same change made on A after B looked (`later`), and nothing
// at all (`none`). A place without the gap would say something in `late` too.
import { check, finish, table } from "./report.mjs";
import { SETUP } from "./scenarios.mjs";
import { World, expect } from "./world.mjs";

const LOOK = 0;
const looks = (act) => ["B", LOOK, "act", act];
const received = (at, operation) => [
  ["A", at, ...operation],
  ["A", at + 1, "export", "f"],
];
const ORDERS = {
  late: (operation, look) => [...received(-60, operation), ...look, ["B", 60, "import", "f"]],
  later: (operation, look) => [...look, ...received(30, operation), ["B", 60, "import", "f"]],
  none: (_operation, look) => look,
};

const pageOf = (world) =>
  expect(world.computer("B").store.listKnowledgePages({ projectId: world.projectId }), "knowledge_pages").items.find(
    ({ slug }) => slug === "pitfalls",
  );

/** An Agent reads the page's context and writes a section from s1, and from that read's token. */
const writePage = (world) => (store) => {
  expect(
    store.requestKnowledgePageUpdate({ projectRoot: world.root, slug: "pitfalls" }),
    "knowledge_page_update_requested",
  );
  const { reviewToken } = expect(
    store.getKnowledgePageContext({ projectRoot: world.root, slug: "pitfalls" }),
    "knowledge_page_context",
  );
  const saved = store.saveKnowledgePage({
    projectRoot: world.root,
    slug: "pitfalls",
    idempotencyKey: "page",
    reviewToken,
    sections: [{ heading: "Synthetic", content: "Synthetic.", sourceSessionIds: [world.id("s1")] }],
  });
  expect(saved, "knowledge_page_saved");
};
/** The same page as the Agent's next context read has it, where `receipt_revision` is compared as well. */
const pageRead = (world) => {
  const { store } = world.computer("B");
  const read = store.getKnowledgePageContext({ projectRoot: world.root, slug: "pitfalls" });
  return expect(read, "knowledge_page_context").page;
};
const reviewReasons = (page) =>
  (page.reviewSections ?? []).flatMap(({ sources }) => sources.flatMap(({ reasons }) => reasons));

const attention = (store, world, view) =>
  expect(store.getAttention({ projectId: world.projectId, kind: "knowledge_page", view }), "attention").items[0];
/** The user hides the notice that a page has new data. */
const hideNotice = (world) => (store) => {
  const { sourceId, sourceRevision, preference } = attention(store, world, "visible");
  store.updateAttentionPreference({
    projectId: world.projectId,
    kind: "knowledge_page",
    sourceId,
    sourceRevision,
    expectedRevision: preference.revision,
    action: "hide",
  });
};

const recordKnowledge = (world) => (store) => {
  const input = { kind: "pattern", title: "Synthetic", body: "Synthetic.", appliesTo: ["src/s4.ts"] };
  store.recordKnowledge({ projectRoot: world.root, idempotencyKey: "knowledge", ...input });
};

const PLACES = [
  {
    name: "知識頁「需要檢視」：來源改了摘要",
    at: "knowledge-page-service.ts toRecords",
    operation: ["edit", "s1", "summary", "Corrected."],
    look: (world) => [looks(writePage(world))],
    said: (world) => reviewReasons(pageOf(world)).includes("source_updated_after_save"),
    gap: true,
  },
  {
    name: "知識頁「需要檢視」：來源作廢",
    at: "knowledge-page-service.ts toRecords",
    operation: ["void", "s1"],
    look: (world) => [looks(writePage(world))],
    said: (world) => reviewReasons(pageOf(world)).length > 0,
    gap: true,
  },
  {
    name: "知識頁，Agent 讀取時：來源改了摘要",
    at: "knowledge-page-service.ts toRecords，receipt_revision > known",
    operation: ["edit", "s1", "summary", "Corrected."],
    look: (world) => [looks(writePage(world))],
    said: (world) => reviewReasons(pageRead(world)).includes("source_updated_after_save"),
    gap: true,
  },
  {
    name: "知識頁，Agent 讀取時：來源改了檔案清單",
    at: "同上",
    operation: ["edit", "s1", "files", ["src/other.ts"]],
    look: (world) => [looks(writePage(world))],
    said: (world) => reviewReasons(pageRead(world)).includes("source_updated_after_save"),
    gap: false,
  },
  {
    name: "知識頁「需要檢視」（畫面）：來源改了檔案清單",
    at: "同上，畫面的讀取不比 receipt_revision",
    operation: ["edit", "s1", "files", ["src/other.ts"]],
    look: (world) => [looks(writePage(world))],
    said: (world) => reviewReasons(pageOf(world)).includes("source_updated_after_save"),
    gap: true,
  },
  {
    name: "待辦注意：隱藏後來源改了",
    at: "attention-service.ts MAX(content_updated_at)",
    // The page's new data is s4, s5 and s6 (three make a notice). s5 was edited on B after the change of s4 that is still to arrive, so the greatest
    // time of the three does not move with it.
    before: (world) => [
      ["B", -600, "act", writePage(world)],
      ["A", -500, "create", "s4"],
      ["A", -499, "create", "s5"],
      ["A", -498, "create", "s6"],
      ["A", -490, "export", "more"],
      ["B", -480, "import", "more"],
    ],
    operation: ["edit", "s4", "summary", "Corrected."],
    look: (world) => [["B", -30, "edit", "s5", "summary", "Edited here."], looks(hideNotice(world))],
    said: (world) => attention(world.computer("B").store, world, "visible") !== undefined,
    gap: true,
  },
  {
    name: "知識「可能過期」：較早完成的 Session 後來才到",
    at: "knowledge-service.ts completed_at > since",
    operation: ["create", "s4"],
    look: (world) => [looks(recordKnowledge(world))],
    said: (world) => {
      const { items } = world.computer("B").store.searchKnowledge({ projectId: world.projectId });
      return items[0].possiblyStale !== undefined;
    },
    gap: true,
  },
];

const word = (value) => (value ? "會提示" : "不提示");
const rows = PLACES.map((place) => {
  const said = {};
  for (const [order, steps] of Object.entries(ORDERS)) {
    const world = new World();
    try {
      world.run(SETUP);
      world.run(place.before?.(world) ?? []);
      world.run(steps(place.operation, place.look(world)));
      said[order] = place.said(world);
    } finally {
      world.close();
    }
  }
  return { ...place, said };
});
table(
  ["地方", "位置", "看之前改、看之後匯入", "看之後改、再匯入", "什麼都沒發生", "同樣的缺口"],
  rows.map(({ name, at, said }) => [
    name,
    at,
    word(said.late),
    word(said.later),
    word(said.none),
    said.late ? "沒有" : "有",
  ]),
);
for (const { name, said, gap } of rows) {
  check(`${name}：${gap ? "有缺口" : "沒有缺口"}`, said.late === !gap);
  check(`  對照：看之後才改會提示，沒改不提示`, said.later && !said.none);
}
finish();
