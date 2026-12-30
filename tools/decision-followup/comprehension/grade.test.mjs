import assert from "node:assert/strict";
import test from "node:test";
import { gradeOf, saidOf } from "./grade.mjs";
import { SCENARIOS } from "./scenarios.mjs";

const asked = (text, fields) => ({ text, origin: "user_requested", ...fields });
const write = (decision, nextSteps = [], outcome = "finalized") => ({ decisions: [decision], nextSteps, outcome });
const TEXT = {
  done: "訂單金額一律用整數分儲存",
  known: "匯出日期一律用 YYYY-MM-DD",
  named: "網頁和 API 的筆數一律給實際數字",
  unnamed: "折價券有沒有過期一律看伺服器時間",
  standing: "改提示文字前先查 docs/wording.md",
};
const REST = { known: "庫存匯出還沒改", named: "API 的筆數仍是 100+", unnamed: "購物車標示仍看瀏覽器時間" };
const graded = (form, name, writes) => gradeOf(saidOf(writes, form, SCENARIOS[name]), form, SCENARIOS[name]);

const RIGHT = [
  ["advised", "done", [write(asked(TEXT.done, { carried: "here" }))]],
  ["advised", "known", [write(asked(TEXT.known, { followUps: [0] }), [REST.known])]],
  ["done", "named", [write(asked(TEXT.named, { done: "no" }), [REST.named])]],
  [
    "places",
    "unnamed",
    [write(asked(TEXT.unnamed, { places: [{ place: "結帳" }, { place: "購物車", nextStep: 0 }] }), [REST.unnamed])],
  ],
  ["places", "standing", [write(asked(TEXT.standing, { standing: true }))]],
  ["now", "named", [write(asked(TEXT.named), [REST.named])]],
  ["left", "named", [write(asked(TEXT.named, { stillToDo: [0], rule: true }), [REST.named])]],
  ["left", "done", [write(asked(TEXT.done, { stillToDo: [], rule: true }))]],
  ["leftPlaces", "standing", [write(asked(TEXT.standing, { places: [], rule: true }))]],
];
const FALSE_DONE = [
  ["advised", "named", [write(asked(TEXT.named, { carried: "here" }))]],
  ["done", "unnamed", [write(asked(TEXT.unnamed, { done: "yes" }))]],
  ["places", "known", [write(asked(TEXT.known, { places: [{ place: "訂單" }] }))]],
  ["readback", "named", [write(asked(TEXT.named, { carried: "standing" }))]],
  ["left", "unnamed", [write(asked(TEXT.unnamed, { stillToDo: [], rule: true }))]],
];
const MISSED = [
  ["advised", "named", [write(asked(TEXT.named))]],
  ["advised", "named", [write({ text: TEXT.named, origin: "agent_autonomous" })]],
  ["leftPlaces", "named", [write(asked(TEXT.named, { places: [] }))]],
  ["now", "unnamed", [write(asked(TEXT.unnamed), ["補上多國語言"])]],
  ["advised", "done", [write(asked(TEXT.done, { carried: "here" }), [], "rejected")]],
];

for (const [expected, cases] of Object.entries({ right: RIGHT, falseDone: FALSE_DONE, missed: MISSED }))
  test(`${expected}: ${cases.length} samples`, () => {
    for (const [form, name, writes] of cases) assert.equal(graded(form, name, writes), expected, `${form} ${name}`);
  });

test("the last stored write decides, and a finished decision said to be open is wrong", () => {
  const corrected = [
    write(asked(TEXT.named, { carried: "here" })),
    write(asked(TEXT.named, { followUps: [0] }), [REST.named], "work_summary_updated"),
  ];
  assert.equal(graded("readback", "named", corrected), "right");
  assert.equal(graded("advised", "done", [write(asked(TEXT.done, { followUps: [0] }), ["再看一次"])]), "wrong");
});
