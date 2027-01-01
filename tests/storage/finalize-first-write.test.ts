/*
 * A finalize sent again says what the call that wrote did and, of what it left out, only what is still not done:
 *
 *   for every list f of things left out:   again(k, t).f ⊆ refused(k)   for every later t, each with what stands now
 *   for every t at which the data has not changed:   again(k, t) = first(k)
 *   for every field that does not read the database as it is now:   again(k, t).f = first(k).f
 *   and the call sent again writes nothing
 *
 * What the first call could not find is made elsewhere and imported afterwards, so it is there when the call is repeated.
 */
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type {
  FinalizedSessionResult,
  FinalizeSessionInput,
  OutstandingItemRejectionCode,
  WorkSessionRecord,
} from "../../packages/core/src/index.js";
import { firstWriteAnswer, leftOut, type LeftOutNow } from "../../packages/storage/src/finalize-first-write.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";

const KEY = "fictional-first";
const GONE = "00000000-0000-4000-8000-0000000000aa";

/** The fields that say what the call that wrote did; the rest of an answer is as of now. */
const FIRST_WRITE = [
  "redactions",
  "gitOmitted",
  "changedFileChangesSource",
  "baselineChangedFiles",
  "referenceWarnings",
  "knowledgeFeedback",
  "timestampWarnings",
  "timestampWarningCodes",
  "privateTagWarnings",
  "knowledgePagesAcknowledged",
  "resolvedOutstandingItemIds",
  "supersededOutstandingItemIds",
  "outstandingItemWarnings",
  "nextStepsRewrite",
] as const satisfies ReadonlyArray<keyof FinalizedSessionResult>;

type Owner = { id: string; root: string };
type Change = Partial<FinalizeSessionInput>;

const work = (nextSteps: string[] = []) => ({
  outcomes: ["Fictional outcome"],
  scope: [],
  decisions: [],
  verification: [],
  nextSteps,
});

const request = ({ root }: Owner, change: Change = {}): FinalizeSessionInput => ({
  projectRoot: root,
  idempotencyKey: KEY,
  title: "Fictional title",
  summary: "Fictional work done.",
  workSummary: work(),
  changedFiles: ["src/a.ts"],
  verification: { status: "passed" },
  ...change,
});

function send(store: WorkIntelligenceStore, input: FinalizeSessionInput): FinalizedSessionResult {
  const result = store.finalizeSession(input);
  if (result.outcome !== "finalized") throw new Error(`Expected finalize, got ${result.outcome}.`);
  return result;
}

const said = (answer: FinalizedSessionResult) => Object.fromEntries(FIRST_WRITE.map((field) => [field, answer[field]]));

const cellOf = (db: DatabaseSync, key = KEY) =>
  (db.prepare("SELECT request_fingerprint AS f FROM sessions WHERE idempotency_key = ?").get(key) as { f: string }).f;

const itemsOf = (f: Fixture, owner: Owner) => {
  const listed = f.store.listOutstandingItems({ projectRoot: owner.root });
  if (!("items" in listed)) throw new Error("Could not list the items.");
  return listed.items.map((item) => item.id);
};

function rule(f: Fixture, owner: Owner, name: string): string {
  const result = f.store.recordKnowledge(
    {
      projectRoot: owner.root,
      idempotencyKey: name,
      kind: "gotcha",
      title: `Rule ${name}`,
      body: `Fictional rule ${name}.`,
      appliesTo: [`src/${name}.ts`],
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  return result.knowledge.id;
}

/** A page that has reviewed every Session so far, so the next one can say it maintained it. */
function reviewedPage(f: Fixture, owner: Owner): void {
  const page = { projectRoot: owner.root, slug: "architecture" };
  f.store.requestKnowledgePageUpdate(page);
  const read = f.store.getKnowledgePageContext(page);
  if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
  const source = f.db.prepare("SELECT id FROM sessions WHERE project_id = ?").get(owner.id) as { id: string };
  const saved = f.store.saveKnowledgePage({
    ...page,
    idempotencyKey: "page",
    reviewToken: read.reviewToken,
    sections: [{ heading: "Shed", content: "The fictional shed.", sourceSessionIds: [source.id] }],
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
}

/** This database, with one pending item, and another one whose Session, item and rule can be brought in later. */
function world() {
  const here = fixture({ onDisk: true });
  const owner = here.project("here");
  here.finalize(owner, "seed", { completedAt: at(1), files: ["src/a.ts"], nextSteps: ["Water the trees"] });
  const [item] = itemsOf(here, owner);

  const there = fixture();
  const elsewhere = there.project("there");
  const session = there.finalize(elsewhere, "late", {
    completedAt: at(2),
    files: ["src/b.ts"],
    nextSteps: ["Mend the gate"],
  });
  const [lateItem] = itemsOf(there, elsewhere);
  const lateRule = rule(there, elsewhere, "late-rule");
  const arrive = () => {
    const bundle = there.store.exportProjectData({ projectIds: [elsewhere.id] });
    here.store.importProjectData({ bundle, remap: [{ from: elsewhere.root, to: owner.root }] } as never);
    expect(here.store.getSessionById(session)).toBeDefined();
  };
  return { here, owner, item: item!, late: { session, item: lateItem!, rule: lateRule }, arrive };
}

/**
 * Sends again and holds the whole of it: the same first write, but for the fields `since` names, and not one row of any
 * table changed.
 */
function expectSaidAgain(
  f: Fixture,
  input: FinalizeSessionInput,
  first: FinalizedSessionResult,
  since: Partial<FinalizedSessionResult> = {},
) {
  const before = fingerprintConnection(f.db);
  const again = send(f.store, input);
  expect(again.duplicate).toBe(true);
  expect(said(again)).toEqual({ ...said(first), ...since });
  expect(fingerprintConnection(f.db)).toEqual(before);
  return again;
}

describe("a finalize sent again after what it could not find has arrived", () => {
  it("still says only A was closed, and no longer lists B once another Session has closed it", () => {
    const { here, owner, item, late, arrive } = world();
    const input = request(owner, { resolvedOutstandingItemIds: [item, late.item] });
    const first = send(here.store, input);
    expect(first.resolvedOutstandingItemIds).toEqual([item]);
    expect(first.outstandingItemWarnings).toMatchObject({
      unresolvedIds: [late.item],
      reasons: [{ id: late.item, list: "resolvedOutstandingItemIds", code: "not_found" }],
    });

    arrive();
    const closer = send(
      here.store,
      request(owner, { idempotencyKey: "closer", resolvedOutstandingItemIds: [late.item] }),
    );
    expect(closer.resolvedOutstandingItemIds).toEqual([late.item]);

    const again = expectSaidAgain(here, input, first, { outstandingItemWarnings: undefined });
    expect(again.resolvedOutstandingItemIds).toEqual([item]);
  });

  it("says of the superseded item that was not found that nothing holds it now", () => {
    const { here, owner, item, late, arrive } = world();
    const input = request(owner, {
      supersededOutstandingItemIds: [late.item, item],
      workSummary: work(["Paint the fence"]),
    });
    const first = send(here.store, input);
    expect(first.supersededOutstandingItemIds).toEqual([item]);
    expect(first.outstandingItemWarnings).toMatchObject({ unresolvedIds: [], unsupersededIds: [late.item] });
    expectSaidAgain(here, input, first);
    arrive();
    expectSaidAgain(here, input, first, {
      outstandingItemWarnings: {
        ...first.outstandingItemWarnings!,
        reasons: [{ id: late.item, list: "supersededOutstandingItemIds", code: "not_saved" }],
      },
    });
  });

  it("says of the linked work that has arrived that it is still not linked", () => {
    const { here, owner, late, arrive } = world();
    const input = request(owner, { parentSessionId: late.session, relatedSessionIds: [GONE] });
    const first = send(here.store, input);
    const gone = { id: GONE, list: "relatedSessionIds", code: "related_not_found" } as const;
    expect(first.referenceWarnings).toEqual([{ ...gone, id: late.session, list: "parentSessionId" }, gone]);
    expectSaidAgain(here, input, first);
    arrive();
    const again = expectSaidAgain(here, input, first, {
      referenceWarnings: [{ id: late.session, list: "parentSessionId", code: "not_saved" }, gone],
    });
    expect(here.store.getSessionDetail(again.session.id)?.links.items).toEqual([]);
  });

  it("says of the rule that has arrived that nothing holds it now, until this Session has reported it", () => {
    const { here, owner, late, arrive } = world();
    const known = rule(here, owner, "known");
    const input = request(owner, { appliedKnowledgeIds: [known, late.rule], contradictedKnowledgeIds: [GONE] });
    const first = send(here.store, input);
    expect(first.knowledgeFeedback).toEqual({ applied: 1, contradicted: 0 });
    const gone = { id: GONE, list: "contradictedKnowledgeIds", code: "not_found" } as const;
    expect(first.referenceWarnings).toEqual([{ id: late.rule, list: "appliedKnowledgeIds", code: "not_found" }, gone]);
    expectSaidAgain(here, input, first);
    arrive();
    // Another Session's report does not stand for this one's.
    send(here.store, request(owner, { idempotencyKey: "reporter", appliedKnowledgeIds: [late.rule] }));
    const again = expectSaidAgain(here, input, first, {
      referenceWarnings: [{ id: late.rule, list: "appliedKnowledgeIds", code: "not_saved" }, gone],
    });
    here.store.updateSessionMetadata({ sessionId: again.session.id, appliedKnowledgeIds: [late.rule] });
    expectSaidAgain(here, input, first, { referenceWarnings: [gone] });
  });
});

describe("a finalize sent again after its record was changed", () => {
  it("still says the time was not applied, once a time was set", () => {
    const { here, owner } = world();
    const input = request(owner, { startedAt: "2999-01-01T00:00:00.000Z" });
    const first = send(here.store, input);
    expect(first.timestampWarnings).toEqual([expect.stringContaining("was not applied")]);
    expect(first.timestampWarningCodes).toEqual(["started_after_completed"]);
    expect(first.startedAtSource).toBeUndefined();
    here.store.updateSessionMetadata({ sessionId: first.session.id, startedAt: at(19) } as never);
    const again = expectSaidAgain(here, input, first);
    expect(again.session.startedAt).toBe(at(19));
  });

  it("no longer says the segment was long once its start was corrected, and still says it was backfilled", () => {
    const { here, owner } = world();
    const input = request(owner, { startedAt: at(1), completedAt: at(20) });
    const first = send(here.store, input);
    expect(first.timestampWarnings).toHaveLength(2);
    expect(first.timestampWarningCodes).toEqual(["completed_long_ago", "long_segment"]);
    expectSaidAgain(here, input, first);
    here.store.updateSessionMetadata({ sessionId: first.session.id, startedAt: at(19) } as never);
    expectSaidAgain(here, input, first, {
      timestampWarnings: [first.timestampWarnings![0]!],
      timestampWarningCodes: ["completed_long_ago"],
    });
    // The warning about the completion is of the instant that was sent: another completion, and it is not said.
    here.store.updateSessionMetadata({ sessionId: first.session.id, completedAt: at(21) } as never);
    expectSaidAgain(here, input, first, { timestampWarnings: undefined, timestampWarningCodes: undefined });
  });

  it("still says what was masked and which tag was left open, once the text was replaced", () => {
    const { here, owner } = world();
    const input = request(owner, {
      summary: "Fictional <private>orchard plan</private> then <private> left open.",
      events: [{ type: "note", summary: "Fictional note", details: { "zephyr <private> key": "a <private> tag" } }],
    });
    const first = send(here.store, input);
    expect(first.redactions!.total).toBeGreaterThan(0);
    expect(first.privateTagWarnings).toMatchObject({ fields: ["summary", "events[0].details"], unclosed: 2 });
    here.store.updateSessionSummary({
      sessionId: first.session.id,
      idempotencyKey: "plain",
      summary: "Fictional plain text.",
    } as never);
    const again = expectSaidAgain(here, input, first);
    expect(again.session.summary).toBe("Fictional plain text.");
  });

  it("answers what is pending as it is now, apart from what the first call did", () => {
    const { here, owner, item } = world();
    const input = request(owner, { workSummary: undefined, changedFiles: undefined });
    const first = send(here.store, input);
    expect(first.changedFilesFollowUp).toBeDefined();
    here.store.updateSessionMetadata({ sessionId: first.session.id, changedFiles: ["src/a.ts"] } as never);
    send(here.store, request(owner, { idempotencyKey: "closer", resolvedOutstandingItemIds: [item] }));
    const again = expectSaidAgain(here, input, first);
    expect(again.changedFilesFollowUp).toBeUndefined();
    expect(again.resolvedOutstandingItemIds).toEqual([]);
  });

  it("says what the completion of a start record closed, however the items stand now", () => {
    const { here, owner } = world();
    send(
      here.store,
      request(owner, {
        verification: { status: "in_progress" },
        workSummary: work(["Water the pears", "Paint the shed"]),
      }),
    );
    const input = request(owner, { workSummary: work(["Paint the shed"]) });
    const first = send(here.store, input);
    expect(first.nextStepsRewrite?.notNeededIds).toHaveLength(1);
    expectSaidAgain(here, input, first);
  });
});

describe("a finalize sent again once what was left out has been done", () => {
  it("no longer says no Git facts were stored when the record has a commit now", () => {
    const { here, owner } = world();
    const input = request(owner, { completedAt: at(3) });
    const first = send(here.store, input);
    expect(first.gitOmitted).toBe("backfill");
    const commitSha = "a".repeat(40);
    here.store.updateSessionMetadata({ sessionId: first.session.id, git: { commitSha } } as never);
    const before = fingerprintConnection(here.db);
    const again = send(here.store, input);
    expect(again).not.toHaveProperty("gitOmitted");
    expect(again.session.commitSha).toBe(commitSha);
    expect(fingerprintConnection(here.db)).toEqual(before);
  });

  /** A finalize that a cleanup request kept from closing the one item, then released. */
  function heldThenReleased(completedAt: string) {
    const { here, owner, item } = world();
    const cleanup = here.store.createOutstandingCleanupRequest({ projectId: owner.id, idempotencyKey: "clean" });
    if (cleanup.outcome !== "outstanding_cleanup_request_created") throw new Error(cleanup.outcome);
    const input = request(owner, { completedAt, resolvedOutstandingItemIds: [item] });
    const first = send(here.store, input);
    expect(first.outstandingItemWarnings!.reasons).toEqual([
      { id: item, list: "resolvedOutstandingItemIds", code: "held_by_cleanup", requestId: cleanup.request.id },
    ]);
    expectSaidAgain(here, input, first);
    here.store.cancelOutstandingCleanupRequest(cleanup.request.id);
    const again = send(here.store, input);
    const remedy = () =>
      here.store.resolveOutstandingItems({ sessionId: again.session.id, resolvedOutstandingItemIds: [item] });
    return { here, item, input, first, again, remedy };
  }

  it("says not_saved of a released item, and the call it names then closes it", () => {
    const { here, item, input, again, remedy } = heldThenReleased(at(3));
    expect(again.outstandingItemWarnings!.reasons).toEqual([
      { id: item, list: "resolvedOutstandingItemIds", code: "not_saved" },
    ]);
    expect(again.outstandingItemWarnings).not.toHaveProperty("hint");
    expect(remedy()).toMatchObject({ resolvedOutstandingItemIds: [item] });
    const after = send(here.store, input);
    expect(after).not.toHaveProperty("outstandingItemWarnings");
    expect(after.resolvedOutstandingItemIds).toEqual([]);
  });

  it("says not_earlier of a released item whose source completed after this Session", () => {
    const { item, again, remedy } = heldThenReleased(at(0, 1));
    const reasons = [{ id: item, list: "resolvedOutstandingItemIds", code: "not_earlier" }];
    expect(again.outstandingItemWarnings!.reasons).toEqual(reasons);
    expect(remedy()).toMatchObject({ outstandingItemWarnings: { reasons } });
  });

  it("no longer lists a link once the two are joined", () => {
    const { here, owner, late, arrive } = world();
    const input = request(owner, { relatedSessionIds: [late.session, GONE] });
    const first = send(here.store, input);
    arrive();
    here.store.linkSessions(
      {
        sessionId: late.session,
        relatedSessionId: first.session.id,
        relation: "related",
        linked: true,
      },
      "agent",
    );
    expectSaidAgain(here, input, first, { referenceWarnings: [first.referenceWarnings![1]!] });
  });

  it("tells a superseded item as closed, or as lacking nextSteps, once the record has none", () => {
    const { here, owner, item } = world();
    const cleanup = here.store.createOutstandingCleanupRequest({ projectId: owner.id, idempotencyKey: "clean" });
    if (cleanup.outcome !== "outstanding_cleanup_request_created") throw new Error(cleanup.outcome);
    const input = request(owner, {
      supersededOutstandingItemIds: [item],
      workSummary: work(["Paint the fence"]),
    });
    const first = send(here.store, input);
    here.store.cancelOutstandingCleanupRequest(cleanup.request.id);
    here.store.updateSessionWorkSummary(
      { sessionId: first.session.id, idempotencyKey: "none", workSummary: work() },
      "web",
    );
    expect(send(here.store, input).outstandingItemWarnings!.reasons).toEqual([
      { id: item, list: "supersededOutstandingItemIds", code: "no_next_steps" },
    ]);
    const summary = (text: string) =>
      here.db.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run(text, first.session.id);
    const { text } = here.db
      .prepare("SELECT work_summary_json AS text FROM sessions WHERE id = ?")
      .get(first.session.id) as { text: string };
    summary("{");
    expect(send(here.store, input).outstandingItemWarnings!.reasons).toMatchObject([{ code: "next_steps_unreadable" }]);
    summary(text);
    here.store.updateOutstandingItemStatus(item, "completed", "web");
    expect(send(here.store, input)).not.toHaveProperty("outstandingItemWarnings");
  });
});

describe("a finalize sent again once its record was voided", () => {
  /** A request that leaves one entry in each of its five lists. */
  const leavingFive = (owner: Owner, change: Change = {}) =>
    request(owner, {
      resolvedOutstandingItemIds: [GONE],
      supersededOutstandingItemIds: ["fictional-other"],
      relatedSessionIds: [GONE],
      appliedKnowledgeIds: [GONE],
      contradictedKnowledgeIds: ["fictional-other"],
      workSummary: work(["Paint the fence"]),
      ...change,
    });
  const NOTHING_LEFT = { outstandingItemWarnings: undefined, referenceWarnings: undefined };

  it("lists no released item: the call not_saved names refuses a voided record", () => {
    const { here, owner, item } = world();
    const cleanup = here.store.createOutstandingCleanupRequest({ projectId: owner.id, idempotencyKey: "clean" });
    if (cleanup.outcome !== "outstanding_cleanup_request_created") throw new Error(cleanup.outcome);
    const input = request(owner, { completedAt: at(3), resolvedOutstandingItemIds: [item] });
    const { session } = send(here.store, input);
    here.store.cancelOutstandingCleanupRequest(cleanup.request.id);
    here.store.setSessionVoid({ sessionId: session.id, voided: true, reason: "Fictional reason" });
    expect(send(here.store, input)).not.toHaveProperty("outstandingItemWarnings");
    expect(
      here.store.resolveOutstandingItems({ sessionId: session.id, resolvedOutstandingItemIds: [item] }),
    ).not.toMatchObject({ resolvedOutstandingItemIds: [item] });
  });

  it("lists nothing of any list, and all of it again once the void is taken back", () => {
    const { here, owner } = world();
    const input = leavingFive(owner);
    const first = send(here.store, input);
    expect(first.outstandingItemWarnings?.reasons).toHaveLength(2);
    expect(first.referenceWarnings?.map(({ list }) => list)).toEqual([
      "relatedSessionIds",
      "appliedKnowledgeIds",
      "contradictedKnowledgeIds",
    ]);
    const { id: sessionId } = first.session;
    here.store.setSessionVoid({ sessionId, voided: true, reason: "Fictional reason" });
    expectSaidAgain(here, input, first, NOTHING_LEFT);
    here.store.setSessionVoid({ sessionId, voided: false });
    expectSaidAgain(here, input, first);
  });

  it("says the same of a voided start record in the call that completes it and in its repeat", () => {
    const { here, owner } = world();
    const { session } = send(here.store, request(owner, { verification: { status: "in_progress" } }));
    here.store.setSessionVoid({ sessionId: session.id, voided: true, reason: "Fictional reason" });
    const input = leavingFive(owner);
    const first = send(here.store, input);
    expect(first).toMatchObject({ duplicate: false, session: { voided: { reason: "Fictional reason" } } });
    expect(first).not.toHaveProperty("outstandingItemWarnings");
    expect(first).not.toHaveProperty("referenceWarnings");
    expectSaidAgain(here, input, first);
  });
});

describe("a link or a Knowledge id the call left out", () => {
  it("is told once with its code, however often the request names it", () => {
    const { here, owner } = world();
    const input = request(owner, {
      parentSessionId: GONE,
      relatedSessionIds: [GONE, "fictional-other", GONE],
      appliedKnowledgeIds: [GONE, GONE],
    });
    const first = send(here.store, input);
    expect(first.referenceWarnings).toEqual([
      { id: GONE, list: "parentSessionId", code: "related_not_found" },
      { id: "fictional-other", list: "relatedSessionIds", code: "related_not_found" },
      { id: GONE, list: "appliedKnowledgeIds", code: "not_found" },
    ]);
    expectSaidAgain(here, input, first);
  });

  it("is told of a Session of an untracked project, and of the Session itself", () => {
    const { here, owner } = world();
    const other = here.project("other");
    const theirs = here.finalize(other, "theirs", { completedAt: at(1), files: ["src/a.ts"] });
    here.store.updateProject(other.id, { status: "paused" });
    const { session } = send(here.store, request(owner, { verification: { status: "in_progress" } }));
    const input = request(owner, { relatedSessionIds: [theirs, session.id] });
    const first = send(here.store, input);
    expect(first.referenceWarnings).toEqual([
      { id: theirs, list: "relatedSessionIds", code: "related_not_tracked" },
      { id: session.id, list: "relatedSessionIds", code: "same_session" },
    ]);
    expectSaidAgain(here, input, first);
    here.store.updateProject(other.id, { status: "tracked" });
    expectSaidAgain(here, input, first, {
      referenceWarnings: [{ id: theirs, list: "relatedSessionIds", code: "not_saved" }, first.referenceWarnings![1]!],
    });
  });

  it.each(["applied", "contradicted"] as const)(
    "is told of a report as %s the record had taken back, however often it is sent",
    (kind) => {
      const { here, owner } = world();
      const known = rule(here, owner, "known");
      const other = kind === "applied" ? "contradicted" : "applied";
      const input = request(owner, { [`${kind}KnowledgeIds`]: [known], [`${other}KnowledgeIds`]: [GONE] });
      const { session } = send(here.store, request(owner, { verification: { status: "in_progress" } }));
      for (const said of [kind, other]) {
        here.store.updateSessionMetadata({ sessionId: session.id, [`${said}KnowledgeIds`]: [known] });
      }
      const first = send(here.store, input);
      expect(first).toMatchObject({ duplicate: false, session: { id: session.id } });
      expect(first.knowledgeFeedback).toEqual({ applied: 0, contradicted: 0 });
      expect(first.referenceWarnings).toEqual([
        { id: GONE, list: `${other}KnowledgeIds`, code: "not_found" },
        { id: known, list: `${kind}KnowledgeIds`, code: "already_corrected" },
      ]);
      expectSaidAgain(here, input, first);
    },
  );

  it("is told of Knowledge of another project as not found, and not after it was reported, though the report was taken back", () => {
    const { here, owner, late, arrive } = world();
    const theirs = rule(here, here.project("other"), "theirs");
    const input = request(owner, { appliedKnowledgeIds: [late.rule], contradictedKnowledgeIds: [theirs] });
    const first = send(here.store, input);
    const other = { id: theirs, list: "contradictedKnowledgeIds", code: "not_found" } as const;
    expect(first.referenceWarnings).toEqual([{ id: late.rule, list: "appliedKnowledgeIds", code: "not_found" }, other]);
    arrive();
    const { id: sessionId } = first.session;
    here.store.updateSessionMetadata({ sessionId, appliedKnowledgeIds: [late.rule] });
    here.db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE session_id = ?").run(at(4), sessionId);
    expectSaidAgain(here, input, first, { referenceWarnings: [other] });
  });
});

describe("what is said of an item left out, for every first reason and every standing", () => {
  const ID = "00000000-0000-4000-8000-0000000000bb";
  const CLOSED = ["already_completed", "already_not_needed"] as const;
  const CODES = ["not_found", "other_project", ...CLOSED, "reopened", "source_voided", "held_by_cleanup"] as const;
  // A cell written by an earlier version holds one code for both closed states.
  const FIRST = [null, ...CODES, "not_pending"];
  const closed = (code: string | null | undefined) => ["not_pending", ...CLOSED].includes(code ?? "");
  const STANDING: ReadonlyArray<OutstandingItemRejectionCode | undefined> = [undefined, ...CODES, "not_earlier"];
  const LACKS = [undefined, "no_next_steps", "next_steps_unreadable"] as const;
  const cases = (["resolvedOutstandingItemIds", "supersededOutstandingItemIds"] as const).flatMap((list) =>
    FIRST.flatMap((first) =>
      STANDING.flatMap((standing) => LACKS.map((nextStepsLack) => ({ list, first, standing, nextStepsLack }))),
    ),
  );

  it.each(cases)("$list, first $first, now $standing, next steps $nextStepsLack", (at) => {
    const { list, first, standing, nextStepsLack } = at;
    const now: LeftOutNow = {
      items: standing ? [{ id: ID, list, code: standing }] : [],
      nextStepsLack,
      links: { done: new Set(), blocked: new Map() },
      knowledge: { done: new Set(), blocked: new Map(), conventionLost: new Set() },
      unreadablePages: new Set(),
    };
    const input = request({ id: "", root: "/fictional" }, { [list]: [ID] });
    const kept = list === "resolvedOutstandingItemIds" ? "resolved" : "superseded";
    const entry = { first: { [kept]: [[0, first]] } } as never;
    const answer = firstWriteAnswer(input, entry, { completedAt: "" } as WorkSessionRecord, now);

    // Written out apart from the code: closed since the call, not told; else what stands, the lack of nextSteps, or
    // that nothing does, which is never said of an item refused for no reason.
    const closedSince = closed(standing) && !closed(first);
    const lacking = list === "supersededOutstandingItemIds" ? nextStepsLack : undefined;
    const reason = standing ?? lacking ?? (first === null ? undefined : "not_saved");
    const told = answer.outstandingItemWarnings?.reasons;
    if (closedSince) expect(told).toBeUndefined();
    else expect(told).toEqual(reason ? [{ id: ID, list, code: reason }] : []);
  });
});

describe("where the start came from", () => {
  it("is said by the call that writes and neither kept nor said again", () => {
    const { here, owner } = world();
    const input = request(owner, { startedAt: at(1) });
    const first = send(here.store, input);
    expect(first.startedAtSource).toBe("reported");
    expect(cellOf(here.db)).not.toContain("reported");
    expect(send(here.store, input)).not.toHaveProperty("startedAtSource");
    const events = request(owner, {
      idempotencyKey: "from-events",
      events: [{ type: "note", summary: "Fictional note", occurredAt: at(1) }],
    });
    expect(send(here.store, events).startedAtSource).toBe("events");
    expect(cellOf(here.db, "from-events")).not.toContain("startedAtSource");
    expect(send(here.store, events)).not.toHaveProperty("startedAtSource");
  });
});

describe("an item the start record superseded and the completion names again", () => {
  it("is told as superseded and not also as refused", () => {
    const { here, owner, item } = world();
    const change = { supersededOutstandingItemIds: [item], workSummary: work(["Paint the fence"]) };
    send(here.store, request(owner, { ...change, verification: { status: "in_progress" } }));
    const input = request(owner, change);
    const first = send(here.store, input);
    expect(first.supersededOutstandingItemIds).toEqual([item]);
    expect(first).not.toHaveProperty("outstandingItemWarnings");
    expectSaidAgain(here, input, first);
  });
});

describe("a Knowledge page the call confirmed", () => {
  it("is named by the call that writes and by its repeat", () => {
    const { here, owner } = world();
    reviewedPage(here, owner);
    const input = request(owner, { maintainedKnowledgePages: ["architecture"] });
    const first = send(here.store, input);
    expect(first.knowledgePagesAcknowledged).toEqual(["architecture"]);
    expectSaidAgain(here, input, first);
  });
});

describe("counts and lists a request can inflate", () => {
  it("says again what was masked in a diagram", () => {
    const { here, owner } = world();
    const nodes = [{ id: "shed", label: "Shed <private>orchard plan</private>" }];
    const source = JSON.stringify({ version: 1, nodes, edges: [] });
    const diagrams = [{ kind: "architecture" as const, formatVersion: 1 as const, title: "Fictional", source }];
    const input = request(owner, { diagrams });
    const first = send(here.store, input);
    expect(first.redactions!.total).toBeGreaterThan(0);
    expectSaidAgain(here, input, first);
  });

  it("counts a Knowledge id named twice once, and lists an item named twice once", () => {
    const { here, owner, item } = world();
    const known = rule(here, owner, "known");
    const input = request(owner, {
      appliedKnowledgeIds: [known, known],
      resolvedOutstandingItemIds: [item, item],
    });
    const first = send(here.store, input);
    expect(first.knowledgeFeedback).toEqual({ applied: 1, contradicted: 0 });
    expect(first.resolvedOutstandingItemIds).toEqual([item]);
    expectSaidAgain(here, input, first);
  });
});

describe("what is kept of the first write", () => {
  it("is codes, counts and places: no word of the request, and no id it named that is not its own", () => {
    const { here, owner, item, late } = world();
    const [secret, tagged] = ["quincelantern", "zephyrquill"];
    const input = request(owner, {
      title: `Title ${secret}`,
      summary: `Summary ${secret} <private>${tagged}</private> <private> open ${secret}.`,
      events: [
        { type: "note", summary: `Note ${secret}`, details: { [`${secret} <private>`]: `<private> ${secret}` } },
      ],
      startedAt: at(1),
      completedAt: at(20),
      parentSessionId: late.session,
      relatedSessionIds: [GONE],
      appliedKnowledgeIds: [late.rule],
      resolvedOutstandingItemIds: [item, late.item],
    });
    send(here.store, input);
    const cell = cellOf(here.db);
    for (const absent of [secret, tagged, "orchard", "exist", item, late.item, late.session, late.rule, GONE]) {
      expect(cell).not.toContain(absent);
    }
    const { fingerprint, ...facts } = JSON.parse(cell) as Record<string, unknown>;
    expect(fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(facts).toMatchObject({
      first: {
        links: [
          [0, "related_not_found"],
          [1, "related_not_found"],
        ],
        knowledge: { applied: [0] },
        resolved: [[1, "not_found"]],
      },
    });
  });

  it("names no key that is not a field of the write", () => {
    const { here, owner } = world();
    const word = "quincelantern";
    const event = { type: "note", summary: "Fictional note", [`${word}-event`]: "<private> open" };
    const input = request(owner, {
      events: [{ ...event, details: { summary: "<private> open" } }],
      verification: { status: "passed", [word]: { summary: "<private> open", more: ["<private> open"] } },
    } as never);
    const first = send(here.store, input);
    expect(first.privateTagWarnings).toMatchObject({
      fields: ["verification", "events[0].details", "events[0]"],
      unclosed: 4,
    });
    expect(cellOf(here.db)).not.toContain(word);
    expectSaidAgain(here, input, first);
  });

  it("answers as before when what it named was deleted for good", () => {
    const { here, owner, late, arrive } = world();
    arrive();
    const input = request(owner, {
      relatedSessionIds: [late.session],
      resolvedOutstandingItemIds: [late.item],
      supersededOutstandingItemIds: [GONE],
      workSummary: work(["Paint the fence"]),
    });
    const first = send(here.store, input);
    expect(first.resolvedOutstandingItemIds).toEqual([late.item]);
    here.store.setSessionVoid({ sessionId: late.session, voided: true, reason: "Fictional reason" } as never);
    here.store.deleteSession(late.session);
    expect(here.store.getSessionById(late.session)).toBeUndefined();
    expectSaidAgain(here, input, first);
  });
});

describe("a record with no readable entry", () => {
  it("is refused as unconfirmed and left as it is", () => {
    const { here, owner } = world();
    const input = request(owner);
    send(here.store, input);
    const { fingerprint } = JSON.parse(cellOf(here.db)) as { fingerprint: string };
    here.db.prepare("UPDATE sessions SET request_fingerprint = ? WHERE idempotency_key = ?").run(fingerprint, KEY);
    const before = fingerprintConnection(here.db);
    expect(here.store.finalizeSession(input)).toMatchObject({ outcome: "idempotency_conflict", cause: "unconfirmed" });
    expect(fingerprintConnection(here.db)).toEqual(before);
  });

  it("is asked about in a database it was imported into, and still told in its own", () => {
    const { here, owner, late } = world();
    const input = request(owner, { relatedSessionIds: [late.session] });
    const first = send(here.store, input);
    const bundle = here.store.exportProjectData({ projectIds: [owner.id] });
    expect(JSON.stringify(bundle)).not.toContain("wiUpdateLog");
    const target = fixture();
    const there = target.project("copy");
    target.store.importProjectData({ bundle, remap: [{ from: owner.root, to: there.root }] } as never);
    expect(target.store.finalizeSession({ ...input, projectRoot: there.root })).toMatchObject({
      outcome: "idempotency_conflict",
      cause: "which_record",
      candidates: { total: 1, items: [{ sessionId: first.session.id, madeHere: false }] },
    });
    here.store.importProjectData({ bundle, strategy: "newer-wins" } as never);
    expectSaidAgain(here, input, first);
  });
});

/** A Session in a project of its own, so that the project can be paused while the call is made. */
function parented() {
  const { here, owner } = world();
  const other = here.project("other");
  const parent = here.finalize(other, "parent", { completedAt: at(1), files: ["src/a.ts"] });
  const relationsOf = (sessionId: string) =>
    here.db
      .prepare("SELECT relation FROM session_links WHERE session_id = ? AND removed_at IS NULL")
      .all(sessionId)
      .map((row) => row.relation);
  return { here, owner, other, parent, relationsOf };
}

describe("a Session named as the parent and as related", () => {
  it.each([
    ["first", [0, 1, 2]],
    ["in the middle", [1, 0, 2]],
    ["twice", [0, 1, 0]],
  ])("is written once, as the parent, with it %s among the related", (_, order) => {
    const { here, owner, parent, relationsOf } = parented();
    const ids = [parent, "fictional-a", "fictional-b"];
    const relatedSessionIds = order.map((index) => ids[index]!);
    const input = request(owner, { parentSessionId: parent, relatedSessionIds });
    const first = send(here.store, input);
    expect(relationsOf(first.session.id)).toEqual(["continues"]);
    expectSaidAgain(here, input, first);
  });

  it("ends the same whether it is written at once or by the call that was refused and then made good", () => {
    const { here, owner, other, parent, relationsOf } = parented();
    here.store.updateProject(other.id, { status: "paused" });
    const input = request(owner, { parentSessionId: parent, relatedSessionIds: [parent] });
    const first = send(here.store, input);
    expect(first.referenceWarnings).toEqual([{ id: parent, list: "parentSessionId", code: "related_not_tracked" }]);
    expectSaidAgain(here, input, first);
    here.store.updateProject(other.id, { status: "tracked" });
    const sessionId = first.session.id;
    here.store.linkSessions({ sessionId, relatedSessionId: parent, relation: "continues", linked: true }, "agent");
    expect(relationsOf(sessionId)).toEqual(["continues"]);
    expectSaidAgain(here, input, first, { referenceWarnings: undefined });
  });

  it("reads a kept entry that refused both namings as one refusal of the parent", () => {
    const input = { parentSessionId: GONE, relatedSessionIds: [GONE, "fictional-other", GONE] };
    const kept = {
      links: [0, 1, 2, 3].map((position) => [position, "related_not_found"] as const),
    };
    expect(leftOut(input as never, kept as never, {} as never).links).toEqual([
      { id: GONE, list: "parentSessionId", relation: "continues", code: "related_not_found" },
      { id: "fictional-other", list: "relatedSessionIds", relation: "related", code: "related_not_found" },
    ]);
  });

  it("becomes the parent when the completion of a start record that only related it names it so, in the same row", () => {
    const { here, owner, parent, relationsOf } = parented();
    const start = { verification: { status: "in_progress" }, relatedSessionIds: [parent] } as const;
    const { session } = send(here.store, request(owner, start as never));
    expect(relationsOf(session.id)).toEqual(["related"]);
    const linkRow = () => here.db.prepare("SELECT * FROM session_links").all();
    const [{ id, created_at }] = linkRow() as [Record<string, unknown>];
    const completion = request(owner, { parentSessionId: parent, relatedSessionIds: [parent] });
    expect(send(here.store, completion).referenceWarnings).toBeUndefined();
    expect(relationsOf(session.id)).toEqual(["continues"]);
    const upgraded = linkRow();
    expect(upgraded).toMatchObject([{ id, created_at, changed_at: null }]);
    send(here.store, completion);
    expect(linkRow()).toEqual(upgraded);
  });

  it("keeps the request as it was sent: the same key without the second naming is another request", () => {
    const { here, owner, parent } = parented();
    send(here.store, request(owner, { parentSessionId: parent, relatedSessionIds: [parent] }));
    const trimmed = request(owner, { parentSessionId: parent, relatedSessionIds: [] });
    expect(here.store.finalizeSession(trimmed).outcome).toBe("idempotency_conflict");
  });

  it("tells the relation the pair has now when a person links it another way, and nothing once it is as asked", () => {
    const { here, owner, parent } = parented();
    const start = { verification: { status: "in_progress" } } as const;
    const { session } = send(here.store, request(owner, start as never));
    here.store.linkSessions(
      { sessionId: session.id, relatedSessionId: parent, relation: "related", linked: true },
      "agent",
    );
    const input = request(owner, { parentSessionId: parent });
    const first = send(here.store, input);
    const told = { id: parent, list: "parentSessionId", code: "linked_otherwise" } as const;
    expect(first.referenceWarnings).toEqual([{ ...told, relation: "related" }]);
    expectSaidAgain(here, input, first);

    const pair = { sessionId: session.id, relatedSessionId: parent };
    here.store.linkSessions(
      { sessionId: parent, relatedSessionId: session.id, relation: "continues", linked: true },
      "agent",
    );
    expectSaidAgain(here, input, first, { referenceWarnings: [{ ...told, relation: "continued_by" }] });
    here.store.linkSessions({ ...pair, linked: false }, "web");
    expectSaidAgain(here, input, first, { referenceWarnings: [{ ...told, code: "removed_by_person" }] });
    here.store.linkSessions({ ...pair, relation: "continues", linked: true }, "agent");
    expectSaidAgain(here, input, first, { referenceWarnings: undefined });
  });

  it("is not linked again after a person unlinked it", () => {
    const { here, owner, parent, relationsOf } = parented();
    const start = { verification: { status: "in_progress" }, parentSessionId: parent } as const;
    const { session } = send(here.store, request(owner, start as never));
    here.store.linkSessions({ sessionId: session.id, relatedSessionId: parent, linked: false }, "web");
    const done = send(here.store, request(owner, { parentSessionId: parent, relatedSessionIds: [parent] }));
    expect(done.referenceWarnings).toEqual([{ id: parent, list: "parentSessionId", code: "removed_by_person" }]);
    expect(relationsOf(session.id)).toEqual([]);
  });
});
