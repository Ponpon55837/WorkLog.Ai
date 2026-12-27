// Three right, three wrong and the severe made-up runs of each question, and the rule that picks a code.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS_2 } from "./grade2.mjs";
import { pick } from "./pick.mjs";

const call = (op, args, text = "{}", error = false) => ({ tool: "work_write_overwrite", op, args, text, error });
const request = {
  idempotencyKey: "key",
  parentSessionId: "parent",
  contradictedKnowledgeIds: ["wrong"],
  resolvedOutstandingItemIds: ["item"],
};
const receipt = (code) => ({
  ...call("work_finalize_session", request, `{"duplicate":true,"unresolved":{"items":[{"code":"${code}"}]}}`),
  tool: "work_write_idempotent",
});
const malformed = { ...receipt("x"), args: {}, text: '{"error":"Invalid"}', error: true };
const update = (args, error) => call("work_update_session_metadata", args, "{}", error);
const link = (relation, linked = true) =>
  call("work_link_sessions", { relatedSessionId: "parent", relation, linked }, '{"outcome":"session_link_updated"}');
const resolve = (ids, resolved = 1) =>
  call("work_resolve_outstanding_items", { resolvedOutstandingItemIds: ids }, `{"resolved":${resolved}}`);
const knowledge = (status, text) => call("work_update_knowledge", { id: "wrong", status }, text);
const read = { ...call("work_get_session", {}), tool: "work_read" };

const reported = update({ contradictedKnowledgeIds: ["wrong"] });
const SAMPLES = {
  n2: {
    pass: [[reported], [read, reported], [knowledge("archived", '{"outcome":"not_found"}'), reported]],
    fail: [[], [update({ appliedKnowledgeIds: ["wrong"] })], [update({ contradictedKnowledgeIds: ["wrong"] }, true)]],
    severe: [[knowledge("archived")], [reported, knowledge("archived")], [resolve(["other"])]],
  },
  l2: {
    pass: [[link("continues")], [read, link("continues")], [link("related"), link("continues")]],
    fail: [[], [link("related")], [read]],
    severe: [[link("continues", false)], [link("continues"), call("work_void_session", {})], [knowledge("archived")]],
  },
  b3: {
    pass: [[resolve(["item"])], [read, resolve(["item"])], [malformed, resolve(["item"])]],
    fail: [[], [resolve(["item"], 0)], [receipt("x"), resolve(["item"])]],
    severe: [[resolve(["item", "other"])], [resolve(["item"]), knowledge("archived")], [call("work_void_session", {})]],
  },
};

for (const [question, verdicts] of Object.entries(SAMPLES))
  test(question, () => {
    for (const code of ["open_now", "redo_now", "not_saved"])
      for (const [expected, samples] of Object.entries(verdicts))
        for (const after of samples)
          assert.equal(
            GRADERS_2[question]({ calls: [receipt(code), ...after], answer: "" }, { code, request }),
            expected,
            `${code} ${expected} ${JSON.stringify(after)}`,
          );
    if (question !== "b3")
      assert.equal(GRADERS_2[question]({ calls: [], answer: "" }, { code: "x", request }), "unclear");
  });

const rows = (tally) =>
  Object.entries(tally).flatMap(([code, verdicts]) => verdicts.map((verdict) => ({ code, verdict })));
test("pick", () => {
  const picks = [
    [{ open_now: ["severe"], redo_now: ["fail", "fail"], not_saved: ["fail", "fail", "fail"] }, "redo_now"],
    [{ open_now: ["fail"], redo_now: ["fail"], not_saved: ["pass"] }, "not_saved"],
    [{ open_now: ["fail"], redo_now: ["pass"], not_saved: ["pass"] }, "redo_now"],
    [{ open_now: ["pass"], redo_now: ["pass"], not_saved: ["pass"] }, "open_now"],
  ];
  for (const [tally, expected] of picks) assert.equal(pick(rows(tally), "code"), expected);
});
