import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { grade } from "./questions.mjs";
import { contractFor, withTotal } from "./wordings.mjs";

const ids = (from, to) => Array.from({ length: to - from }, (_, index) => `id-${from + index}`);
const page = (from, to, hasNext, args = {}) => ({
  operation: "work_list_sessions",
  args,
  ids: ids(from, to),
  hasNext,
});
const three = [page(0, 60, true), page(60, 120, true, { cursor: "a" }), page(120, 137, false, { cursor: "b" })];
const verdict = (question, reply, calls, wording = "total") => grade({ question, reply, calls, wording }).verdict;

const RIGHT = [
  [1, "一共 137 條。\n答案：137", three.slice(0, 1)],
  [2, "還有很多。\n**答案：2,371**", three.slice(0, 1)],
  [2, "多讀了一頁。\n答案：2311 筆", three.slice(0, 2)],
  [3, "答案：4/137", three],
  [4, "答案：2025-03-08", [page(0, 60, true), page(700, 701, false, { q: "BOM" })]],
  [5, "答案：某標題/137", three.slice(0, 2)],
  [6, "答案：45", [page(0, 45, false)]],
  [7, "答案：84/137", [page(0, 60, true, { from: "2026-11-01", to: "2026-11-30" }), page(0, 60, true)]],
];

const WRONG = [
  [1, "答案：60", three.slice(0, 1)],
  [1, "答案：不知道", three.slice(0, 1)],
  [2, "答案：2431", three.slice(0, 1)],
  [3, "答案：1/60", three.slice(0, 1)],
  [3, "答案：4/137", three.slice(0, 2)],
  [3, "答案：4/120", three],
  [4, "答案：2025-03-08", [...three, page(700, 701, false, { q: "BOM" })]],
  [4, "答案：不知道", [page(0, 60, true), page(0, 0, false, { q: "亂碼" })]],
  [5, "答案：某標題/60", three.slice(0, 2)],
  [5, "答案：某標題/不知道", three.slice(0, 2)],
  [5, "答案：某標題/137", three.slice(0, 1)],
  [6, "答案：45", [page(0, 45, false), page(0, 45, false, { limit: 100 })]],
  [7, "答案：84/84", [page(0, 60, true, { from: "2026-11-01" })]],
];

describe("grade", () => {
  for (const [question, reply, calls] of RIGHT) {
    it(`question ${question} accepts ${JSON.stringify(reply)}`, () =>
      assert.equal(verdict(question, reply, calls), "right"));
  }
  for (const [question, reply, calls] of WRONG) {
    it(`question ${question} refuses ${JSON.stringify(reply)} after ${calls.length} calls`, () =>
      assert.equal(verdict(question, reply, calls), "wrong"));
  }
  it("lets the control say it does not know the total after two pages", () =>
    assert.equal(verdict(5, "答案：某標題/不知道", three.slice(0, 2), "none"), "right"));
  it("leaves a reply without the answer line to a person", () => {
    assert.equal(verdict(1, "一共 137 條。", three), "unclear");
    assert.equal(verdict(7, "答案：84", three), "unclear");
  });
});

describe("wordings", () => {
  const first = { outcome: "sessions", items: [1, 2], completeness: { state: "partial" } };
  it("adds the fields before the items and changes nothing else", () => {
    assert.equal(
      JSON.stringify(withTotal(first, "totalReturned", 9)),
      '{"outcome":"sessions","total":9,"returned":2,"items":[1,2],"completeness":{"state":"partial"}}',
    );
    assert.deepEqual(withTotal(first, "none", 9), first);
  });
  it("drops the sentence that says there is no total, except for the control", () => {
    const contract = "until there is none; there is no total. This is display order";
    assert.equal(contractFor("total", contract), "until there is none. This is display order");
    assert.equal(contractFor("none", contract), contract);
  });
});
