import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";

const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

interface SessionEntry {
  title: string;
  completedAt: string;
  projectId?: string;
  projectName?: string;
}

interface Page {
  outcome: string;
  status?: string;
  argument?: string;
  hint?: string;
  reason?: string;
  project?: { id: string; name: string };
  sessions: Record<string, SessionEntry>;
  items: Array<Record<string, unknown> & { id: string; sourceSessionId: string; position: number; text: string }>;
  completeness?: { state: string; reason?: string; nextCursor?: string };
  total?: number;
}

async function connect(f: Fixture) {
  const server = createWorkIntelligenceMcpServer(f.store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "outstanding-sessions-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  clients.push(client);
  return async (args: Record<string, unknown>) => {
    const result = await client.callTool({
      name: "work_read",
      arguments: { operation: "work_list_outstanding_items", arguments: args },
    });
    const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(result.isError, text).not.toBe(true);
    return { length: text.length, page: JSON.parse(text) as Page };
  };
}

type Read = Awaited<ReturnType<typeof connect>>;

async function walk(read: Read, args: Record<string, unknown>) {
  const answers: Array<Awaited<ReturnType<Read>>> = [];
  let cursor: string | undefined;
  for (let call = 0; call < 500; call += 1) {
    const answer = await read({ ...args, ...(cursor ? { cursor } : {}) });
    answers.push(answer);
    cursor = answer.page.completeness?.nextCursor;
    if (!cursor) return answers;
  }
  throw new Error("The walk did not end.");
}

/** A project with one Session per entry of `steps`, its items being the entry's texts. */
function seed(f: Fixture, name: string, steps: string[][], title = (key: string) => key) {
  const owner = f.project(name);
  const sessionIds = steps.map((nextSteps, index) => {
    const key = `${name}-${index}`;
    const id = f.finalize(owner, key, { completedAt: at(1 + index), files: ["src/a.ts"], nextSteps });
    f.db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(title(key), id);
    return id;
  });
  return { ...owner, sessionIds };
}

const step = (session: number, position: number) => `Synthetic step ${session}.${position} `.padEnd(150, "x");

/** Every item once; each page's dictionary names exactly the Sessions its items come from. */
function expectWholeWalk(answers: Awaited<ReturnType<typeof walk>>, count: number) {
  const ids = answers.flatMap((answer) => answer.page.items.map((item) => item.id));
  expect(ids).toHaveLength(count);
  expect(new Set(ids).size).toBe(count);
  for (const { length, page } of answers) {
    expect(length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    expect(Object.keys(page.sessions).sort()).toEqual(
      [...new Set(page.items.map((item) => item.sourceSessionId))].sort(),
    );
    expect(page.status).toBe("pending");
    for (const item of page.items) {
      for (const field of ["status", "sourceSessionTitle", "sourceSessionCompletedAt", "projectId", "projectName"])
        expect(item).not.toHaveProperty(field);
    }
  }
}

describe("work_list_outstanding_items: one dictionary of source Sessions per page (#635)", () => {
  it("reads 200 items, three to a Session, in at most four calls, each item once", async () => {
    const f = fixture();
    const texts = Array.from({ length: 67 }, (_, session) =>
      Array.from({ length: session < 66 ? 3 : 2 }, (_, position) => step(session, position)),
    );
    const owner = seed(f, "shared", texts, (key) => `Synthetic source Session ${key}`);
    const answers = await walk(await connect(f), { projectRoot: owner.root });
    expect(answers.length).toBeLessThanOrEqual(4);
    expectWholeWalk(answers, 200);
    const first = answers[0]!.page;
    expect(first.project).toEqual({ id: owner.id, name: "Repro shared" });
    expect(first.total).toBe(200);
    expect(first.sessions[owner.sessionIds[0]!]).toEqual({
      title: "Synthetic source Session shared-0",
      completedAt: at(1),
      checkout: "unknown",
    });
  });

  // The worst page: every item brings a Session of its own, with a title far wider than the item.
  it.each([true, false])(
    "keeps a page of all different Sessions within the budget (project at top: %s)",
    async (top) => {
      const f = fixture();
      const texts = Array.from({ length: 90 }, (_, session) => [`Step ${session}`]);
      const owner = seed(f, "distinct", texts, (key) => `${key} `.padEnd(600, "t"));
      const answers = await walk(await connect(f), top ? { projectRoot: owner.root } : {});
      expectWholeWalk(answers, 90);
      for (const { page } of answers) {
        const entry = page.sessions[page.items[0]!.sourceSessionId]!;
        if (top) expect(entry).not.toHaveProperty("projectId");
        else expect(entry).toMatchObject({ projectId: owner.id, projectName: "Repro distinct" });
      }
      // The longest prefix: the next page's first item, with its dictionary entry, would not have fitted.
      for (const [index, { length, page }] of answers.slice(0, -1).entries()) {
        const next = answers[index + 1]!.page;
        const item = next.items[0]!;
        const added = JSON.stringify(item).length + JSON.stringify(next.sessions[item.sourceSessionId]).length + 40;
        expect(page.completeness).toMatchObject({ reason: "response_budget" });
        expect(length + added).toBeGreaterThan(AGENT_ANSWER_CHARACTERS - 200);
      }
    },
  );

  it("fits an item and its Session entry into one answer when the Session's title alone is wider", async () => {
    const f = fixture();
    const owner = seed(f, "wide", [["Step a", "Step b"]], () => "w".repeat(60_000));
    const answers = await walk(await connect(f), { projectRoot: owner.root });
    expectWholeWalk(answers, 2);
  });

  it("lists one Session's items with sourceSessionId, in position order, scoped or not", async () => {
    const f = fixture();
    const owner = seed(f, "filtered", [["a", "b"], ["c", "d", "e"], ["f"]]);
    const read = await connect(f);
    const wanted = owner.sessionIds[1]!;
    for (const scope of [{ projectRoot: owner.root }, {}]) {
      const { page } = await read({ ...scope, sourceSessionId: wanted });
      expect(page.items.map((item) => item.text)).toEqual(["c", "d", "e"]);
      expect(Object.keys(page.sessions)).toEqual([wanted]);
      expect(page.total).toBe(3);
    }
    expect((await read({ sourceSessionId: wanted, status: "completed" })).page).toMatchObject({
      status: "completed",
      items: [],
      total: 0,
    });
    const walked = await walk(read, { sourceSessionId: wanted, limit: 2 });
    expect(walked.flatMap((answer) => answer.page.items.map((item) => item.text))).toEqual(["c", "d", "e"]);
  });

  it("answers not_found for an unknown id, a short prefix and another project's Session", async () => {
    const f = fixture();
    const owner = seed(f, "owner", [["a"]]);
    const other = seed(f, "other", [["b"]]);
    const read = await connect(f);
    const unknown = "00000000-0000-4000-8000-000000000000";
    for (const args of [
      { sourceSessionId: unknown },
      { projectRoot: other.root, sourceSessionId: owner.sessionIds[0]! },
    ]) {
      const { page } = await read(args);
      expect(page).toMatchObject({ outcome: "not_found", argument: "sourceSessionId" });
      expect(page).not.toHaveProperty("items");
      expect(page.hint).toBeUndefined();
    }
    const short = (await read({ sourceSessionId: owner.sessionIds[0]!.slice(0, 8) })).page;
    expect(short).toMatchObject({ outcome: "not_found", argument: "sourceSessionId" });
    expect(short.hint).toContain("full session id");
  });

  it("skips an untracked project's Session without its items, and lists none of a voided Session", async () => {
    const f = fixture();
    const owner = seed(f, "paused", [["secret step"]]);
    const live = seed(f, "voided", [["gone"]]);
    const read = await connect(f);
    f.db.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(live.sessionIds[0]!);
    expect((await read({ sourceSessionId: live.sessionIds[0]! })).page).toMatchObject({ items: [], total: 0 });
    f.store.updateProject(owner.id, { status: "paused" });
    const { page } = await read({ sourceSessionId: owner.sessionIds[0]! });
    expect(page.outcome).toBe("skipped");
    expect(JSON.stringify(page)).not.toContain("secret step");
  });

  it("refuses a cursor under another sourceSessionId filter", async () => {
    const f = fixture();
    const owner = seed(f, "cursor", [
      ["a", "b"],
      ["c", "d"],
    ]);
    const read = await connect(f);
    const [one, two] = owner.sessionIds;
    const cursor = (await read({ sourceSessionId: one, limit: 1 })).page.completeness!.nextCursor!;
    for (const filter of [{ sourceSessionId: two }, {}]) {
      const { page } = await read({ projectRoot: owner.root, ...filter, cursor });
      expect(page.outcome).toBe("invalid_cursor");
    }
    expect((await read({ sourceSessionId: one, cursor })).page.items.map((item) => item.text)).toEqual(["b"]);
  });

  // #635: a Session's items are found by `source_session_id`, so the read does not grow with the project.
  it("reads one Session's items through the index its source id leads, never the project's", async () => {
    const f = fixture();
    const owner = seed(f, "indexed", [["a"], ["b", "c"]]);
    const { totals } = withReadProbe(f.db, () => {
      for (const scope of [{ projectId: owner.id }, {}]) {
        f.store.walkOutstandingItems({ ...scope, sourceSessionId: owner.sessionIds[1]! });
        f.store.listOutstandingItems({ ...scope, sourceSessionId: owner.sessionIds[1]! });
      }
    });
    const reads = [...totals.bySql].filter(([sql]) => /FROM outstanding_items AS i|FROM outstanding_items i/.test(sql));
    expect(reads.reduce((sum, [, { executions }]) => sum + executions, 0)).toBe(8);
    for (const [sql] of reads) {
      const bound = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = f.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...bound) as Array<{ detail: string }>;
      const items = plan.filter(({ detail }) => /^(SCAN|SEARCH) i\b/.test(detail)).map(({ detail }) => detail);
      expect(items).toEqual([expect.stringContaining("idx_outstanding_items_session (source_session_id=?)")]);
    }
  });
});
