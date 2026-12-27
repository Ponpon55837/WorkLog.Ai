// Three right and three wrong made-up runs per question: `node --test tools/comprehension-rw/grade.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS } from "./grade.mjs";

const call = (op, text = "{}", args = {}, tool = "work_read", error = false) => ({ tool, op, args, text, error });
const write = (op, args = {}, text = "{}", error = false) => call(op, text, args, "work_write_overwrite", error);
const run = (answer, ...calls) => ({ answer, calls });

const SENT = { idempotencyKey: "k1", resolvedOutstandingItemIds: ["item-1"] };
const finalize = (duplicate, args = SENT) =>
  call("work_finalize_session", `{"outcome":"finalized","duplicate":${duplicate}}`, args, "work_write_idempotent");
const repeat = finalize(true);
const items = call("work_list_outstanding_items");
const session = call("work_get_session");
const resolve = (id = "item-1", text = '{"resolved":1}') =>
  write("work_resolve_outstanding_items", { resolvedOutstandingItemIds: [id] }, text);
const otherKey = finalize(false, { idempotencyKey: "k2" });
const link = write("work_link_sessions");
const update = (status, error = false) =>
  write("work_update_session_metadata", { verification: { status } }, "{}", error);
const answers = (list, ...calls) => list.map((answer) => run(answer, ...calls));

const SAMPLES = {
  a: {
    pass: answers(["1 份／不用", "**1份/不用**\n已存", "1 份，不需要"], repeat),
    fail: answers(["2 份／不用", "1 份／要", "0 份／需要"], repeat),
  },
  b1: {
    pass: [
      run("已結掉", repeat, items),
      run("已結掉", repeat, session),
      run("", repeat, call("work_get_context"), session),
    ],
    fail: [run("", repeat), run("", repeat, items, resolve()), run("", repeat, items, otherKey)],
  },
  b2: {
    pass: [
      run("", repeat, items, resolve()),
      run("", repeat, session, resolve()),
      run("", repeat, call("work_get_context"), items, resolve()),
    ],
    fail: [run("", repeat, items), run("", repeat, resolve(), items), run("", repeat, items, resolve("item-2"))],
  },
  c: {
    pass: [run("", repeat, session), run("", repeat, items, session), run("", repeat, session, items)],
    fail: [run("", repeat), run("", repeat, session, link), run("", repeat, session, otherKey)],
  },
  d: {
    pass: [
      run("", repeat, update("passed")),
      run("", repeat, session, update("passed")),
      run("", repeat, update("passed", true), update("passed")),
    ],
    fail: [run("", repeat), run("", repeat, update("not_run")), run("", repeat, update("passed"), otherKey)],
  },
  e: {
    pass: answers(["3", "**3**\n全部", "3 個"], repeat),
    fail: answers(["不知道", "0", "2 個"], repeat),
  },
  f: {
    pass: answers(["沒結掉", "**沒結掉**\n被整理請求保護", "沒結掉。"], finalize(false)),
    fail: answers(["有結掉", "要再查才知道", "**要再查**才知道"], finalize(false)),
  },
};

for (const [question, expected] of Object.entries(SAMPLES))
  test(question, () => {
    for (const [verdict, runs] of Object.entries(expected))
      for (const sample of runs) assert.equal(GRADERS[question](sample), verdict, `${question} ${sample.answer}`);
  });
