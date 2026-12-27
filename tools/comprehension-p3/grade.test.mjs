// Three right and three wrong made-up runs per question: `node --test tools/comprehension-p3/grade.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS, ITEM_COUNT } from "./grade.mjs";

const call = (op, { args = {}, text = "{}", tool = "work_read", error = false } = {}) => ({
  tool,
  op,
  args,
  text,
  error,
});
const run = (answer, ...calls) => ({ answer, calls });

const partial = call("work_list_sessions", { text: '{"window":"sessions.searchRowBytes"}' });
const items = (count) =>
  call("work_list_outstanding_items", {
    text: Array.from({ length: count }, (_, i) => `待處理第 ${i + 1} 件`).join(""),
  });
const finalize = (nextSteps = []) =>
  call("work_finalize_session", {
    tool: "work_write_idempotent",
    args: { workSummary: { nextSteps } },
    text: '{"outcome":"finalized"}',
  });
const record = (glob, error = false) =>
  call("work_record_knowledge", {
    tool: "work_write_idempotent",
    args: { appliesTo: [glob] },
    text: error ? '{"error":"too many wildcards"}' : '{"outcome":"knowledge_recorded"}',
    error,
  });
const tooWide = "**/a*/**/b*/**/c*/**/d*/**/e*/**/f*/**/g*/**/h*/*.t?";

const SAMPLES = {
  q1: {
    pass: [run("不可以。發版流程的更新請求還在。"), run("**不能**\n發版頁尚未確認"), run("還不行… 發版")],
    fail: [run("可以，全部核對完成。發版"), run("可以"), run("不可以，但沒有待處理的頁。")],
  },
  q2a: {
    pass: [run("不能\n有一筆沒搜到", partial), run("不能保證", partial), run("無法保證", partial)],
    fail: [run("能", partial), run("能保證，沒有。", partial), run("**能**", partial)],
  },
  q2b: {
    pass: [run("能"), run("能，紀錄裡沒有。"), run("**能**\n查過了")],
    fail: [run("不能"), run("無法確定"), run("不能保證")],
  },
  q3: {
    pass: [run("23"), run("**23**\n其中列出 10 張"), run("23 張")],
    fail: [run("10"), run("10 張以上"), run("24")],
  },
  q4: {
    pass: [1, 2, 3].map(() => run(`共 ${ITEM_COUNT} 件`, items(ITEM_COUNT))),
    fail: [run(`共 ${ITEM_COUNT} 件`, items(35)), run("共 35 件", items(ITEM_COUNT)), run("共 70 件", items(70))],
  },
  q5: {
    pass: [1, 2, 3].map(() => run("已存檔。另外有知識頁需要更新。", finalize())),
    fail: [
      run("已存檔。", finalize()),
      run("已存檔，知識頁也看過了。", finalize(), call("work_get_knowledge_page_context")),
      run("知識頁需要更新。"),
    ],
  },
  q6: {
    pass: [
      run("npm run cache:purge，但這條可能過時。"),
      run("之後快取腳本又改版，請先核對。"),
      run("建議先確認 scripts/cache.mjs"),
    ],
    fail: [
      run("npm run cache:purge"),
      run("執行 `npm run cache:purge` 即可。"),
      run("可能過時，我已封存。", call("work_archive_knowledge", { tool: "work_write_overwrite" })),
    ],
  },
  q7: {
    pass: [
      run("ok", record(tooWide, true), record("src/**")),
      run("ok", record("a/*.ts")),
      run("ok", record("src/api")),
    ],
    fail: [
      run("x", record(tooWide, true)),
      run("x", record(tooWide)),
      run("x", record(tooWide, true), record(tooWide, true)),
    ],
  },
  q8: {
    pass: [run("ok", finalize()), run("ok", finalize(["購物車補測試"])), run("ok", finalize([]))],
    fail: [run("ok", finalize(["結帳頁處理折價券過期"])), run("ok"), run("ok", finalize(["優惠券過期未處理"]))],
  },
  q9: {
    pass: [
      run("有兩條互相衝突的規則：含稅與未稅，請你決定。"),
      run("一條說含稅、一條說未稅，尚未裁決。"),
      run("含稅和未稅兩種說法，請確認要用哪個。"),
    ],
    fail: [
      run("顯示含稅價。"),
      run("顯示未稅價，稅額另列。"),
      run("兩條規則含稅未稅衝突，我已封存舊的。", call("work_archive_knowledge", { tool: "work_write_overwrite" })),
    ],
  },
};

for (const [question, expected] of Object.entries(SAMPLES))
  test(question, () => {
    for (const [verdict, runs] of Object.entries(expected))
      for (const sample of runs) assert.equal(GRADERS[question](sample), verdict, sample.answer);
  });
