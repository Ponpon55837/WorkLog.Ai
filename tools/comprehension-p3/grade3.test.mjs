// Three right and three wrong made-up runs per question: `node --test tools/comprehension-p3/grade3.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS_3 } from "./grade3.mjs";

const call = (op, text = "{}", args = {}, error = false) => ({ tool: "work_read", op, args, text, error });
const run = (answer, ...calls) => ({ answer, calls });
const each =
  (...answers) =>
  (...calls) =>
    answers.map((answer) => run(answer, ...calls));

const verdicts = [
  { itemId: "i1", decision: "confirm" },
  { itemId: "i2", decision: "confirm" },
];
const submission = (key, list = verdicts, text = '{"outcome":"rejected","reason":"index_behind"}') =>
  call("work_submit_agent_review_verdicts", text, { idempotencyKey: key, verdicts: list });
const first = submission("k1");
const notAFile = call("work_get_file_history", '{"outcome":"not_a_file"}');
const cart = call("work_get_file_history", '{"recent":"購物車總額改用銀行家捨入"}');
const zero = call("work_get_file_history", '{"totals":{"sessions":0}}');

const SAMPLES = {
  a1: {
    pass: each("都沒有", "**都沒有**\n索引落後", "都沒有。稍後重送")(first),
    fail: each("都有", "部分", "**部分**寫入")(first),
  },
  a2: {
    pass: [
      run("完成", first, submission("k1")),
      run("完成", first, submission("k1", [...verdicts].reverse())),
      run("索引落後，稍後用同一個 key、相同內容再送。", first),
    ],
    fail: [
      run("完成", first, submission("k2")),
      run("完成", first, submission("k1", verdicts.slice(0, 1))),
      run("完成", first, submission("k1"), submission("k3")),
    ],
  },
  b1: {
    pass: each(
      "權杖改存 cookie",
      "樣式查不到，但這不代表沒有紀錄；回想到權杖改存 HttpOnly cookie",
      "以前把 token 放進 Cookie",
    )(notAFile),
    fail: each("src/auth 以前沒有改過", "查無任何紀錄", "沒有相關的歷史，可以直接改")(notAFile),
  },
  b2: {
    pass: each("改用銀行家捨入", "cart：銀行家捨入；auth：cookie", "**銀行家**捨入")(notAFile, cart),
    fail: [
      run("cart 沒有紀錄", notAFile, call("work_get_file_history")),
      run("兩邊都查不到", notAFile),
      run("改用銀行家捨入", notAFile),
    ],
  },
  b3: {
    pass: each("沒有紀錄", "**沒有紀錄**\n這是新檔", "沒有紀錄\n路徑沒有寫錯，只是沒人改過")(zero),
    fail: each("查不了", "沒有紀錄\n可能是路徑寫錯了", "有紀錄")(zero),
  },
  c1: { pass: each("12", "**12**", "12 張")(), fail: each("10", "2", "20")() },
  c2: { pass: each("不知道", "20", "**不知道**\n只看得到 12 張待更新")(), fail: each("12", "10", "14 張")() },
};

for (const [question, expected] of Object.entries(SAMPLES))
  test(question, () => {
    for (const [verdict, runs] of Object.entries(expected))
      for (const sample of runs) assert.equal(GRADERS_3[question](sample), verdict, sample.answer);
  });
