import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { knowledgeOfSession } from "../../packages/storage/src/knowledge-feedback.js";
import { attentionPage } from "../helpers/attention-pages.js";
import { buildProjections } from "../helpers/build-projections.js";
import { closeMachines, Machine, startClock, tick } from "../helpers/feedback-machine.js";
import { observeReads } from "../helpers/observe-reads.js";
import { withholdStaleness } from "../helpers/staleness-pending.js";

const PATH = "src/hive/frame.ts";

beforeEach(() => startClock());
afterEach(() => closeMachines());

/** One computer with a rule that came from `source`, and nothing else that speaks for or against it. */
function world(status: "passed" | "failed" = "passed") {
  const m = new Machine().addProject();
  const source = m.session({ status });
  return { m, source, rule: m.rule({ sessionId: source }) };
}

/** Everything the row of a rule holds. */
const stored = (db: DatabaseSync, id: string) => db.prepare("SELECT * FROM knowledge WHERE id = ?").get(id);

/** What the five places say of one rule: the context, a recall, both lists and the opened record. */
function told(m: Machine, id: string) {
  const { store, root } = m;
  const context = store.getContext(root, { task: "fictional rule", paths: [PATH] });
  const recall = store.recall({ projectRoot: root, q: "fictional rule", types: ["knowledge"] });
  const compact = store.searchKnowledgeCompactForAgent({ projectRoot: root });
  const full = store.searchKnowledgeForAgent({ projectRoot: root });
  if (context.outcome !== "context" || recall.outcome !== "recall") throw new Error("Expected both answers.");
  if (compact.outcome !== "knowledge" || full.outcome !== "knowledge") throw new Error("Expected both lists.");
  const brief = [
    ...[...context.recentKnowledge, ...(context.relevant?.knowledge ?? [])].filter((item) => item.id === id),
    recall.hits.find((item) => item.id === id)!,
    compact.items.find((item) => item.id === id)!,
  ];
  const whole = [full.items.find((item) => item.id === id)!, m.current(id)];
  expect(brief.length).toBeGreaterThan(2);
  const answers = [
    ...brief.map(({ sourceState, needsReview }) => ({ sourceState, needsReview: needsReview === true })),
    ...whole.map(({ sourceState, review }) => ({ sourceState, needsReview: review !== undefined })),
  ];
  for (const answer of answers) expect(answer).toEqual(answers[0]);
  return answers[0]!;
}

const QUIET = { sourceState: undefined, needsReview: false };
const UNSUPPORTED = { sourceState: "voided", needsReview: true };
const MARKED = { sourceState: "voided", needsReview: false };

describe("a rule whose source Session is voided", () => {
  it("waits for a person until the source is restored, and its row is never written", () => {
    const { m, source, rule } = world();
    const before = stored(m.db, rule);
    expect([told(m, rule), m.waiting(), m.shown(rule)]).toEqual([QUIET, 0, "none"]);

    m.setVoided(source, true);
    const voidedAt = m.store.getSessionById(source)!.voided!.at;
    expect(m.current(rule).review).toEqual({ reason: "source_voided", sessionId: source, at: voidedAt });
    expect([told(m, rule), m.waiting(), m.shown(rule)]).toEqual([UNSUPPORTED, 1, "review shown"]);
    expect(stored(m.db, rule)).toEqual(before);

    const waiting = attentionPage(m.store, { projectId: m.projectId, kind: "knowledge" });
    expect(waiting.items).toMatchObject([{ sourceId: rule, reason: "review", sourceVoided: true }]);

    m.setVoided(source, false);
    expect(m.current(rule)).not.toHaveProperty("review");
    expect([told(m, rule), m.waiting(), m.shown(rule)]).toEqual([QUIET, 0, "none"]);
    expect(stored(m.db, rule)).toEqual(before);
  });

  it("is not supported by a use its own source or another voided Session reported", () => {
    const { m, source, rule } = world();
    m.report(source, rule, "applied");
    const other = m.say(rule, "applied");
    m.setVoided(other, true);
    m.setVoided(source, true);
    expect([told(m, rule), m.waiting()]).toEqual([UNSUPPORTED, 1]);

    m.setVoided(other, false);
    expect([told(m, rule), m.waiting()]).toEqual([MARKED, 0]);
  });

  it("is found once by its source, whose report of it is one more tie, in one statement a changed Session", () => {
    const { m, source, rule } = world();
    const other = m.rule();
    for (const id of [rule, other]) m.report(source, id, "applied");
    const { result, reads } = observeReads(m.db, () => knowledgeOfSession(m.db, source));
    expect(result.sort()).toEqual([rule, other].sort());
    expect(reads).toHaveLength(1);
    expect(knowledgeOfSession(m.db, m.session())).toEqual([]);
  });

  it("waits again once the confirmation that supported it is taken back", () => {
    const { m, source, rule } = world();
    m.setVoided(source, true);
    m.confirm(rule);
    const seen = [told(m, rule), m.waiting()];
    m.takeBack(rule);
    expect([...seen, told(m, rule), m.waiting()]).toEqual([MARKED, 0, UNSUPPORTED, 1]);
  });

  it("names in its history only what the row holds when a use ends the wait", () => {
    const { m, source, rule } = world();
    m.setVoided(source, true);
    m.say(rule, "applied");
    const rows = m.db
      .prepare(
        "SELECT before_json, after_json, changed_fields_json FROM knowledge_audit WHERE knowledge_id = ? AND action = 'updated'",
      )
      .all(rule) as Array<{ before_json: string; after_json: string; changed_fields_json: string }>;
    expect(rows.map((row) => JSON.parse(row.changed_fields_json))).toEqual([["lastConfirmedAt"]]);
    for (const text of [rows[0]!.before_json, rows[0]!.after_json]) {
      expect(text).not.toMatch(/"(review|sourceState)"/u);
    }
  });

  it("does not wait once a person confirmed it, and its source is still told", () => {
    const { m, source, rule } = world();
    m.setVoided(source, true);
    m.confirm(rule);
    expect([told(m, rule), m.waiting(), m.shown(rule)]).toEqual([MARKED, 0, "none"]);
  });

  it("keeps the convention a person set, which does not wait", () => {
    const { m, source, rule } = world();
    m.report(source, rule, "applied");
    expect(m.mark(rule)).toBe(true);
    m.setVoided(source, true);
    expect([told(m, rule), m.waiting(), m.marked(rule)]).toEqual([MARKED, 0, true]);
    expect(m.current(rule)).not.toHaveProperty("conventionWithdrawal");
  });

  it("is counted once and listed once when it is contradicted and changed by later work too", () => {
    const { m, source, rule } = world();
    m.say(rule, "contradicted");
    m.session({ files: [PATH] });
    m.setVoided(source, true);
    buildProjections(m.store);
    const list = m.store.searchKnowledge({ possiblyStale: true, pageSize: 50 });
    expect(list.outcome === "knowledge" && list.items.map(({ id }) => id)).toEqual([rule]);
    expect([told(m, rule), m.waiting(), m.shown(rule)]).toEqual([UNSUPPORTED, 1, "review shown"]);
    expect(m.current(rule).review?.reason).toBe("contradicted");
    const [reminder] = attentionPage(m.store, { projectId: m.projectId, kind: "knowledge" }).items;
    expect(reminder).not.toHaveProperty("sourceVoided");
    const counted = m.store.listAgentReviewPending();
    expect(counted.outcome === "agent_review_pending" && counted.projects.map((it) => it.knowledgeCount)).toEqual([1]);
  });

  it("is told the same by a computer that imported it, and by one whose Session details were filled in later", () => {
    const { m, source, rule } = world();
    const [supported, marked] = [m.rule({ sessionId: source }), m.rule({ sessionId: source })];
    m.confirm(supported);
    m.mark(marked);
    m.setVoided(source, true);
    const other = m.copy();
    for (const id of [rule, supported, marked]) expect(told(other, id)).toEqual(told(m, id));
    expect([other.waiting(), m.waiting()]).toEqual([1, 1]);

    const own = m.session({ files: [] });
    const late = m.rule({ sessionId: own });
    const before = m.current(late);
    const filled = m.store.updateSessionMetadata({ sessionId: own, changedFiles: [PATH, "src/hive/lid.ts"] });
    expect(filled.outcome).toBe("updated");
    buildProjections(m.store);
    expect(m.current(late)).toEqual(before);
    expect([told(m, late), m.shown(late)]).toEqual([QUIET, "none"]);
  });

  it("is the same on both computers after a merge, which brings the convention", () => {
    const { m, source, rule } = world();
    const other = m.copy();
    expect(m.mark(rule)).toBe(true);
    m.setVoided(source, true);
    other.receive(m.file());
    expect([told(m, rule), told(other, rule)]).toEqual([MARKED, MARKED]);
    const unmarked = m.store.setKnowledgeConvention({ projectRoot: m.root, knowledgeId: rule, confirmed: false });
    expect(unmarked.outcome).toBe("knowledge_updated");
    expect(told(m, rule)).toEqual(UNSUPPORTED);
  });

  it("can be made a convention once a person confirmed it, not while it waits", () => {
    const { m, source, rule } = world();
    m.setVoided(source, true);
    expect(m.mark(rule)).toBe(false);
    m.confirm(rule);
    expect(m.mark(rule)).toBe(true);
    expect(told(m, rule)).toEqual(MARKED);
  });

  it("names the archived rule it replaced, which nothing makes active again by itself", () => {
    const { m, source } = world();
    const old = m.rule();
    const rule = m.rule({ sessionId: source, supersedesId: old });
    m.setVoided(source, true);
    const replaced = { id: old, title: "Fictional rule" };
    const { voided } = m.store.getSessionById(source)!;
    const review = { reason: "source_voided", sessionId: source, at: voided!.at, replaced };
    expect([m.current(rule).review, m.current(old).status]).toEqual([review, "archived"]);
    const listed = m.store.searchKnowledge({ possiblyStale: true, pageSize: 50 });
    expect(listed.outcome === "knowledge" && listed.items.find(({ id }) => id === rule)?.review).toEqual(review);
    const other = m.copy();
    expect(other.current(rule).review).toEqual(review);

    // A contradiction goes before the source, and says nothing of what the rule replaced.
    const against = m.say(rule, "contradicted");
    expect(m.current(rule).review).toMatchObject({ reason: "contradicted", sessionId: against });
    expect(m.current(rule).review).not.toHaveProperty("replaced");
  });

  it("names nothing it replaced once that rule is active again, or while its source stands or only failed", () => {
    const { m, source } = world("failed");
    const old = m.rule();
    const rule = m.rule({ sessionId: source, supersedesId: old });
    expect(m.current(rule)).toMatchObject({ sourceState: "verification_failed" });
    expect(m.current(rule)).not.toHaveProperty("review");
    m.setVoided(source, true);
    expect(m.current(rule).review?.replaced?.id).toBe(old);
    m.db.prepare("UPDATE knowledge SET status = 'active' WHERE id = ?").run(old);
    expect(m.current(rule).review).toMatchObject({ reason: "source_voided" });
    expect(m.current(rule).review).not.toHaveProperty("replaced");
  });

  it("is named with what it replaced before the void, as its review names it after", () => {
    const { m, source, rule: plain } = world();
    const old = m.rule();
    const rule = m.rule({ sessionId: source, supersedesId: old });
    const foretold = () => {
      const impact = m.store.getSessionVoidImpact(source);
      if (impact.outcome !== "session_void_impact") throw new Error(impact.outcome);
      return new Map(impact.knowledge.items.map((item) => [item.id, item.replaced]));
    };
    const before = foretold();
    expect(before).toEqual(
      new Map([
        [rule, { id: old, title: "Fictional rule" }],
        [plain, undefined],
      ]),
    );
    m.setVoided(source, true);
    for (const [id, replaced] of before) expect(m.current(id).review?.replaced).toEqual(replaced);
    m.setVoided(source, false);
    // Active again, it is no longer what this one replaced.
    m.db.prepare("UPDATE knowledge SET status = 'active' WHERE id = ?").run(old);
    expect(foretold().get(rule)).toBeUndefined();
  });

  it("tells an Agent review what it replaced, and a new title of that rule leaves the verdict as it was", () => {
    const { m, source } = world();
    const old = m.rule();
    const rule = m.rule({ sessionId: source, supersedesId: old });
    m.setVoided(source, true);
    const opened = m.store.requestAgentReview({ projectRoot: m.root, idempotencyKey: "review" });
    if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
    const item = () => {
      const context = m.store.getAgentReviewContext({ requestId: opened.request.id });
      if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
      return context.items.find(({ id }) => id === rule)!;
    };
    const { seen, doubt } = item();
    expect(doubt?.sourceVoided).toMatchObject({ sessionId: source, replaced: { id: old, title: "Fictional rule" } });
    m.db.prepare("UPDATE knowledge SET title = 'Renamed rule' WHERE id = ?").run(old);
    expect(item()).toMatchObject({
      seen,
      state: "open",
      doubt: { sourceVoided: { replaced: { title: "Renamed rule" } } },
    });
  });

  it("waits whatever the clocks say, when the rule is dated after the void", () => {
    const { m, source } = world();
    tick(1_440);
    const ahead = m.rule({ sessionId: source });
    tick(-2_880);
    m.setVoided(source, true);
    expect(m.store.getSessionById(source)!.voided!.at < m.current(ahead).createdAt).toBe(true);
    expect(told(m, ahead)).toEqual(UNSUPPORTED);
  });

  it("is told so while later work cannot be told", () => {
    const { m, source, rule } = world();
    m.setVoided(source, true);
    withholdStaleness(m.db);
    expect(told(m, rule)).toEqual(UNSUPPORTED);
    expect(m.current(rule).review?.reason).toBe("source_voided");
  });

  it("carries no mark once the source is permanently deleted", () => {
    const { m, source, rule } = world();
    m.setVoided(source, true);
    expect(m.store.deleteSession(source).outcome).toBe("session_deleted");
    expect([told(m, rule), m.waiting()]).toEqual([QUIET, 0]);
  });

  it("is only marked when the verification of its source failed, and voided goes before failed", () => {
    const { m, source, rule } = world("failed");
    expect([told(m, rule), m.waiting(), m.shown(rule)]).toEqual([
      { sourceState: "verification_failed", needsReview: false },
      0,
      "none",
    ]);
    m.setVoided(source, true);
    expect([told(m, rule), m.waiting()]).toEqual([UNSUPPORTED, 1]);
  });

  it("does not wait when it is archived, and still tells its source", () => {
    const { m, source, rule } = world();
    m.store.updateKnowledge({ projectRoot: m.root, knowledgeId: rule, status: "archived" }, "agent");
    m.setVoided(source, true);
    expect(m.current(rule)).toMatchObject({ status: "archived", sourceState: "voided" });
    expect(m.current(rule)).not.toHaveProperty("review");
    expect(m.waiting()).toBe(0);
  });

  it("cannot be moved to another source by an update", () => {
    const { m, source, rule } = world();
    const other = m.session();
    m.setVoided(other, true);
    const update = { projectRoot: m.root, knowledgeId: rule, title: "Fictional rule, reworded", sessionId: other };
    m.store.updateKnowledge(update, "agent");
    expect(m.current(rule)).toMatchObject({ title: "Fictional rule, reworded", sessionId: source });
    expect(told(m, rule)).toEqual(QUIET);
  });
});

describe("what a source that is in order leaves alone", () => {
  it("gives no key about the source and no review in any answer", () => {
    const { m, rule } = world();
    const { store, root } = m;
    const answers = [
      store.getContext(root, { task: "fictional rule", paths: [PATH] }),
      store.recall({ projectRoot: root, q: "fictional rule" }),
      store.searchKnowledgeCompactForAgent({ projectRoot: root }),
      store.searchKnowledgeForAgent({ projectRoot: root }),
      store.getKnowledgeHistory({ projectRoot: root, knowledgeId: rule }),
    ];
    expect(JSON.stringify(answers)).toContain(rule);
    expect(JSON.stringify(answers)).not.toMatch(/sourceState|source_voided|needsReview|"review"/);
  });
});
