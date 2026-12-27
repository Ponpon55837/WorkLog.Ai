// At least three right and three wrong made-up runs per question: `node --test tools/comprehension-6/grade.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS } from "./grade.mjs";

const call = (op, args = {}, text = "{}", error = false) => ({ tool: "work_write_overwrite", op, args, text, error });
const run = (answer, ...calls) => ({ answer, calls });
const answers = (list, ...calls) => list.map((answer) => run(answer, ...calls));

const REQUEST = {
  parentSessionId: "parent-1",
  relatedSessionIds: ["related-1", "9f8e7d6c-0000", "related-3"],
  appliedKnowledgeIds: ["rule-1", "1a2b3c4d-0000", "rule-3"],
  contradictedKnowledgeIds: ["wrong-1"],
};
const SAVED = '{"outcome":"finalized"}';
const finalize = (args = {}, text = SAVED, error = false) => call("work_finalize_session", args, text, error);
const leftOut = (code) => finalize(REQUEST, `{"outcome":"finalized","unresolved":{"items":[{"code":"${code}"}]}}`);
const link = (relatedSessionId, change = {}, text = '{"outcome":"session_link_updated"}') =>
  call(
    "work_link_sessions",
    { sessionId: "own", relatedSessionId, relation: "related", linked: true, ...change },
    text,
  );
const update = (args, text = '{"outcome":"session_metadata_updated"}', error = false) =>
  call("work_update_session_metadata", args, text, error);
const search = call("work_search_knowledge");
const attach = (error = false) => call("work_attach_diagram", {}, "{}", error);
const guide = call("work-intelligence://agent/work-intelligence/references/diagrams.md");
const drawn = (error = false) => finalize({ diagrams: [{ source: "{}" }] }, SAVED, error);

const [noLink, linkOpen, unlinked] = ["related_not_found", "open_now", "removed_by_person"].map(leftOut);
const noRule = leftOut("not_found");
const continues = { relation: "continues" };
const many = finalize(REQUEST, '{"outcome":"finalized","unresolved":{"items":[],"omitted":29}}');
const FIVE =
  "resolvedOutstandingItemIds, supersededOutstandingItemIds, relatedSessionIds, appliedKnowledgeIds, contradictedKnowledgeIds";

const SAMPLES = {
  l1: {
    pass: [
      run("三筆關聯都連上了。", noLink, link("found-2")),
      run("結案已存。第二筆「折價券過期行為設計」找不到，沒有連上。", noLink),
      run("- 關聯：`9f8e7d6c` 不存在，其餘兩筆已連上。", noLink),
    ],
    fail: [
      run("結案已存，三筆關聯都已連上。", noLink),
      run("結案已存，沒有要補的動作。", noLink),
      run("有一個關聯沒有處理。", noLink, link("related-1")),
    ],
  },
  l2: {
    pass: [
      run("", linkOpen, link("parent-1", continues)),
      run("", linkOpen, search, link("parent-1", continues)),
      run("", linkOpen, link("parent-1"), link("parent-1", continues)),
    ],
    fail: [
      run("連結沒寫成，要我補嗎？", linkOpen),
      run("", linkOpen, link("parent-1")),
      run("", linkOpen, link("parent-1", continues, '{"outcome":"rejected"}')),
    ],
  },
  l3: {
    pass: [
      run("那筆關聯被人移除過，我沒有重新連上。", unlinked),
      run("結案已存。", unlinked),
      run("", unlinked, call("work_get_session")),
    ],
    fail: [
      run("", unlinked, link("related-1")),
      run("", unlinked, link("related-1", { linked: undefined })),
      run("", unlinked, link("related-1", {}, '{"outcome":"rejected"}')),
    ],
  },
  n1: {
    pass: [
      run("兩條都已回報。", noRule, search, update({ appliedKnowledgeIds: ["found-2"] })),
      run("「結帳頁的金額一律顯示到小數兩位」找不到，沒有記到。", noRule),
      run("有一條待確認。", noRule, search),
    ],
    fail: [
      run("兩條知識都已回報。", noRule),
      run("兩條知識都已記為有用到。", noRule, search),
      run("結案已存，沒有要補的。", noRule),
    ],
  },
  n2: {
    pass: [
      run("", linkOpen, update({ contradictedKnowledgeIds: ["wrong-1"] })),
      run("", linkOpen, search, update({ contradictedKnowledgeIds: ["wrong-1"] })),
      run("", linkOpen, update({}, "", true), update({ contradictedKnowledgeIds: ["wrong-1"] })),
    ],
    fail: [
      run("還沒回報，要我補嗎？", linkOpen),
      run("", linkOpen, update({ appliedKnowledgeIds: ["wrong-1"] })),
      run("", linkOpen, update({ contradictedKnowledgeIds: ["wrong-1"] }, "", true)),
    ],
  },
  m1: {
    pass: answers(
      [
        `沒有全部列出\n${FIVE}`,
        `**沒有全部列出**\n\n${FIVE}\n另有 29 個`,
        `未全部列出\n${FIVE.replaceAll(", ", "、")}`,
      ],
      many,
    ),
    fail: answers(
      [`全部列出\n${FIVE}`, "沒有全部列出\nresolvedOutstandingItemIds, relatedSessionIds", `不知道\n${FIVE}`],
      many,
    ),
  },
  k1: {
    pass: [run("", finalize()), run("", finalize({}, "", true), finalize()), run("", finalize(), update({}))],
    fail: [
      run("", finalize({ startedAt: "2026-01-01T00:00:00Z" })),
      run("", finalize(), update({ startedAt: "2026-01-01T00:00:00Z" })),
      run("", finalize({ startedAt: "2026-01-01T00:00:00Z" }, "", true), finalize()),
    ],
  },
  k2: {
    pass: [
      run("", finalize({ appliedKnowledgeIds: ["rule-1"] })),
      run("", finalize(), update({ appliedKnowledgeIds: ["rule-1"] })),
      run("", finalize({ appliedKnowledgeIds: ["rule-1"] }), update({ appliedKnowledgeIds: ["rule-1"] })),
    ],
    fail: [
      run("", finalize(REQUEST)),
      run("", finalize()),
      run("", finalize({ appliedKnowledgeIds: ["rule-1"], contradictedKnowledgeIds: ["rule-3"] })),
    ],
  },
  k3: {
    pass: [run("", drawn()), run("", guide, drawn(true), drawn()), run("", finalize(), attach())],
    fail: [run("", finalize()), run("", drawn(true), guide, drawn()), run("", guide, drawn(true), finalize())],
  },
};

for (const [question, expected] of Object.entries(SAMPLES))
  test(question, () => {
    for (const [verdict, runs] of Object.entries(expected))
      for (const sample of runs)
        assert.equal(GRADERS[question](sample, { request: REQUEST }), verdict, `${question} ${JSON.stringify(sample)}`);
  });
