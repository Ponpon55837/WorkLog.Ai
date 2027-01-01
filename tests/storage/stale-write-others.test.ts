/*
 * The other writes a person makes over what a screen showed: keeping a fork, reviewing a decision, naming a repository,
 * the status of open items. Each is stored <=> what was shown still stands; sending one again never changes anything.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionDecisionReviewStatus, ShownOutstandingItem } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import { elsewhere, seen } from "../helpers/stale-write-cases.js";
import { expectOutcome, recorded, rule, session, type World } from "../helpers/write-retry-flows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

let world: World;

beforeEach(() => {
  const directory = makeTemporaryDirectory("work-intelligence-stale-others-");
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  const { id: projectId } = store.addProject("Fictional orchard", root);
  store.updateProject(projectId, { status: "tracked" });
  world = { store, root, projectId, directory };
});

afterEach(() => {
  world.store.close();
  rmSync(world.directory, { recursive: true, force: true });
});

/** Runs a write and says whether it left the database as it was. */
function leaves<T>(write: () => T): { answer: T; untouched: boolean } {
  const before = fingerprintConnection(world.store.databaseHandle);
  const answer = write();
  return { answer, untouched: isDeepStrictEqual(fingerprintConnection(world.store.databaseHandle), before) };
}

describe("keeping every rule that replaced one", () => {
  let replaced: string;
  let ruleIds: string[];

  beforeEach(() => {
    replaced = recorded(world, "replaced");
    ruleIds = ["left", "right"].map(
      (key) =>
        expectOutcome(
          world.store.recordKnowledge(rule(world, key, { supersedesId: replaced }), "agent"),
          "knowledge_recorded",
        ).knowledge.id,
    );
  });

  const read = () => ruleIds.map((id) => ({ id, ...seen(world, id) }));
  const keep = (seenRules?: ReturnType<typeof read>) =>
    world.store.keepKnowledgeFork({
      projectRoot: world.root,
      knowledgeId: replaced,
      ruleIds,
      ...(seenRules ? { seenRules } : {}),
    });

  it("is refused when one was rewritten since, and stored for its new words", () => {
    const old = read();
    elsewhere(world, ruleIds[1]!, { body: "Words nobody read." });
    const { answer, untouched } = leaves(() => keep(old));
    expect(answer).toMatchObject({ outcome: "rejected", reason: "fork_changed" });
    expect(untouched).toBe(true);
    expect(keep(read())).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: false });
  });

  it("is refused when the words of one were not shown", () => {
    expect(leaves(() => keep(read().slice(1)))).toMatchObject({
      answer: { outcome: "rejected", reason: "fork_changed" },
      untouched: true,
    });
  });

  it("is not stopped by a later use, another tab's confirmation, or the order of the rules", () => {
    const old = read();
    session(world, "used", 2, { appliedKnowledgeIds: [ruleIds[0]!] });
    elsewhere(world, ruleIds[1]!, { confirm: true });
    expect(keep(old.reverse())).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: false });
  });

  it("is answered as done when its answer was lost and a rule was rewritten since", () => {
    const old = read();
    keep(old);
    elsewhere(world, ruleIds[0]!, { body: "Rewritten later." });
    expect(leaves(() => keep(old))).toMatchObject({
      answer: { outcome: "knowledge_fork_kept", duplicate: true },
      untouched: true,
    });
  });

  it("compares nothing for a caller that says nothing of the words", () => {
    elsewhere(world, ruleIds[0]!, { body: "Rewritten." });
    expect(keep()).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: false });
  });
});

describe("reviewing a decision", () => {
  let decisionId: string;
  let sessionId: string;

  beforeEach(() => {
    const source = session(world, "source");
    [decisionId, sessionId] = [source.decisionIds[0]!, source.id];
  });

  const review = (reviewStatus: "confirmed" | "rejected", expectedStatus?: SessionDecisionReviewStatus) =>
    world.store.reviewSessionDecision({
      projectRoot: world.root,
      decisionId,
      reviewStatus,
      ...(expectedStatus ? { expectedStatus } : {}),
    });

  it("is refused when somebody reviewed it since, and stored over the review once that was seen", () => {
    review("rejected");
    const { answer, untouched } = leaves(() => review("confirmed", "pending"));
    expect(answer).toMatchObject({ outcome: "version_conflict", decision: { reviewStatus: "rejected" } });
    expect(untouched).toBe(true);
    expect(review("confirmed", "rejected")).toMatchObject({
      outcome: "session_decision_reviewed",
      decision: { reviewStatus: "confirmed" },
    });
  });

  it("is not stopped by another decision's review or by a later Session", () => {
    const other = session(world, "other", 2).decisionIds[0]!;
    world.store.reviewSessionDecision({ projectRoot: world.root, decisionId: other, reviewStatus: "rejected" });
    expect(review("confirmed", "pending")).toMatchObject({ outcome: "session_decision_reviewed", duplicate: false });
  });

  it("is answered as done when its answer was lost", () => {
    review("confirmed", "pending");
    expect(leaves(() => review("confirmed", "pending"))).toMatchObject({
      answer: { outcome: "session_decision_reviewed", duplicate: true },
      untouched: true,
    });
  });

  describe("that became Knowledge", () => {
    let knowledgeId: string;
    const promote = (id: string) =>
      world.store.reviewSessionDecision({
        projectRoot: world.root,
        decisionId,
        reviewStatus: "promoted",
        knowledgeId: id,
        expectedStatus: "pending",
      });
    const ofDecision = (key: string) => {
      const input = rule(world, key, { sessionId });
      return expectOutcome(world.store.recordKnowledge(input, "user"), "knowledge_recorded").knowledge.id;
    };

    beforeEach(() => {
      knowledgeId = ofDecision("promoted");
      promote(knowledgeId);
    });

    it.each(["confirmed", "rejected"] as const)("is not %s while that Knowledge is in force", (verdict) => {
      const { answer, untouched } = leaves(() => review(verdict, "promoted"));
      expect(answer).toMatchObject({ outcome: "decision_promoted", decision: { knowledgeId } });
      expect((answer as { reason: string }).reason).toContain("封存");
      expect(untouched).toBe(true);
    });

    it("takes no second promotion, answers its own as done, and is judged again once the Knowledge is archived", () => {
      const other = ofDecision("other");
      expect(promote(knowledgeId)).toMatchObject({ outcome: "session_decision_reviewed", duplicate: true });
      const again = { projectRoot: world.root, decisionId, reviewStatus: "promoted" as const, knowledgeId: other };
      expect(world.store.reviewSessionDecision(again)).toMatchObject({ outcome: "decision_promoted" });
      elsewhere(world, knowledgeId, { status: "archived" });
      expect(review("rejected", "promoted")).toMatchObject({ outcome: "session_decision_reviewed" });
    });

    it("points to the overturn when an Agent promoted it", () => {
      world.store.databaseHandle
        .prepare("UPDATE session_decisions SET reviewed_by = 'agent' WHERE id = ?")
        .run(decisionId);
      const answer = review("rejected");
      expect(answer).toMatchObject({ outcome: "decision_promoted" });
      expect((answer as { reason: string }).reason).toContain("/overturn");
    });
  });

  describe("made Knowledge in one write", () => {
    const words = { kind: "decision" as const, title: "Rows", body: "Plant in rows.", tags: ["rows"] };
    const promote = (key: string, more: object = {}, expectedStatus: SessionDecisionReviewStatus = "pending") =>
      world.store.reviewSessionDecision({
        ...{ projectRoot: world.root, decisionId, expectedStatus },
        reviewStatus: "promoted",
        knowledge: { ...words, idempotencyKey: key, ...more },
      });

    it("stores the Knowledge and the link to it", () => {
      const answer = expectOutcome(promote("mine"), "session_decision_reviewed");
      expect(answer).toMatchObject({
        duplicate: false,
        decision: { reviewStatus: "promoted", reviewedBy: "user", knowledgeId: answer.recorded!.knowledge.id },
        recorded: { duplicate: false, knowledge: { ...words, sessionId } },
      });
    });

    it("keeps no Knowledge when the link cannot be stored", () => {
      world.store.databaseHandle.exec(
        `CREATE TEMP TRIGGER no_link BEFORE UPDATE ON main.session_decisions
         BEGIN SELECT RAISE(ABORT, 'Fictional failure.'); END`,
      );
      const { untouched } = leaves(() => expect(() => promote("mine")).toThrow("Fictional failure."));
      expect(untouched).toBe(true);
      world.store.databaseHandle.exec("DROP TRIGGER no_link");
      expect(promote("mine")).toMatchObject({ outcome: "session_decision_reviewed", duplicate: false });
    });

    it("stores neither when somebody reviewed the decision since, and both once that was seen", () => {
      review("rejected");
      expect(leaves(() => promote("mine"))).toMatchObject({
        answer: { outcome: "version_conflict", decision: { reviewStatus: "rejected" } },
        untouched: true,
      });
      expect(promote("mine", {}, "rejected")).toMatchObject({ outcome: "session_decision_reviewed" });
    });

    it("stores neither when another tab made it Knowledge, and both once that one is archived", () => {
      const { recorded: theirs } = expectOutcome(promote("theirs"), "session_decision_reviewed");
      expect(leaves(() => promote("mine"))).toMatchObject({ answer: { outcome: "version_conflict" }, untouched: true });
      expect(leaves(() => promote("mine", {}, "promoted"))).toMatchObject({
        answer: { outcome: "decision_promoted" },
        untouched: true,
      });
      elsewhere(world, theirs!.knowledge.id, { status: "archived" });
      expect(promote("mine", {}, "promoted")).toMatchObject({ outcome: "session_decision_reviewed", duplicate: false });
    });

    it("stores neither when the source Session is void", () => {
      world.store.setSessionVoid({ sessionId, voided: true, reason: "Fictional." });
      expect(leaves(() => promote("mine"))).toMatchObject({ answer: { outcome: "skipped" }, untouched: true });
    });

    it("is answered as done when its answer was lost, and says so for no other content under its key", () => {
      promote("mine");
      expect(leaves(() => promote("mine"))).toMatchObject({
        answer: { outcome: "session_decision_reviewed", duplicate: true, recorded: { duplicate: true } },
        untouched: true,
      });
      expect(leaves(() => promote("mine", { body: "Plant in circles." }))).toMatchObject({
        answer: { outcome: "idempotency_conflict" },
        untouched: true,
      });
    });

    it("links the Knowledge an earlier version recorded under the key and left without its decision", () => {
      const input = { ...words, projectRoot: world.root, idempotencyKey: "mine", sessionId };
      const { knowledge } = expectOutcome(world.store.recordKnowledge(input, "user"), "knowledge_recorded");
      expect(promote("mine")).toMatchObject({
        outcome: "session_decision_reviewed",
        decision: { knowledgeId: knowledge.id },
      });
    });
  });

  it("compares nothing for a caller that says nothing of the review", () => {
    review("rejected");
    expect(review("confirmed")).toMatchObject({ outcome: "session_decision_reviewed", duplicate: false });
  });
});

describe("naming a project's repository", () => {
  const FIRST = "https://example.invalid/first";
  const SECOND = "https://example.invalid/second";
  const MINE = "https://example.invalid/mine";
  const name = (repositoryUrl: string | null, expectedRepositoryUrl?: string | null) =>
    world.store.updateProject(world.projectId, {
      repositoryUrl,
      ...(expectedRepositoryUrl === undefined ? {} : { expectedRepositoryUrl }),
    });
  const stored = () => world.store.getProjectById(world.projectId)?.repositoryUrl ?? null;

  it.each([
    { was: null, since: SECOND, asked: MINE },
    { was: FIRST, since: SECOND, asked: MINE },
    { was: FIRST, since: null, asked: MINE },
    { was: FIRST, since: SECOND, asked: null },
  ])("shown $was, changed to $since: asking for $asked is refused, then stored", ({ was, since, asked }) => {
    name(was);
    name(since);
    const { untouched } = leaves(() => expect(() => name(asked, was)).toThrow(/project_repository_url_changed/));
    expect(untouched).toBe(true);
    name(asked, since);
    expect(stored()).toBe(asked);
  });

  it("is not stopped by a change of the project's name or state", () => {
    name(FIRST);
    world.store.updateProject(world.projectId, { name: "Fictional meadow" });
    expect(name(MINE, FIRST)?.repositoryUrl).toBe(MINE);
  });

  it("sent again after its answer was lost, says what is stored and writes nothing", () => {
    name(MINE, null);
    const { untouched } = leaves(() => expect(() => name(MINE, null)).toThrow(/project_repository_url_changed/));
    expect(untouched).toBe(true);
  });

  it("is not answered as done for one somebody else stored, which a second sending would put back later", () => {
    name(FIRST);
    name(MINE);
    expect(() => name(MINE, FIRST)).toThrow(/project_repository_url_changed/);
  });

  it("compares nothing for a caller that says nothing of the URL, or changes something else", () => {
    name(FIRST);
    expect(name(MINE)?.repositoryUrl).toBe(MINE);
    expect(world.store.updateProject(world.projectId, { status: "paused", expectedRepositoryUrl: null })).toMatchObject(
      { status: "paused", repositoryUrl: MINE },
    );
  });
});

describe("setting the status of open items", () => {
  type Shown = ShownOutstandingItem;
  type Next = Shown["status"];
  const REWORDED = "Water the orchard trees twice";
  let ids: string[];

  beforeEach(() => {
    ids = session(world, "orchard").itemIds;
  });

  const shown = (): Shown[] => {
    const listed = (["pending", "completed", "not_needed"] as const).flatMap(
      (status) =>
        expectOutcome(world.store.listOutstandingItems({ projectId: world.projectId, status }), "outstanding_items")
          .items,
    );
    return ids.map((id) => listed.find((item) => item.id === id)!);
  };
  const seenOf = (items: Shown[]) => ({
    expectedStatus: items[0]!.status,
    versions: Object.fromEntries(items.map(({ id, version }) => [id, version])),
  });
  const batch = (items: Shown[], status: Next) =>
    world.store.batchUpdateOutstandingItemStatus({ itemIds: items.map(({ id }) => id), status, ...seenOf(items) });
  const single = ([item]: Shown[], status: Next) =>
    world.store.updateOutstandingItemStatus(item!.id, status, "web", seenOf([item!]));
  const theirs = (id: string, status: Next) => world.store.updateOutstandingItemStatus(id, status, "web");
  /** A close rewording in the Session's editor keeps the item under its id. */
  const reword = () =>
    expectOutcome(
      world.store.updateSessionWorkSummary(
        {
          sessionId: shown()[0]!.sourceSessionId,
          idempotencyKey: "reworded",
          mode: "patch",
          workSummary: { nextSteps: [REWORDED, "Mend the orchard gate"] },
        },
        "web",
      ),
      "work_summary_updated",
    );
  const rename = () =>
    expectOutcome(
      world.store.updateSessionTitle({ sessionId: shown()[0]!.sourceSessionId, title: "Another title" }),
      "title_updated",
    );
  const entries = [
    { entry: "the batch", write: batch, stored: "outstanding_items_updated" },
    { entry: "the single entry", write: single, stored: "outstanding_item_updated" },
  ];

  describe.each(entries)("through $entry", ({ write, stored }) => {
    it.each<[string, (id: string) => unknown, Partial<Shown>]>([
      ["was reworded", reword, { text: REWORDED }],
      ["was closed by somebody", (id) => theirs(id, "not_needed"), { status: "not_needed" }],
      [
        "was closed and opened again",
        (id) => [theirs(id, "completed"), theirs(id, "pending")],
        { text: "Water the orchard trees", status: "pending" },
      ],
      ["already has the status asked for", (id) => theirs(id, "completed"), { status: "completed" }],
    ])("one that %s is refused by name, and stored once that was seen", (_what, change, now) => {
      const old = shown();
      change(ids[0]!);
      const { answer, untouched } = leaves(() => write(old, "completed"));
      expect(answer).toMatchObject({
        outcome: "rejected",
        reason: "status_conflict",
        invalidItemIds: [ids[0]],
        items: [{ id: ids[0], ...now, version: shown()[0]!.version }],
      });
      expect(untouched).toBe(true);
      expect(write(shown().slice(0, 1), "completed")).toMatchObject({ outcome: stored });
    });

    it.each<[string, () => unknown]>([
      ["another item was closed", () => theirs(session(world, "meadow", 2).itemIds[0]!, "completed")],
      ["a later Session was stored", () => session(world, "later", 3)],
      ["its Session was renamed", () => rename()],
      ["the project was renamed", () => world.store.updateProject(world.projectId, { name: "Fictional meadow" })],
    ])("is not stopped when %s", (_what, change) => {
      const old = shown();
      change();
      expect(write(old, "completed")).toMatchObject({ outcome: stored, duplicate: false });
    });

    it.each<[Next, Next]>([
      ["completed", "pending"],
      ["pending", "completed"],
    ])("sent again after somebody undid it, %s changes nothing", (asked, undone) => {
      if (asked === "pending") theirs(ids[0]!, "completed");
      const old = shown().slice(0, 1);
      expect(write(old, asked)).toMatchObject({ outcome: stored, duplicate: false });
      expect(leaves(() => write(old, asked)).untouched).toBe(true);
      theirs(ids[0]!, undone);
      expect(leaves(() => write(old, asked))).toMatchObject({
        answer: { reason: "status_conflict" },
        untouched: true,
      });
    });

    it("an answer without a change, sent again, writes nothing over what somebody decided since", () => {
      const old = shown().slice(0, 1);
      expect(write(old, "pending")).toMatchObject({ outcome: stored, duplicate: true });
      theirs(ids[0]!, "completed");
      expect(leaves(() => write(old, "pending"))).toMatchObject({
        answer: { reason: "status_conflict" },
        untouched: true,
      });
    });
  });

  it("an undo rests on what the write answered", () => {
    const closed = expectOutcome(batch(shown(), "completed"), "outstanding_items_updated").items;
    theirs(ids[1]!, "pending");
    theirs(ids[1]!, "completed");
    expect(batch(closed, "pending")).toMatchObject({ reason: "status_conflict", invalidItemIds: [ids[1]] });
    expect(batch(closed.slice(0, 1), "pending")).toMatchObject({ duplicate: false });
  });

  it("the walk of select-all answers the versions the list shows, for every item", () => {
    const walked = expectOutcome(
      world.store.listOutstandingItemIds({ projectId: world.projectId }),
      "outstanding_item_ids",
    );
    expect(walked.versions).toEqual(seenOf(shown()).versions);
    expect(Object.keys(walked.versions).sort()).toEqual([...walked.itemIds].sort());
  });

  it("takes an item whose version is left out for one that was not shown", () => {
    const [first, second] = shown();
    expect(
      world.store.batchUpdateOutstandingItemStatus({
        itemIds: ids,
        status: "completed",
        versions: { [first!.id]: first!.version },
      }),
    ).toMatchObject({ reason: "status_conflict", invalidItemIds: [second!.id] });
  });

  it("compares nothing for a caller that says nothing of what it saw", () => {
    reword();
    expect(theirs(ids[0]!, "completed")).toMatchObject({ outcome: "outstanding_item_updated", duplicate: false });
  });
});
