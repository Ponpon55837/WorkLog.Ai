// A leaves open items, D closes one of them, D is voided and restored: one answer at every entry, at each step.
import { expect, it } from "vitest";
import {
  carry,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../../helpers/entry-computer.js";

const SLOW = "Run the slow suite";
const GATE = "Paint one gate";
const RULE = "The slow suite needs a warm cache";
const SLUG = "suites";
const [CHANGED, VOIDED, RESTORED] = [
  "source_updated_after_save",
  "source_voided_after_save",
  "source_restored_after_save",
];

interface Work {
  /** Left both items. */
  a: string;
  /** Closed the first. */
  d: string;
  rule: string;
}

const closingOf = ({ closedBy, closingDoubt }: Answered) => ({ closedBy, closingDoubt });
/** An Agent is told only the parts that are left; a person all of them. */
const followUpOf = ({ followUp: { state, parts, left } }: Answered) => ({
  state,
  reasons: ((parts ?? left ?? []) as Answered[]).flatMap(({ reason }) => reason ?? []),
});

async function leaveAndClose(c: EntryComputer, close: "finalize" | "review"): Promise<Work> {
  const decision = { text: "Verify everything.", origin: "user_requested", places: [{ place: "suite", nextStep: 0 }] };
  const a = await c.finalize("A", {
    verification: { status: "passed", gaps: [SLOW] },
    ...workSummary({ outcomes: ["Done."], nextSteps: [SLOW, GATE], decisions: [decision] }),
  });
  tick();
  const { items } = await c.agent("work_list_outstanding_items", { projectRoot: c.root });
  const id = items.find(({ text }: Answered) => text === SLOW).id;
  const d = await c.finalize("D", close === "finalize" ? { resolvedOutstandingItemIds: [id] } : {});
  await c.agent("work_attach_evidence", { sessionId: d, kind: "test", reference: "slow", summary: "It passed." });
  if (close === "review") await closeByReview(c, id, d);
  const { knowledge } = await c.agent("work_record_knowledge", {
    projectRoot: c.root,
    idempotencyKey: "rule",
    kind: "gotcha",
    title: RULE,
    body: "Warm the cache.",
    sessionId: d,
  });
  tick();
  await citeOnPage(c, d);
  return { a, d, rule: knowledge.id };
}

async function citeOnPage(c: EntryComputer, sessionId: string): Promise<void> {
  const page = { projectRoot: c.root, slug: SLUG };
  await c.agent("work_request_knowledge_page_update", { ...page, title: "Suites", question: "Which pass?" });
  const { reviewToken } = await c.agent("work_get_knowledge_page_context", page);
  const sections = [{ heading: "Suites", content: "The slow one passes.", sourceSessionIds: [sessionId] }];
  const saved = await c.agent("work_save_knowledge_page", { ...page, idempotencyKey: "page", reviewToken, sections });
  expect(saved.outcome).toBe("knowledge_page_saved");
}

async function closeByReview(c: EntryComputer, itemId: string, evidence: string): Promise<void> {
  const { request } = await c.agent("work_request_outstanding_cleanup", {
    projectRoot: c.root,
    idempotencyKey: "cleanup",
  });
  await c.agent("work_get_outstanding_cleanup_context", { requestId: request.id });
  const proposal = { itemId, status: "completed", reason: "D ran it.", evidenceSessionIds: [evidence] };
  const answer = await c.agent("work_submit_outstanding_cleanup_proposals", {
    requestId: request.id,
    idempotencyKey: "cleanup-verdict",
    examinedItemIds: [itemId],
    proposals: [proposal],
  });
  expect(answer.outcome).toBe("outstanding_cleanup_proposals_submitted");
}

/** What each entry says of the closed item, the decision and the rule; both have to be the same. */
async function read(c: EntryComputer, { a, rule }: Work) {
  const items = async (status: string) => ({
    person: await c.person("GET", `/outstanding-items?${c.project}&status=${status}`),
    agent: await c.agent("work_list_outstanding_items", { projectRoot: c.root, status }),
  });
  const [pending, completed] = [await items("pending"), await items("completed")];
  const inA = {
    person: (await c.person("GET", `/sessions/${a}`)).nextStepStatuses,
    agent: (await c.agent("work_get_session", { sessionId: a })).nextStepStatuses,
  };
  const decisions = {
    person: await c.person("GET", "/session-decisions?origin=user_requested&status=all"),
    agent: await c.agent("work_list_decisions", { projectRoot: c.root, origin: "user_requested" }),
  };
  const known = {
    person: (await c.knowledge("active")).find(({ id }) => id === rule)!,
    agent: (await c.agent("work_search_knowledge", { projectRoot: c.root })).items.find(
      ({ id }: Answered) => id === rule,
    ),
  };
  const pages = {
    person: (await c.person("GET", `/knowledge-pages?${c.project}`)).items.find(({ slug }: Answered) => slug === SLUG),
    agent: (await c.agent("work_get_knowledge_page_context", { projectRoot: c.root, slug: SLUG })).page,
  };
  const at = (who: "person" | "agent") => ({
    pending: pending[who].items.map(({ text }: Answered) => text),
    totals: [pending[who], completed[who], decisions[who]].map(({ total, pageInfo }) => total ?? pageInfo.total),
    item: completed[who].items.filter(({ text }: Answered) => text === SLOW).map(closingOf),
    itemInA: closingOf(inA[who][0]),
    decision: followUpOf(decisions[who].items[0]),
    counted: Object.entries(decisions[who].followUpCounts).flatMap(([state, count]) => (count ? [state] : [])),
    rule: known[who].sourceState,
    page: (pages[who].reviewSections ?? []).flatMap(({ sources }: Answered) => sources[0].reasons),
  });
  const answers = { person: at("person"), agent: at("agent") };
  expect(answers.agent).toEqual(answers.person);
  return answers.person;
}

const setVoid = (c: EntryComputer, sessionId: string, voided: boolean) =>
  c.agent("work_void_session", { sessionId, voided, ...(voided ? { reason: "Fictional." } : {}) });

it.each([
  ["finalize", "later_session", "closer_not_here"],
  ["review", "cleanup_review", "voided"],
] as const)("an item closed by %s", async (close, closedBy, purged) => {
  const here = await entryComputer();
  const work = await leaveAndClose(here, close);
  const there = await entryComputer({ tracked: false });
  const step = async (
    doubt: string | undefined,
    rule: string | undefined,
    page: string[],
    computers = [here, there],
  ) => {
    await carry(here, there);
    const state = doubt === undefined ? "done" : "unknown";
    const closing = { closedBy, closingDoubt: doubt };
    for (const computer of computers) {
      expect(await read(computer, work)).toEqual({
        pending: [GATE],
        totals: [1, 1, 1],
        item: [closing],
        itemInA: closing,
        decision: { state, reasons: doubt === undefined ? [] : ["voided"] },
        counted: [state],
        rule,
        page,
      });
    }
  };
  await step(undefined, undefined, []);
  tick();
  await setVoid(here, work.d, true);
  await step("voided", "voided", [CHANGED, VOIDED]);
  tick();
  await setVoid(here, work.d, false);
  await step(undefined, undefined, [CHANGED, VOIDED, RESTORED]);
  tick();
  await setVoid(here, work.d, true);
  await step("voided", "voided", [CHANGED, VOIDED, RESTORED]);
  tick();
  expect((await here.person("DELETE", `/sessions/${work.d}`, { confirm: true })).outcome).toBe("session_deleted");
  // The other computer keeps D, voided: a deletion is of one computer.
  await step(purged, undefined, ["source_missing"], [here]);
  expect(await read(there, work)).toMatchObject({ item: [{ closingDoubt: "voided" }], rule: "voided" });
});
