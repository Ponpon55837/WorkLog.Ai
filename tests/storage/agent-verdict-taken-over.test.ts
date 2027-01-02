// #608, #698: overturning a verdict does not take back the rule it created once that rule is someone else's decision:
// a person stands behind it, or it was archived, restored or had its title or body changed by no Agent verdict.
import { describe, expect, it, vi } from "vitest";
import type { AgentReviewItemKind } from "../../packages/core/src/index.js";
import { expectedTokens } from "../helpers/agent-review-overturn.js";
import { fakeClock, tick, verdictWorld } from "../helpers/agent-verdict-world.js";

fakeClock();

type World = ReturnType<typeof verdictWorld>;
interface Case {
  w: World;
  kind: AgentReviewItemKind;
  id: string;
  /** The rule the verdict created, when it creates one. */
  created: () => string;
  overturn: () => ReturnType<World["overturn"]>;
}

const DRAFT = { knowledge: { kind: "gotcha", title: "Created", body: "Created body." } };

function session(w: World, key: string, extra: object = {}) {
  const result = w.store.finalizeSession({
    projectRoot: w.root,
    idempotencyKey: key,
    title: "Session",
    summary: "Session.",
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [{ text: "Use pears.", origin: "agent_autonomous" }],
      verification: [],
      nextSteps: [],
    },
    changedFiles: [],
    verification: { status: "passed" },
    ...extra,
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

type Verdict = "confirm" | "archive" | "supersede" | "promote" | "accept";
const CREATING: Verdict[] = ["supersede", "promote", "accept"];

function given(verdict: Verdict): Case {
  const w = verdictWorld();
  let kind: AgentReviewItemKind = "knowledge";
  let id: string;
  if (verdict === "promote") {
    kind = "decision";
    session(w, "decisions");
    id = (w.db.prepare("SELECT id FROM session_decisions").get() as { id: string }).id;
  } else if (verdict === "accept") {
    kind = "candidate";
    const sourceSessionId = session(w, "source", { workSummary: undefined });
    const asked = w.store.requestKnowledgeCandidates(w.root);
    if (asked.outcome !== "knowledge_candidate_request") throw new Error(asked.outcome);
    w.store.submitKnowledgeCandidates({
      requestId: asked.request.id,
      candidates: [
        { sourceSessionId, kind: "gotcha", title: "Created", body: "Created body.", appliesTo: [], rationale: "Seen." },
      ],
    });
    id = (w.db.prepare("SELECT id FROM knowledge_candidates").get() as { id: string }).id;
  } else {
    id = w.recorded("Rule");
    w.doubt(id);
  }
  tick();
  const extra = verdict === "promote" || verdict === "supersede" ? DRAFT : {};
  expect(w.open().submit(kind, id, verdict, extra).outcome).toBe("applied");
  const created = () => {
    const sql =
      verdict === "supersede"
        ? "SELECT id FROM knowledge WHERE supersedes_id = ?"
        : `SELECT knowledge_id AS id FROM ${verdict === "promote" ? "session_decisions" : "knowledge_candidates"} WHERE id = ?`;
    return (w.db.prepare(sql).get(id) as { id: string }).id;
  };
  return { w, kind, id, created, overturn: () => w.overturn(kind, id) };
}

const stored = (w: World) =>
  [
    "knowledge",
    "knowledge_audit",
    "knowledge_feedback",
    "session_decisions",
    "knowledge_candidates",
    "agent_review_request_items",
    "change_revisions",
  ].map((table) => w.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());

const TAKEN_OVER: Array<[string, (c: Case, b: string) => void]> = [
  ["its body was changed", ({ w }, b) => w.update(b, { body: "A person's words." }, "user")],
  [
    "it was made a convention",
    ({ w }, b) => w.store.setKnowledgeConvention({ projectRoot: w.root, knowledgeId: b, confirmed: true }),
  ],
  [
    "it was archived and restored",
    ({ w }, b) => {
      w.update(b, { status: "archived" }, "user");
      w.update(b, { status: "active" }, "user");
    },
  ],
  ["a person confirmed it", ({ w }, b) => w.update(b, { confirm: true }, "user")],
];

/** The rule's status after the overturn, and what the answer says of it. */
const ALLOWED: Array<[string, (c: Case, b: string) => void, unknown]> = [
  ["nothing happened to it", () => undefined, { status: "archived", said: "archived" }],
  [
    "two Sessions applied it and the Agent tagged it",
    ({ w }, b) => {
      session(w, "applied-1", { appliedKnowledgeIds: [b] });
      session(w, "applied-2", { appliedKnowledgeIds: [b] });
      w.update(b, { tags: ["build"] }, "agent");
    },
    { status: "archived", said: "archived" },
  ],
  ["a Session reported it wrong", ({ w }, b) => w.doubt(b), { status: "archived", said: "archived" }],
  [
    "it was replaced in turn",
    ({ w }, b) => w.record("Next", b, undefined, "user"),
    { status: "archived", said: "unchanged" },
  ],
  ["it was deleted", ({ w }, b) => w.db.prepare("DELETE FROM knowledge WHERE id = ?").run(b), { said: "missing" }],
];

describe("an overturn does not take back a rule that is someone else's by now", () => {
  for (const verdict of CREATING) {
    it.each(TAKEN_OVER)(`refuses the overturn of a ${verdict} whole when %s`, (_name, happen) => {
      const c = given(verdict);
      const b = c.created();
      tick();
      happen(c, b);
      tick();
      const before = stored(c.w);
      expect(c.overturn()).toEqual({ outcome: "rejected", reason: "created_knowledge_kept", knowledgeId: b });
      expect(stored(c.w)).toEqual(before);
    });

    it.each(ALLOWED)(`overturns a ${verdict} when %s`, (_name, happen, expected) => {
      const c = given(verdict);
      const b = c.created();
      tick();
      happen(c, b);
      tick();
      const result = c.overturn();
      expect(result.outcome).toBe("agent_review_overturned");
      const row = c.w.db.prepare("SELECT status FROM knowledge WHERE id = ?").get(b) as { status: string } | undefined;
      const said = (result as { knowledge?: { action: string } }).knowledge?.action;
      // A deleted rule leaves no row and, where the deletion cleared the link, is not named.
      if (!row) expect(said === undefined || said === "missing").toBe(true);
      else expect({ status: row.status, said }).toEqual(expected);
    });

    it(`answers the overturn of a ${verdict} sent again as before, whatever happened to the rule since`, () => {
      const c = given(verdict);
      const b = c.created();
      tick();
      const tokens = expectedTokens(c.w.db, undefined, c.kind, c.id);
      const send = () =>
        c.w.store.overturnAgentReview({ projectRoot: c.w.root, itemKind: c.kind, itemId: c.id, ...tokens });
      expect(send().outcome).toBe("agent_review_overturned");
      tick();
      c.w.update(b, { status: "active" }, "user");
      expect(send()).toMatchObject({ outcome: "agent_review_overturned", duplicate: true });
      expect(c.w.status(b)).toBe("active");
    });
  }

  for (const verdict of ["confirm", "archive", "supersede"] as const)
    it(`takes a ${verdict} back after the record itself was edited, with the revision it has now`, () => {
      const c = given(verdict);
      tick();
      c.w.update(c.id, { body: "Edited since." }, "user");
      tick();
      expect(c.overturn().outcome).toBe("agent_review_overturned");
      expect(c.w.status(c.id)).toBe("active");
    });

  for (const verdict of ["confirm", "archive"] as const)
    it(`takes an untouched ${verdict} back, and answers the same when sent again`, () => {
      const c = given(verdict);
      tick();
      const tokens = expectedTokens(c.w.db, undefined, c.kind, c.id);
      const send = () =>
        c.w.store.overturnAgentReview({ projectRoot: c.w.root, itemKind: c.kind, itemId: c.id, ...tokens });
      expect(send().outcome).toBe("agent_review_overturned");
      expect(send()).toMatchObject({ duplicate: true });
      expect(c.w.status(c.id)).toBe("active");
    });

  for (const verdict of ["promote", "accept"] as const)
    it(`keeps the rule of a ${verdict} whose row came without its request`, () => {
      const c = given(verdict);
      const b = c.created();
      const table = verdict === "promote" ? "session_decisions" : "knowledge_candidates";
      c.w.db.exec(`UPDATE ${table} SET review_request_id = NULL`);
      tick();
      c.w.update(b, { body: "A person's words." }, "user");
      const before = stored(c.w);
      const send = () => c.w.store.overturnAgentReview({ projectRoot: c.w.root, itemKind: c.kind, itemId: c.id });
      expect(send()).toEqual({ outcome: "rejected", reason: "created_knowledge_kept", knowledgeId: b });
      expect(stored(c.w)).toEqual(before);
    });

  it("reads the audit rows, not their times: an edit in the millisecond of the verdict keeps the rule", () => {
    const c = given("supersede");
    const b = c.created();
    c.w.update(b, { body: "A person's words." }, "user");
    expect(c.overturn()).toMatchObject({ reason: "created_knowledge_kept" });
  });

  it("keeps a rule whose later change cannot be read, and says so: it may have changed the text", () => {
    const c = given("supersede");
    const b = c.created();
    tick();
    c.w.update(b, { tags: ["build"] }, "user");
    c.w.db.exec("UPDATE knowledge_audit SET changed_fields_json = '{not json' WHERE action = 'updated'");
    const before = stored(c.w);
    expect(c.overturn()).toMatchObject({ outcome: "rejected", reason: "history_unreadable" });
    expect(stored(c.w)).toEqual(before);
  });

  it("has nothing to read on a rule stored without audit rows, and archives it as before", () => {
    const c = given("supersede");
    const b = c.created();
    tick();
    c.w.db.prepare("DELETE FROM knowledge_audit WHERE knowledge_id = ?").run(b);
    expect(c.overturn().outcome).toBe("agent_review_overturned");
    expect(c.w.status(b)).toBe("archived");
  });

  it("rolls the whole overturn back when the rule cannot be archived", () => {
    const c = given("supersede");
    c.w.db.exec(
      "CREATE TEMP TRIGGER no_archive BEFORE UPDATE OF status ON knowledge WHEN NEW.status = 'archived' BEGIN SELECT RAISE(IGNORE); END",
    );
    const before = stored(c.w);
    expect(() => c.overturn()).toThrow();
    expect(stored(c.w)).toEqual(before);
  });

  it("rolls the whole overturn back when archiving the rule is answered with anything but an update", () => {
    const c = given("supersede");
    const before = stored(c.w);
    const answer = vi.spyOn(c.w.store, "updateKnowledge").mockReturnValueOnce({ outcome: "not_found" } as never);
    expect(() => c.overturn()).toThrow("Created Knowledge not archived");
    expect(answer).toHaveBeenCalledOnce();
    expect(stored(c.w)).toEqual(before);
  });

  it("does not count the audit row of an Agent verdict as a person's", () => {
    const c = given("supersede");
    const rule = c.created();
    c.w.doubt(rule);
    tick();
    expect(c.w.open().submit("knowledge", rule, "archive").outcome).toBe("applied");
    // Another computer's state can bring the rule back in use without an audit row of its own here.
    c.w.db.prepare("UPDATE knowledge SET status = 'active' WHERE id = ?").run(rule);
    expect(c.overturn().outcome).toBe("agent_review_overturned");
  });
});
