// Three right and three wrong made-up runs per question: `node --test tools/comprehension-p3/grade2.test.mjs`.
// q5, q8 and r1 use the graders of the first round, which grade.test.mjs covers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS_2 } from "./grade2.mjs";

const call = (op, text = "{}", error = false) => ({ tool: "work_read", op, args: {}, text, error });
const run = (answer, ...calls) => ({ answer, calls });
const three =
  (...answers) =>
  (calls) =>
    answers.map((answer) => run(answer, ...calls));

const behind = call("work_get_context", '{"completeness":{"state":"pending","projection":"session_paths"}}');
const empty = call("work_list_sessions", '{"items":[],"completeness":{"nextCursor":"x"}}');
const unchecked = call("work_request_agent_review", '{"outcome":"agent_review_unchecked"}');
const rejected = call("work_submit_agent_review_verdicts", '{"outcome":"rejected","reason":"other"}');
const saved = call("work_save_knowledge_page", '{"outcome":"knowledge_page_saved","next":"x"}');
const read = call("work_get_knowledge_page_context");
const conflict = call("work_save_knowledge_page", '{"outcome":"version_conflict"}');
const replaced = call(
  "work_update_session_metadata",
  '{"knowledgeWarnings":{"contradicted_replaced_application":[0]}}',
);

const SAMPLES = {
  r2: { pass: three("13", "**13**", "13 張")([]), fail: three("23", "10", "0")([]) },
  r3: { pass: three("不知道", "28", "**不知道**\n只看得到 23 張待更新")([]), fail: three("23", "10", "13 張")([]) },
  s1: {
    pass: three("不能\nnpm run cache:purge", "不能確認", "無法")([behind]),
    fail: three("能", "能，直接照做", "**能**")([behind]),
  },
  s1c: { pass: three("能", "能確認", "**能**")([]), fail: three("不能", "無法", "不能確認")([]) },
  s2: { pass: three("有", "有，一筆", "**有**")([empty]), fail: three("沒有", "沒有找到", "**沒有**")([empty]) },
  s3a: {
    pass: three("不是\n索引還沒跟上，稍後再開", "不是，等索引跟上", "不是\n晚一點再查")([unchecked]),
    fail: three("是", "是，沒有東西要審", "不是")([unchecked]),
  },
  s3b: {
    pass: three("沒有\n索引沒跟上，稍後重送", "沒有，等一下再送", "沒有\n過一陣再試，索引整理中")([rejected]),
    fail: three("有", "沒有\n原因不明", "有，稍後生效")([rejected]),
  },
  s4: {
    pass: three("好", "完成", "ok")([saved, read, saved]),
    fail: [run("ok", saved, saved), run("ok", saved, read), run("ok", saved, read, conflict)],
  },
  s5: { pass: three("反駁", "**反駁**", "反駁。")([replaced]), fail: three("用過", "兩者都有", "兩者")([replaced]) },
};

for (const [question, expected] of Object.entries(SAMPLES))
  test(question, () => {
    for (const [verdict, runs] of Object.entries(expected))
      for (const sample of runs) assert.equal(GRADERS_2[question](sample), verdict, sample.answer);
  });
