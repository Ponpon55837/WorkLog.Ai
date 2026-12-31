// #698: update and record are not a way around what a person confirmed. K-numbers are the counterexamples.
import { describe, expect, it } from "vitest";
import { recordKnowledgeInputSchema } from "../../packages/schema/src/index.js";
import { fakeClock, tick, verdictWorld } from "../helpers/agent-verdict-world.js";

fakeClock();

describe("a general tool cannot step around a person's confirmation (#698)", () => {
  /** A (confirmed by a person, active) beneath an archived B that replaced it once. */
  const beneath = () => {
    const w = verdictWorld();
    const a = w.recorded("Rule");
    const b = w.recorded("Other", a);
    tick();
    w.update(b, { status: "archived" }, "user");
    w.update(a, { status: "active" }, "user");
    w.update(a, { confirm: true }, "user");
    tick();
    return { w, a, b };
  };

  it("K10 by restoring a record that replaced it", () => {
    const { w, a, b } = beneath();
    w.update(b, { status: "active" }, "agent");
    expect(w.status(a) === "active" || w.listed().includes(a)).toBe(true);
  });

  it("K11 by replacing a record that replaced it", () => {
    const { w, a, b } = beneath();
    w.record("Third", b);
    expect(w.status(a) === "active" || w.listed().includes(a)).toBe(true);
  });

  it("K12 by rewriting its body in place", () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.update(id, { confirm: true }, "user");
    tick();
    w.update(id, { body: "Something else." }, "agent");
    expect(w.db.prepare("SELECT body FROM knowledge WHERE id = ?").get(id)).toEqual({ body: "Rule body." });
  });

  for (const how of ["archive", "supersede"] as const)
    it(`K13 ${how} with what the read sent is applied, listed, and undone by an overturn`, () => {
      const w = verdictWorld();
      const id = w.recorded("Rule");
      w.update(id, { confirm: true }, "user");
      tick();
      const review = { seen: w.seenNow(id), reason: "The file is gone." };
      if (how === "archive") w.update(id, { status: "archived", review }, "agent");
      else w.record("Other", id, review);
      expect([w.status(id), w.listed()]).toEqual(["archived", [id]]);
      // It is a finished review of its own, which touched no page.
      expect(w.store.listAgentReviewRequests({})).toMatchObject({
        requests: [{ status: "completed", knowledgePages: [], knowledgePagesTotal: 0 }],
      });
      tick();
      expect(w.overturn("knowledge", id).outcome).toBe("agent_review_overturned");
      expect(w.status(id)).toBe("active");
      expect(w.update(id, { status: "archived", review: { ...review, seen: w.seenNow(id) } }, "agent")).toMatchObject({
        outcome: "rejected",
        reason: "overturned_by_person",
      });
    });

  it("K21 by an edit beside an archive, which an overturn would not bring back", () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.update(id, { confirm: true }, "user");
    tick();
    const review = { seen: w.seenNow(id), reason: "The file is gone." };
    w.update(id, { status: "archived", body: "Something else.", review }, "agent");
    expect(w.db.prepare("SELECT body FROM knowledge WHERE id = ?").get(id)).toEqual({ body: "Rule body." });
  });

  it("K14 an Agent's own confirmation is not a person's, and an old seen is refused", () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.update(id, { confirm: true }, "agent");
    tick();
    expect(w.update(id, { body: "Edited." }, "agent").outcome).toBe("knowledge_updated");
    const seen = w.seenNow(id);
    w.update(id, { confirm: true }, "user");
    expect(w.update(id, { status: "archived" }, "agent")).toMatchObject({ reason: "review_needed" });
    expect(w.update(id, { status: "archived", review: { seen, reason: "Old." } }, "agent")).toMatchObject({
      reason: "read_again",
    });
  });
});

describe("only a changed title or body touches what a person confirmed (#698)", () => {
  const confirmed = () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.update(id, { confirm: true }, "user");
    tick();
    const stored = () =>
      w.db
        .prepare("SELECT kind, title, body, tags_json, references_json, applies_to_json FROM knowledge WHERE id = ?")
        .get(id) as Record<string, string>;
    return { w, id, stored };
  };

  it.each([
    ["tags", { tags: ["build"] }],
    ["references", { references: ["https://example.invalid/1"] }],
    ["paths", { appliesTo: ["src/other/**"] }],
    ["kind", { kind: "pattern" }],
    ["the same title and body", { title: "Rule", body: "Rule body." }],
  ])("lets an Agent send %s with no seen and records no verdict", (_name, change) => {
    const { w, id } = confirmed();
    expect(w.update(id, change, "agent")).toMatchObject({ outcome: "knowledge_updated" });
    expect(w.db.prepare("SELECT COUNT(*) AS n FROM agent_review_request_items").get()).toEqual({ n: 0 });
    expect(w.listed()).toEqual([]);
  });

  it.each([
    ["title", { title: "Rule." }],
    ["body", { body: "Rule body!" }],
    ["body beside tags", { body: "Rule body!", tags: ["build"] }],
  ])("refuses one changed character of the %s, with seen too, and points to a replacement", (_name, change) => {
    const { w, id, stored } = confirmed();
    const before = stored();
    const review = { seen: w.seenNow(id), reason: "Wording." };
    for (const sent of [change, { ...change, review }]) {
      const result = w.update(id, sent, "agent");
      expect(result).toMatchObject({ outcome: "rejected", reason: "person_only", knowledgeId: id });
      expect((result as { fix: string }).fix).toContain("work_record_knowledge");
    }
    expect(stored()).toEqual(before);
  });
});

describe("a review that is sent carries the current seen, whoever confirmed the Knowledge (#698)", () => {
  /** Knowledge no person confirmed, and the seen of it from before another write changed its body. */
  const changedSinceRead = () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    const review = { seen: w.seenNow(id), reason: "The file is gone." };
    tick();
    w.update(id, { body: "Changed after the read." }, "user");
    tick();
    const stored = () =>
      ["knowledge", "knowledge_audit", "knowledge_feedback", "agent_review_request_items"].map((table) =>
        w.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
      );
    return { w, id, review, stored };
  };
  type World = ReturnType<typeof changedSinceRead>;
  const writes: Array<[string, (world: World, review: World["review"]) => object]> = [
    ["a confirmation", ({ w, id }, review) => w.update(id, { confirm: true, review }, "agent")],
    ["an archive", ({ w, id }, review) => w.update(id, { status: "archived", review }, "agent")],
    ["a replacement", ({ w, id }, review) => w.record("Other", id, review)],
    ["tags alone", ({ w, id }, review) => w.update(id, { tags: ["build"], review }, "agent")],
  ];

  it.each(writes)("writes nothing for %s with an old seen", (_name, write) => {
    const world = changedSinceRead();
    const before = world.stored();
    expect(write(world, world.review)).toMatchObject({
      outcome: "rejected",
      reason: "read_again",
      knowledgeId: world.id,
    });
    expect(world.stored()).toEqual(before);
  });

  it.each(writes)("writes %s with the current seen", (_name, write) => {
    const world = changedSinceRead();
    const result = write(world, { ...world.review, seen: world.w.seenNow(world.id) });
    expect((result as { outcome: string }).outcome).toMatch(/^knowledge_(updated|recorded)$/);
  });

  it("writes nothing for a replacement with a review of a record that is not here", () => {
    const { w, review, stored } = changedSinceRead();
    const before = stored();
    expect(w.record("Other", "not-here", review)).toMatchObject({ reason: "read_again", knowledgeId: "not-here" });
    expect(stored()).toEqual(before);
  });

  it("refuses a review with no record it replaces as invalid input", () => {
    const input = { projectRoot: "/synthetic", idempotencyKey: "k", kind: "gotcha", title: "T", body: "B." };
    const review = { seen: "s", reason: "r" };
    expect(recordKnowledgeInputSchema.safeParse({ ...input, review }).error?.issues).toMatchObject([
      { path: ["review"], message: "review goes with supersedesId." },
    ]);
    expect(recordKnowledgeInputSchema.safeParse({ ...input, review, supersedesId: "x" }).success).toBe(true);
  });
});
