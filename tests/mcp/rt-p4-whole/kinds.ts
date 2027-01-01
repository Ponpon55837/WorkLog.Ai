// The five kinds of record a person writes on: how each is made, read at both entries, saved by a tab and changed.
import { expect } from "vitest";
import {
  knowledgeContentOf,
  type ImportTake,
  type KnowledgeRecord,
  type ProjectDataExport,
} from "../../../packages/core/src/index.js";
import { tick, workSummary, type Answered, type EntryComputer } from "../../helpers/entry-computer.js";
import { importInputThrough, type ImportPath } from "../../helpers/import-paths.js";
import { importChoosing } from "../../helpers/import-choices.js";

export const HUMAN = "HUMAN words of the first save";
const AGENT = "Words the other side wrote later";
export const LATE = "HUMAN words from the old tab";

/** One kind of record: what a person writes on it, what another side then does, and what a tab sends. */
export interface Kind {
  /** Makes the record on `c`, with a person's words in it where it has text; its id. */
  make(c: EntryComputer): Promise<string>;
  /** What a tab opened now holds of it. */
  open(c: EntryComputer, id: string): Promise<Answered>;
  change(c: EntryComputer, id: string): Promise<unknown>;
  /** The tab's save; the same `key` is the same press of the button. */
  save(c: EntryComputer, id: string, tab: Answered, key: string): Promise<Answered>;
  /** What the other side's change made of it, over REST and over MCP. */
  changed: string;
  saved: string;
  /** The other side's change of a record the person has saved, where that is another one. */
  afterSave?: Pick<Kind, "change" | "changed">;
  read(c: EntryComputer, id: string): Promise<{ person: string; agent: string }>;
  refusal: Answered;
  /** Both sides' texts are kept as versions and the later one stands: nobody is asked. */
  joins?: true;
  /** Where a person reads the words that were replaced; none for a record whose text nobody changes. */
  history?(c: EntryComputer, id: string): Promise<unknown>;
}

const DECISION = "Keep the shed dry.";
export const STEP = "Paint the gate";
const ITEM_STATUSES = ["pending", "completed", "not_needed"] as const;
const only = (page: Answered, id: string): Answered => page.items.find((item: Answered) => item.id === id);

const work: Kind = {
  async make(c) {
    const id = await c.finalize("work", { verification: { status: "in_progress" } });
    const { session } = await c.person("GET", `/sessions/${id}`);
    const body = { idempotencyKey: "first", baseVersion: session.writeRevision, summary: HUMAN };
    expect(await c.person("PUT", `/sessions/${id}/edits`, body)).toMatchObject({ outcome: "session_edits_saved" });
    return id;
  },
  open: async (c, id) => (await c.person("GET", `/sessions/${id}`)).session,
  change: (c, sessionId) =>
    c.agent("work_update_session_summary", { sessionId, idempotencyKey: "later", summary: AGENT }),
  save: (c, id, { writeRevision }, idempotencyKey) =>
    c.person("PUT", `/sessions/${id}/edits`, { idempotencyKey, baseVersion: writeRevision, summary: LATE }),
  changed: AGENT,
  saved: LATE,
  read: async (c, id) => ({
    person: (await c.person("GET", `/sessions/${id}`)).session.summary,
    agent: (await c.agent("work_get_session", { sessionId: id })).session.summary,
  }),
  refusal: { outcome: "session_edits_stale" },
  history: async (c, id) => (await c.person("GET", `/sessions/${id}`)).events,
};

const knowledge: Kind = {
  async make(c) {
    const more = { idempotencyKey: "rule", kind: "gotcha", title: "Gate", body: "Agent body." };
    const { knowledge: record } = await c.agent("work_record_knowledge", { projectRoot: c.root, ...more });
    await c.person("PATCH", `/knowledge/${record.id}`, { projectRoot: c.root, body: HUMAN });
    return record.id;
  },
  open: async (c, id) => (await c.knowledge("active")).find((item) => item.id === id)!,
  change: (c, knowledgeId) => c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId, body: AGENT }),
  save: (c, id, tab, operationId) =>
    c.person("PATCH", `/knowledge/${id}`, {
      projectRoot: c.root,
      body: LATE,
      basedOn: knowledgeContentOf(tab as KnowledgeRecord),
      operationId,
    }),
  changed: AGENT,
  saved: LATE,
  read: async (c, id) => ({
    person: (await c.knowledge("active")).find((item) => item.id === id)!.body,
    agent: (await c.agent("work_get_knowledge_history", { projectRoot: c.root, knowledgeId: id })).knowledge.body,
  }),
  refusal: { outcome: "version_conflict" },
  history: (c, id) => c.knowledgeHistory(id),
};

const item: Kind = {
  async make(c) {
    await c.finalize("work", workSummary({ nextSteps: [STEP] }));
    return (await c.person("GET", "/outstanding-items")).items[0].id;
  },
  async open(c, id) {
    const pages = await Promise.all(
      ITEM_STATUSES.map((status) => c.person("GET", `/outstanding-items?status=${status}`)),
    );
    return only({ items: pages.flatMap(({ items }) => items) }, id);
  },
  change: (c, id) => c.finalize("closing", { resolvedOutstandingItemIds: [id] }),
  save: (c, id, { status, version }) =>
    c.person("PATCH", `/outstanding-items/${id}`, {
      status: "not_needed",
      expectedStatus: status,
      versions: { [id]: version },
    }),
  changed: "completed",
  saved: "not_needed",
  // Open again, as the tab showed it: only the version tells that it was closed in between.
  afterSave: {
    change: (c, id) => c.person("PATCH", `/outstanding-items/${id}`, { status: "pending" }),
    changed: "pending",
  },
  async read(c, id) {
    const pages = await Promise.all(
      ITEM_STATUSES.map((status) => c.agent("work_list_outstanding_items", { projectRoot: c.root, status })),
    );
    return {
      person: (await item.open(c, id)).status,
      agent: ITEM_STATUSES.filter((_, at) => only(pages[at]!, id)).join(),
    };
  },
  refusal: { reason: "status_conflict" },
};

const decision: Kind = {
  async make(c) {
    await c.finalize("work", workSummary({ decisions: [{ text: DECISION, origin: "agent_autonomous" }] }));
    return (await c.person("GET", "/session-decisions?status=all")).items[0].id;
  },
  open: async (c, id) => only(await c.person("GET", "/session-decisions?status=all"), id),
  async change(c, itemId) {
    const { request } = await c.agent("work_request_agent_review", { projectRoot: c.root, idempotencyKey: "review" });
    const { items } = await c.agent("work_get_agent_review_context", { requestId: request.id });
    const { seen } = items.find(({ id }: Answered) => id === itemId);
    const verdict = { itemKind: "decision", itemId, verdict: "reject", reason: "The shed is gone.", seen };
    const ask = { requestId: request.id, idempotencyKey: "verdict", verdicts: [verdict] };
    expect((await c.agent("work_submit_agent_review_verdicts", ask)).results).toEqual({ applied: [0] });
  },
  // No review takes a decision that has a verdict.
  afterSave: {
    change: (c, id) =>
      c.person("PATCH", `/session-decisions/${id}/review`, { projectRoot: c.root, reviewStatus: "rejected" }),
    changed: "rejected",
  },
  save: (c, id, { reviewStatus }) =>
    c.person("PATCH", `/session-decisions/${id}/review`, {
      projectRoot: c.root,
      reviewStatus: "confirmed",
      expectedStatus: reviewStatus,
    }),
  changed: "rejected",
  saved: "confirmed",
  read: async (c, id) => ({
    person: (await decision.open(c, id)).reviewStatus,
    agent: only(await c.agent("work_list_decisions", { projectRoot: c.root, status: "all" }), id).reviewStatus,
  }),
  refusal: { outcome: "version_conflict" },
};

const PAGE = { slug: "gates" };
/** One section that cites the one Session there is. */
const section = async (c: EntryComputer, content: string) => {
  const [cited] = (await c.person("GET", "/sessions")).items;
  return { sections: [{ heading: "Gates", content, sourceSessionIds: [cited.id] }] };
};
const agentPage = async (c: EntryComputer, content: string) => {
  const page = { projectRoot: c.root, ...PAGE };
  const { reviewToken } = await c.agent("work_get_knowledge_page_context", page);
  const save = { ...page, idempotencyKey: content, reviewToken, ...(await section(c, content)) };
  expect((await c.agent("work_save_knowledge_page", save)).outcome).toBe("knowledge_page_saved");
};
const page: Kind = {
  joins: true,
  async make(c) {
    await c.finalize("cited");
    const { page: made } = await c.person("POST", "/knowledge-pages/update-requests", {
      projectRoot: c.root,
      ...PAGE,
      title: "Gates",
      question: "Which gates are there?",
    });
    await agentPage(c, "The first words of an Agent");
    const { version: baseVersion } = await page.open(c, made.id);
    await c.person("PATCH", `/knowledge-pages/${made.id}`, { ...(await section(c, HUMAN)), baseVersion });
    return made.id;
  },
  open: async (c, id) => only(await c.person("GET", `/knowledge-pages?${c.project}`), id),
  change: (c) => agentPage(c, AGENT),
  save: async (c, id, { version: baseVersion }) =>
    c.person("PATCH", `/knowledge-pages/${id}`, { ...(await section(c, LATE)), baseVersion }),
  changed: AGENT,
  saved: LATE,
  read: async (c, id) => ({
    person: (await page.open(c, id)).sections[0].content,
    agent: (await c.agent("work_get_knowledge_page_context", { projectRoot: c.root, ...PAGE })).page.sections[0]
      .content,
  }),
  refusal: { outcome: "version_conflict" },
  async history(c, id) {
    const { versions } = await c.person("GET", `/knowledge-pages/${id}/versions`);
    return Promise.all(
      versions.map((version: Answered) => c.person("GET", `/knowledge-pages/${id}/versions/${version.id}`)),
    );
  },
};

export const kinds = { work, knowledge, item, decision, page };
export const KINDS = Object.entries(kinds);

/** `to` takes in the file of `from`; the ids of what it asked a person to choose. */
export async function bring(
  from: EntryComputer,
  to: EntryComputer,
  path: ImportPath,
  take?: ImportTake,
): Promise<string[]> {
  tick();
  const remap = [{ from: from.root, to: to.root }];
  const input = importInputThrough(path, (await from.file()) as ProjectDataExport, { remap, strategy: "newer-wins" });
  const { asked } = importChoosing(to.store, input, take);
  await to.person("PATCH", `/projects/${await to.projectId()}`, { status: "tracked" });
  tick();
  return asked.map(({ id }) => id);
}

/** What both entries say. */
export const both = (value: string) => ({ person: value, agent: value });
