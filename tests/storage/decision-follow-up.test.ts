// What became of a decision the user made: the largest state of what it left, read from the rows as they are now. One
// test an entry that can change it; the histories of `decision-follow-up-model.test.ts` mix them.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listTextOf, privateBlocksOf } from "../../packages/core/src/index.js";
import type { DecisionFollowUp, WorkSummaryDecisionInput } from "../../packages/core/src/index.js";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fixture } from "../helpers/repro-fixture.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";

const TOTALS = "Show the true total on every list.";
const WEB = "Give the web list its total";
const AGENT = "Give the Agent list its total";
const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 5, 9);

type Sent = Pick<WorkSummaryDecisionInput, "places" | "rule">;

const user = (text: string, sent: Sent = {}): WorkSummaryDecisionInput => ({ text, origin: "user_requested", ...sent });
const done = { place: "The web list" };
const open = (nextStep: number) => ({ place: "The Agent list", nextStep });
const FINISHED: Sent = { places: [done] };

function world({ onDisk = false } = {}) {
  const { store, db, project } = fixture({ onDisk });
  const owner = project("demo");
  let writes = 0;
  const save = (decisions: WorkSummaryDecisionInput[], nextSteps: string[], more: Record<string, unknown> = {}) => {
    const key = `write-${(writes += 1)}`;
    const result = store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: "Fictional work.",
      completedAt: new Date(START + writes * DAY).toISOString(),
      workSummary: { outcomes: [], scope: [], decisions, verification: [], nextSteps },
      changedFiles: [],
      verification: { status: "passed" },
      ...more,
    });
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
    return result.session.id;
  };
  const patch = (sessionId: string, workSummary: { decisions?: WorkSummaryDecisionInput[]; nextSteps?: string[] }) => {
    const idempotencyKey = `write-${(writes += 1)}`;
    const result = store.updateSessionWorkSummary({ sessionId, idempotencyKey, mode: "patch", workSummary }, "agent");
    expect(result.outcome).toBe("work_summary_updated");
  };
  const itemOf = (text: string) => String(db.prepare("SELECT id FROM outstanding_items WHERE text = ?").get(text)!.id);
  const followUpOf = (text = TOTALS): DecisionFollowUp | undefined => {
    const list = store.listSessionDecisions({ status: "all", q: text });
    if (list.outcome !== "session_decisions") throw new Error(list.outcome);
    const [found] = list.items;
    // The list and the reads of one Session give one answer.
    if (found) {
      expect(store.getSessionDetail(found.sessionId)!.decisions.find(({ id }) => id === found.id)!.followUp).toEqual(
        found.followUp,
      );
    }
    return found?.followUp;
  };
  const stateOf = (text = TOTALS) => followUpOf(text)?.state;
  return { store, db, owner, save, patch, itemOf, followUpOf, stateOf };
}

describe("the verification of the Session a decision is done on", () => {
  const FAILED = { status: "failed" } as const;
  const MARK = { sourceState: "verification_failed" };

  it("marks the decision and the part it closed where it failed, and changes no state", () => {
    const { store, save, followUpOf, itemOf } = world();
    save([user(TOTALS, { places: [open(0), open(1)] })], [AGENT, WEB]);
    const [failing, passing] = [AGENT, WEB].map((text) =>
      save([], [], { resolvedOutstandingItemIds: [itemOf(text)] }),
    ) as [string, string];
    expect(followUpOf()).not.toHaveProperty("sourceState");
    store.updateSessionMetadata({ sessionId: failing, verification: FAILED });
    const { parts, ...whole } = followUpOf()!;
    expect(whole).toEqual({ state: "done", ...MARK });
    expect(parts.map(({ state, sourceState, closedBySession }) => [state, sourceState, closedBySession!.id])).toEqual([
      ["done", "verification_failed", failing],
      ["done", undefined, passing],
    ]);
    const counts = store.listSessionDecisions({ origin: "user_requested", status: "all" });
    expect(counts).toMatchObject({ followUpCounts: { done: 1, unknown: 0, doneSelfReported: 0 } });
    store.updateSessionMetadata({ sessionId: failing, verification: { status: "passed" } });
    expect(followUpOf()).not.toHaveProperty("sourceState");
  });

  it("says only that it is not known where that Session is voided too", () => {
    const { store, save, followUpOf, itemOf } = world();
    save([user(TOTALS, { places: [open(0)] })], [AGENT]);
    const closer = save([], [], { resolvedOutstandingItemIds: [itemOf(AGENT)], verification: FAILED });
    expect(followUpOf()).toMatchObject({ state: "done", ...MARK });
    store.setSessionVoid({ sessionId: closer, voided: true, reason: "Fictional." });
    expect(followUpOf()).toMatchObject({ state: "unknown", parts: [{ state: "unknown", reason: "voided" }] });
    expect(followUpOf()).not.toHaveProperty("sourceState");
  });

  it("marks what is done, or is a rule, on the word of its own Session, and nothing that is open or unknown", () => {
    const { save, followUpOf } = world();
    const sent = { verification: FAILED };
    save([user(TOTALS, FINISHED), user("Keep every total exact.", { places: [], rule: true })], [], sent);
    expect(followUpOf()).toEqual({ state: "done", selfReported: true, ...MARK, parts: [] });
    expect(followUpOf("Keep every total exact.")).toEqual({ state: "rule", ...MARK, parts: [] });
    save([user("Sort every list.", { places: [open(0)] }), user("Name every list.")], [WEB], sent);
    expect(followUpOf("Sort every list.")).not.toHaveProperty("sourceState");
    expect(followUpOf("Name every list.")).not.toHaveProperty("sourceState");
  });

  it("marks nothing a person closed", () => {
    const { store, save, followUpOf, itemOf } = world();
    save([user(TOTALS, { places: [open(0)] })], [AGENT], { verification: FAILED });
    store.updateOutstandingItemStatus(itemOf(AGENT), "completed", "web");
    expect(followUpOf()).toMatchObject({ state: "done" });
    expect(followUpOf()).not.toHaveProperty("sourceState");
  });
});

describe("what a save says is left", () => {
  it("is open from the first day while one of its places is, and done only once that is", () => {
    const { save, followUpOf, itemOf } = world();
    save([user(TOTALS, { places: [done, open(0)] })], [AGENT]);
    expect(followUpOf()).toEqual({ state: "open", parts: [{ state: "open", itemId: itemOf(AGENT), text: AGENT }] });
    save([], []);
    expect(followUpOf()!.state).toBe("open");
    const closer = save([], [], { resolvedOutstandingItemIds: [itemOf(AGENT)] });
    expect(followUpOf()).toEqual({
      state: "done",
      parts: [
        {
          state: "done",
          itemId: itemOf(AGENT),
          text: AGENT,
          closedBySession: { id: closer, title: "Session write-3" },
        },
      ],
    });
  });

  it("is done on its own word where nothing is left, and a rule where it says so", () => {
    const { save, followUpOf } = world();
    save([user(TOTALS, FINISHED), user("Keep every total exact.", { places: [], rule: true })], []);
    expect(followUpOf()).toEqual({ state: "done", selfReported: true, parts: [] });
    expect(followUpOf("Keep every total exact.")).toEqual({ state: "rule", parts: [] });
  });

  it.each<[string, Sent]>([
    ["nothing", {}],
    ["a rule and no places", { rule: true }],
    ["no place, which only a rule may", { places: [] }],
  ])("is not known where a save says %s", (_what, sent) => {
    const { save, followUpOf } = world();
    save([user(TOTALS, sent)], [AGENT]);
    expect(followUpOf()).toEqual({ state: "unknown", parts: [{ state: "unknown", reason: "unsaid" }] });
  });

  it("is not known for a next step the save does not have", () => {
    const { save, stateOf } = world();
    save([user(TOTALS, { places: [open(3)] })], [AGENT]);
    expect(stateOf()).toBe("unknown");
  });

  it("is still open where it is a rule too", () => {
    const { save, stateOf, itemOf, store } = world();
    save([user(TOTALS, { places: [open(0)], rule: true })], [AGENT]);
    expect(stateOf()).toBe("open");
    store.updateOutstandingItemStatus(itemOf(AGENT), "completed", "web");
    expect(stateOf()).toBe("rule");
  });

  it("answers with the places of the user's decisions that have a part nobody spoke for, until it is said", () => {
    const { store, owner, patch } = world();
    const request = {
      projectRoot: owner.root,
      idempotencyKey: "partly",
      title: "Session partly",
      summary: "Fictional work.",
      workSummary: {
        outcomes: [],
        scope: [],
        verification: [],
        nextSteps: [AGENT],
        decisions: [
          user(TOTALS),
          { text: "Read the rows once.", origin: "agent_autonomous" as const },
          user("Say how many are hidden.", FINISHED),
          user("Name the filter in the title.", { places: [open(7)] }),
        ],
      },
      changedFiles: [],
      verification: { status: "passed" as const },
    };
    const finalize = () => {
      const result = store.finalizeSession(request);
      if (result.outcome !== "finalized") throw new Error(result.outcome);
      return result;
    };
    const { session, decisionsUnsaid } = finalize();
    expect(decisionsUnsaid).toEqual([0, 3]);
    const update = (idempotencyKey: string, workSummary: object) => {
      const result = store.updateSessionWorkSummary(
        {
          sessionId: session.id,
          idempotencyKey,
          mode: "patch",
          workSummary,
        } as never,
        "web",
      );
      if (result.outcome !== "work_summary_updated") throw new Error(result.outcome);
      return result;
    };
    const decisions = [
      user(TOTALS, { places: [open(0)] }),
      request.workSummary.decisions[1],
      user("Say how many are hidden.", FINISHED),
      user("Name the filter in the title.", FINISHED),
    ];
    expect(update("said", { decisions, nextSteps: [AGENT] })).not.toHaveProperty("decisionsUnsaid");
    expect(finalize()).toMatchObject({ duplicate: true });
    expect(finalize()).not.toHaveProperty("decisionsUnsaid");
    // A next step more, and nobody says whose it is.
    patch(session.id, { nextSteps: [AGENT, WEB] });
    expect(finalize().decisionsUnsaid).toEqual([0, 2, 3]);
  });

  it("holds one item for each of the decisions that leave it", () => {
    const { save, stateOf } = world();
    save([user(TOTALS, { places: [open(0)] }), user("Say how many are hidden.", { places: [open(0)] })], [AGENT]);
    expect([stateOf(), stateOf("Say how many are hidden.")]).toEqual(["open", "open"]);
  });

  it("is told only of what the user decided", () => {
    const { save, followUpOf } = world();
    save([{ text: TOTALS, origin: "agent_autonomous", places: [open(0)] }], [AGENT]);
    expect(followUpOf()).toBeUndefined();
  });

  it("is said by the save that completes a start record", () => {
    const { save, stateOf } = world();
    save([user(TOTALS)], [AGENT], { idempotencyKey: "whole", verification: { status: "in_progress" } });
    expect(stateOf()).toBe("unknown");
    save([user(TOTALS, { places: [open(0)] })], [AGENT], { idempotencyKey: "whole" });
    expect(stateOf()).toBe("open");
  });
});

describe("a later write of the same Session", () => {
  it("keeps what was said where it adds no step, and doubts it where it adds one it does not speak of", () => {
    const { save, patch, stateOf, followUpOf } = world();
    const id = save([user(TOTALS, FINISHED)], [WEB]);
    patch(id, { nextSteps: [WEB] });
    patch(id, { decisions: [user(TOTALS)] });
    expect(stateOf()).toBe("done");
    patch(id, { nextSteps: [WEB, AGENT] });
    expect(followUpOf()).toEqual({ state: "unknown", parts: [{ state: "unknown", reason: "unsaid" }] });
    patch(id, { nextSteps: [WEB, AGENT, "One more"] });
    expect(followUpOf()!.parts).toHaveLength(1);
    patch(id, { decisions: [user(TOTALS, { places: [open(1)] })] });
    expect(stateOf()).toBe("open");
  });

  it("follows the item where the list is written in another order, and where its words are written again", () => {
    const { save, patch, followUpOf } = world();
    const id = save([user(TOTALS, { places: [open(1)] })], [WEB, AGENT]);
    patch(id, { nextSteps: [`${AGENT} again`, WEB] });
    const unsaid = { state: "unknown", reason: "unsaid" };
    expect(followUpOf()!.parts).toMatchObject([{ state: "open", text: `${AGENT} again` }, unsaid]);
  });

  it.each<[string, string[][]]>([
    ["puts a step back that it had let go", [[WEB], [], [WEB]]],
    ["words a step as another one", [[WEB], [AGENT]]],
    ["adds a step in the words of one it has", [[WEB], [WEB, WEB]]],
  ])("doubts it where a write %s, until it is said again", (_what, lists) => {
    const { save, patch, followUpOf, stateOf } = world();
    const session = save([user(TOTALS, FINISHED)], lists[0]!);
    for (const nextSteps of lists.slice(1)) patch(session, { nextSteps });
    expect(followUpOf()).toEqual({ state: "unknown", parts: [{ state: "unknown", reason: "unsaid" }] });
    patch(session, { decisions: [user(TOTALS, FINISHED)], nextSteps: lists.at(-1)! });
    expect(stateOf()).toBe("done");
  });

  it.each<[string, string[]]>([
    ["sends the same steps", [WEB, AGENT]],
    ["lets one go", [AGENT]],
    ["writes them in another order", [AGENT, WEB]],
  ])("keeps what was said where a write only %s", (_what, nextSteps) => {
    const { save, patch, stateOf } = world();
    const session = save([user(TOTALS, FINISHED)], [WEB, AGENT]);
    patch(session, { nextSteps });
    expect(stateOf()).toBe("done");
  });

  it("keeps what was said where a write only hides a block of a step", () => {
    const { store, db, save, stateOf } = world();
    const nextSteps = [`${WEB} <private>by hand</private>`, AGENT];
    const session = save([user(TOTALS)], []);
    const write = (decisions: WorkSummaryDecisionInput[] | undefined, hidden: { start: number; end: number }[]) => {
      const baseVersion = store.getSessionDetail(session)!.session.writeRevision!;
      const blocks = hidden.map((block) => ({ field: "workSummary.nextSteps" as const, ...block }));
      const workSummary = { ...(decisions ? { decisions } : {}), nextSteps };
      const privateSelection = { baseVersion, blocks };
      const idempotencyKey = `hide-${blocks.length}`;
      const update = { sessionId: session, idempotencyKey, mode: "patch" as const, workSummary, privateSelection };
      expect(store.updateSessionWorkSummary(update, "web").outcome).toBe("work_summary_updated");
    };
    const words = () => db.prepare("SELECT text FROM outstanding_items ORDER BY position").all();
    write([user(TOTALS, FINISHED)], []);
    expect(words()).toMatchObject(nextSteps.map((text) => ({ text })));
    write(undefined, privateBlocksOf(listTextOf(nextSteps)));
    expect(words()).toMatchObject([{ text: `${WEB} [REDACTED:private_block]` }, { text: AGENT }]);
    expect(stateOf()).toBe("done");
  });

  it("keeps what was said where a step a person has closed is put back", () => {
    const { store, save, patch, itemOf, stateOf } = world();
    const session = save([user(TOTALS, FINISHED)], [WEB]);
    store.updateOutstandingItemStatus(itemOf(WEB), "completed", "web");
    patch(session, { nextSteps: [] });
    patch(session, { nextSteps: [WEB] });
    expect(stateOf()).toBe("done");
  });

  it.each<[string, WorkSummaryDecisionInput[], WorkSummaryDecisionInput[], string[]]>([
    ["a part that is open", [user(TOTALS, FINISHED), user(TOTALS, { places: [open(0)] })], [user(TOTALS)], ["open"]],
    ["a part nobody spoke for", [user(TOTALS, FINISHED), user(TOTALS)], [user(TOTALS)], ["unknown"]],
    [
      "that it is a rule",
      [user(TOTALS, FINISHED), user(TOTALS, { ...FINISHED, rule: true })],
      [user(TOTALS)],
      ["rule"],
    ],
    [
      "each part, in every place that stays",
      [user(TOTALS, FINISHED), user(TOTALS, FINISHED), user(TOTALS, { places: [open(0)] })],
      [user(TOTALS), user(TOTALS)],
      ["open", "open"],
    ],
    [
      "but for what the write says",
      [user(TOTALS, FINISHED), user(TOTALS, { places: [open(0)] })],
      [user(TOTALS, FINISHED)],
      ["done"],
    ],
    [
      "whatever white space and full stop it was written with",
      [user(TOTALS, FINISHED), user("Show the  true total on every list", { places: [open(0)] })],
      [user(TOTALS)],
      ["open"],
    ],
    ["not of other words", [user(TOTALS, FINISHED), user("Another.", { places: [open(0)] })], [user(TOTALS)], ["done"]],
  ])(
    "keeps what each place of a decision left where a write lists it fewer times: %s",
    (_what, before, after, states) => {
      const { store, save, patch } = world();
      patch(save(before, [WEB]), { decisions: after });
      const list = store.listSessionDecisions({ status: "all" });
      if (list.outcome !== "session_decisions") throw new Error(list.outcome);
      expect(list.items.map(({ followUp }) => followUp!.state)).toEqual(states);
    },
  );

  it("keeps what is said since of the place that stays, whatever a reviewed one off the list had left", () => {
    const { store, db, owner, save, patch, stateOf } = world();
    const byAgent = (sent: Sent) => ({ ...user(TOTALS, sent), origin: "agent_autonomous" as const });
    const id = save([byAgent(FINISHED), byAgent({ places: [open(0)] })], [WEB]);
    // Both are reviewed, so the one a shorter list leaves out keeps its row.
    for (const row of db.prepare("SELECT id FROM session_decisions").all()) {
      const input = { projectRoot: owner.root, decisionId: String(row.id), reviewStatus: "confirmed" as const };
      expect(store.reviewSessionDecision(input).outcome).toBe("session_decision_reviewed");
    }
    patch(id, { decisions: [user(TOTALS, FINISHED)] });
    patch(id, { decisions: [user(TOTALS)] });
    expect(stateOf()).toBe("done");
  });

  it("doubts one that was off the list while a step came, where it is back with what it said", () => {
    const { store, owner, save, patch, db, stateOf } = world();
    const byAgent = { text: TOTALS, origin: "agent_autonomous" as const, ...FINISHED };
    const id = save([byAgent, user("Another.")], []);
    const decisionId = String(db.prepare("SELECT id FROM session_decisions WHERE text = ?").get(TOTALS)!.id);
    // Only a reviewed decision keeps its row off the list.
    const input = { projectRoot: owner.root, decisionId, reviewStatus: "confirmed" as const };
    expect(store.reviewSessionDecision(input).outcome).toBe("session_decision_reviewed");
    patch(id, { decisions: [user("Another.")] });
    patch(id, { nextSteps: [WEB] });
    patch(id, { decisions: [user(TOTALS), user("Another.")] });
    expect(stateOf()).toBe("unknown");
  });

  it("asks again for a decision whose words changed", () => {
    const { save, patch, stateOf } = world();
    const id = save([user(TOTALS, FINISHED)], []);
    patch(id, { decisions: [user("Show the exact total everywhere.")] });
    expect(stateOf("Show the exact total everywhere.")).toBe("unknown");
  });

  it("does not know of an item that only left the list, whoever edited it", () => {
    for (const source of ["agent", "web"] as const) {
      const { store, save, followUpOf } = world();
      const sessionId = save([user(TOTALS, { places: [open(0)] })], [AGENT]);
      store.updateSessionWorkSummary(
        { sessionId, idempotencyKey: "leave", mode: "patch", workSummary: { nextSteps: [] } },
        source,
      );
      expect(followUpOf()).toMatchObject({ state: "unknown", parts: [{ reason: "dropped" }] });
    }
  });

  it("is said by the editor of the App in the same way", () => {
    const { store, save, stateOf } = world();
    const sessionId = save([user(TOTALS)], []);
    const { writeRevision } = store.getSessionDetail(sessionId)!.session;
    const edit = (idempotencyKey: string, sent: Sent) =>
      store.saveSessionEdits(
        {
          sessionId,
          idempotencyKey,
          baseVersion: writeRevision!,
          workSummary: { decisions: [user(TOTALS, sent)], nextSteps: [AGENT] },
        },
        "web",
      ).outcome;
    expect(edit("edit", { places: [open(0)] })).toBe("session_edits_saved");
    expect(stateOf()).toBe("open");
    // Another answer under the same key is another request.
    expect(edit("edit", FINISHED)).not.toBe("session_edits_saved");
  });
});

describe("what happens to an item it left", () => {
  const left = (options: Parameters<typeof world>[0] = {}) => {
    const made = world(options);
    return { ...made, sessionId: made.save([user(TOTALS, { places: [open(0)] })], [AGENT]) };
  };

  it("closes and opens again by hand, one item or a batch of them", () => {
    const { store, stateOf, itemOf } = left();
    const states = (["completed", "not_needed", "pending"] as const).map((status) => {
      store.updateOutstandingItemStatus(itemOf(AGENT), status, "web");
      return stateOf();
    });
    expect(states).toEqual(["done", "not_needed", "open"]);
    store.batchUpdateOutstandingItemStatus({ itemIds: [itemOf(AGENT)], status: "completed" });
    expect(stateOf()).toBe("done");
  });

  it("is replaced by a later Session, which does not say it is done", () => {
    const { save, followUpOf, itemOf } = left();
    const closer = save([], ["A smaller list"], { supersededOutstandingItemIds: [itemOf(AGENT)] });
    expect(followUpOf()).toMatchObject({
      state: "unknown",
      parts: [{ reason: "replaced", closedBySession: { id: closer } }],
    });
  });

  it.each([
    ["completed", "done"],
    ["not_needed", "not_needed"],
  ] as const)("is closed as %s by a cleanup review", (status, state) => {
    const { store, owner, save, followUpOf, itemOf } = left();
    const evidence = save([], []);
    const made = store.createOutstandingCleanupRequest({ projectId: owner.id, idempotencyKey: "ask" });
    if (made.outcome !== "outstanding_cleanup_request_created") throw new Error(made.outcome);
    store.submitOutstandingCleanupProposals({
      requestId: made.request.id,
      idempotencyKey: "review",
      examinedItemIds: [itemOf(AGENT)],
      proposals: [{ itemId: itemOf(AGENT), status, reason: "Checked.", evidenceSessionIds: [evidence] }],
    });
    expect(followUpOf()).toEqual({ state, parts: [{ state, itemId: itemOf(AGENT), text: AGENT }] });
  });

  it("is what a cleanup review made of an item whose own time is ahead of the clock", () => {
    const { store, db, owner, save, followUpOf, itemOf } = left();
    const evidence = save([], []);
    db.prepare("UPDATE outstanding_items SET updated_at = '2999-01-01T00:00:00.000Z' WHERE text = ?").run(AGENT);
    save([], ["Give every list its total"], { supersededOutstandingItemIds: [itemOf(AGENT)] });
    expect(followUpOf()!.state).toBe("unknown");
    store.updateOutstandingItemStatus(itemOf(AGENT), "pending", "web");
    const made = store.createOutstandingCleanupRequest({ projectId: owner.id, idempotencyKey: "ask" });
    if (made.outcome !== "outstanding_cleanup_request_created") throw new Error(made.outcome);
    store.submitOutstandingCleanupProposals({
      requestId: made.request.id,
      idempotencyKey: "review",
      examinedItemIds: [itemOf(AGENT)],
      proposals: [{ itemId: itemOf(AGENT), status: "not_needed", reason: "Checked.", evidenceSessionIds: [evidence] }],
    });
    expect(followUpOf()!.state).toBe("not_needed");
  });

  it("is not known to be done once the Session that closed it is voided or deleted", () => {
    const { store, save, stateOf, followUpOf, itemOf } = left({ onDisk: true });
    const closer = save([], [], { resolvedOutstandingItemIds: [itemOf(AGENT)] });
    store.setSessionVoid({ sessionId: closer, voided: true, reason: "A duplicate." });
    expect(followUpOf()).toMatchObject({
      state: "unknown",
      parts: [{ reason: "voided", closedBySession: { id: closer } }],
    });
    store.setSessionVoid({ sessionId: closer, voided: false });
    expect(stateOf()).toBe("done");
    store.setSessionVoid({ sessionId: closer, voided: true, reason: "A duplicate." });
    expect(store.deleteSession(closer).outcome).toBe("session_deleted");
    expect(followUpOf()).toMatchObject({ state: "unknown", parts: [{ reason: "voided" }] });
  });

  it("knows who closed it where an earlier release dated that before the item itself", () => {
    const { store, db, save, itemOf, followUpOf } = world();
    save([user(TOTALS, { places: [open(0)] })], [WEB]);
    const closer = save([], [], { resolvedOutstandingItemIds: [itemOf(WEB)] });
    db.exec(`DROP TRIGGER trg_outstanding_item_events_no_update;
      UPDATE outstanding_item_events SET created_at = '2020-01-01T00:00:00.000Z' WHERE to_status = 'completed'`);
    expect(followUpOf()).toMatchObject({ state: "done" });
    store.setSessionVoid({ sessionId: closer, voided: true, reason: "A mistake." });
    expect(followUpOf()).toMatchObject({ state: "unknown", parts: [{ reason: "voided" }] });
  });

  it("is not listed once the Session of the decision is voided", () => {
    const { store, followUpOf, sessionId } = left();
    store.setSessionVoid({ sessionId, voided: true, reason: "A duplicate." });
    expect(followUpOf()).toBeUndefined();
  });

  it("stays as it is through a backfill of the Session's metadata", () => {
    const { store, stateOf, sessionId } = left();
    store.applyMetadataBackfill({ updates: [{ sessionId, changedFiles: ["src/list.ts"] }] });
    expect(stateOf()).toBe("open");
  });

  it("is read as it was from a restored backup", () => {
    const { store, owner, itemOf } = left({ onDisk: true });
    const source = join(owner.root, "backup.sqlite");
    store.exportTo(source);
    store.updateOutstandingItemStatus(itemOf(AGENT), "completed", "web");
    const path = join(owner.root, "restored.sqlite");
    restoreDatabase({
      source,
      databasePath: path,
      upgradeAllowedAt: databaseName(path),
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
    });
    const restored = new WorkIntelligenceStore(path);
    try {
      expect(restored.listSessionDecisions({ followUp: "open" })).toMatchObject({ total: 1 });
    } finally {
      restored.close();
    }
  });
});

describe("an upgrade to the column", () => {
  it("says of every decision of before that nobody spoke for it, whatever its Session has open", () => {
    const { db, save, stateOf } = world();
    save([user(TOTALS, FINISHED)], []);
    save([user("Say how many are hidden.", { places: [open(0)] })], [AGENT]);
    undoSchemaMigration(db, 99);
    undoSchemaMigration(db, 98);
    undoSchemaMigration(db, 97);
    applySchemaMigrations(db, { timeHashes: null });
    expect([stateOf(), stateOf("Say how many are hidden.")]).toEqual(["unknown", "unknown"]);
  });
});

describe("the list of the user's decisions", () => {
  const mixed = () => {
    const made = world();
    made.save(
      [
        user("One open", { places: [open(0)] }),
        user("Two done", FINISHED),
        user("Three unsaid"),
        user("Four a rule", { places: [], rule: true }),
        user("Five left", { places: [open(1)] }),
        user("Six left", { places: [open(2)] }),
        { text: "Seven of the Agent", origin: "agent_autonomous" },
        "Eight of nobody" as never,
      ],
      [AGENT, WEB, "Count what is hidden"],
    );
    made.store.updateOutstandingItemStatus(made.itemOf(WEB), "completed", "web");
    made.store.updateOutstandingItemStatus(made.itemOf("Count what is hidden"), "not_needed", "web");
    return made;
  };
  const COUNTS = { open: 1, unknown: 1, done: 2, doneSelfReported: 1, not_needed: 1, rule: 1 };

  it("counts each state, those done on their own word apart, and those of no recorded origin beside the total", () => {
    const { store } = mixed();
    expect(store.listSessionDecisions({ origin: "user_requested", status: "all" })).toMatchObject({
      total: 6,
      unspecifiedOriginCount: 1,
      followUpCounts: COUNTS,
    });
  });

  it.each([
    ["open", ["One open"]],
    ["unknown", ["Three unsaid"]],
    ["done", ["Two done", "Five left"]],
    ["not_needed", ["Six left"]],
    ["rule", ["Four a rule"]],
  ] as const)("narrows to %s, whatever their review, and counts the others still", (followUp, texts) => {
    const { store } = mixed();
    const list = store.listSessionDecisions({ followUp });
    expect(list).toMatchObject({ total: texts.length, unspecifiedOriginCount: 1, followUpCounts: COUNTS });
    expect(list.outcome === "session_decisions" && list.items.map(({ text }) => text)).toEqual(texts);
  });

  it("walks the pages of one state without a gap or a repeat, and binds the cursor to it", () => {
    const { store, save } = world();
    save(
      Array.from({ length: 9 }, (_, index) => user(`Total ${index}`, index % 2 ? FINISHED : {})),
      [],
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = store.listSessionDecisions({ followUp: "unknown", limit: 2, ...(cursor ? { cursor } : {}) });
      if (page.outcome !== "session_decisions") throw new Error(page.outcome);
      seen.push(...page.items.map(({ position }) => String(position)));
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
      if (cursor) expect(store.listSessionDecisions({ followUp: "done", cursor }).outcome).toBe("invalid_cursor");
    } while (cursor);
    expect(seen).toEqual(["0", "2", "4", "6", "8"]);
  });

  it("says no state where the list is not of the user's decisions", () => {
    const { store } = mixed();
    const list = store.listSessionDecisions({});
    expect(list).not.toHaveProperty("followUpCounts");
    expect(list).toMatchObject({ total: 1, items: [{ text: "Seven of the Agent" }] });
  });
});
