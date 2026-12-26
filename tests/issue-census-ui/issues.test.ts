// What each open issue asks, checked without a browser. Synthetic data only; the browser half is issues.spec.ts.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { buildProjections } from "../helpers/build-projections.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

type Json = Record<string, unknown>;

async function agent(f: Fixture) {
  const server = createWorkIntelligenceMcpServer(f.store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "issue-census", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  clients.push(client);
  return async (operation: string, args: Json) => {
    const result = await client.callTool({ name: "work_read", arguments: { operation, arguments: args } });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    return { isError: result.isError === true, text, json: JSON.parse(text) as Json };
  };
}

function rowOf(f: Fixture, sql: string, id: string): Json {
  return f.db.prepare(sql).get(id) as Json;
}

describe("#526 a convention's pointer leads to its current content", () => {
  it("the pointer the Agent gets at the start of a task names the short view", async () => {
    const f = fixture();
    const owner = f.project("convention");
    const body = "Run the fictional check before every fictional release. ".repeat(40).trim();
    const recorded = f.store.recordKnowledge({
      projectRoot: owner.root,
      idempotencyKey: "rule",
      kind: "decision",
      title: "Fictional convention",
      body,
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    const knowledgeId = recorded.knowledge.id;
    // Only the confirmation time changes, as in the issue's sample.
    f.store.updateKnowledge({ projectRoot: owner.root, knowledgeId, confirm: true });
    f.store.setKnowledgeConvention({ projectRoot: owner.root, knowledgeId, confirmed: true });
    const read = await agent(f);
    const context = await read("work_get_context", { projectRoot: owner.root, task: "Fictional release" });
    const pointer = context.json.conventions as { readWith: string; items: Array<{ id: string }> };
    expect(pointer.items.map((item) => item.id)).toEqual([knowledgeId]);
    // Followed as given, then with the view that carries the text once.
    const followed = await read(pointer.readWith, { knowledgeId });
    const current = await read(pointer.readWith, { knowledgeId, view: "current" });
    const copies = (text: string) => text.split(body).length - 1;
    console.log(`#526 characters: as pointed ${followed.text.length}, current ${current.text.length}`);
    expect(copies(current.text)).toBe(1);
    expect(JSON.stringify(pointer), `as pointed the text comes ${copies(followed.text)} times`).toContain("current");
  });
});

describe("#532 opening a knowledge page reads the current text only", () => {
  it.each([1, 10, 50, 60])("bytes of opening a page of %i versions", (count) => {
    const f = fixture();
    const owner = f.project("versions");
    const session = f.finalize(owner, "v", { completedAt: at(1), files: ["src/page.ts"] });
    f.store.requestKnowledgePageUpdate({ projectRoot: owner.root, slug: "architecture" });
    const content = (version: number) => `marker-${version}-body `.padEnd(1_902, "a");
    const saved = f.store.saveKnowledgePage({
      projectRoot: owner.root,
      slug: "architecture",
      idempotencyKey: "page",
      sections: [{ heading: "Body", content: content(1), sourceSessionIds: [session] }],
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
    const pageId = saved.page.id;
    for (let version = 2; version <= count; version += 1) {
      const updated = f.store.updateKnowledgePage({
        pageId,
        baseVersion: version - 1,
        sections: [{ heading: "Body", content: content(version), sourceSessionIds: [session] }],
      });
      expect(updated.outcome).toBe("knowledge_page_updated");
    }
    // What the reader asks for: the page list, the version summaries and the version shown.
    const versions = f.store.listKnowledgePageVersions(pageId);
    if (versions.outcome !== "knowledge_page_version_list") throw new Error(versions.outcome);
    const parts = [
      f.store.listKnowledgePages({ projectId: owner.id }),
      versions,
      f.store.getKnowledgePageVersion({ pageId, versionId: versions.versions[0]!.id }),
    ].map((part) => JSON.stringify(part));
    const bytes = parts.map((part) => Buffer.byteLength(part));
    console.log(`#532 ${count} versions: ${bytes.join(" + ")} = ${bytes.reduce((a, b) => a + b, 0)} bytes`);
    const markers = new Set(parts.join("").match(/marker-\d+-body/g));
    expect([...markers]).toEqual([`marker-${count}-body`]);
    // The 1.7.0 answer for 50 versions was 116,265 bytes.
    expect(bytes.reduce((a, b) => a + b, 0)).toBeLessThan(count === 1 ? 10_000 : 40_000);
  });
});

describe("#553 one project parameter and one query word for every read", () => {
  it("answers alike for both project keys and refuses both together", async () => {
    const f = fixture();
    const owner = f.project("alias");
    f.finalize(owner, "alpha", { completedAt: at(1), files: ["src/a.ts"] });
    const read = await agent(f);
    const byRoot = await read("work_recall", { projectRoot: owner.root, q: "alpha" });
    const byId = await read("work_recall", { projectId: owner.id, query: "alpha" });
    expect(byRoot.isError).toBe(false);
    expect(byId.json).toEqual(byRoot.json);
    expect((await read("work_recall", { projectRoot: owner.root, projectId: owner.id, q: "a" })).isError).toBe(true);
  });

  it("names `task` when a search word goes to work_get_context", async () => {
    const f = fixture();
    const owner = f.project("alias");
    const { isError, text } = await (await agent(f))("work_get_context", { projectRoot: owner.root, q: "alpha" });
    expect(isError).toBe(true);
    expect(text).toContain("`task`");
    expect(text).not.toContain("Accepted keys");
    expect(text.length).toBeLessThanOrEqual(300);
  });

  // Design points 3 and 4 of the issue; its acceptance list names only the direction above.
  it.each(["work_recall", "work_search", "work_list_sessions", "work_search_knowledge"])(
    "names `q` when a task goes to %s",
    async (operation) => {
      const f = fixture();
      const owner = f.project("alias");
      const { isError, text } = await (await agent(f))(operation, { projectRoot: owner.root, task: "alpha" });
      expect(isError).toBe(true);
      expect(text).toContain("use `q`");
    },
  );

  it("leaves the key list out whenever a hint names the right key", async () => {
    const f = fixture();
    const owner = f.project("alias");
    const { isError, text } = await (await agent(f))("work_list_sessions", { projectRoot: owner.root, page: 2 });
    expect(isError).toBe(true);
    expect(text).toContain("use `cursor`");
    console.log(`#553 work_list_sessions {page}: ${text.length} characters`);
    expect(text).not.toContain("Accepted keys");
    expect(text.length).toBeLessThanOrEqual(300);
  });
});

describe("#570 one open item can wait for a review date", () => {
  it("stores a review date for one item and leaves the other in the list", () => {
    const f = fixture();
    const owner = f.project("review");
    f.finalize(owner, "r", { completedAt: at(1), files: ["src/a.ts"], nextSteps: ["Wait for samples", "Check now"] });
    const columns = f.db
      .prepare(
        `SELECT t.name || '.' || c.name AS name FROM sqlite_schema t, pragma_table_info(t.name) c
        WHERE t.type = 'table' AND t.name LIKE 'outstanding_item%'`,
      )
      .all() as Array<{ name: string }>;
    expect(columns.map((column) => column.name)).toContainEqual(expect.stringMatching(/review|snooze|defer|resurface/));
  });
});

describe("#572 a file's history names the path it had before", () => {
  it("replays the five Sessions of the issue", () => {
    const f = fixture();
    const owner = f.project("rename");
    const save = (key: string, day: number, status: "added" | "modified" | "renamed", path: string, old?: string) => {
      const result = f.store.finalizeSession({
        projectRoot: owner.root,
        idempotencyKey: key,
        title: key,
        summary: key,
        completedAt: at(day),
        workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [path],
        changedFileChanges: [{ path, status, ...(old ? { previousPath: old } : {}) }],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
    };
    save("create", 1, "added", "src/ancienne.ts");
    save("edit", 2, "modified", "src/ancienne.ts");
    save("rename", 3, "renamed", "src/current.ts", "src/ancienne.ts");
    save("edit new", 4, "modified", "src/current.ts");
    save("unrelated", 5, "added", "src/ancienne.ts");
    buildProjections(f.store);
    const history = (path: string) => {
      const result = f.store.getFileHistory({ projectRoot: owner.root, paths: [path], limit: 10 });
      if (result.outcome !== "file_history") throw new Error(result.outcome);
      return result.files[0]!;
    };
    const current = history("src/current.ts");
    expect(current.totals.sessions).toBe(2);
    const renamed = current.recent.items.find((item) => item.renamedFrom)!;
    expect(renamed.title).toBe("rename");
    expect(renamed.renamedFrom).toMatchObject({ previousPaths: ["src/ancienne.ts"] });
    // The Session's own completion time is the boundary between the old file and the later one of the same name.
    const earlier = history("src/ancienne.ts").recent.items.filter((item) => item.completedAt < renamed.completedAt);
    expect(earlier.map((item) => item.title)).toEqual(["edit", "create"]);
  });

  it("the contract tells the Agent to read the old path only before the rename", async () => {
    const f = fixture();
    await agent(f);
    const contract = await clients[0]!.readResource({
      uri: "work-intelligence://agent/tool-contracts/work_get_file_history",
    });
    const { text } = contract.contents[0] as { text: string };
    const sentence = text.split(/(?<=\.) /).find((each) => each.includes("renamedFrom"))!;
    expect(sentence).toMatch(/before|older|earlier/i);
  });
});

describe("#635 a page of open items names each source Session once", () => {
  it.each([
    [200, 4],
    [1_000, 20],
  ])("reads %i items in at most %i calls", async (count, limit) => {
    const f = fixture();
    const owner = f.project("items");
    const steps = (session: number) =>
      Array.from({ length: 20 }, (_, index) => `Fictional step ${session}.${index} `.padEnd(150, "x"));
    for (let session = 0; session < count / 20; session += 1)
      f.finalize(owner, `s-${session}`, { completedAt: at(1, session), files: ["a.ts"], nextSteps: steps(session) });
    const read = await agent(f);
    const seen: string[] = [];
    let cursor: string | undefined;
    let calls = 0;
    let characters = 0;
    do {
      const { text, json } = await read("work_list_outstanding_items", {
        projectRoot: owner.root,
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      calls += 1;
      characters += text.length;
      const page = json as {
        items: Array<{ id: string; sourceSessionId: string }>;
        sessions: object;
        completeness?: { nextCursor?: string };
      };
      seen.push(...page.items.map((item) => item.id));
      expect(Object.keys(page.sessions).sort()).toEqual(
        [...new Set(page.items.map((item) => item.sourceSessionId))].sort(),
      );
      cursor = page.completeness?.nextCursor;
    } while (cursor && calls < 500);
    console.log(`#635 ${count} items: ${calls} calls, ${characters} characters`);
    expect(new Set(seen).size).toBe(count);
    expect(seen).toHaveLength(count);
    expect(calls).toBeLessThanOrEqual(limit);
  });
});

describe("#649 a graph page does not read the text of Knowledge", () => {
  it("reads a page's worth of rows from 6,000 long records, first page and next", () => {
    const f = fixture();
    const owner = f.project("graph");
    const recorded = f.store.recordKnowledge({
      projectRoot: owner.root,
      idempotencyKey: "template",
      kind: "gotcha",
      title: "Template",
      body: "Template body.",
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    const add = copyRows(f.db, "knowledge", rowOf(f, "SELECT * FROM knowledge WHERE id = ?", recorded.knowledge.id));
    f.db.exec("BEGIN");
    // One time stamp for all: only the id orders them.
    for (let index = 1; index < 6_000; index += 1)
      add({
        id: `ck-${String(index).padStart(5, "0")}`,
        idempotency_key: `ck-${index}`,
        title: `Record ${index}`,
        body: "x".repeat(8_000),
      });
    f.db.exec("COMMIT");
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 3; page += 1) {
      const { value, totals } = withReadProbe(f.db, () =>
        f.store.getGraph({ projectId: owner.id, pageSize: 180, ...(cursor ? { cursor } : {}) }),
      );
      if (value.outcome !== "graph") throw new Error(value.outcome);
      console.log(`#649 page ${page + 1}: ${value.nodes.length} nodes, ${totals.rows} rows, ${totals.bytes} bytes`);
      expect(totals.bytes).toBeLessThan(400_000);
      expect(totals.rows).toBeLessThan(1_500);
      for (const node of value.nodes.filter((each) => each.kind === "knowledge")) {
        expect(seen.has(node.id)).toBe(false);
        seen.add(node.id);
      }
      cursor = value.nextCursor;
      expect(cursor).toBeDefined();
    }
  });
});

describe("#651 every graph edge is reachable", () => {
  function seed(f: Fixture) {
    const owner = f.project("edges");
    const files = Array.from({ length: 18 }, (_, index) => `src/graph/file-${index}.ts`);
    // One completion time for all: the order has only ties.
    const ids = Array.from({ length: 50 }, (_, index) =>
      f.finalize(owner, `g-${index}`, { completedAt: at(1), files }),
    );
    f.store.linkSessions({ sessionId: ids[49]!, relatedSessionId: ids[0]!, relation: "related", linked: true });
    return owner;
  }

  it.each([
    [180, 360],
    [180, 7],
    [5, 3],
    [180, 951],
  ])("walks to 69 nodes and 951 edges with %i nodes and %i edges a page", (maxNodes, maxEdges) => {
    const f = fixture();
    const owner = seed(f);
    const walk = () => {
      const nodes = new Set<string>();
      const edges: string[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      let largest = 0;
      do {
        const result = f.store.getGraph({
          projectId: owner.id,
          maxNodes,
          maxEdges,
          pageSize: maxNodes,
          limit: 200,
          ...(cursor ? { cursor } : {}),
        });
        if (result.outcome !== "graph") throw new Error(result.outcome);
        expect(result.nodes.length).toBeLessThanOrEqual(maxNodes);
        // Saved Session links come on top of the cap (docs/mcp-tools.md), so the page that ends a walk never cuts one.
        expect(result.edges.filter((edge) => edge.kind !== "session_link").length).toBeLessThanOrEqual(maxEdges);
        largest = Math.max(largest, result.edges.length);
        for (const node of result.nodes) nodes.add(node.id);
        for (const edge of result.edges) edges.push(edge.id);
        cursor = result.nextCursor;
        if (cursor) {
          expect(cursors.has(cursor)).toBe(false);
          cursors.add(cursor);
        }
      } while (cursor);
      console.log(`#651 ${maxNodes}/${maxEdges}: ${cursors.size + 1} pages, at most ${largest} edges on one`);
      return { nodes, edges };
    };
    const first = walk();
    expect(first.nodes.size).toBe(69);
    expect(new Set(first.edges).size).toBe(951);
    expect(first.edges.some((id) => id.includes("session_link") || id.includes("related"))).toBe(true);
    expect(walk().edges).toEqual(first.edges);
  });
});

describe("#653 select all keeps every item that was open", () => {
  // The Web asks for 5,000 ids a page; 100 here only makes the walk take more than one page.
  it.each([100, 101, 120])("holds the items of %i that were open when it began, whatever closes meanwhile", (count) => {
    const f = fixture();
    const owner = f.project("select");
    f.finalize(owner, "o", { completedAt: at(1), files: ["src/a.ts"], nextSteps: ["Step 0"] });
    const template = rowOf(f, "SELECT * FROM outstanding_items WHERE project_id = ?", owner.id);
    const add = copyRows(f.db, "outstanding_items", template);
    for (let index = 1; index < count; index += 1) add({ id: `co-${index}`, position: index, text: `Step ${index}` });
    const open = (
      f.db.prepare("SELECT id FROM outstanding_items ORDER BY position").all() as Array<{ id: string }>
    ).map((row) => row.id);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = f.store.listOutstandingItemIds({
        projectId: owner.id,
        status: "pending",
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      if (page.outcome !== "outstanding_item_ids") throw new Error(page.outcome);
      if (!cursor) f.store.updateOutstandingItemStatus(open[24]!, "completed");
      seen.push(...page.itemIds);
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    } while (cursor);
    const missed = open.filter((id) => id !== open[24] && !seen.includes(id));
    expect(missed).toEqual([]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it.each([4_999, 5_001])(
    "takes in nothing added after its first read, with %i open and the Web's page size",
    (count) => {
      const f = fixture();
      const owner = f.project("select");
      f.finalize(owner, "o", { completedAt: at(1), files: ["src/a.ts"], nextSteps: ["Step 0"] });
      const template = rowOf(f, "SELECT * FROM outstanding_items WHERE project_id = ?", owner.id);
      const add = copyRows(f.db, "outstanding_items", template);
      f.db.exec("BEGIN");
      for (let index = 1; index < count; index += 1)
        add({ id: `co-${String(index).padStart(5, "0")}`, position: index, text: `Step ${index}` });
      f.db.exec("COMMIT");
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = f.store.listOutstandingItemIds({
          projectId: owner.id,
          status: "pending",
          ...(cursor ? { cursor } : {}),
        });
        if (page.outcome !== "outstanding_item_ids") throw new Error(page.outcome);
        // Another Agent records a next step that nobody at the screen has seen.
        if (!cursor) add({ id: "zz-unseen", position: 9_000, text: "Added after select all began" });
        seen.push(...page.itemIds);
        cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
      } while (cursor);
      expect(seen.length).toBeGreaterThanOrEqual(count);
      expect(seen.includes("zz-unseen")).toBe(false);
    },
  );
});
