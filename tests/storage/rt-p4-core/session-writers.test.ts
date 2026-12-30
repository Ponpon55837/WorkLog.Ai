// Every way the decisions and the items of a Session change: what counts it, and whether another change of the Session
// on another computer can take it away without a word.
import { afterAll, describe, expect, it } from "vitest";
import { asRead } from "../../helpers/submit-as-read.js";
import { bring, cleanup, conflicts, fileOf, finalize, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);
const OWN = "title <> 'Other'";
type Decision = { text: string; origin: string };
const DRY: Decision = { text: "Keep it dry.", origin: "agent_autonomous" };
const COLD: Decision = { text: "Keep it cold.", origin: "agent_autonomous" };
const said = (decisions: Decision[], nextSteps: string[]) => ({
  outcomes: ["The valve holds."],
  scope: ["src"],
  decisions,
  verification: ["Checked."],
  nextSteps,
});
const START = said([DRY, COLD], ["Measure the valve.", "Paint the valve."]);
const session = (pc: Pc) => row(pc, "sessions", OWN);
const decision = (pc: Pc) => row(pc, "session_decisions", "text = 'Keep it dry.'");
const item = (pc: Pc) => row(pc, "outstanding_items", "text = 'Measure the valve.'");
const write = (pc: Pc, workSummary: object) =>
  finalize(pc, {
    verification: { status: "in_progress" },
    workSummary,
    idempotencyKey: String(session(pc).idempotency_key),
  });
const done = (result: { outcome: string }) => {
  if (/not_found|skipped|rejected|conflict|stale|refused/u.test(result.outcome))
    throw new Error(JSON.stringify(result));
  return result;
};
const judge = (pc: Pc, verdict: object) => {
  const asked = pc.store.requestAgentReview({ projectRoot: pc.root, idempotencyKey: "ask" });
  if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
  const input = {
    requestId: asked.request.id,
    idempotencyKey: "answer",
    verdicts: [{ itemKind: "decision", itemId: String(decision(pc).id), reason: "Fictional.", ...verdict }],
  };
  done(pc.store.submitAgentReviewVerdicts(asRead(pc.store, input as never)));
  return asked.request.id;
};
const cleanupRequest = (pc: Pc, status: string) => {
  const made = pc.store.createOutstandingCleanupRequest({ projectId: pc.projectId, idempotencyKey: "clean" });
  if (made.outcome !== "outstanding_cleanup_request_created") throw new Error(made.outcome);
  const itemId = String(item(pc).id);
  done(
    pc.store.submitOutstandingCleanupProposals({
      requestId: made.request.id,
      idempotencyKey: "cleaned",
      examinedItemIds: [itemId],
      proposals: [{ itemId, status, reason: "Fictional.", evidenceSessionIds: [] }],
    } as never),
  );
};

/** What each writer moves: the counts of the Session, of a decision, of an item. */
const WRITERS: Array<[name: string, counted: string, act: (pc: Pc) => unknown]> = [
  [
    "a person confirms a decision",
    "session_decisions",
    (pc) =>
      done(
        pc.store.reviewSessionDecision({
          decisionId: String(decision(pc).id),
          projectRoot: pc.root,
          reviewStatus: "confirmed",
        }),
      ),
  ],
  ["an Agent confirms a decision", "session_decisions", (pc) => judge(pc, { verdict: "confirm" })],
  [
    "a person takes back what an Agent confirmed",
    "session_decisions",
    (pc) => {
      const expectedRequestId = judge(pc, { verdict: "confirm" });
      done(
        pc.store.overturnAgentReview({
          projectRoot: pc.root,
          itemKind: "decision",
          itemId: String(decision(pc).id),
          expectedRequestId,
        }),
      );
    },
  ],
  [
    "a finalize names another origin of a decision",
    "sessions + session_decisions",
    (pc) => write(pc, { ...START, decisions: [{ ...DRY, origin: "user_requested" }, COLD] }),
  ],
  ["a finalize orders the decisions otherwise", "sessions", (pc) => write(pc, { ...START, decisions: [COLD, DRY] })],
  [
    "a finalize leaves a decision out",
    "sessions + session_decisions",
    (pc) => write(pc, { ...START, decisions: [COLD] }),
  ],
  [
    "a save of the work summary names another origin",
    "sessions + session_decisions",
    (pc) =>
      done(
        pc.store.updateSessionWorkSummary(
          {
            sessionId: String(session(pc).id),
            idempotencyKey: "save",
            workSummary: { ...START, decisions: [{ ...DRY, origin: "user_requested" }, COLD] },
          } as never,
          "web",
        ),
      ),
  ],
  [
    "a finalize at the same times names another origin",
    "sessions + session_decisions",
    (pc) => {
      const { started_at: startedAt, completed_at: completedAt } = session(pc);
      finalize(pc, {
        verification: { status: "in_progress" },
        workSummary: { ...START, decisions: [{ ...DRY, origin: "user_requested" }, COLD] },
        idempotencyKey: String(session(pc).idempotency_key),
        ...(startedAt ? { startedAt } : {}),
        completedAt,
      });
    },
  ],
  [
    "a status of an item",
    "outstanding_items",
    (pc) => done(pc.store.updateOutstandingItemStatus(String(item(pc).id), "completed", "web") as never),
  ],
  [
    "a status of several items",
    "outstanding_items",
    (pc) =>
      done(
        pc.store.batchUpdateOutstandingItemStatus({ itemIds: [String(item(pc).id)], status: "not_needed" }) as never,
      ),
  ],
  [
    "another Session resolves an item",
    "outstanding_items",
    (pc) => {
      finalize(pc, { idempotencyKey: "later", title: "Later", diagrams: [], workSummary: undefined });
      const by = String(row(pc, "sessions", "title = 'Later'").id);
      done(
        pc.store.resolveOutstandingItems({ sessionId: by, resolvedOutstandingItemIds: [String(item(pc).id)] }) as never,
      );
      pc.store.updateSessionTitle({ sessionId: by, title: "Other" });
    },
  ],
  ["a cleanup closes an item", "outstanding_items", (pc) => cleanupRequest(pc, "acknowledged")],
  [
    "a finalize leaves an item out",
    "sessions + outstanding_items",
    (pc) => write(pc, { ...START, nextSteps: ["Paint the valve."] }),
  ],
  [
    "a finalize orders the items otherwise",
    "sessions",
    (pc) => write(pc, { ...START, nextSteps: ["Paint the valve.", "Measure the valve."] }),
  ],
];
const rows = (pc: Pc) => ({ sessions: session(pc), session_decisions: decision(pc), outstanding_items: item(pc) });
const start = () => first("A", { verification: { status: "in_progress" }, workSummary: START });
const leaveOut = (pc: Pc) => write(pc, { ...START, decisions: [COLD], nextSteps: ["Paint the valve."] });
/** What a person or an Agent said of the two, whether or not they are still listed. */
const verdicts = (pc: Pc) => [decision(pc)?.origin, decision(pc)?.review_status, item(pc)?.status];

describe("every writer of the decisions and the items of a Session", () => {
  it.each(WRITERS)("%s: counts %s", (_name, counted, act) => {
    const a = start();
    const was = rows(a);
    act(a);
    const now = rows(a);
    const moved = (Object.keys(was) as Array<keyof typeof was>).filter((table) => was[table]?.vv !== now[table]?.vv);
    expect(moved.join(" + ")).toBe(counted);
  });
  /** What A holds, was told and held of the part, where B left both out of their lists meanwhile. */
  const leftOut = (counted: string, act: (pc: Pc) => unknown) => {
    const a = start();
    const b = twin(a, "B");
    act(a);
    leaveOut(b);
    const part = () => (counted === "outstanding_items" ? [verdicts(a)[2]] : verdicts(a).slice(0, 2));
    const mine = part();
    const told = conflicts(bring(a, fileOf(b)));
    return { mine, told, now: part() };
  };
  const isAsked = ([, counted]: (typeof WRITERS)[number]) => counted.startsWith("sessions");
  it.each(WRITERS.filter((writer) => !isAsked(writer)))("%s: stays where B leaves it out", (_name, counted, act) => {
    const { mine, now } = leftOut(counted, act);
    expect(now).toEqual(mine);
  });
  // These count on the Session too, so B's list is a question there.
  it.each(WRITERS.filter(isAsked))("%s: stays, or A is told, where B leaves it out", (_name, counted, act) => {
    const { mine, told, now } = leftOut(counted, act);
    expect(told.length > 0 || JSON.stringify(now) === JSON.stringify(mine)).toBe(true);
  });
});

/** A judged the decision, B named another origin of it: one question, on the decision, until a person answers it. */
describe("a Session of which a decision is asked about", () => {
  const apart = (): [Pc, Pc] => {
    const a = start();
    const b = twin(a, "B");
    judge(a, { verdict: "confirm" });
    write(b, { ...START, decisions: [{ ...DRY, origin: "user_requested" }, COLD] });
    expect(conflicts(bring(a, fileOf(b)))).toEqual(["session_decisions:both_changed"]);
    return [a, b];
  };
  it("M: comes to rest", () => {
    const [a, b] = apart();
    for (let time = 0; time < 2; time += 1)
      for (const [from, to] of [
        [a, b],
        [b, a],
      ] as const)
        bring(to, fileOf(from));
    const [ofA, ofB] = [session(a).vv, session(b).vv];
    bring(b, fileOf(a));
    bring(a, fileOf(b));
    expect([session(a).vv, session(b).vv]).toEqual([ofA, ofB]);
  });
  it("M: is not asked about itself where B alone wrote another title", () => {
    const [a, b] = apart();
    b.store.updateSessionTitle({ sessionId: String(session(b).id), title: "By B" });
    expect(conflicts(bring(b, fileOf(a)))).toEqual(["session_decisions:both_changed"]);
    expect(conflicts(bring(a, fileOf(b)))).toEqual(["session_decisions:both_changed"]);
    expect(session(a).title).toBe("By B");
  });
});
