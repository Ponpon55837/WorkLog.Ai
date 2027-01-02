import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contradictionsShown, KNOWLEDGE_REVIEW_SESSIONS_MAX } from "../../packages/core/src/index.js";
import { readKnowledgeRevision } from "../../packages/storage/src/agent-decision-order.js";
import { IN_DOUBT_SQL, standsInDoubt } from "../../packages/storage/src/knowledge-feedback.js";
import { closeMachines, Machine, minutesAfter, startClock, tick } from "../helpers/feedback-machine.js";
import { asRead } from "../helpers/submit-as-read.js";

beforeEach(startClock);
afterEach(closeMachines);

const here = () => new Machine().addProject();

describe("a voided Session's reports (#603)", () => {
  it("counts neither its confirmation nor its contradiction, and counts both again after a restore", () => {
    const m = here();
    const rule = m.rule();
    const used = m.say(rule, "applied");
    const doubted = m.say(rule, "contradicted");
    expect(m.current(rule)).toMatchObject({ lastConfirmedSessionId: used, review: { sessionId: doubted } });
    m.setVoided(used, true);
    m.setVoided(doubted, true);
    const without = m.current(rule);
    expect(without.lastConfirmedAt).toBeUndefined();
    expect(without.review).toBeUndefined();
    expect(without.evidence).toBeUndefined();
    m.setVoided(doubted, false);
    expect(m.current(rule)).toMatchObject({ review: { sessionId: doubted }, evidence: { contradicted: 1 } });
  });

  it("falls back to the earlier confirmation", () => {
    const m = here();
    const rule = m.rule();
    const first = m.say(rule, "applied");
    const second = m.say(rule, "applied");
    m.setVoided(second, true);
    expect(m.current(rule)).toMatchObject({ lastConfirmedSessionId: first, evidence: { confirmed: 1 } });
  });
});

describe("reports of one time", () => {
  it("names the same Session on every computer: of doubts the least id, of confirmations the greatest", () => {
    const m = here();
    const rule = m.rule();
    const at = tick();
    const doubts = [m.say(rule, "contradicted", { at }), m.say(rule, "contradicted", { at })].sort();
    const seen = [m.current(rule).review];
    const uses = [m.say(rule, "applied", { at }), m.say(rule, "applied", { at })].sort();
    const other = m.copy();
    const last = [m, other].map((machine) => {
      const { lastConfirmedAt, lastConfirmedSessionId } = machine.current(rule);
      return { lastConfirmedAt, lastConfirmedSessionId };
    });
    expect([...seen, ...last]).toEqual([
      { reason: "contradicted", sessionId: doubts[0], at, sessionIds: doubts },
      { lastConfirmedAt: at, lastConfirmedSessionId: uses[1] },
      { lastConfirmedAt: at, lastConfirmedSessionId: uses[1] },
    ]);
  });

  it("puts a person's confirmation before a Session's", () => {
    const m = here();
    const rule = m.rule();
    m.confirm(rule);
    const at = m.current(rule).lastConfirmedAt!;
    m.say(rule, "applied", { at });
    expect(m.current(rule)).toMatchObject({ lastConfirmedAt: at, evidence: { confirmed: 2 } });
    expect(m.current(rule).lastConfirmedSessionId).toBeUndefined();
  });
});

describe("a Session that corrects its report (#623)", () => {
  it.each([
    ["applied", "contradicted", { confirmed: 0, contradicted: 1 }, "in doubt"],
    ["contradicted", "applied", { confirmed: 1, contradicted: 0 }, "settled"],
  ] as const)("replaces %s with %s in the counts and the doubt", (first, second, evidence, review) => {
    const m = here();
    const rule = m.rule();
    const session = m.say(rule, first);
    const corrected = m.report(session, rule, second);
    expect(corrected.knowledgeWarningItems).toEqual([
      { id: rule, code: second === "applied" ? "applied_replaced_contradiction" : "contradicted_replaced_application" },
    ]);
    expect(m.current(rule).evidence).toMatchObject(evidence);
    expect(m.review(rule)).toBe(review);
    const back = m.report(session, rule, first);
    expect(back.knowledgeWarningItems).toEqual([{ id: rule, code: `${first}_already_corrected` }]);
    expect(back.knowledgeFeedback).toEqual({ applied: 0, contradicted: 0 });
    expect(m.current(rule).evidence).toMatchObject(evidence);
    expect(m.liveReports(rule)).toBe(1);
  });
});

describe("a use that saw no contradiction", () => {
  const seenOf = (m: Machine, session: string) =>
    m.db.prepare("SELECT kind, seen_json AS seen FROM knowledge_feedback WHERE session_id = ?").get(session);

  it("leaves the contradiction to a person, whatever the times say", () => {
    const m = here();
    const rule = m.rule();
    const doubt = m.say(rule, "contradicted");
    const used = m.say(rule, "applied", { files: ["docs/other.md"] });
    expect([seenOf(m, doubt), seenOf(m, used)]).toEqual([
      { kind: "contradicted", seen: null },
      { kind: "applied", seen: "[]" },
    ]);
    expect(m.current(rule)).toMatchObject({
      review: { reason: "contradicted", sessionId: doubt },
      lastConfirmedSessionId: used,
      evidence: { confirmed: 1, contradicted: 1 },
    });
    expect([m.waiting(), m.shown(rule), m.mark(rule)]).toEqual([1, "review shown", false]);
    m.confirm(rule);
    expect([m.review(rule), m.waiting(), m.shown(rule)]).toEqual(["settled", 0, "none"]);
    m.say(rule, "contradicted");
    m.say(rule, "applied");
    expect([m.review(rule), m.waiting()]).toEqual(["in doubt", 1]);
  });

  // The list holds what the confirmation saw: one nobody can read, with a good entry too, saw nothing for certain.
  it.each([
    ["the contradiction", (doubt: string) => [doubt], false],
    ["nothing", () => [], true],
    ["an entry of another type beside the contradiction", (doubt: string) => [doubt, 7], true],
    ["an entry of another type before it", (doubt: string) => [null, doubt], true],
    ["no list", (doubt: string) => ({ doubt }), true],
    ["a text", (doubt: string) => doubt, true],
    ["null", () => null, true],
  ] as const)(
    "is read alike by the statements and the import where a person's confirmation saw %s",
    (_, seen, doubted) => {
      const m = here();
      const rule = m.rule();
      const doubt = m.say(rule, "contradicted");
      m.confirm(rule);
      const value = seen(doubt);
      const text = value === "" ? "" : (JSON.stringify(value) ?? "{");
      m.db.prepare("UPDATE knowledge_feedback SET seen_json = ? WHERE session_id IS NULL").run(text);
      const reports = m.db.prepare("SELECT * FROM knowledge_feedback WHERE knowledge_id = ?").all(rule) as never[];
      const session = m.db.prepare("SELECT * FROM sessions WHERE id = ?");
      const answers = [m.review(rule) === "in doubt", standsInDoubt(reports, (id) => session.get(id) as never)];
      expect(answers).toEqual([doubted, doubted]);
    },
  );

  it("is settled by an Agent review, which read the contradiction", () => {
    const m = here();
    const rule = m.rule();
    m.say(rule, "contradicted");
    m.say(rule, "applied");
    tick();
    const opened = m.store.requestAgentReview({ projectRoot: m.root, idempotencyKey: "review" });
    if (opened.outcome !== "agent_review_request") throw new Error("Expected a request.");
    tick();
    const verdicts = [{ itemKind: "knowledge" as const, itemId: rule, verdict: "confirm" as const, reason: "Holds." }];
    const submitted = m.store.submitAgentReviewVerdicts(
      asRead(m.store, { requestId: opened.request.id, idempotencyKey: "submit", verdicts }),
    );
    expect(submitted.outcome).toBe("agent_review_verdicts_submitted");
    expect([m.review(rule), m.waiting()]).toEqual(["settled", 0]);
  });

  it("keeps the answer of a report from before the upgrade, here and in a 1.7 file", () => {
    const m = here();
    const rule = m.rule();
    m.say(rule, "contradicted");
    const used = m.say(rule, "applied");
    m.asUpgraded(rule);
    const old = m.copy();
    m.report(used, rule, "applied");
    const seen = [m.review(rule), old.review(rule), seenOf(m, used), seenOf(old, used)];
    const unmarked = { kind: "applied", seen: null };
    expect(seen).toEqual(["settled", "settled", unmarked, unmarked]);
    const later = old.say(rule, "contradicted");
    old.say(rule, "applied");
    m.receive(old.file());
    expect([m, old].map((machine) => machine.current(rule).review?.sessionId)).toEqual([later, later]);
  });

  it("keeps no mark beside an imported contradiction of its time, and the preview says so", () => {
    const m = here();
    const rule = m.rule();
    const other = m.copy();
    const at = tick();
    m.say(rule, "applied", { at });
    expect(m.mark(rule)).toBe(true);
    other.say(rule, "contradicted", { at });
    const planned = m.store.previewProjectDataImport({ bundle: other.file() }).conventionsWithdrawn;
    m.receive(other.file());
    expect([planned !== undefined, m.review(rule), m.marked(rule)]).toEqual([true, "in doubt", false]);
  });
});

describe("a confirmation given on what was read", () => {
  it("leaves a contradiction that came after the read, in the web app and to an Agent", () => {
    const m = here();
    const rule = m.rule();
    const first = m.say(rule, "contradicted");
    const screen = contradictionsShown(m.current(rule).review);
    const read = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId: rule, view: "current" });
    if (read.outcome !== "knowledge_current") throw new Error("Expected the record.");
    const later = m.say(rule, "contradicted", { at: minutesAfter(tick(), -30) });
    expect(screen).toEqual([first]);

    const review = { seen: read.seen, reason: "Holds." };
    const agent = { projectRoot: m.root, knowledgeId: rule, confirm: true, review };
    expect(m.store.updateKnowledge(agent, "agent")).toMatchObject({ outcome: "rejected", reason: "read_again" });

    const pressed = m.press(rule, screen);
    expect([pressed.knowledge.review?.sessionId, pressed.warningCodes]).toEqual([later, undefined]);
    expect([m.review(rule), m.waiting(), m.shown(rule)]).toEqual(["in doubt", 1, "review shown"]);
    m.press(rule, contradictionsShown(m.current(rule).review));
    expect([m.review(rule), m.waiting(), m.shown(rule)]).toEqual(["settled", 0, "none"]);
  });

  it("settles every report for a caller that does not say what it read, and says so", () => {
    const m = here();
    const rule = m.rule();
    expect(m.press(rule).warningCodes).toBeUndefined();
    m.say(rule, "contradicted");
    m.say(rule, "contradicted");
    expect(m.press(rule).warningCodes).toEqual(["contradictions_not_named"]);
    expect(m.review(rule)).toBe("settled");
  });

  it("names the contradictions that stand up to the limit, and a second confirmation settles the one past it", () => {
    const m = here();
    const rule = m.rule();
    const said = [m.say(rule, "contradicted")];
    expect(Object.keys(m.current(rule).review!)).toEqual(["reason", "sessionId", "at"]);
    for (let n = 0; n < KNOWLEDGE_REVIEW_SESSIONS_MAX; n += 1) said.push(m.say(rule, "contradicted"));
    const { review } = m.current(rule);
    const named = [...said].sort();
    expect(review?.sessionIds).toEqual(named.slice(0, KNOWLEDGE_REVIEW_SESSIONS_MAX));
    expect(review?.sessionId).toBe(said.at(-1));
    m.press(rule, contradictionsShown(review));
    expect(m.current(rule).review).toMatchObject({ sessionId: named.at(-1) });
    expect(m.current(rule).review).not.toHaveProperty("sessionIds");
    expect([m.review(rule), m.waiting()]).toEqual(["in doubt", 1]);
    m.press(rule, contradictionsShown(m.current(rule).review));
    expect([m.review(rule), m.waiting()]).toEqual(["settled", 0]);
    const kept = m.db.prepare("SELECT after_json AS after FROM knowledge_audit WHERE knowledge_id = ?").all(rule);
    expect(JSON.stringify(kept)).not.toContain("sessionIds");
  });

  it("does not take a Session the caller names for one that contradicts the rule", () => {
    const m = here();
    const rule = m.rule();
    const doubt = m.say(rule, "contradicted");
    const used = m.say(rule, "applied");
    m.press(rule, [used, "no-such-session"]);
    const { seen } = m.db
      .prepare("SELECT seen_json AS seen FROM knowledge_feedback WHERE knowledge_id = ? AND session_id IS NULL")
      .get(rule) as { seen: string };
    expect([seen, m.current(rule).review?.sessionId]).toEqual(["[]", doubt]);
  });

  it("makes an Agent review read again after a contradiction older than the one it read", () => {
    const m = here();
    const rule = m.rule();
    m.say(rule, "contradicted");
    tick();
    const opened = m.store.requestAgentReview({ projectRoot: m.root, idempotencyKey: "review" });
    if (opened.outcome !== "agent_review_request") throw new Error("Expected a request.");
    const verdicts = [{ itemKind: "knowledge" as const, itemId: rule, verdict: "confirm" as const, reason: "Holds." }];
    const submission = asRead(m.store, { requestId: opened.request.id, idempotencyKey: "submit", verdicts });
    m.say(rule, "contradicted", { at: minutesAfter(tick(), -30), files: ["docs/other.md"] });
    const submitted = m.store.submitAgentReviewVerdicts(submission);
    expect(submitted).toMatchObject({ results: [{ outcome: "skipped_stale" }] });
    expect(m.review(rule)).toBe("in doubt");
  });
});

describe("two rules at a time", () => {
  it("1: voiding and restoring one of two contradictions adds nothing new, so a hidden reminder stays hidden", () => {
    const m = here();
    const rule = m.rule();
    const first = m.say(rule, "contradicted");
    m.say(rule, "contradicted");
    m.hide(rule);
    const seen = [m.shown(rule)];
    m.setVoided(first, true);
    seen.push(m.shown(rule));
    m.setVoided(first, false);
    expect([...seen, m.shown(rule)]).toEqual(["review hidden", "review hidden", "review hidden"]);
  });

  it("2: a change of time alone brings no hidden reminder back", () => {
    const m = here();
    const rule = m.rule();
    const confirms = m.say(rule, "applied", { files: ["docs/other.md"] });
    m.session({ files: ["src/hive/frame.ts"] });
    m.hide(rule);
    const seen = [m.shown(rule)];
    m.setVoided(confirms, true);
    expect([...seen, m.shown(rule)]).toEqual(["stale hidden", "stale hidden"]);
  });

  it("3: a void and a restore of a page source each move the rule it doubts, and the page keeps asking for a check", () => {
    const m = here();
    const rule = m.rule();
    const source = m.session();
    const page = { projectRoot: m.root, slug: "architecture" };
    m.store.requestKnowledgePageUpdate(page);
    const read = m.store.getKnowledgePageContext(page);
    if (read.outcome !== "knowledge_page_context" || !("reviewToken" in read)) throw new Error("Expected a read.");
    const sections = [{ heading: "Hive", content: "Fictional.", sourceSessionIds: [source] }];
    tick();
    expect(
      m.store.saveKnowledgePage({ ...page, idempotencyKey: "page", sections, reviewToken: read.reviewToken }).outcome,
    ).toBe("knowledge_page_saved");
    const seen = () => {
      const listed = m.store.listKnowledgePages({ projectRoot: m.root });
      if (listed.outcome !== "knowledge_pages") throw new Error("Expected pages.");
      const toCheck = listed.items[0]!.reviewSections?.flatMap(({ sources }) => sources.map((s) => s.sourceSessionId));
      return [m.review(rule), toCheck ?? []];
    };
    m.report(source, rule, "contradicted");
    const doubted = seen();
    m.setVoided(source, true);
    const voided = seen();
    m.setVoided(source, false);
    const restored = seen();
    m.confirm(rule);
    expect({ doubted, voided, restored, confirmed: seen() }).toEqual({
      doubted: ["in doubt", []],
      voided: ["settled", [source]],
      restored: ["in doubt", [source]],
      confirmed: ["settled", [source]],
    });
  });

  it("4: two computers correct after the completion moved: the earlier time of the report joins them", () => {
    const m = here();
    const rule = m.rule();
    const session = m.say(rule, "applied");
    const between = m.say(rule, "applied", { files: ["docs/other.md"] });
    m.asUpgraded(rule);
    const other = m.copy();
    const at = (m.db.prepare("SELECT completed_at AS at FROM sessions WHERE id = ?").get(between) as { at: string }).at;
    tick();
    expect(m.store.updateSessionMetadata({ sessionId: session, completedAt: minutesAfter(at, 1) }).outcome).toBe(
      "updated",
    );
    m.report(session, rule, "contradicted");
    other.report(session, rule, "contradicted");
    const seen = [m.review(rule), other.review(rule)];
    m.receive(other.file());
    other.receive(m.file());
    expect([...seen, m.review(rule), other.review(rule)]).toEqual(["in doubt", "settled", "in doubt", "in doubt"]);
  });

  it("5: opposite corrections on two computers withdraw both", () => {
    const m = here();
    const rule = m.rule();
    const session = m.session();
    const other = m.copy();
    m.report(session, rule, "applied");
    other.report(session, rule, "contradicted");
    m.report(session, rule, "contradicted");
    other.report(session, rule, "applied");
    m.receive(other.file());
    other.receive(m.file());
    expect([m.review(rule), other.review(rule), m.liveReports(rule)]).toEqual(["settled", "settled", 0]);
  });

  it("6: a use from before the upgrade, up to five minutes ahead of the clock, covers a contradiction until its time", () => {
    const m = here();
    const rule = m.rule();
    const start = tick();
    m.say(rule, "applied", { at: minutesAfter(start, 5) });
    m.asUpgraded(rule);
    const within = m.say(rule, "contradicted");
    const seen = [m.review(rule), m.current(rule).evidence?.contradicted];
    m.say(rule, "contradicted", { at: minutesAfter(start, 5) });
    seen.push(m.review(rule));
    tick(10);
    const after = m.say(rule, "contradicted");
    expect([...seen, m.current(rule).review?.sessionId]).toEqual(["settled", 1, "settled", after]);
    m.setVoided(after, true);
    m.setVoided(within, true);
    expect(m.review(rule)).toBe("settled");
  });

  it("6b: a confirmation given after the Session ahead of the clock was voided hides nothing later", () => {
    const m = here();
    const rule = m.rule();
    const ahead = m.say(rule, "applied", { at: minutesAfter(tick(), 5) });
    m.setVoided(ahead, true);
    m.confirm(rule);
    m.say(rule, "contradicted");
    expect([m.review(rule), m.shown(rule)]).toEqual(["in doubt", "review shown"]);
  });

  it.each([
    ["6c: voided", true, "in doubt"],
    ["6d: never voided", false, "in doubt"],
    ["6e: never voided and from before the upgrade, the stated limit", false, "settled"],
  ] as const)("a file from a computer a year ahead (%s)", (name, voided, expected) => {
    const m = here();
    const rule = m.rule();
    const file = m.copy();
    const session = file.say(rule, "applied");
    if (name.startsWith("6e")) file.asUpgraded(rule);
    const at = (file.db.prepare("SELECT completed_at AS at FROM sessions WHERE id = ?").get(session) as { at: string })
      .at;
    m.receive(JSON.parse(JSON.stringify(file.file()).replaceAll(at, "2031-01-01T00:00:00.000Z")));
    if (voided) m.setVoided(session, true);
    m.confirm(rule);
    tick(600);
    m.say(rule, "contradicted");
    expect(m.review(rule)).toBe(expected);
  });

  it("7: a contradiction reported after the confirmation was never seen, so it stands", () => {
    const m = here();
    const rule = m.rule();
    const session = m.session();
    m.confirm(rule);
    m.report(session, rule, "contradicted");
    expect([m.review(rule), m.shown(rule)]).toEqual(["in doubt", "review shown"]);
  });

  it("7b: a contradiction an earlier confirmation saw stays settled when the newer one could not see it", () => {
    const m = here();
    const rule = m.rule();
    const doubt = m.say(rule, "contradicted");
    m.confirm(rule);
    m.setVoided(doubt, true);
    m.confirm(rule);
    m.setVoided(doubt, false);
    expect([m.review(rule), m.shown(rule)]).toEqual(["settled", "none"]);
  });

  it("7c: a confirmation from before `seen_json` covers what was completed before it and nothing later", () => {
    const m = here();
    const rule = m.rule();
    m.say(rule, "contradicted");
    m.confirm(rule);
    const old = m.file();
    for (const row of old.tables.knowledge_feedback) row.seen_json = null;
    const other = new Machine();
    other.receive(old);
    const row = "SELECT session_id, seen_json FROM knowledge_feedback WHERE kind = 'manual_confirm'";
    const answer = () =>
      Boolean(other.db.prepare(`SELECT ${IN_DOUBT_SQL("k")} AS doubt FROM knowledge k`).get()!.doubt);
    const seen = [other.db.prepare(row).get(), answer()];
    m.say(rule, "contradicted");
    const later = m.file();
    for (const report of later.tables.knowledge_feedback) report.seen_json = null;
    other.receive(later);
    expect([...seen, answer()]).toEqual([{ session_id: null, seen_json: null }, false, true]);
  });

  it("8: the same when it arrives from another computer", () => {
    const m = here();
    const rule = m.rule();
    const other = m.copy();
    other.say(rule, "contradicted");
    m.confirm(rule);
    m.receive(other.file());
    other.receive(m.file());
    expect([m.review(rule), other.review(rule)]).toEqual(["in doubt", "in doubt"]);
  });

  it("9: the revision a decision was made on moves with a report, a void, a restore and a withdrawal", () => {
    const m = here();
    const rule = m.rule();
    const revision = () => readKnowledgeRevision(m.db, rule);
    const answer = () => JSON.stringify([m.current(rule).review ?? null, m.current(rule).lastConfirmedAt ?? null]);
    const moved = (work: () => void) => {
      const before = [revision(), answer()];
      work();
      return [before[1] !== answer(), before[0] !== revision()];
    };
    let session = "";
    expect([
      moved(() => (session = m.say(rule, "contradicted"))),
      moved(() => m.setVoided(session, true)),
      moved(() => m.setVoided(session, false)),
      moved(() => m.confirm(rule)),
      moved(() => m.takeBack(rule)),
    ]).toEqual(Array.from({ length: 5 }, () => [true, true]));
  });

  it("11: a mark withdrawn by a contradiction does not come back by itself on the computer that imports it", () => {
    const m = here();
    const rule = m.rule();
    expect(m.mark(rule)).toBe(true);
    const other = m.copy();
    expect(other.mark(rule)).toBe(true);
    const session = m.say(rule, "contradicted");
    other.receive(m.file());
    const seen = [m.marked(rule), other.marked(rule)];
    m.setVoided(session, true);
    other.receive(m.file());
    expect([...seen, m.marked(rule), other.marked(rule)]).toEqual([false, false, false, false]);
  });

  it("12: a voided Session's contradiction is in no timeline event", () => {
    const m = here();
    const rule = m.rule();
    const session = m.say(rule, "contradicted");
    m.setVoided(session, true);
    const timeline = m.store.getTimeline({ from: "2030-01-01", to: "2030-01-31" });
    if (timeline.outcome !== "timeline") throw new Error("Expected the timeline.");
    expect(timeline.knowledgeEvents.filter((event) => event.kind === "contradicted")).toEqual([]);
    expect(m.review(rule)).toBe("settled");
  });

  it("13: a hidden doubt that returns when its answer is voided is still hidden", () => {
    const m = here();
    const rule = m.rule();
    m.say(rule, "contradicted");
    m.hide(rule);
    const answer = m.say(rule, "applied", { files: ["docs/other.md"] });
    m.asUpgraded(rule);
    const seen = [m.shown(rule)];
    m.setVoided(answer, true);
    expect([...seen, m.shown(rule)]).toEqual(["none", "review hidden"]);
  });

  it("14: the same report arriving with an earlier time leaves a hidden doubt hidden", () => {
    const m = here();
    const rule = m.rule();
    const session = m.session();
    const other = m.copy();
    other.report(session, rule, "contradicted");
    tick();
    m.store.updateSessionMetadata({ sessionId: session, completedAt: minutesAfter(tick(), -1) });
    m.report(session, rule, "contradicted");
    m.hide(rule);
    const seen = [m.shown(rule)];
    m.receive(other.file());
    expect([...seen, m.shown(rule)]).toEqual(["review hidden", "review hidden"]);
  });

  it("15: a Session that said both on two computers is a conflict until a person confirms", () => {
    const m = here();
    const rule = m.rule();
    const session = m.session();
    const other = m.copy();
    m.report(session, rule, "applied");
    other.report(session, rule, "contradicted");
    m.receive(other.file());
    expect([m.review(rule), m.liveReports(rule), m.current(rule).evidence]).toEqual(["in doubt", 2, undefined]);
    m.confirm(rule);
    expect(m.review(rule)).toBe("settled");
  });

  it("16: a report withdrawn here does not come back in an older file", () => {
    const m = here();
    const rule = m.rule();
    const session = m.say(rule, "contradicted");
    const file = m.file();
    m.report(session, rule, "applied");
    m.receive(file);
    expect([m.review(rule), m.liveReports(rule)]).toEqual(["settled", 1]);
  });

  it("17: a Session corrects itself once", () => {
    const m = here();
    const rule = m.rule();
    const session = m.say(rule, "applied");
    m.report(session, rule, "contradicted");
    m.report(session, rule, "applied");
    expect([m.review(rule), m.liveReports(rule)]).toEqual(["in doubt", 1]);
  });

  it("18: a confirmation settles a contradiction dated ahead of the clock", () => {
    const m = here();
    const rule = m.rule();
    m.say(rule, "contradicted", { at: minutesAfter(tick(), 5) });
    const seen = [m.review(rule)];
    m.confirm(rule);
    expect([...seen, m.review(rule)]).toEqual(["in doubt", "settled"]);
  });

  it("19: voiding a settled contradiction leaves a newer hidden one hidden", () => {
    const m = here();
    const rule = m.rule();
    const old = m.say(rule, "contradicted");
    m.confirm(rule);
    m.say(rule, "contradicted");
    m.hide(rule);
    const seen = [m.shown(rule)];
    m.setVoided(old, true);
    expect([...seen, m.shown(rule)]).toEqual(["review hidden", "review hidden"]);
  });

  it("21: two confirmations in one millisecond, a contradiction between them", () => {
    const m = here();
    const rule = m.rule();
    const session = m.session();
    m.confirm(rule);
    expect(m.store.updateSessionMetadata({ sessionId: session, contradictedKnowledgeIds: [rule] }).outcome).toBe(
      "updated",
    );
    const seen = [m.review(rule)];
    expect(m.store.updateKnowledge({ projectRoot: m.root, knowledgeId: rule, confirm: true }, "agent").outcome).toBe(
      "knowledge_updated",
    );
    expect([...seen, m.review(rule), m.liveReports(rule)]).toEqual(["in doubt", "settled", 3]);
  });

  it("22: two computers confirm in the same millisecond what only each had seen", () => {
    const m = here();
    const rule = m.rule();
    const [first, second] = [m.session(), m.session()];
    const other = m.copy();
    m.report(first, rule, "contradicted");
    other.report(second, rule, "contradicted");
    tick();
    m.confirm(rule, { sameInstant: true });
    other.confirm(rule, { sameInstant: true });
    m.receive(other.file());
    other.receive(m.file());
    expect([m.review(rule), other.review(rule), m.liveReports(rule)]).toEqual(["settled", "settled", 3]);
  });

  it("26: one confirmation on two computers, the Session it saw deleted for good on one", () => {
    const m = here();
    const rule = m.rule();
    const session = m.say(rule, "contradicted");
    m.confirm(rule);
    const other = m.copy();
    m.setVoided(session, true);
    expect(m.store.deleteSession(session).outcome).toBe("session_deleted");
    const seen = (machine: Machine) =>
      (
        machine.db
          .prepare("SELECT seen_json AS seen FROM knowledge_feedback WHERE knowledge_id = ? AND session_id IS NULL")
          .get(rule) as { seen: string }
      ).seen;
    m.receive(other.file());
    expect([m.review(rule), seen(m)]).toEqual(["settled", "[]"]);
    other.receive(m.file());
    expect([other.review(rule), seen(other)]).toEqual(["settled", JSON.stringify([session])]);
  });

  it("keeps no id of a deleted Session in a list nobody can read, here or from a file", () => {
    const m = here();
    const [rule, kept] = [m.rule(), m.rule()];
    const session = m.say(rule, "contradicted");
    m.confirm(rule);
    m.confirm(kept);
    const damage = (machine: Machine, knowledgeId: string, seen: unknown) =>
      machine.db
        .prepare("UPDATE knowledge_feedback SET seen_json = ? WHERE knowledge_id = ? AND session_id IS NULL")
        .run(JSON.stringify(seen), knowledgeId);
    const lists = (machine: Machine) =>
      [rule, kept].map(
        (knowledgeId) =>
          (
            machine.db
              .prepare("SELECT seen_json AS seen FROM knowledge_feedback WHERE knowledge_id = ? AND session_id IS NULL")
              .get(knowledgeId) as { seen: string }
          ).seen,
      );
    const other = m.copy();
    for (const machine of [m, other]) {
      damage(machine, rule, [session, 7]);
      damage(machine, kept, ["another", 7]);
    }
    expect(m.review(rule)).toBe("in doubt");
    m.setVoided(session, true);
    expect(m.store.deleteSession(session).outcome).toBe("session_deleted");
    expect(lists(m)).toEqual(["[]", '["another",7]']);

    // The file has the confirmation that is gone here, with the id of the Session that is.
    m.db.prepare("DELETE FROM knowledge_feedback WHERE knowledge_id = ? AND session_id IS NULL").run(rule);
    m.receive(other.file());
    expect(lists(m)).toEqual(["[]", '["another",7]']);
  });

  it("23 and 24: a mark never stays beside a doubt that returns", () => {
    const m = here();
    const rule = m.rule();
    const session = m.say(rule, "contradicted");
    m.setVoided(session, true);
    expect(m.mark(rule)).toBe(true);
    m.setVoided(session, false);
    expect(m.marked(rule)).toBe(false);
  });

  it("keeps a mark when an imported contradiction has the time of a use here from before the upgrade", () => {
    const m = here();
    const rule = m.rule();
    const other = m.copy();
    const at = tick();
    m.say(rule, "applied", { at });
    m.asUpgraded(rule);
    expect(m.mark(rule)).toBe(true);
    other.say(rule, "contradicted", { at });
    const planned = m.store.previewProjectDataImport({ bundle: other.file() }).conventionsWithdrawn;
    m.receive(other.file());
    expect([planned, m.current(rule).evidence, m.review(rule), m.marked(rule)]).toEqual([
      undefined,
      expect.objectContaining({ confirmed: 1, contradicted: 1 }),
      "settled",
      true,
    ]);
  });

  it("withdraws a mark when a moved completion leaves a contradiction unsettled", () => {
    const m = here();
    const rule = m.rule();
    const doubt = m.say(rule, "contradicted");
    m.say(rule, "applied", { files: ["docs/other.md"] });
    m.asUpgraded(rule);
    expect(m.mark(rule)).toBe(true);
    m.store.updateSessionMetadata({ sessionId: doubt, completedAt: minutesAfter(tick(), -1) });
    expect([m.review(rule), m.marked(rule)]).toEqual(["in doubt", false]);
  });

  describe("an edit that leaves a contradiction unsettled dates the Session and withdraws the mark together", () => {
    const scene = (write: "completion" | "void") => {
      const m = here();
      const rule = m.rule();
      const doubt = m.say(rule, "contradicted");
      const settled = m.say(rule, "applied", { files: ["docs/other.md"] });
      m.asUpgraded(rule);
      expect(m.mark(rule)).toBe(true);
      const session = write === "completion" ? doubt : settled;
      const run = () =>
        write === "completion"
          ? m.store.updateSessionMetadata({ sessionId: doubt, completedAt: minutesAfter(tick(), -1) })
          : m.setVoided(settled, true);
      const stored = () => ({
        session: m.db.prepare("SELECT * FROM sessions WHERE id = ?").get(session) as Record<string, unknown>,
        rule: m.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(rule),
        events: m.db.prepare("SELECT COUNT(*) AS n FROM work_events").get(),
        audit: m.db.prepare("SELECT COUNT(*) AS n FROM void_audit").get(),
        revisions: m.db.prepare("SELECT * FROM change_revisions").get(),
      });
      return { m, rule, run, stored };
    };

    it.each(["completion", "void"] as const)("%s", (write) => {
      const { m, rule, run, stored } = scene(write);
      const before = stored().session.content_updated_at as string;
      run();
      expect([m.review(rule), m.marked(rule)]).toEqual(["in doubt", false]);
      expect((stored().session.content_updated_at as string) > before).toBe(true);
    });

    it.each([
      ["completion", "sessions", "content_updated_at"],
      ["completion", "knowledge", "convention_confirmed_at"],
      ["void", "sessions", "content_updated_at"],
      ["void", "knowledge", "convention_confirmed_at"],
    ] as const)("%s: neither is left when writing %s.%s fails", (write, table, column) => {
      const { m, rule, run, stored } = scene(write);
      const before = stored();
      m.db.exec(
        `CREATE TEMP TRIGGER fails BEFORE UPDATE OF ${column} ON main.${table}
         WHEN NEW.${column} IS NOT OLD.${column} BEGIN SELECT RAISE(ABORT, 'fictional failure'); END`,
      );
      expect(run).toThrow("fictional failure");
      expect(stored()).toEqual(before);
      m.db.exec("DROP TRIGGER temp.fails");
      run();
      expect([m.review(rule), m.marked(rule)]).toEqual(["in doubt", false]);
    });
  });
});
