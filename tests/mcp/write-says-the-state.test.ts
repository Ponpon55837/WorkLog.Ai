/*
 * What a receipt says is what a read gives now, over the seven things both a person and an Agent change, in the three
 * orders in which they can: the person first, the Agent first and again after the person, and an act taken back.
 */
import { describe, expect, it } from "vitest";
import { entryComputer, tick, workSummary, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

/** What the receipt of a step says, and what a read gives after it. */
type Told = { readonly said: unknown; readonly is: unknown };
interface Theme {
  /** The Agent's write; sent again, a new one. */
  agent(): Promise<Told>;
  person(): Promise<unknown>;
  /** Takes the last act back, and says so where it is the Agent who does. */
  back(): Promise<Told | void>;
}

const codesOf = (receipt: Answered): string[] => (receipt.notes?.items ?? []).map(({ code }: Answered) => code);
const steps = (...nextSteps: string[]) => workSummary({ nextSteps });
let keys = 0;
const newKey = () => `key-${(keys += 1)}`;

async function items(c: EntryComputer): Promise<Theme> {
  const source = await c.finalize("source", steps("Water the orchard"));
  tick();
  const closer = await c.finalize("closer");
  const read = async (): Promise<Answered> => {
    for (const status of ["pending", "completed", "not_needed"]) {
      const [item] = (await c.person("GET", `/outstanding-items?status=${status}&sourceSessionId=${source}`)).items;
      if (item) return item;
    }
    throw new Error("The item is gone.");
  };
  const { id } = await read();
  const voided = (value: boolean) =>
    c.agent("work_void_session", { sessionId: closer, voided: value, reason: "Synthetic." });
  const STATE: Record<string, string> = {
    reopened: "pending",
    already_not_needed: "not_needed",
    already_completed: "completed",
  };
  return {
    async agent() {
      const answer = await c.agent("work_resolve_outstanding_items", {
        sessionId: closer,
        resolvedOutstandingItemIds: [id],
      });
      const [code] = Object.keys(answer.unchanged?.resolvedOutstandingItemIds ?? {});
      const said = code ? STATE[code] : answer.resolved + answer.alreadyApplied === 1 ? "completed" : "nothing";
      return { said, is: (await read()).status };
    },
    person: async () =>
      c.person("PATCH", `/outstanding-items/${id}`, {
        status: (await read()).status === "pending" ? "not_needed" : "pending",
      }),
    async back() {
      const { outstandingItems, ...receipt } = await voided(true);
      const said = outstandingItems.closed === 1 && codesOf(receipt).includes("closed_items_stay");
      const is = (await read()).status === "completed";
      await voided(false);
      return { said, is };
    },
  };
}

async function decisions(c: EntryComputer): Promise<Theme> {
  await c.finalize("choice", workSummary({ decisions: [{ text: "Plant pears", origin: "agent_autonomous" }] }));
  const { request } = await c.agent("work_request_agent_review", { projectRoot: c.root, idempotencyKey: "r" });
  const read = async () => (await c.person("GET", `/session-decisions?${c.project}&status=all`)).items[0] as Answered;
  const context = async () =>
    (await c.agent("work_get_agent_review_context", { requestId: request.id })).items[0] as Answered;
  const { id, seen } = await context();
  const mine = async () => {
    const { reviewStatus, reviewedBy } = await read();
    return reviewStatus === "confirmed" && reviewedBy === "agent";
  };
  return {
    async agent() {
      const verdict = { itemKind: "decision", itemId: id, seen, verdict: "confirm", reason: "Seen." };
      const { results } = await c.agent("work_submit_agent_review_verdicts", {
        requestId: request.id,
        idempotencyKey: newKey(),
        verdicts: [verdict],
      });
      return { said: results?.applied?.length === 1, is: await mine() };
    },
    person: () =>
      c.person("PATCH", `/session-decisions/${id}/review`, { projectRoot: c.root, reviewStatus: "rejected" }),
    back: async () =>
      void (await c.person("POST", `/session-decisions/${id}/overturn`, {
        projectRoot: c.root,
        expectedRequestId: request.id,
      })),
  };
}

async function conventions(c: EntryComputer): Promise<Theme> {
  const { knowledge } = await c.agent("work_record_knowledge", {
    projectRoot: c.root,
    idempotencyKey: "rule",
    kind: "decision",
    title: "Prune in winter",
    body: "Synthetic.",
  });
  const reporter = await c.finalize("reporter");
  const isOne = async () =>
    ((await c.agent("work_get_context", { projectRoot: c.root })).conventions?.items ?? []).length === 1;
  const set = async () => {
    await c.person("PATCH", `/knowledge/${knowledge.id}`, { projectRoot: c.root, confirm: true });
    await c.person("PUT", `/knowledge/${knowledge.id}/convention`, { projectRoot: c.root, confirmed: true });
    expect(await isOne()).toBe(true);
  };
  const write = async (sessionId: string, field: string) => {
    const was = await isOne();
    const answer = await c.agent("work_update_session_metadata", { sessionId, [field]: [knowledge.id] });
    return { was, codes: codesOf(answer), now: await isOne() };
  };
  await set();
  return {
    async agent() {
      const { was, codes, now } = await write(await c.finalize(newKey()), "contradictedKnowledgeIds");
      return { said: codes.includes("convention_withdrawn"), is: was && !now };
    },
    person: set,
    async back() {
      await set();
      await write(reporter, "contradictedKnowledgeIds");
      const { codes, now } = await write(reporter, "appliedKnowledgeIds");
      return { said: !codes.includes("convention_stays_withdrawn"), is: now };
    },
  };
}

async function pages(c: EntryComputer): Promise<Theme> {
  const source = await c.finalize("source");
  const at = { projectRoot: c.root, slug: "gates" };
  const sections = (content: string) => [{ heading: "All", content, sourceSessionIds: [source] }];
  await c.agent("work_request_knowledge_page_update", { ...at, title: "Gates", question: "Which are shut?" });
  const read = async () => (await c.agent("work_get_knowledge_page_context", at)) as Answered;
  let { reviewToken } = await read();
  const listed = async () => (await c.person("GET", `/knowledge-pages?${c.project}`)).items[0] as Answered;
  const save = async (content: string) => {
    const answer = await c.agent("work_save_knowledge_page", {
      ...at,
      idempotencyKey: newKey(),
      reviewToken,
      sections: sections(content),
    });
    const saved = answer.outcome === "knowledge_page_saved";
    const page = await listed();
    const is = JSON.stringify(page.sections).includes(content);
    reviewToken = (await read()).reviewToken;
    return {
      said: [saved, saved ? answer.page.version : undefined, answer.page?.updateRequestsWaiting ?? 0],
      is: [is, saved ? page.version : undefined, saved ? (page.updateRequestsWaiting ?? 0) : 0],
    };
  };
  return {
    agent: () => save(newKey()),
    person: async () => {
      const { id, version } = await listed();
      return c.person("PATCH", `/knowledge-pages/${id}`, {
        sections: sections("Words of a person"),
        baseVersion: version,
      });
    },
    back: () => save("As it was"),
  };
}

async function records(c: EntryComputer): Promise<Theme> {
  const more = { verification: { status: "in_progress" } };
  const id = await c.finalize("work", more);
  const read = async () => (await c.person("GET", `/sessions/${id}`)).session as Answered;
  const WORDS = "Words of a person";
  return {
    async agent() {
      const theirs = (await read()).summary === WORDS;
      const answer = await c.agent("work_finalize_session", {
        projectRoot: c.root,
        idempotencyKey: "work",
        title: "Work work",
        summary: "Done.",
        changedFiles: [],
        verification: { status: "passed" },
        ...workSummary({}),
      });
      const { voided, summary, executionStatus } = await read();
      const codes = codesOf(answer);
      return {
        said: [answer.session.executionStatus, codes.includes("text_replaced"), codes.includes("voided")],
        is: [executionStatus, theirs && summary !== WORDS, voided !== undefined],
      };
    },
    person: async () =>
      c.person("PUT", `/sessions/${id}/edits`, {
        idempotencyKey: newKey(),
        baseVersion: (await read()).writeRevision,
        summary: WORDS,
      }),
    back: async () => {
      await c.person("POST", `/sessions/${id}/void`, { voided: true, reason: "Synthetic." });
    },
  };
}

async function links(c: EntryComputer): Promise<Theme> {
  const sessionId = await c.finalize("one");
  const relatedSessionId = await c.finalize("other");
  const set = async (input: object): Promise<Told> => {
    const answer = await c.agent("work_link_sessions", { sessionId, relatedSessionId, ...input });
    const { items: held } = await c.person("GET", `/sessions/${sessionId}/links`);
    return {
      said: [answer.relation, answer.links],
      is: [held[0]?.relation, held.length],
    };
  };
  return {
    agent: () => set({ relation: "continues" }),
    person: () => c.person("POST", `/sessions/${sessionId}/links`, { relatedSessionId, relation: "related" }),
    back: () => set({ linked: false }),
  };
}

async function reminders(c: EntryComputer): Promise<Theme> {
  const id = await c.finalize("source", steps("Water the orchard"));
  const projectId = await c.projectId();
  const list = ["Water the orchard"];
  let hidden: Answered | undefined;
  const shown = async () =>
    (await c.person("GET", `/attention?projectId=${projectId}`)).items as Array<Answered & { sourceId: string }>;
  const set = (item: Answered, action: string, expectedRevision: number) =>
    c.person("PATCH", "/attention/preferences", {
      projectId,
      kind: item.kind,
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision,
      action,
    });
  return {
    async agent() {
      list.push(newKey());
      const answer = await c.agent("work_update_session_work_summary", {
        sessionId: id,
        idempotencyKey: newKey(),
        mode: "patch",
        workSummary: { nextSteps: list },
      });
      const pending = (await c.person("GET", `/outstanding-items?sourceSessionId=${id}`)).items as Answered[];
      return {
        said: [answer.outstandingItems.created, true],
        is: [pending.filter(({ text }) => text === list.at(-1)).length, (await shown()).length > 0],
      };
    },
    async person() {
      [hidden] = await shown();
      await set(hidden!, "hide", hidden!.preferenceRevision ?? 0);
      expect(await shown()).toEqual([]);
    },
    async back() {
      list.pop();
      const answer = await c.agent("work_update_session_work_summary", {
        sessionId: id,
        idempotencyKey: newKey(),
        mode: "patch",
        workSummary: { nextSteps: list },
      });
      const { items: closed } = await c.person("GET", `/outstanding-items?status=not_needed&sourceSessionId=${id}`);
      return { said: answer.outstandingItems.notNeeded, is: closed.length };
    },
  };
}

const THEMES: Readonly<Record<string, (c: EntryComputer) => Promise<Theme>>> = {
  "an item": items,
  "a decision": decisions,
  "a convention": conventions,
  "a Knowledge page": pages,
  "a start record": records,
  "a link": links,
  "a reminder": reminders,
};
const ORDERS: Readonly<Record<string, ReadonlyArray<keyof Theme>>> = {
  "the person, then the Agent": ["person", "agent"],
  "the Agent, the person, the Agent again": ["agent", "person", "agent"],
  "the Agent, taken back, the Agent again": ["agent", "back", "agent"],
};

describe.each(Object.entries(THEMES))("a receipt about %s", (_theme, open) => {
  it.each(Object.entries(ORDERS))("says what a read gives: %s", async (_order, acts) => {
    const theme = await open(await entryComputer());
    for (const [at, act] of acts.entries()) {
      tick();
      const told = await theme[act]();
      expect(told ?? {}, act).not.toHaveProperty("error");
      if (act === "agent") expect(told).toBeDefined();
      if (act !== "person" && told) {
        const { said, is } = told as Told;
        expect(said, `${act}, step ${at}`).toEqual(is);
      }
    }
  });
});
