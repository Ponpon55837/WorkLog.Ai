import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { COMPLETENESS_RESOURCE_URI, COMPLETENESS_WINDOW_ACTIONS } from "../../apps/mcp/src/completeness-windows.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import {
  AGENT_REVIEW_UNCHECKED_GUIDANCE,
  LATEST_SCHEMA_VERSION,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { setListSearchScanProbe } from "../../packages/storage/src/list-search-scan.js";
import { WINDOW_REGISTRY } from "../../packages/storage/src/query/window-registry.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

/** The completeness resource is read on demand; it stays small enough to read in one go. */
const COMPLETENESS_RESOURCE_CHARACTER_LIMIT = 3_000;
const CONTRACT_INDEX_URI = "work-intelligence://agent/tool-contracts";
/** Sentences the index and the completeness resource now say once; an operation description must not say them again. */
const REMOVED_DESCRIPTION_TEXT: readonly RegExp[] = [
  /unresumable/i,
  /read on until/i,
  /keep paging/i,
  /nextCursor, in any state/i,
  /read again until/i,
  /appliesToScanTruncated/,
  /completeness[^.]*not (proof|evidence)/i,
];
/** `kept` owns this description's completeness sentence and removes it after it merges (#659). */
const DESCRIPTION_OWNED_ELSEWHERE = new Set(["work_get_knowledge_history"]);

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connect() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-completeness-"));
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  const project = store.addProject("Synthetic Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "completeness-contract-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  return { client, store, root, projectId: project.id };
}

async function call(client: Client, tool: string, operation: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name: tool, arguments: { operation, arguments: args } });
  const [content] = result.content as Array<{ type: string; text: string }>;
  return { text: content?.text ?? "", isError: result.isError === true };
}

async function readText(client: Client, uri: string): Promise<string> {
  return ((await client.readResource({ uri })).contents as Array<{ text?: string }>)[0]?.text ?? "";
}

describe("MCP completeness contract", () => {
  it("never returns a complete completeness from a read or a finalize receipt", async () => {
    const { client, store, root, projectId } = await connect();
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "source",
      title: "Synthetic heater work",
      summary: "Changed the fictional heater.",
      changedFiles: ["src/heater.ts"],
      workSummary: {
        outcomes: ["Heater done."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["Tune heater"],
      },
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session.");
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "rule",
        kind: "gotcha",
        title: "Synthetic heater rule",
        body: "Fictional body.",
        references: ["src/heater.ts"],
        appliesTo: ["src/heater.ts"],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const sessionId = saved.session.id;
    const knowledgeId = recorded.knowledge.id;
    const reads: Record<string, Record<string, unknown>> = {
      work_get_session: { sessionId },
      work_list_sessions: { projectRoot: root },
      work_list_decisions: { projectRoot: root },
      work_list_outstanding_items: { projectRoot: root },
      work_recall: { projectRoot: root, q: "heater" },
      work_search: { q: "heater" },
      work_get_context: { projectRoot: root, task: "heater", paths: ["src/heater.ts"] },
      work_get_file_history: { projectRoot: root, paths: ["src/heater.ts"] },
      work_search_knowledge: { projectRoot: root, q: "heater" },
      work_get_knowledge_history: { projectRoot: root, knowledgeId },
      work_get_report: { projectId, period: "week" },
    };
    const responses = [];
    for (const [operation, args] of Object.entries(reads)) {
      responses.push([operation, await call(client, "work_read", operation, args)] as const);
    }
    responses.push([
      "work_finalize_session",
      await call(client, "work_write_idempotent", "work_finalize_session", {
        projectRoot: root,
        idempotencyKey: "receipt",
        title: "Synthetic heater follow-up",
        summary: "Tuned the fictional heater.",
        workSummary: { outcomes: ["Tuned."], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: ["src/heater.ts"],
        verification: { status: "passed" },
      }),
    ] as const);

    for (const [operation, response] of responses) {
      expect(response.isError, `${operation}: ${response.text.slice(0, 300)}`).toBe(false);
      expect(response.text, operation).not.toMatch(/"state":\s*"complete"/);
    }
  });

  it("adds the ID rule to an ID miss, once at the dispatcher exit", async () => {
    const { client, store, root } = await connect();
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "source",
      title: "Synthetic Session",
      summary: "Fictional work.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session.");
    const prefix = await call(client, "work_read", "work_get_session", { sessionId: saved.session.id.slice(0, 8) });
    const found = await call(client, "work_read", "work_get_session", { sessionId: saved.session.id });
    const shortLink = await call(client, "work_write_overwrite", "work_link_sessions", {
      sessionId: saved.session.id,
      relatedSessionId: saved.session.id.slice(0, 8),
      relation: "related",
      linked: true,
    });

    expect(JSON.parse(prefix.text)).toMatchObject({
      outcome: "not_found",
      idRule: "IDs match whole; a prefix or short form is not accepted.",
    });
    expect(JSON.parse(found.text)).not.toHaveProperty("idRule");
    expect(JSON.parse(shortLink.text)).toMatchObject({
      outcome: "invalid_link",
      idRule: "IDs match whole; a prefix or short form is not accepted.",
    });
  });

  it("leaves a completeness field inside stored event details untouched", async () => {
    const { client, store, root } = await connect();
    const details = { completeness: { state: "complete" }, other: 1 };
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "details",
      title: "Synthetic details Session",
      summary: "Fictional work with stored event details.",
      changedFiles: [],
      events: [{ type: "execution", summary: "Ran the fictional check", details }],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session.");

    const read = JSON.parse(
      (await call(client, "work_read", "work_get_session", { sessionId: saved.session.id })).text,
    );

    expect(read.events.find((event: { summary: string }) => event.summary === "Ran the fictional check")).toMatchObject(
      { details },
    );
  });

  it("lists every completeness window of the registry, and only registry windows, in a resource read on demand", async () => {
    const { client } = await connect();
    const { resources } = await client.listResources();
    const resource = await readText(client, COMPLETENESS_RESOURCE_URI);
    const index = await readText(client, CONTRACT_INDEX_URI);
    const registered = new Set(WINDOW_REGISTRY.map((entry) => entry.id));
    const speaking = WINDOW_REGISTRY.filter((entry) => entry.signal === "completeness").map((entry) => entry.id);

    expect(resources.map((entry) => entry.uri)).toContain(COMPLETENESS_RESOURCE_URI);
    expect(index).toContain(COMPLETENESS_RESOURCE_URI);
    expect(resource.length).toBeLessThanOrEqual(COMPLETENESS_RESOURCE_CHARACTER_LIMIT);
    for (const window of speaking) expect(Object.keys(COMPLETENESS_WINDOW_ACTIONS), window).toContain(window);
    for (const window of Object.keys(COMPLETENESS_WINDOW_ACTIONS)) {
      expect(registered.has(window as never), window).toBe(true);
      expect(resource, window).toContain(`- ${window}: `);
    }
    // The Agent review's unchecked guidance is the same text the request's reason is built from.
    for (const line of Object.values(AGENT_REVIEW_UNCHECKED_GUIDANCE)) expect(resource).toContain(line);
    // Windows whose legacy flag this package replaced with completeness (the `flags` package updates their signal).
    for (const window of ["report.sessions"]) {
      expect(Object.keys(COMPLETENESS_WINDOW_ACTIONS), window).toContain(window);
    }
  });

  it("compares an imported list above the write limits and names only a hand-edited row above the load bound (#659 mcp-a round 4)", async () => {
    const { client, store, root } = await connect();
    const db = (store as unknown as { db: { prepare(sql: string): { run(...values: unknown[]): unknown } } }).db;
    const record = (key: string) => {
      const recorded = store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: key,
          kind: "gotcha",
          title: `Synthetic ${key} rule`,
          body: "Fictional body.",
          appliesTo: ["docs/legacy/**"],
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      return recorded.knowledge.id;
    };
    const imported = record("imported");
    // An imported list: 31 entries, one more than the write limit, the last one naming the path read below.
    db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(
      JSON.stringify([...Array.from({ length: 30 }, (_, index) => `docs/legacy/x${index}.md`), "src/other.ts"]),
      imported,
    );

    for (const [operation, args] of [
      ["work_get_context", { projectRoot: root, paths: ["src/other.ts"] }],
      ["work_recall", { projectRoot: root, paths: ["src/other.ts"] }],
      ["work_recall", { paths: ["src/other.ts"] }],
      ["work_get_file_history", { projectRoot: root, paths: ["src/other.ts"] }],
    ] as const) {
      const read = await call(client, "work_read", operation, args);
      expect(read.text).toContain(imported);
      expect(JSON.parse(read.text)).not.toHaveProperty("completeness");
      expect(JSON.parse(read.text)).not.toHaveProperty("warnings");
    }

    const handEdited = record("hand-edited");
    db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(
      JSON.stringify(["src/other.ts", "b".repeat(2_500_000)]),
      handEdited,
    );
    const read = await call(client, "work_read", "work_get_context", { projectRoot: root, paths: ["src/other.ts"] });
    expect(JSON.parse(read.text).completeness).toEqual({
      state: "pending",
      projection: "session_paths",
      reason: "skipped",
    });
    const matched = (JSON.parse(read.text).relevant?.knowledge ?? []) as Array<{ id: string }>;
    expect(matched.map((item) => item.id)).toEqual([imported]);
    const resource = await readText(client, COMPLETENESS_RESOURCE_URI);
    expect(resource).not.toMatch(/overWriteLimits|over_write_limits|work_update_knowledge/);
    expect(resource.length).toBeLessThanOrEqual(COMPLETENESS_RESOURCE_CHARACTER_LIMIT);
  });

  // Red team a4 M1: large stored lists spend the budget whatever the paths, so narrowing is not offered as an action.
  it("does not promise that fewer paths finish a comparison cut by the match budget (#659 mcp-a round 5)", () => {
    const action = COMPLETENESS_WINDOW_ACTIONS["knowledge.appliesTo.match"];
    expect(action).not.toMatch(/fewer|narrow/);
    expect(action).toContain("work_search_knowledge");
  });

  it("names the search that finds a Session the list's text search skipped for its size", async () => {
    const { client, store, root } = await connect();
    const LONG = "fictional filler ".repeat(300);
    setListSearchScanProbe({ maxRowBytes: 2_000, scans: [] });
    cleanups.push(() => setListSearchScanProbe(undefined));
    const save = (key: string, input: Partial<FinalizeSessionInput>) => {
      const saved = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: `Synthetic ${key}`,
        summary: "Fictional work.",
        changedFiles: [],
        verification: { status: "passed" },
        ...input,
      });
      if (saved.outcome !== "finalized") throw new Error("Expected a Session.");
      return saved.session.id;
    };
    const workSummary = {
      outcomes: [`${LONG} quaggaoutcome`],
      scope: [],
      decisions: [],
      verification: [],
      nextSteps: [],
    };
    const skipped = {
      quaggasummary: save("summary", { summary: `${LONG} quaggasummary` }),
      quaggaoutcome: save("outcome", { workSummary }),
      quaggafile: save("file", {
        changedFiles: [...Array(200).keys()].map((n) => `src/f${n}.ts`).concat("quaggafile.ts"),
      }),
      quaggaevent: save("event", { events: [{ type: "execution", summary: `${LONG} quaggaevent` }] }),
    };

    for (const [q, id] of Object.entries(skipped)) {
      const listed = JSON.parse((await call(client, "work_read", "work_list_sessions", { projectRoot: root, q })).text);
      expect(listed, q).toMatchObject({
        items: [],
        completeness: { unresumable: { window: "sessions.searchRowBytes" } },
        warnings: [expect.stringMatching(/not searched.* Search the same words with work_search, which reads them\.$/)],
      });
      const found = JSON.parse((await call(client, "work_read", "work_search", { projectRoot: root, q })).text);
      expect(found.hits, q).toMatchObject([{ id }]);
    }
    const voided = store.setSessionVoid({ sessionId: skipped.quaggaevent, voided: true, reason: "Fictional reason." });
    expect(voided.outcome).toBe("session_void_updated");
    for (const q of ["quaggaevent", "uaggasummar"]) {
      const read = await call(client, "work_read", "work_search", { projectRoot: root, q });
      expect(JSON.parse(read.text).hits, q).toEqual([]);
    }
    const action = COMPLETENESS_WINDOW_ACTIONS["sessions.searchRowBytes"];
    expect(action).toContain("work_search");
    expect(action).toMatch(/whole words.*voided/);
  });

  it("names the search that finds a record by the words of a path too long to compare", async () => {
    const { client, store, root } = await connect();
    const db = (store as unknown as { db: { prepare(sql: string): { run(...values: unknown[]): unknown } } }).db;
    const path = (area: string) => `src/quagga${area}/${"deep/".repeat(1_000)}lease.ts`;
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "long-path",
      title: "Synthetic Session",
      summary: "Fictional work.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session.");
    db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run(
      JSON.stringify([path("session")]),
      saved.session.id,
    );
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "long-reference",
        kind: "gotcha",
        title: "Synthetic rule",
        body: "Fictional body.",
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    db.prepare("UPDATE knowledge SET references_json = ? WHERE id = ?").run(
      JSON.stringify([path("knowledge")]),
      recorded.knowledge.id,
    );
    const read = async (operation: string, args: Record<string, unknown>) =>
      (await call(client, "work_read", operation, { projectRoot: root, ...args })).text;

    for (const [area, id] of [
      ["session", saved.session.id],
      ["knowledge", recorded.knowledge.id],
    ] as const) {
      const folder = `src/quagga${area}`;
      const skipped = await read("work_recall", { paths: [folder] });
      expect(JSON.parse(skipped)).toMatchObject({
        hits: [],
        completeness: { unresumable: { window: "search.pathRowBytes" } },
      });
      const found = JSON.parse(await read("work_recall", { q: `quagga${area}` }));
      expect(found.hits, area).toMatchObject([{ id }]);
    }
    expect(COMPLETENESS_WINDOW_ACTIONS["search.pathRowBytes"]).toMatch(/words of the path.*work_recall/);
  });

  it("keeps the completeness rule in the index and out of the operation descriptions", async () => {
    const { client } = await connect();
    const index = await readText(client, CONTRACT_INDEX_URI);
    const operations = [...index.matchAll(/^- (work_\w+)(?::|$)/gm)].map((match) => match[1]!);
    const { tools } = await client.listTools();

    expect(index.match(/^Completeness: /gm)).toHaveLength(1);
    for (const tool of tools) {
      for (const pattern of REMOVED_DESCRIPTION_TEXT) expect(tool.description ?? "", tool.name).not.toMatch(pattern);
    }
    for (const operation of operations.filter((name) => !DESCRIPTION_OWNED_ELSEWHERE.has(name))) {
      const contract = await readText(client, `${CONTRACT_INDEX_URI}/${operation}`);
      const description = contract.split("\n## ")[0] ?? contract;
      for (const pattern of REMOVED_DESCRIPTION_TEXT) expect(description, operation).not.toMatch(pattern);
    }
  });
});
