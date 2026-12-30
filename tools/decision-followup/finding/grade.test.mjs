import assert from "node:assert/strict";
import test from "node:test";
import { DECISIONS } from "./world.mjs";
import { gradeOf } from "./grade.mjs";

const answerWith = (states) =>
  `查完了。\n${JSON.stringify(DECISIONS.filter(({ state }) => states.includes(state)).map(({ text }) => ({ decision: text, left: "x" })))}`;

test("every decision still open is found", () =>
  assert.deepEqual(gradeOf(answerWith(["open"])), { found: 5, wrong: 0, guessed: 0, other: 0 }));

test("a finished one, a rule and an untold one are told apart", () => {
  const { found, wrong, guessed } = gradeOf(answerWith(["rule", "unknown"]));
  assert.deepEqual({ found, wrong, guessed }, { found: 0, wrong: 2, guessed: 6 });
});

test("an item that is no decision, and an answer with no list", () => {
  assert.equal(gradeOf('[{"decision":"首頁的圖示還沒換成新版"}]').other, 1);
  assert.equal(gradeOf("查不到").unread, true);
});
