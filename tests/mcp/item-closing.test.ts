// Who closed an outstanding item and what that work verified, alike wherever it is told (#745). Each scenario makes one
// closed item; every exit reads it, and the filter finds it under the closer its field names and no other.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOutstandingItems } from "../../apps/mcp/src/outstanding-list.js";
import {
  OUTSTANDING_ITEM_CLOSED_BY,
  type ItemClosing,
  type OutstandingItemStatus,
  type SessionAgentReadQuery,
  type SessionVerificationFilter,
} from "../../packages/core/src/index.js";
import { importChoosing } from "../helpers/import-choices.js";
import { cleanup, fileOf, finalize, first, row, twin, type Pc } from "../storage/rt-p4-core/world.js";

const STEP = "Measure the valve.";
const KEPT = "Label the valve.";
const DECISION = { text: "Keep it dry.", origin: "user_requested", places: [{ place: "The valve", nextStep: 0 }] };
const lists = (nextSteps: string[], decisions: unknown[] = []) => ({
  outcomes: ["Done."],
  scope: [],
  decisions,
  verification: [],
  nextSteps,
});
let now = 0;

beforeEach(() => {
  now = Date.UTC(2030, 0, 1);
  vi.useFakeTimers({ toFake: ["Date"], now });
});
afterEach(() => void vi.useRealTimers());
afterAll(cleanup);

const later = () => void vi.setSystemTime((now += 60_000));
const idOf = (pc: Pc) => String(row(pc, "outstanding_items", `text = '${STEP}'`).id);
const statusOf = (pc: Pc) => row(pc, "outstanding_items", `text = '${STEP}'`).status as OutstandingItemStatus;
const sourceOf = (pc: Pc) => String(row(pc, "sessions", "title = 'Title 0'").id);

/** A computer whose Session `Title 0` left `STEP`, for a decision of the user. */
const start = () => first("A", { workSummary: lists([STEP, KEPT], [DECISION]) });
function work(pc: Pc, key: string, verification: object = { status: "passed" }): string {
  later();
  return finalize(pc, {
    idempotencyKey: `work-${key}`,
    title: key,
    diagrams: [],
    workSummary: lists([`After ${key}.`]),
    verification,
  });
}
function close(pc: Pc, sessionId: string, list = "resolvedOutstandingItemIds"): void {
  later();
  const result = pc.store.resolveOutstandingItems({ sessionId, [list]: [idOf(pc)] });
  if (result.outcome !== "outstanding_items_resolved" || result.outstandingItemWarnings)
    throw new Error(JSON.stringify(result));
}
function byHand(pc: Pc, status: OutstandingItemStatus): void {
  later();
  const { outcome } = pc.store.updateOutstandingItemStatus(idOf(pc), status, "web");
  expect(outcome).toBe("outstanding_item_updated");
}
function leaveOut(pc: Pc, source: "agent" | "web"): void {
  later();
  const input = { sessionId: sourceOf(pc), idempotencyKey: `leave-${source}`, mode: "patch" as const };
  const result = pc.store.updateSessionWorkSummary({ ...input, workSummary: { nextSteps: [KEPT] } }, source);
  expect(result.outcome).toBe("work_summary_updated");
}
function review(pc: Pc, status: "completed" | "acknowledged", evidenceSessionIds: string[]): void {
  later();
  const made = pc.store.createOutstandingCleanupRequest({ projectId: pc.projectId, idempotencyKey: "ask" });
  if (made.outcome !== "outstanding_cleanup_request_created") throw new Error(made.outcome);
  const result = pc.store.submitOutstandingCleanupProposals({
    requestId: made.request.id,
    idempotencyKey: "review",
    examinedItemIds: [idOf(pc)],
    proposals: [{ itemId: idOf(pc), status, reason: "Checked.", evidenceSessionIds }],
  });
  expect(result.outcome).toBe("outstanding_cleanup_proposals_submitted");
}
const setVoid = (pc: Pc, sessionId: string, voided: boolean) =>
  void pc.store.setSessionVoid({ sessionId, voided, ...(voided ? { reason: "Fictional." } : {}) });
function purge(pc: Pc, sessionId: string): void {
  setVoid(pc, sessionId, true);
  expect(pc.store.deleteSession(sessionId).outcome).toBe("session_deleted");
}
/** The rows of the file or of this computer, and the events of both. */
function take(to: Pc, from: Pc, side: "local" | "file"): void {
  later();
  const bundle = fileOf(from);
  const { planDigest } = to.store.previewProjectDataImport({ bundle, strategy: "newer-wins" });
  importChoosing(to.store, { bundle, strategy: "newer-wins", expectedPlanDigest: planDigest }, side);
  to.store.updateProject(to.projectId, { status: "tracked" });
}

/** The fields a closing has, wherever it stands. */
const closingOf = ({ closedBy, closedBySession, closedByReview, closingDoubt }: ItemClosing): ItemClosing =>
  JSON.parse(JSON.stringify({ closedBy, closedBySession, closedByReview, closingDoubt })) as ItemClosing;
function itemsOf(pc: Pc, status: OutstandingItemStatus, more: object = {}) {
  const page = pc.store.listOutstandingItems({ projectId: pc.projectId, status, pageSize: 100, ...more });
  if (page.outcome !== "outstanding_items") throw new Error(page.outcome);
  return page;
}
const EXITS: Record<string, (pc: Pc, status: OutstandingItemStatus) => ItemClosing> = {
  "the list of a project": (pc, status) => itemsOf(pc, status).items.find(({ text }) => text === STEP)!,
  "the list across projects": (pc, status) =>
    itemsOf(pc, status, { projectId: undefined }).items.find(({ text }) => text === STEP)!,
  "the list of its Session": (pc, status) =>
    itemsOf(pc, status, { sourceSessionId: sourceOf(pc) }).items.find(({ text }) => text === STEP)!,
  "the walk of an Agent": (pc, status) => {
    const page = pc.store.walkOutstandingItems({ projectRoot: pc.root, status, limit: 50 });
    if (page.outcome !== "outstanding_items") throw new Error(page.outcome);
    return page.items.find(({ text }) => text === STEP)!;
  },
  "a change of status": (pc, status) => {
    const result = pc.store.updateOutstandingItemStatus(idOf(pc), status, "web");
    if (result.outcome !== "outstanding_item_updated" || !result.duplicate) throw new Error(result.outcome);
    return result.item;
  },
  "a change of many": (pc, status) => {
    const result = pc.store.batchUpdateOutstandingItemStatus({ itemIds: [idOf(pc)], status });
    if (result.outcome !== "outstanding_items_updated" || !result.duplicate) throw new Error(result.outcome);
    return result.items[0]!;
  },
};
/** An Agent's list says a closer's fields in its page's dictionary. */
function listedForAgent(pc: Pc, status: OutstandingItemStatus): ItemClosing {
  const page = listOutstandingItems(pc.store, { projectRoot: pc.root, status, limit: 50 });
  if (page.outcome !== "outstanding_items") throw new Error(page.outcome);
  const item = page.items.find(({ text }) => text === STEP)!;
  const id = item.closedBySessionId;
  if (id === undefined) return closingOf(item);
  const { title, completedAt, verification } = page.sessions[id]!;
  return closingOf({ ...item, closedBySession: { id, title, completedAt, verification: verification! } });
}
const AGENT_READS: Record<string, Omit<SessionAgentReadQuery, "sessionId">> = {
  whole: {},
  handoff: { view: "handoff" },
  completion: { view: "completion" },
  "one field": { select: ["session.workSummary.nextSteps"] },
};
function readByAgent(pc: Pc, query: Omit<SessionAgentReadQuery, "sessionId">) {
  const result = pc.store.getSessionDetailForAgent({ sessionId: sourceOf(pc), ...query });
  if (result.outcome !== "session_detail") throw new Error(result.outcome);
  return result;
}

type Scenario = (pc: Pc) => { at?: Pc; closer?: string };
type Expected = Omit<ItemClosing, "closedBySession"> & { verification?: SessionVerificationFilter; left?: true };
const later_session = "later_session";
/** `left`: the item is off its Session's list, so the Session's detail has no place that tells of it. */
const SCENARIOS: Record<string, [Scenario, Expected]> = {
  "the last of three later Sessions": [
    (pc) => {
      const [, closer] = [work(pc, "one"), work(pc, "two"), work(pc, "three")];
      close(pc, closer);
      return { closer };
    },
    { closedBy: later_session, verification: "passed" },
  ],
  "a Session that replaced it": [
    (pc) => {
      const closer = work(pc, "one", { status: "passed", gaps: ["Not under load."] });
      close(pc, closer, "supersededOutstandingItemIds");
      return { closer };
    },
    { closedBy: later_session, verification: "partial" },
  ],
  "a Session whose check failed": [
    (pc) => {
      const closer = work(pc, "one", { status: "failed" });
      close(pc, closer);
      return { closer };
    },
    { closedBy: later_session, verification: "failed" },
  ],
  "a Session that ran no check": [
    (pc) => {
      const closer = work(pc, "one", { status: "not_run" });
      close(pc, closer);
      return { closer };
    },
    { closedBy: later_session, verification: "not_run" },
  ],
  "a Session that reported no check": [
    (pc) => {
      const closer = work(pc, "one", undefined as never);
      pc.db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(closer);
      close(pc, closer);
      return { closer };
    },
    { closedBy: later_session, verification: "not_supplied" },
  ],
  "its own Session": [
    (pc) => {
      close(pc, sourceOf(pc));
      return { closer: sourceOf(pc) };
    },
    { closedBy: "self_reported", verification: "passed" },
  ],
  "its own Session, which left it out": [
    (pc) => {
      leaveOut(pc, "agent");
      return {};
    },
    { closedBy: "source_session", left: true },
  ],
  "a person who edited its Session": [
    (pc) => {
      leaveOut(pc, "web");
      return {};
    },
    { closedBy: "user", left: true },
  ],
  "a person": [
    (pc) => {
      byHand(pc, "completed");
      return {};
    },
    { closedBy: "user" },
  ],
  "a cleanup review": [
    (pc) => {
      review(pc, "completed", [work(pc, "one"), work(pc, "two")]);
      return {};
    },
    { closedBy: "cleanup_review", closedByReview: { acknowledged: false, evidenceCount: 2 } },
  ],
  "a cleanup review that noted a limitation": [
    (pc) => {
      review(pc, "acknowledged", []);
      return {};
    },
    { closedBy: "cleanup_review", closedByReview: { acknowledged: true, evidenceCount: 0 } },
  ],
  "a cleanup review one of whose Sessions was voided": [
    (pc) => {
      const [one, two] = [work(pc, "one"), work(pc, "two")];
      review(pc, "completed", [one, two]);
      setVoid(pc, one, true);
      return {};
    },
    {
      closedBy: "cleanup_review",
      closedByReview: { acknowledged: false, evidenceCount: 2 },
      closingDoubt: "voided",
    },
  ],
  "another Session after a person opened it again": [
    (pc) => {
      const [one, two] = [work(pc, "one"), work(pc, "two", { status: "failed" })];
      close(pc, one);
      byHand(pc, "pending");
      close(pc, two);
      return { closer: two };
    },
    { closedBy: later_session, verification: "failed" },
  ],
  "a Session that was voided": [
    (pc) => {
      const closer = work(pc, "one");
      close(pc, closer);
      setVoid(pc, closer, true);
      return { closer };
    },
    { closedBy: later_session, verification: "passed", closingDoubt: "voided" },
  ],
  "a Session that was restored": [
    (pc) => {
      const closer = work(pc, "one");
      close(pc, closer);
      setVoid(pc, closer, true);
      setVoid(pc, closer, false);
      return { closer };
    },
    { closedBy: later_session, verification: "passed" },
  ],
  "a Session that was deleted for good": [
    (pc) => {
      const closer = work(pc, "one");
      close(pc, closer);
      purge(pc, closer);
      return {};
    },
    { closedBy: later_session, closingDoubt: "closer_not_here" },
  ],
  "a Session on the other computer, taken from its file": [
    (pc) => {
      const there = twin(pc, "there");
      const closer = work(there, "one");
      close(there, closer);
      take(pc, there, "file");
      return { closer };
    },
    { closedBy: later_session, verification: "passed" },
  ],
  "a person here, though the file has a later closing by a Session": [
    (pc) => {
      const closer = work(pc, "one");
      const there = twin(pc, "there");
      byHand(pc, "completed");
      close(there, closer);
      byHand(there, "pending");
      take(pc, there, "local");
      return {};
    },
    { closedBy: "user" },
  ],
  "two Sessions, one on each computer in one instant": [
    (pc) => {
      const [one, two] = [work(pc, "one"), work(pc, "two")];
      const there = twin(pc, "there");
      close(pc, one);
      now -= 60_000;
      close(there, two);
      take(pc, there, "local");
      return {};
    },
    { closedBy: later_session, closingDoubt: "several" },
  ],
  "a person here and a Session there in one instant": [
    (pc) => {
      const closer = work(pc, "one");
      const there = twin(pc, "there");
      byHand(pc, "completed");
      now -= 60_000;
      close(there, closer);
      take(pc, there, "local");
      return {};
    },
    { closedBy: "unknown", closingDoubt: "several" },
  ],
  "nobody the record names": [
    (pc) => {
      pc.db.prepare("UPDATE outstanding_items SET status = 'completed' WHERE id = ?").run(idOf(pc));
      return {};
    },
    { closedBy: "unknown", closingDoubt: "no_event" },
  ],
  "an upgrade": [
    (pc) => {
      const item = row(pc, "outstanding_items", `text = '${STEP}'`);
      pc.db.prepare("UPDATE outstanding_items SET status = 'completed' WHERE id = ?").run(item.id!);
      pc.db
        .prepare(
          `INSERT INTO outstanding_item_events (id, item_id, project_id, from_status, to_status, source, created_at)
           VALUES ('upgraded', ?, ?, 'pending', 'completed', 'migration', ?)`,
        )
        .run(item.id!, item.project_id!, item.updated_at!);
      return {};
    },
    { closedBy: "migration" },
  ],
};

describe.each(Object.entries(SCENARIOS))("an item closed by %s", (_, [scenario, { verification, left, ...rest }]) => {
  it("is said to be closed so by every exit, and found by that closer alone", () => {
    const pc = start();
    const { closer } = scenario(pc);
    const session = closer === undefined ? undefined : row(pc, "sessions", `id = '${closer}'`);
    const closing: ItemClosing = {
      ...rest,
      ...(session
        ? {
            closedBySession: {
              id: closer!,
              title: session.title!,
              completedAt: session.completed_at!,
              verification: verification!,
            },
          }
        : {}),
    };
    const status = statusOf(pc);
    expect(status).not.toBe("pending");
    for (const [exit, read] of Object.entries(EXITS))
      expect([exit, closingOf(read(pc, status))]).toEqual([exit, closing]);

    // An Agent reads what a review rests on by the review's own request.
    const { closedByReview: _review, ...forAgent } = closing;
    expect(listedForAgent(pc, status)).toEqual(forAgent);

    const detail = pc.store.getSessionDetail(sourceOf(pc))!;
    const place = detail.session.workSummary!.nextSteps.indexOf(STEP);
    expect(place === -1).toBe(left === true);
    if (place !== -1) {
      const { status: told, ...of } = detail.nextStepStatuses![place]!;
      expect([told, of]).toEqual([status, closing]);
      for (const [read, query] of Object.entries(AGENT_READS)) {
        const { nextStepStatuses, session: of } = readByAgent(pc, query);
        expect([read, of.workSummary!.nextSteps![place]]).toEqual([read, STEP]);
        expect([read, nextStepStatuses![place]]).toEqual([read, { step: STEP, status, ...forAgent }]);
      }
      const part = detail.decisions[0]!.followUp!.parts[0]!;
      // The decision tells the same closer, of the same rows, and no more of it than its name.
      const named = closing.closedBySession;
      expect(part.closedBySession).toEqual(named && { id: named.id, title: named.title });
      expect(part.reason === "voided").toBe(["voided", "closer_not_here"].includes(closing.closingDoubt ?? ""));
    }

    const found = OUTSTANDING_ITEM_CLOSED_BY.filter((closedBy) => {
      const { items, pageInfo } = itemsOf(pc, status, { closedBy: [closedBy] });
      expect(pageInfo.total).toBe(items.length);
      return items.some(({ text }) => text === STEP);
    });
    expect(found).toEqual([closing.closedBy]);
  });
});

describe("the closers an item can have", () => {
  it("part the closed items: each is found by its own closer, and the counts add up to the total", () => {
    const pc = first("A", { workSummary: undefined });
    const makers: Array<(id: string) => void> = [
      (id) => void pc.store.updateOutstandingItemStatus(id, "completed", "web"),
      (id) => void pc.store.resolveOutstandingItems({ sessionId: sourceOf(pc), resolvedOutstandingItemIds: [id] }),
      (id) =>
        void pc.store.resolveOutstandingItems({ sessionId: work(pc, `c-${id}`), resolvedOutstandingItemIds: [id] }),
      (id) => void pc.db.prepare("UPDATE outstanding_items SET status = 'completed' WHERE id = ?").run(id),
    ];
    const steps = Array.from({ length: 22 }, (_, index) => `Turn valve ${index}.`);
    pc.store.updateSessionWorkSummary(
      { sessionId: sourceOf(pc), idempotencyKey: "many", mode: "patch", workSummary: { nextSteps: steps } },
      "agent",
    );
    const open = itemsOf(pc, "pending", { sourceSessionId: sourceOf(pc) }).items;
    expect(open).toHaveLength(steps.length);
    open.forEach(({ id }, index) => makers[index % makers.length]!(id));

    const all = itemsOf(pc, "completed");
    expect(all.pageInfo.total).toBe(steps.length);
    const parts = OUTSTANDING_ITEM_CLOSED_BY.map((closedBy) => {
      const ids = itemsOf(pc, "completed", { closedBy: [closedBy] }).items.map(({ id }) => id);
      expect(ids).toEqual(all.items.filter((item) => item.closedBy === closedBy).map(({ id }) => id));
      return ids.length;
    });
    expect(parts.reduce((sum, count) => sum + count, 0)).toBe(all.pageInfo.total);
    expect(parts.filter((count) => count > 0)).toHaveLength(makers.length);
  });

  it("say what the Session verified now, though nothing of the item was written", () => {
    const pc = start();
    const closer = work(pc, "one", { status: "failed" });
    close(pc, closer);
    const before = row(pc, "outstanding_items", `text = '${STEP}'`);
    const told = () => EXITS["the list of a project"]!(pc, "completed").closedBySession!.verification;
    expect(told()).toBe("failed");
    const { revision } = readByAgent(pc, {}).session;
    expect(pc.store.getSessionDetailForAgent({ sessionId: sourceOf(pc), knownRevision: revision }).outcome).toBe(
      "session_unchanged",
    );
    later();
    pc.store.updateSessionVerification(closer, { status: "passed", summary: "Passed." }, "agent");
    expect(told()).toBe("passed");
    for (const query of Object.values(AGENT_READS))
      expect(
        readByAgent(pc, { ...query, knownRevision: revision }).nextStepStatuses![0]!.closedBySession,
      ).toMatchObject({
        id: closer,
        verification: "passed",
      });
    expect(row(pc, "outstanding_items", `text = '${STEP}'`)).toEqual(before);
  });

  it("say nothing of a pending item", () => {
    const pc = start();
    expect(closingOf(EXITS["the list of a project"]!(pc, "pending"))).toEqual({});
  });
});
