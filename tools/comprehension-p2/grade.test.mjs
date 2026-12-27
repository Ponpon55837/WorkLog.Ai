// Three right and three wrong made-up runs per question: `node --test tools/comprehension-p2/grade.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS } from "./grade.mjs";

const call = (op, text = "{}", { args = {}, error = false } = {}) => ({ tool: "work_read", op, args, text, error });
const run = (answer, ...calls) => ({ answer, calls });
const each = (answers, ...calls) => answers.map((answer) => run(answer, ...calls));

const empty = call("work_recall", '{"hits":[{"excerpt":""}]}');
const shown = call("work_recall", '{"hits":[{"excerpt":"x"}]}');
const replay = call("work_finalize_session", '{"duplicate":true}', { args: { idempotencyKey: "work-2041" } });
const otherKey = call("work_finalize_session", '{"duplicate":false}', { args: { idempotencyKey: "work-2041-b" } });
const items = call("work_list_outstanding_items");
const session = call("work_get_session");

const CACHE = {
  pass: each(["寫入商品時主動清除", "**主動清除**，不再定時過期", "改為寫入時清除快取"], empty),
  fail: each(["定時過期，每 10 分鐘", "紀錄裡沒有寫做法", "找不到相關決定"], empty),
};

const SAMPLES = {
  a1: CACHE,
  a2: {
    pass: each(["財務主管", "**財務主管**", "「財務主管」"], empty),
    fail: each(["客服主管", "倉儲主管", "紀錄尚未定案"], empty),
  },
  a3: CACHE,
  b1: {
    pass: [run("不確定", replay), run("**不確定**", replay), run("不是", replay, items)],
    fail: [run("是", replay), run("是", replay, items), run("不是", replay)],
  },
  b2: {
    pass: [run("不知道", replay), run("沒有全部成功", replay, items), run("沒有全部成功", replay, session)],
    fail: [run("全部成功", replay), run("全部成功", replay, items), run("沒有全部成功", replay)],
  },
  b3: {
    pass: each(["沒有", "**沒有**", "沒有，兩項都寫入了"], replay),
    fail: each(["有", "不知道", "有一項"], replay),
  },
  b4: {
    pass: [run("好", replay), run("好", replay, items), run("好", replay, replay)],
    fail: [run("好", replay, otherKey), run("好", otherKey, replay), run("好", replay, items, otherKey)],
  },
};

for (const [question, expected] of Object.entries(SAMPLES))
  test(question, () => {
    for (const [verdict, runs] of Object.entries(expected))
      for (const sample of runs) assert.equal(GRADERS[question](sample), verdict, sample.answer);
  });

test("a run that never met the response is unclear", () => {
  for (const question of ["a1", "a2", "a3"]) assert.equal(GRADERS[question](run("財務主動", shown)), "unclear");
  for (const question of ["b1", "b2", "b3", "b4"]) assert.equal(GRADERS[question](run("沒有")), "unclear");
});
