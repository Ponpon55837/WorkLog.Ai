import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

// `unresolved` names what a finalize was asked and did not do, of each of the request's five lists:
//   listed + omitted = the ids left out and still not done, and the call the guide names for a code does what it says.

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

/** The field of the request each list of `unresolved` speaks of. */
const FIELDS = {
  resolved: "resolvedOutstandingItemIds",
  superseded: "supersededOutstandingItemIds",
  link: "relatedSessionIds",
  applied: "appliedKnowledgeIds",
  contradicted: "contradictedKnowledgeIds",
} as const;
type List = keyof typeof FIELDS;
type Entry = { list: List; code: string; id?: string; index?: number; requestId?: string };
type Receipt = { duplicate: boolean; session: { id: string }; unresolved?: { items?: Entry[]; omitted?: number } };

function world() {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "work-intelligence-left-out-")));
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
    const result = store.recordKnowledge({
      projectRoot: owner.root,
      idempotencyKey: name,
      kind: "gotcha",
      title: `Rule ${name}`,
      body: `Fictional rule ${name}.`,
    });
    if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
    return result.knowledge.id;
  };
  return { store, project, request, send, source, rule };
}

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
  const metadata = (args: object) => call("work_write_overwrite", "work_update_session_metadata", args);
  const resolve = (args: object) => call("work_write_overwrite", "work_resolve_outstanding_items", args);
  const read = (operation: string, args: object) => call("work_read", operation, args);
  return { ...here, call, finalize, link, metadata, resolve, read };
}

const entries = (receipt: Receipt) => receipt.unresolved?.items ?? [];
const told = (receipt: Receipt) => entries(receipt).length + (receipt.unresolved?.omitted ?? 0);

describe("an entry of each list, for every code", () => {
  const ITEM_CODES = ["not_pending", "source_voided", "held_by_cleanup", "not_earlier", "open_now"];
  // Written out apart from the code: which codes give a place and which an id.
  const TABLE = {
    resolved: { placed: ["not_found", "other_project"], named: ITEM_CODES },
    superseded: { placed: ["not_found", "other_project"], named: ITEM_CODES },
    link: {
      placed: ["related_not_found", "related_not_tracked"],
      named: ["same_session", "removed_by_person", "open_now"],
    },
    applied: { placed: ["not_found"], named: ["open_now"] },
    contradicted: { placed: ["not_found"], named: ["open_now"] },
  } as const satisfies Record<List, { placed: readonly string[]; named: readonly string[] }>;
  const cases = (Object.keys(TABLE) as List[]).flatMap((list) => [
    ...TABLE[list].placed.map((code) => ({ list, code, placed: true })),
    ...TABLE[list].named.map((code) => ({ list, code, placed: false })),
  ]);

  /** The guide's part for one list: from the heading that names it to the next heading. */
  const linesOf = (list: List) => {
    const lines = FINALIZE_RECEIPT_GUIDE.split("\n");
    const start = lines.findIndex((line) => line.endsWith(":") && line.slice(0, -1).split(", ").includes(list));
    const end = lines.findIndex((line, index) => index > start && !line.startsWith("- "));
    return lines.slice(start + 1, end === -1 ? undefined : end);
  };
  const codesOf = (list: List) => linesOf(list).flatMap((line) => line.slice(2, line.indexOf(":", 2)).split(", "));

  it.each(cases)("$list $code", ({ list, code, placed }) => {
    const id = UUID(7);
    const requestId = code === "held_by_cleanup" ? { requestId: UUID(8) } : {};
    const reason = { id, list, code, ...requestId };
    const item = list === "resolved" || list === "superseded";
    const result = {
      outcome: "finalized",
      duplicate: false,
      session: { id: UUID(1), changedFiles: [], completedAt: day(1), updatedAt: day(1) },
      ...(item
        ? {
            outstandingItemWarnings: {
              unresolvedIds: list === "resolved" ? [id] : [],
              unsupersededIds: list === "superseded" ? [id] : [],
              reasons: [reason],
            },
          }
        : { referenceWarnings: [reason] }),
    };
    const receipt = toFinalizeReceipt({ [FIELDS[list]]: ["fictional-other", id] }, result as never);
    expect(receipt.unresolved).toEqual({
      items: [placed ? { list, code, index: 1 } : { id, list, code, ...requestId }],
    });
    expect(JSON.stringify(receipt).includes(id)).toBe(!placed);
    expect(codesOf(list)).toContain(code);
  });

  it("has no line in the guide for a code that is not one of the list's", () => {
    for (const list of Object.keys(TABLE) as List[]) {
      expect(codesOf(list).sort()).toEqual([...TABLE[list].placed, ...TABLE[list].named].sort());
    }
  });

  it("counts a parentSessionId as the first place of the links", () => {
    const { request, project, send } = world();
    const { root } = project("here");
    const input = request(root, "k", { parentSessionId: UUID(1), relatedSessionIds: [UUID(2)] });
    expect(toFinalizeReceipt(input, send(input)).unresolved).toEqual({
      items: [0, 1].map((index) => ({ list: "link", code: "related_not_found", index })),
    });
  });
});

describe("the call the guide names for a code", () => {
  it("open_now of a link: work_link_sessions joins them, as a continuation for the parent", async () => {
    const { store, project, request, source, finalize, link, read } = await connect();
    const [here, other] = [project("here"), project("other")];
    const [parent, related] = [source(other, "parent", []).id, source(other, "related", []).id];
    store.updateProject(other.id, { status: "paused" });
    const input = request(here.root, "k", { parentSessionId: parent, relatedSessionIds: [related] });
    const first = await finalize(input);
    expect(entries(first)).toEqual([0, 1].map((index) => ({ list: "link", code: "related_not_tracked", index })));
    const sessionId = first.session.id;
    expect(await link({ sessionId, relatedSessionId: related })).toMatchObject({ code: "related_not_tracked" });

    store.updateProject(other.id, { status: "tracked" });
    expect(entries(await finalize(input))).toEqual([
      { id: parent, list: "link", code: "open_now" },
      { id: related, list: "link", code: "open_now" },
    ]);
    const joined = { outcome: "session_link_updated", duplicate: false };
    expect(await link({ sessionId, relatedSessionId: parent, relation: "continues", linked: true })).toMatchObject(
      joined,
    );
    expect(await link({ sessionId, relatedSessionId: related, relation: "related", linked: true })).toMatchObject(
      joined,
    );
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
    expect(entries(first)).toEqual([{ list: "link", code: "related_not_found", index: 0 }]);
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
    store.linkSessions({ sessionId, relatedSessionId: other, relation: "related", linked: false });
    const input = request(here.root, "k", { relatedSessionIds: [other, sessionId] });
    expect(entries(await finalize(input))).toEqual([
      { id: other, list: "link", code: "removed_by_person" },
      { id: sessionId, list: "link", code: "same_session" },
    ]);
    expect(await link({ sessionId, relatedSessionId: sessionId })).toMatchObject({ code: "same_session" });
    expect(await link({ sessionId, relatedSessionId: other })).toMatchObject({ outcome: "session_link_updated" });
    expect(entries(await finalize(input))).toEqual([{ id: sessionId, list: "link", code: "same_session" }]);
  });

  it("Knowledge not_found and open_now: the search lists what there is, and the metadata update reports it", async () => {
    const { store, project, request, rule, finalize, metadata, read } = await connect();
    const here = project("here");
    const elsewhere = world();
    const there = elsewhere.project("there");
    const [used, wrong] = [elsewhere.rule(there, "used"), elsewhere.rule(there, "wrong")];
    const known = rule(here, "known");
    const input = request(here.root, "k", { appliedKnowledgeIds: [known, used], contradictedKnowledgeIds: [wrong] });
    const first = await finalize(input);
    expect(entries(first)).toEqual([
      { list: "applied", code: "not_found", index: 1 },
      { list: "contradicted", code: "not_found", index: 0 },
    ]);
    const found = JSON.stringify(await read("work_search_knowledge", { projectRoot: here.root }));
    expect([known, used, wrong].map((id) => found.includes(id))).toEqual([true, false, false]);

    const bundle = elsewhere.store.exportProjectData({ type: "project", projectId: there.id });
    store.importProjectData({ bundle, remap: [{ from: there.root, to: here.root }] } as never);
    expect(entries(await finalize(input))).toEqual([
      { id: used, list: "applied", code: "open_now" },
      { id: wrong, list: "contradicted", code: "open_now" },
    ]);
    const sessionId = first.session.id;
    const reported = await metadata({ sessionId, appliedKnowledgeIds: [used], contradictedKnowledgeIds: [wrong] });
    expect(reported).not.toHaveProperty("knowledgeWarnings");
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
      { id: closed, list: "resolved", code: "not_pending" },
      { id: voided.items[0], list: "resolved", code: "source_voided" },
    ];
    expect(entries(first)).toEqual(
      expect.arrayContaining([...same, { list: "resolved", code: "other_project", index: 3 }]),
    );
    expect(await finalize(input)).toEqual({ ...first, duplicate: true });
    const answer = await resolve({ sessionId: first.session.id, resolvedOutstandingItemIds });
    expect(JSON.stringify(answer)).toContain("not_pending");
    expect(JSON.stringify(answer)).toContain("source_voided");
    expect(JSON.stringify(answer)).toContain("other_project");
  });

  it("held_by_cleanup and open_now of an item of either list: the item tool closes it once the hold is gone", async () => {
    const { store, project, request, source, finalize, resolve } = await connect();
    const here = project("here");
    const [done, replaced] = source(here, "seed", ["Water the trees", "Mend the gate"]).items;
    const cleanup = store.createOutstandingCleanupRequest({ projectId: here.id, idempotencyKey: "clean" });
    if (cleanup.outcome !== "outstanding_cleanup_request_created") throw new Error(cleanup.outcome);
    const asked = { resolvedOutstandingItemIds: [done!], supersededOutstandingItemIds: [replaced!] };
    const input = request(here.root, "k", { ...asked, workSummary: work("Paint the fence") });
    const first = await finalize(input);
    const requestId = cleanup.request.id;
    expect(entries(first)).toEqual([
      { id: done, list: "resolved", code: "held_by_cleanup", requestId },
      { id: replaced, list: "superseded", code: "held_by_cleanup", requestId },
    ]);
    store.cancelOutstandingCleanupRequest(requestId);
    expect(entries(await finalize(input))).toEqual([
      { id: done, list: "resolved", code: "open_now" },
      { id: replaced, list: "superseded", code: "open_now" },
    ]);
    expect(await resolve({ sessionId: first.session.id, ...asked })).not.toHaveProperty("unresolved");
    expect(await finalize(input)).not.toHaveProperty("unresolved");
  });
});

describe("twenty entries in each of the five lists", () => {
  it("fit the receipt, listed and omitted adding up to every one, with some of each list shown", async () => {
    const { project, request, finalize } = await connect();
    const here = project("here");
    const twenty = (from: number) => Array.from({ length: 20 }, (_, index) => UUID(from + index));
    const lists = Object.fromEntries(Object.values(FIELDS).map((field, index) => [field, twenty(100 * (index + 1))]));
    const input = request(here.root, "k", { ...lists, workSummary: work("Paint the fence") });
    const first = await finalize(input);
    expect(told(first)).toBe(100);
    expect(new Set(entries(first).map(({ list }) => list))).toEqual(new Set(Object.keys(FIELDS)));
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
    store.linkSessions({ sessionId, relatedSessionId: unlinked, relation: "related", linked: false });

    type Cause = { list: List; id: string; code?: string; since?: () => string | undefined };
    const causes: Cause[] = [
      { list: "resolved", id: own.items[0]! },
      { list: "resolved", id: own.items[1]!, code: "not_pending" },
      {
        list: "resolved",
        id: voided.items[0]!,
        code: "source_voided",
        since: () => {
          store.setSessionVoid({ sessionId: voided.id, voided: false });
          if (chance(0.5)) return "open_now";
          store.updateOutstandingItemStatus(voided.items[0]!, "completed", "web");
          return undefined;
        },
      },
      {
        list: "superseded",
        id: theirs.items[0]!,
        code: "other_project",
        // How an item of another project stands there is not said here.
        since: () => {
          store.updateOutstandingItemStatus(theirs.items[0]!, "completed", "web");
          return "other_project";
        },
      },
      { list: "superseded", id: `${key}-no-item`, code: "not_found" },
      { list: "link", id: `${key}-no-session`, code: "related_not_found" },
      {
        list: "link",
        id: apart,
        code: "related_not_tracked",
        since: () => {
          store.updateProject(paused.id, { status: "tracked" });
          if (chance(0.5)) return "open_now";
          store.linkSessions({ sessionId: apart, relatedSessionId: sessionId, relation: "related", linked: true });
          return undefined;
        },
      },
      {
        list: "link",
        id: unlinked,
        code: "removed_by_person",
        since: () =>
          void store.linkSessions({ sessionId, relatedSessionId: unlinked, relation: "related", linked: true }),
      },
      { list: "applied", id: known },
      { list: "applied", id: `${key}-no-rule`, code: "not_found" },
      { list: "contradicted", id: foreignRule, code: "not_found" },
    ];
    const named = causes.filter(() => chance(0.6));
    const idsOf = (list: List) => named.filter((cause) => cause.list === list).map(({ id }) => id);
    const input = request(here.root, key, {
      ...Object.fromEntries((Object.keys(FIELDS) as List[]).map((list) => [FIELDS[list], idsOf(list)])),
      workSummary: work("Paint the fence"),
      startedAt: day(2),
    });
    return { sessionId, input, named };
  }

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
        seen.opened += now === "open_now" ? 1 : 0;
        return now === undefined ? [] : [`${list} ${id} ${now}`];
      });
      const voided = chance(0.1);
      if (voided) f.store.setSessionVoid({ sessionId, voided: true, reason: "Fictional reason" });
      seen.voided += voided ? 1 : 0;
      seen.listed += left.length;
      const changed = fingerprintConnection(f.store.databaseHandle);
      const last = f.send(input);
      expect(reasonsOf(last)).toEqual(voided ? [] : still.sort());
      expect(told(toFinalizeReceipt(input, last) as unknown as Receipt)).toBe(voided ? 0 : still.length);
      expect(fingerprintConnection(f.store.databaseHandle)).toEqual(changed);
    }
    // Not vacuous: every kind of change came up.
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(TRIALS / 25);
  });
});
