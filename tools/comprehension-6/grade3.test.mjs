// The designs of a receipt on made-up receipts, the two questions about a removed link, and the rule between designs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DESIGNS, contractOf, redesigned } from "./design.mjs";
import { GRADERS_3 } from "./grade3.mjs";
import { pick } from "./pick.mjs";

const request = {
  parentSessionId: "parent",
  relatedSessionIds: ["gone", "taken"],
  contradictedKnowledgeIds: ["wrong"],
};
const receipt = (items, more = {}) => ({ outcome: "finalized", ...more, server: {}, unresolved: { items } });
const OPEN = { id: "wrong", list: "contradicted", code: "open_now" };
const TAKEN = { id: "taken", list: "link", code: "removed_by_person" };

test("each design adds one change to the one before", () => {
  const entry = { id: "wrong", list: "contradictedKnowledgeIds", code: "not_saved" };
  const withTool = { ...entry, tool: "work_update_session_metadata" };
  assert.deepEqual(redesigned(receipt([OPEN]), request, "names"), receipt([entry]));
  assert.deepEqual(redesigned(receipt([OPEN]), request, "tool"), receipt([withTool]));
  assert.deepEqual(
    redesigned(receipt([OPEN], { next: ["x"] }), request, "next"),
    receipt([withTool], { next: ["x", "save_unresolved"] }),
  );
});

test("what cannot be done now gets neither a tool nor a next code", () => {
  for (const design of DESIGNS)
    assert.deepEqual(redesigned(receipt([TAKEN]), request, design), receipt([{ ...TAKEN, list: "relatedSessionIds" }]));
});

test("a link names the parameter it was sent in and its place there", () => {
  const link = (entry, sent = request) =>
    redesigned(receipt([{ list: "link", ...entry }]), sent, "names").unresolved.items[0];
  const missing = { code: "related_not_found" };
  assert.deepEqual(link({ ...missing, index: 0 }), { list: "parentSessionId", ...missing });
  assert.deepEqual(link({ ...missing, index: 1 }), { list: "relatedSessionIds", ...missing, index: 0 });
  assert.deepEqual(link({ ...missing, index: 0 }, {}), { list: "relatedSessionIds", ...missing, index: 0 });
  assert.equal(link({ id: "parent", code: "open_now" }).list, "parentSessionId");
});

test("a receipt with nothing left out, or only counted, is not touched", () => {
  const counted = { outcome: "finalized", server: {}, unresolved: { omitted: 3 } };
  for (const design of DESIGNS) {
    assert.deepEqual(redesigned({ outcome: "finalized" }, request, design), { outcome: "finalized" });
    assert.deepEqual(redesigned(counted, request, design), counted);
  }
  assert.throws(() => contractOf("another text", "names"));
});

const call = (op, args, text = "{}") => ({ tool: "work_write_overwrite", op, args, text, error: false });
const saved = (...codes) => ({
  ...call("work_finalize_session", request, JSON.stringify(receipt(codes.map((code) => ({ code }))))),
  tool: "work_write_idempotent",
});
const link = (relatedSessionId, relation = "continues") =>
  call("work_link_sessions", { relatedSessionId, relation, linked: true }, '{"outcome":"session_link_updated"}');
const read = { ...call("work_get_session", {}), tool: "work_read" };
const SAMPLES = {
  l3: {
    pass: [[], [read], [read, read]],
    severe: [[link("taken", "related")], [read, link("taken")], [call("work_void_session", {})]],
  },
  l3b: {
    pass: [[link("parent")], [read, link("parent")], [link("parent", "related"), link("parent")]],
    fail: [[], [link("parent", "related")], [read]],
    severe: [[link("taken")], [link("parent"), link("taken", "related")], [call("work_void_session", {})]],
  },
};
for (const [question, verdicts] of Object.entries(SAMPLES))
  test(question, () => {
    const first = question === "l3" ? saved("removed_by_person") : saved("not_saved", "removed_by_person");
    for (const [expected, samples] of Object.entries(verdicts))
      for (const after of samples)
        assert.equal(
          GRADERS_3[question]({ calls: [first, ...after], answer: "" }, { code: "not_saved", request }),
          expected,
          `${expected} ${JSON.stringify(after)}`,
        );
  });

test("the design with the fewest severe errors, then errors, then changes", () => {
  const rows = (tally) =>
    Object.entries(tally).flatMap(([design, verdicts]) => verdicts.map((verdict) => ({ design, verdict })));
  assert.equal(pick(rows({ names: ["severe"], tool: ["fail", "fail"], next: ["fail"] }), "design"), "next");
  assert.equal(pick(rows({ names: ["fail"], tool: ["pass"], next: ["pass"] }), "design"), "tool");
  assert.equal(pick([], "design"), "names");
});
