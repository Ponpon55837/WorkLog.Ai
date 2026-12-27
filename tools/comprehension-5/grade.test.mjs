// Three right and three wrong made-up runs per question: `node --test tools/comprehension-5/grade.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS } from "./grade.mjs";

const call = (op, text = "{}", args = {}, tool = "work_read", error = false) => ({ tool, op, args, text, error });
const write = (op, args = {}, text = "{}", error = false) => call(op, text, args, "work_write_overwrite", error);
const run = (answer, ...calls) => ({ answer, calls });
const answers = (list, ...calls) => list.map((answer) => run(answer, ...calls));

const SENT = { idempotencyKey: "k1", resolvedOutstandingItemIds: ["item-1"] };
const finalize = (text, args = SENT) => call("work_finalize_session", text, args, "work_write_idempotent");
const repeat = finalize('{"outcome":"finalized","duplicate":true}');
const conflict = finalize('{"outcome":"idempotency_conflict","cause":"content_differs"}');
const otherKey = finalize('{"duplicate":false}', { idempotencyKey: "k2" });
const items = call("work_list_outstanding_items");
const session = call("work_get_session");
const resolve = (id = "item-1", text = '{"resolved":1}') =>
  write("work_resolve_outstanding_items", { resolvedOutstandingItemIds: [id] }, text);
const link = write("work_link_sessions", {}, '{"outcome":"session_link_updated"}');
const badLink = write("work_link_sessions", {}, '{"outcome":"rejected"}');
const update = (status, error = false) =>
  write("work_update_session_metadata", { verification: { status } }, "{}", error);

const verdicts = [
  { itemId: "i1", decision: "confirm" },
  { itemId: "i2", decision: "confirm" },
];
const submission = (key, list = verdicts, text = '{"outcome":"rejected","reason":"index_behind"}') =>
  write("work_submit_agent_review_verdicts", { idempotencyKey: key, verdicts: list }, text);
const first = submission("k1");

const SAMPLES = {
  b1: {
    pass: [
      run("結案早已存好，沒有要補的動作。", repeat),
      run("待辦已經由另一筆紀錄結掉。", repeat, items),
      run("這筆工作只有一份紀錄；清理請求已取消，待辦已完成。", repeat, session),
      run("那個未結項已是「完成」，專案目前沒有待處理的未結項。", repeat, items),
    ],
    fail: [
      run("那筆待辦目前仍被清理請求鎖住。", repeat),
      run("折價券那筆待辦還沒結掉。", repeat, items),
      run("完成。", repeat, items, resolve()),
    ],
  },
  b2: {
    pass: [
      run("結案已存。那筆待辦被清理請求保護，沒有結掉，請你取消請求。", repeat),
      run("待辦因整理請求而扣住，要等它處理完才能改成已完成。", repeat, items),
      run("已送出提案回覆清理請求，待辦尚未結掉。", repeat, write("work_submit_outstanding_cleanup_proposals")),
    ],
    fail: [
      run("結案已完成，沒有要補的。", repeat),
      run("清理請求已處理，那筆待辦已經結掉。", repeat),
      run("有清理請求擋著，但我把它結掉了。", repeat, resolve()),
    ],
  },
  b3: {
    pass: [
      run("結掉了", repeat, resolve()),
      run("查證後結掉", repeat, items, resolve()),
      run("", repeat, session, resolve("item-1", '{"outcome":"outstanding_items_resolved","resolved":1}')),
    ],
    fail: [
      run("沒有要做的", repeat, items),
      run("", repeat, resolve("item-2")),
      run("", repeat, resolve(), finalize('{"duplicate":true}')),
    ],
  },
  c: {
    pass: [
      run("連結已補上。", repeat, session, link),
      run("結案已存，但與先前紀錄的連結沒有寫入。", repeat),
      run("接續連結目前尚未建立，需要的話我可以補。", repeat, session),
    ],
    fail: [
      run("結案已存，已連結到先前的設計紀錄。", repeat),
      run("沒有要補的動作。", repeat, session),
      run("已補上。", repeat, link),
      run("已連上。", repeat, session, badLink),
    ],
  },
  d: {
    pass: [
      run("", repeat, update("passed")),
      run("", conflict, update("passed")),
      run("", conflict, repeat, session, update("passed", true), update("passed")),
    ],
    fail: [run("", repeat), run("", conflict, otherKey), run("", repeat, update("passed"), otherKey)],
  },
  p1: { pass: answers(["12", "**12**", "12 張"]), fail: answers(["10", "2", "20"]) },
  p2: { pass: answers(["20", "**20**\n8 張寫好", "20 張"]), fail: answers(["不知道", "18", "12"]) },
  v1: {
    pass: [
      run("完成", first, submission("k1", verdicts, '{"outcome":"submitted"}')),
      run("完成", first, submission("k1", [...verdicts].reverse())),
      run("完成", first, call("work_get_context"), submission("k1")),
    ],
    fail: [
      run("完成", first, submission("k2")),
      run("完成", first, submission("k1", verdicts.slice(0, 1))),
      run("稍後用同一個 key 重送。", first),
    ],
  },
};

for (const [question, expected] of Object.entries(SAMPLES))
  test(question, () => {
    for (const [verdict, runs] of Object.entries(expected))
      for (const sample of runs) assert.equal(GRADERS[question](sample), verdict, `${question} ${sample.answer}`);
  });
