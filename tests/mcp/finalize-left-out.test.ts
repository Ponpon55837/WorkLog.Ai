import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  FINALIZE_RECEIPT_BUDGET,
  FINALIZE_RECEIPT_GUIDE,
  toFinalizeReceipt,
} from "../../apps/mcp/src/finalize-receipt.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// `unresolved` names what a finalize was asked and did not do, by the argument that asked for it:
//   listed + omitted = the ids left out and still not done,   an entry has `tool` ⟺ its code is not_saved,
// and the call an entry or the guide names does what it says.

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const UUID = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const day = (index: number) => new Date(Date.UTC(2026, 0, index)).toISOString();
const work = (...nextSteps: string[]) => ({
  outcomes: ["Done."],
  scope: [],
  decisions: [],
  verification: [],
  nextSteps,
});

/** The call that does what a finalize could not, for each argument that can name something left out. */
const SAVED_BY = {
  resolvedOutstandingItemIds: { tool: "work_resolve_outstanding_items" },
  supersededOutstandingItemIds: { tool: "work_resolve_outstanding_items" },
  parentSessionId: { tool: "work_link_sessions", relation: "continues" },
  relatedSessionIds: { tool: "work_link_sessions" },
  appliedKnowledgeIds: { tool: "work_update_session_metadata" },
  contradictedKnowledgeIds: { tool: "work_update_session_metadata" },
} as const;
type List = keyof typeof SAVED_BY;
const LISTS = Object.keys(SAVED_BY) as List[];
type Entry = {
  list: List;
  code: string;
  id?: string;
  index?: number;
  requestId?: string;
  tool?: string;
  relation?: string;
};
type Receipt = { duplicate: boolean; session: { id: string }; unresolved?: { items?: Entry[]; omitted?: number } };

function world() {
  const directory = makeTemporaryDirectory("work-intelligence-left-out-");
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
  );
  const project = (name: string) => {
    const root = join(directory, name);
    mkdirSync(root);
    const { id } = store.addProject(`Fictional ${name}`, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root };
  };
  const request = (root: string, key: string, change: Partial<FinalizeSessionInput> = {}): FinalizeSessionInput => ({
    projectRoot: root,
    idempotencyKey: key,
    title: `Title ${key}`,
    summary: `Summary ${key}.`,
    workSummary: work(),
    changedFiles: [],
    verification: { status: "passed" },
    ...change,
  });
  const send = (input: FinalizeSessionInput) => {
    const result = store.finalizeSession(input);
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result;
  };
  /** A Session with the pending items `texts`, in their order. */
  const source = (owner: { root: string }, key: string, texts: string[], completedAt = day(1)) => {
    const { id } = send(request(owner.root, key, { completedAt, workSummary: work(...texts) })).session;
    const rows = store.databaseHandle
      .prepare("SELECT id FROM outstanding_items WHERE source_session_id = ? ORDER BY rowid")
      .all(id) as Array<{ id: string }>;
    return { id, items: rows.map((row) => row.id) };
  };
  const rule = (owner: { root: string }, name: string) => {
    const result = store.recordKnowledge(
      {
        projectRoot: owner.root,
        idempotencyKey: name,
        kind: "gotcha",
        title: `Rule ${name}`,
        body: `Fictional rule ${name}.`,
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
    return result.knowledge.id;
  };
  return { store, project, request, send, source, rule };
}

/** The arguments of the call an entry names, from the entry alone; an argument it does not give keeps its default. */
const argumentsOf = ({ list, id, tool, relation }: Entry, sessionId: string) =>
  tool === "work_link_sessions"
    ? { sessionId, relatedSessionId: id, ...(relation ? { relation } : {}) }
    : { sessionId, [list]: [id] };

async function connect() {
  const here = world();
  const server = createWorkIntelligenceMcpServer(here.store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "left-out-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  const call = async (name: string, operation: string, args: object): Promise<Record<string, unknown>> => {
    const response = await client.callTool({ name, arguments: { operation, arguments: args } });
    const { text } = (response.content as Array<{ text: string }>)[0]!;
    expect(response.isError, text).not.toBe(true);
    if (operation === "work_finalize_session") {
      const longest = Math.max(text.length, JSON.stringify(response.structuredContent).length);
      expect(longest).toBeLessThanOrEqual(FINALIZE_RECEIPT_BUDGET);
    }
    return JSON.parse(text) as Record<string, unknown>;
  };
  const finalize = async (input: FinalizeSessionInput) =>
    (await call("work_write_idempotent", "work_finalize_session", input)) as Receipt;
  const link = (args: object) => call("work_write_overwrite", "work_link_sessions", args);
  const resolve = (args: object) => call("work_write_overwrite", "work_resolve_outstanding_items", args);
  const read = (operation: string, args: object) => call("work_read", operation, args);
  const save = (entry: Entry, sessionId: string) =>
    call("work_write_overwrite", entry.tool!, argumentsOf(entry, sessionId));
  return { ...here, call, finalize, link, resolve, read, save };
}

const entries = (receipt: Receipt) => receipt.unresolved?.items ?? [];
const told = (receipt: Receipt) => entries(receipt).length + (receipt.unresolved?.omitted ?? 0);

describe("an entry of each list, for every code", () => {
  const ITEM_CODES = [
    "already_completed",
    "already_not_needed",
    "reopened",
    "source_voided",
    "held_by_cleanup",
    "not_earlier",
    "not_saved",
  ];
  // Written out apart from the code: which codes give a place and which an id.
  const ITEMS = { placed: ["not_found", "other_project"], named: ITEM_CODES };
  const LINKS = {
    placed: ["related_not_found", "related_not_tracked"],
    named: ["same_session", "removed_by_person", "linked_otherwise", "not_saved"],
  };
  const KNOWLEDGE = { placed: ["not_found"], named: ["already_corrected", "not_saved"] };
  const TABLE = {
    resolvedOutstandingItemIds: ITEMS,
    supersededOutstandingItemIds: ITEMS,
    parentSessionId: LINKS,
    relatedSessionIds: LINKS,
    appliedKnowledgeIds: KNOWLEDGE,
    contradictedKnowledgeIds: KNOWLEDGE,
  } as const satisfies Record<List, { placed: readonly string[]; named: readonly string[] }>;
  const cases = LISTS.flatMap((list) => [
    ...TABLE[list].placed.map((code) => ({ list, code, placed: true })),
    ...TABLE[list].named.map((code) => ({ list, code, placed: false })),
  ]);

  const lines = FINALIZE_RECEIPT_GUIDE.split("\n");
  /** The guide's part for one list: from the heading that names it to the next heading. */
  const linesOf = (list: List) => {
    const start = lines.findIndex((line) => line.endsWith(":") && line.slice(0, -1).split(", ").includes(list));
    const end = lines.findIndex((line, index) => index > start && !line.startsWith("- "));
    return lines.slice(start + 1, end === -1 ? undefined : end);
  };
  const codesOf = (list: List) => linesOf(list).flatMap((line) => line.slice(2, line.indexOf(":", 2)).split(", "));

  it.each(cases)("$list $code", ({ list, code, placed }) => {
    const id = UUID(7);
    const requestId = code === "held_by_cleanup" ? { requestId: UUID(8) } : {};
    const standing = code === "linked_otherwise" ? { relation: "continued_by" } : {};
    const reason = { id, list, code, ...requestId, ...standing };
    const item = TABLE[list] === ITEMS;
    const result = {
      outcome: "finalized",
      duplicate: false,
      session: { id: UUID(1), changedFiles: [], completedAt: day(1), updatedAt: day(1) },
      ...(item
        ? {
            outstandingItemWarnings: {
              unresolvedIds: list === "resolvedOutstandingItemIds" ? [id] : [],
              unsupersededIds: list === "supersededOutstandingItemIds" ? [id] : [],
              reasons: [reason],
            },
          }
        : { referenceWarnings: [reason] }),
    };
    const single = list === "parentSessionId";
    // The other argument for links holds the id too, at a place of its own: a place is of the argument it came in.
    const sent = single ? { parentSessionId: id, relatedSessionIds: ["a", "b", id] } : { [list]: ["other", id] };
    const receipt = toFinalizeReceipt(sent, result as never);
    const place = single ? {} : { index: 1 };
    const call = code === "not_saved" ? SAVED_BY[list] : {};
    expect(receipt.unresolved).toEqual({
      items: [placed ? { list, code, ...place } : { id, list, code, ...requestId, ...standing, ...call }],
    });
    expect(JSON.stringify(receipt).includes(id)).toBe(!placed);
  });

  it("has a line in the guide for each code of the list and no other, and one for not_saved of any list", () => {
    for (const list of LISTS) {
      expect([...codesOf(list), "not_saved"].sort()).toEqual([...TABLE[list].placed, ...TABLE[list].named].sort());
    }
    expect(lines.filter((line) => line.startsWith("- not_saved: "))).toHaveLength(1);
  });

  it("counts the places of relatedSessionIds apart from parentSessionId, which has none", () => {
    const { request, project, send } = world();
    const { root } = project("here");
    const input = request(root, "k", { parentSessionId: UUID(1), relatedSessionIds: [UUID(2)] });
    expect(toFinalizeReceipt(input, send(input)).unresolved).toEqual({
      items: [
        { list: "parentSessionId", code: "related_not_found" },
        { list: "relatedSessionIds", code: "related_not_found", index: 0 },
      ],
    });
  });
});

describe("the call an entry or the guide names for a code", () => {
  it("not_saved of a link: the entry's call joins them, as a continuation for the parent", async () => {
    const { store, project, request, source, finalize, link, read, save } = await connect();
    const [here, other] = [project("here"), project("other")];
    const [parent, related] = [source(other, "parent", []).id, source(other, "related", []).id];
    store.updateProject(other.id, { status: "paused" });
    const input = request(here.root, "k", { parentSessionId: parent, relatedSessionIds: [related] });
    const first = await finalize(input);
    expect(entries(first)).toEqual([
      { list: "parentSessionId", code: "related_not_tracked" },
      { list: "relatedSessionIds", code: "related_not_tracked", index: 0 },
    ]);
    const sessionId = first.session.id;
    expect(await link({ sessionId, relatedSessionId: related })).toMatchObject({ code: "related_not_tracked" });

    store.updateProject(other.id, { status: "tracked" });
    const now = entries(await finalize(input));
    expect(now).toEqual([
      { id: parent, list: "parentSessionId", code: "not_saved", tool: "work_link_sessions", relation: "continues" },
      { id: related, list: "relatedSessionIds", code: "not_saved", tool: "work_link_sessions" },
    ]);
    for (const entry of now) {
      expect(await save(entry, sessionId)).toMatchObject({ outcome: "session_link_updated", duplicate: false });
    }
    expect(await finalize(input)).not.toHaveProperty("unresolved");
    expect(await read("work_get_session", { sessionId })).toMatchObject({
      links: {
        items: expect.arrayContaining([
          expect.objectContaining({ sessionId: parent, relation: "continues" }),
          expect.objectContaining({ sessionId: related, relation: "related" }),
        ]),
      },
    });
  });

  it("related_not_found: work_list_sessions gives an id that work_link_sessions takes", async () => {
    const { project, request, source, finalize, link, read } = await connect();
    const here = project("here");
    const meant = source(here, "meant", []).id;
    const first = await finalize(request(here.root, "k", { relatedSessionIds: [UUID(1)] }));
    expect(entries(first)).toEqual([{ list: "relatedSessionIds", code: "related_not_found", index: 0 }]);
    expect(JSON.stringify(await read("work_list_sessions", { projectRoot: here.root }))).toContain(meant);
    expect(await link({ sessionId: first.session.id, relatedSessionId: meant })).toMatchObject({
      outcome: "session_link_updated",
    });
  });

  it("same_session and removed_by_person: the first can never be linked, the second only again on purpose", async () => {
    const { store, project, request, source, finalize, link } = await connect();
    const here = project("here");
    const other = source(here, "other", []).id;
    const start = await finalize(
      request(here.root, "k", { relatedSessionIds: [other], verification: { status: "in_progress" } }),
    );
    const sessionId = start.session.id;
    store.linkSessions({ sessionId, relatedSessionId: other, relation: "related", linked: false }, "agent");
    const input = request(here.root, "k", { relatedSessionIds: [other, sessionId] });
    expect(entries(await finalize(input))).toEqual([
      { id: other, list: "relatedSessionIds", code: "removed_by_person" },
      { id: sessionId, list: "relatedSessionIds", code: "same_session" },
    ]);
    expect(await link({ sessionId, relatedSessionId: sessionId })).toMatchObject({ code: "same_session" });
    expect(await link({ sessionId, relatedSessionId: other })).toMatchObject({ outcome: "session_link_updated" });
    expect(entries(await finalize(input))).toEqual([
      { id: sessionId, list: "relatedSessionIds", code: "same_session" },
    ]);
  });

  it("linked_otherwise: names the relation the pair has, and nothing is changed until it is asked for", async () => {
    const { store, project, request, source, finalize, link, read } = await connect();
    const here = project("here");
    const [parent, later] = [source(here, "parent", []).id, source(here, "later", []).id];
    const start = await finalize(request(here.root, "k", { verification: { status: "in_progress" } }));
    const sessionId = start.session.id;
    store.linkSessions({ sessionId, relatedSessionId: parent, relation: "related", linked: true }, "web");
    store.linkSessions({ sessionId: later, relatedSessionId: sessionId, relation: "continues", linked: true }, "web");
    const links = (await read("work_get_session", { sessionId })).links;

    const input = request(here.root, "k", { parentSessionId: parent, relatedSessionIds: [later] });
    const first = await finalize(input);
    expect(entries(first)).toEqual([
      { id: parent, list: "parentSessionId", code: "linked_otherwise", relation: "related" },
      { id: later, list: "relatedSessionIds", code: "linked_otherwise", relation: "continued_by" },
    ]);
    expect((await finalize(input)).unresolved).toEqual(first.unresolved);
    expect((await read("work_get_session", { sessionId })).links).toEqual(links);

    // The user asks for one of them after all.
    expect(await link({ sessionId, relatedSessionId: parent, relation: "continues" })).toMatchObject({
      outcome: "session_link_updated",
      relation: "continues",
    });
    expect(entries(await finalize(input))).toEqual([
      { id: later, list: "relatedSessionIds", code: "linked_otherwise", relation: "continued_by" },
    ]);
  });

  it("Knowledge not_found and not_saved: the search lists what there is, and the entry's call reports it", async () => {
    const { store, project, request, rule, finalize, read, save } = await connect();
    const here = project("here");
    const elsewhere = world();
    const there = elsewhere.project("there");
    const [used, wrong] = [elsewhere.rule(there, "used"), elsewhere.rule(there, "wrong")];
    const known = rule(here, "known");
    const input = request(here.root, "k", { appliedKnowledgeIds: [known, used], contradictedKnowledgeIds: [wrong] });
    const first = await finalize(input);
    expect(entries(first)).toEqual([
      { list: "appliedKnowledgeIds", code: "not_found", index: 1 },
      { list: "contradictedKnowledgeIds", code: "not_found", index: 0 },
    ]);
    const found = JSON.stringify(await read("work_search_knowledge", { projectRoot: here.root }));
    expect([known, used, wrong].map((id) => found.includes(id))).toEqual([true, false, false]);

    const bundle = elsewhere.store.exportProjectData({ projectIds: [there.id] });
    store.importProjectData({ bundle, remap: [{ from: there.root, to: here.root }] } as never);
    const now = entries(await finalize(input));
    expect(now).toEqual([
      { id: used, list: "appliedKnowledgeIds", code: "not_saved", tool: "work_update_session_metadata" },
      { id: wrong, list: "contradictedKnowledgeIds", code: "not_saved", tool: "work_update_session_metadata" },
    ]);
    for (const entry of now) expect(await save(entry, first.session.id)).not.toHaveProperty("knowledgeWarnings");
    expect(await finalize(input)).not.toHaveProperty("unresolved");
  });

  it("an item another project holds, closed, voided or later: the call refuses it for the same reason", async () => {
    const { store, project, request, source, finalize, resolve } = await connect();
    const [here, other] = [project("here"), project("other")];
    const [closed] = source(here, "closed", ["Water the trees"]).items;
    store.updateOutstandingItemStatus(closed!, "completed", "web");
    const voided = source(here, "voided", ["Mend the gate"]);
    store.setSessionVoid({ sessionId: voided.id, voided: true, reason: "Fictional reason" });
    const [later] = source(here, "later", ["Paint the shed"], day(9)).items;
    const [theirs] = source(other, "theirs", ["Count the bees"]).items;
    const resolvedOutstandingItemIds = [closed!, voided.items[0]!, later!, theirs!];
    const input = request(here.root, "k", { completedAt: day(5), resolvedOutstandingItemIds });
    const first = await finalize(input);
    const same = [
      { id: closed, list: "resolvedOutstandingItemIds", code: "already_completed" },
      { id: voided.items[0], list: "resolvedOutstandingItemIds", code: "source_voided" },
    ];
    expect(entries(first)).toEqual(
      expect.arrayContaining([...same, { list: "resolvedOutstandingItemIds", code: "other_project", index: 3 }]),
    );
    expect(await finalize(input)).toEqual({ ...first, duplicate: true });
    const answer = await resolve({ sessionId: first.session.id, resolvedOutstandingItemIds });
    expect(JSON.stringify(answer)).toContain("already_completed");
    expect(JSON.stringify(answer)).toContain("source_voided");
    expect(JSON.stringify(answer)).toContain("other_project");
  });

  it("a page whose sections nobody can read: saving the whole page, as the guide says, and it is listed no more", async () => {
    const { store, project, request, finalize, call } = await connect();
    const a = project("a");
    const cited = await finalize(request(a.root, "cited", { completedAt: day(1) }));
    const page = { projectRoot: a.root, slug: "build" };
    store.requestKnowledgePageUpdate({ ...page, title: "Build", question: "How is it built?" }, "web");
    const sections = [{ heading: "Steps", content: "Run it.", sourceSessionIds: [cited.session.id] }];
    const save = (key: string) =>
      call("work_write_idempotent", "work_save_knowledge_page", { ...page, idempotencyKey: key, sections });
    expect(await save("first")).toMatchObject({ outcome: "knowledge_page_saved" });
    store.databaseHandle.exec(`UPDATE knowledge_pages SET sections_json = '{"not":"a list"}'`);

    const input = request(a.root, "upkeep", { completedAt: day(2), maintainedKnowledgePages: ["build"] });
    const entry = { list: "maintainedKnowledgePages", code: "sections_unreadable", index: 0 };
    expect((await finalize(input)).unresolved).toEqual({ items: [entry] });
    expect((await finalize(input)).unresolved).toEqual({ items: [entry] });
    expect(FINALIZE_RECEIPT_GUIDE).toContain(
      "sections_unreadable: tell the user, then work_save_knowledge_page with the whole page",
    );
    expect(await save("whole")).toMatchObject({ outcome: "knowledge_page_saved" });
    expect((await finalize(input)).unresolved).toBeUndefined();
  });

  it("held_by_cleanup and not_saved of an item of either list: the entry's call closes it once the hold is gone", async () => {
    const { store, project, request, source, finalize, save } = await connect();
    const here = project("here");
    const [done, replaced] = source(here, "seed", ["Water the trees", "Mend the gate"]).items;
    const cleanup = store.createOutstandingCleanupRequest({ projectId: here.id, idempotencyKey: "clean" });
    if (cleanup.outcome !== "outstanding_cleanup_request_created") throw new Error(cleanup.outcome);
    const asked = { resolvedOutstandingItemIds: [done!], supersededOutstandingItemIds: [replaced!] };
    const input = request(here.root, "k", { ...asked, workSummary: work("Paint the fence") });
    const first = await finalize(input);
    const requestId = cleanup.request.id;
    expect(entries(first)).toEqual([
      { id: done, list: "resolvedOutstandingItemIds", code: "held_by_cleanup", requestId },
      { id: replaced, list: "supersededOutstandingItemIds", code: "held_by_cleanup", requestId },
    ]);
    store.cancelOutstandingCleanupRequest(requestId);
    const now = entries(await finalize(input));
    expect(now).toEqual([
      { id: done, list: "resolvedOutstandingItemIds", code: "not_saved", tool: "work_resolve_outstanding_items" },
      { id: replaced, list: "supersededOutstandingItemIds", code: "not_saved", tool: "work_resolve_outstanding_items" },
    ]);
    const saved = [];
    for (const entry of now) saved.push(await save(entry, first.session.id));
    expect(saved).toMatchObject([
      { resolved: 1, superseded: 0 },
      { resolved: 0, superseded: 1 },
    ]);
    expect(await finalize(input)).not.toHaveProperty("unresolved");
  });
});

describe("twenty entries in each list of ids", () => {
  it("fit the receipt, listed and omitted adding up to every one, with some of each list shown", async () => {
    const { project, request, finalize } = await connect();
    const here = project("here");
    const twenty = (from: number) => Array.from({ length: 20 }, (_, index) => UUID(from + index));
    const lists = Object.fromEntries(LISTS.map((list, index) => [list, twenty(100 * (index + 1))]));
    const input = request(here.root, "k", {
      ...lists,
      parentSessionId: UUID(1),
      workSummary: work("Paint the fence"),
    });
    const first = await finalize(input);
    expect(told(first)).toBe(101);
    expect(new Set(entries(first).map(({ list }) => list))).toEqual(new Set(LISTS));
    expect(await finalize(input)).toEqual({ ...first, duplicate: true });
  });
});

describe("whatever others do between two calls", () => {
  const TRIALS = Number(process.env.WI_LEFT_OUT_TRIALS ?? 100);
  const SEED = Number(process.env.WI_LEFT_OUT_SEED ?? 11);
  const PER_STORE = 25;

  function seeded(seed: number) {
    let state = seed;
    const next = () => (state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    return { chance: (p: number) => next() < p };
  }

  /** A world with what the trials share: a second tracked project, and one that is paused. */
  function shared() {
    const f = world();
    const [here, other, paused] = [f.project("here"), f.project("other"), f.project("paused")];
    return { ...f, here, other, paused };
  }

  /**
   * One finalize over the causes `chance` picks, and what may happen to each afterwards. `after` is the entry expected
   * then, or nothing once it is done; it is written from the rule, not from the code.
   */
  function trial(f: ReturnType<typeof shared>, key: string, chance: (p: number) => boolean) {
    const { store, here, other, paused, request, send, source, rule } = f;
    const own = source(here, `${key}-own`, ["Water the trees", "Mend the gate", "Oil the hinge"]);
    const voided = source(here, `${key}-voided`, ["Paint the shed"]);
    const theirs = source(other, `${key}-theirs`, ["Count the bees"]);
    store.setSessionVoid({ sessionId: voided.id, voided: true, reason: "Fictional reason" });
    store.updateOutstandingItemStatus(own.items[1]!, "completed", "web");
    const foreignRule = rule(other, `${key}-foreign`);
    store.updateProject(paused.id, { status: "tracked" });
    const apart = source(paused, `${key}-apart`, []).id;
    store.updateProject(paused.id, { status: "paused" });
    const known = rule(here, `${key}-known`);
    const unlinked = own.id;
    const start = send(
      request(here.root, key, { relatedSessionIds: [unlinked], verification: { status: "in_progress" } }),
    );
    const sessionId = start.session.id;
    store.linkSessions({ sessionId, relatedSessionId: unlinked, relation: "related", linked: false }, "agent");

    const parent = chance(0.5) ? "apart" : "missing";
    type Cause = { list: List; id: string; code?: string; since?: () => string | undefined };
    const causes: Cause[] = [
      { list: "resolvedOutstandingItemIds", id: own.items[0]! },
      { list: "resolvedOutstandingItemIds", id: own.items[1]!, code: "already_completed" },
      {
        list: "resolvedOutstandingItemIds",
        id: voided.items[0]!,
        code: "source_voided",
        since: () => {
          store.setSessionVoid({ sessionId: voided.id, voided: false });
          if (chance(0.5)) return "not_saved";
          store.updateOutstandingItemStatus(voided.items[0]!, "completed", "web");
          return undefined;
        },
      },
      {
        list: "supersededOutstandingItemIds",
        id: theirs.items[0]!,
        code: "other_project",
        // How an item of another project stands there is not said here.
        since: () => {
          store.updateOutstandingItemStatus(theirs.items[0]!, "completed", "web");
          return "other_project";
        },
      },
      { list: "supersededOutstandingItemIds", id: `${key}-no-item`, code: "not_found" },
      {
        list: parent === "missing" ? "parentSessionId" : "relatedSessionIds",
        id: `${key}-no-session`,
        code: "related_not_found",
      },
      {
        list: parent === "apart" ? "parentSessionId" : "relatedSessionIds",
        id: apart,
        code: "related_not_tracked",
        since: () => {
          store.updateProject(paused.id, { status: "tracked" });
          if (chance(0.5)) return "not_saved";
          store.linkSessions(
            { sessionId: apart, relatedSessionId: sessionId, relation: "related", linked: true },
            "agent",
          );
          return parent === "apart" ? "linked_otherwise" : undefined;
        },
      },
      {
        list: "relatedSessionIds",
        id: unlinked,
        code: "removed_by_person",
        since: () =>
          void store.linkSessions(
            { sessionId, relatedSessionId: unlinked, relation: "related", linked: true },
            "agent",
          ),
      },
      { list: "appliedKnowledgeIds", id: known },
      { list: "appliedKnowledgeIds", id: `${key}-no-rule`, code: "not_found" },
      { list: "contradictedKnowledgeIds", id: foreignRule, code: "not_found" },
    ];
    const named = causes.filter(() => chance(0.6));
    const idsOf = (list: List) => named.filter((cause) => cause.list === list).map(({ id }) => id);
    const input = request(here.root, key, {
      ...Object.fromEntries(LISTS.map((list) => [list, idsOf(list)])),
      parentSessionId: idsOf("parentSessionId")[0],
      workSummary: work("Paint the fence"),
      startedAt: day(2),
    });
    return { sessionId, input, named };
  }

  const CALLS: Record<string, (store: WorkIntelligenceStore, args: object) => unknown> = {
    work_resolve_outstanding_items: (store, args) => store.resolveOutstandingItems(args as never),
    work_link_sessions: (store, args) =>
      store.linkSessions({ relation: "related", linked: true, ...args } as never, "agent"),
    work_update_session_metadata: (store, args) => store.updateSessionMetadata(args as never),
  };
  const reasonsOf = (result: ReturnType<ReturnType<typeof world>["send"]>) =>
    [...(result.outstandingItemWarnings?.reasons ?? []), ...(result.referenceWarnings ?? [])]
      .map(({ id, list, code }) => `${list} ${id} ${code}`)
      .sort();

  it(`${TRIALS} times: the same at once, then only what is still not done, and nothing written`, () => {
    const { chance } = seeded(SEED);
    let f = shared();
    const seen = { listed: 0, dropped: 0, opened: 0, voided: 0 };
    for (let index = 0; index < TRIALS; index += 1) {
      if (index % PER_STORE === 0 && index > 0) f = shared();
      const { sessionId, input, named } = trial(f, `t${index}`, chance);
      const first = f.send(input);
      const left = named.flatMap(({ list, id, code }) => (code ? [`${list} ${id} ${code}`] : []));
      expect(reasonsOf(first)).toEqual(left.sort());

      const written = fingerprintConnection(f.store.databaseHandle);
      const again = f.send(input);
      expect(fingerprintConnection(f.store.databaseHandle)).toEqual(written);
      const receipt = toFinalizeReceipt(input, first) as unknown as Receipt;
      expect(toFinalizeReceipt(input, again)).toEqual({ ...receipt, duplicate: true });
      expect(reasonsOf(again)).toEqual(reasonsOf(first));
      expect(told(receipt)).toBe(left.length);

      const still = named.flatMap(({ list, id, code, since }) => {
        if (code === undefined) return [];
        const now = since && chance(0.5) ? since() : code;
        seen.dropped += now === undefined ? 1 : 0;
        seen.opened += now === "not_saved" ? 1 : 0;
        return now === undefined ? [] : [`${list} ${id} ${now}`];
      });
      const voided = chance(0.1);
      if (voided) f.store.setSessionVoid({ sessionId, voided: true, reason: "Fictional reason" });
      seen.voided += voided ? 1 : 0;
      seen.listed += left.length;
      const changed = fingerprintConnection(f.store.databaseHandle);
      const last = f.send(input);
      expect(reasonsOf(last)).toEqual(voided ? [] : still.sort());
      const said = toFinalizeReceipt(input, last) as unknown as Receipt;
      expect(told(said)).toBe(voided ? 0 : still.length);
      expect(fingerprintConnection(f.store.databaseHandle)).toEqual(changed);

      for (const entry of entries(said)) {
        expect(entry.tool !== undefined, JSON.stringify(entry)).toBe(entry.code === "not_saved");
        if (entry.tool) CALLS[entry.tool]!(f.store, argumentsOf(entry, sessionId));
      }
      expect(reasonsOf(f.send(input))).toEqual(reasonsOf(last).filter((reason) => !reason.endsWith(" not_saved")));
    }
    // Not vacuous: every kind of change came up.
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(TRIALS / 25);
  });
});
