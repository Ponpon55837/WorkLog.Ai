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
import { WINDOW_REGISTRY } from "../../packages/storage/src/query/window-registry.js";

/** The completeness resource is read on demand; it stays small enough to read in one go. */
const COMPLETENESS_RESOURCE_CHARACTER_LIMIT = 3_000;
const CONTRACT_INDEX_URI = "work-intelligence://agent/tool-contracts";
/** Sentences the index and the completeness resource now say once; an operation description must not say them again. */
const REMOVED_DESCRIPTION_TEXT: readonly RegExp[] = [
  /unresumable/i,
  /read on until/i,
  /keep paging/i,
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
  const store = new WorkIntelligenceStore(":memory:");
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
    const recorded = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "rule",
      kind: "gotcha",
      title: "Synthetic heater rule",
      body: "Fictional body.",
      references: ["src/heater.ts"],
      appliesTo: ["src/heater.ts"],
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const sessionId = saved.session.id;
    const knowledgeId = recorded.knowledge.id;
    const reads: Record<string, Record<string, unknown>> = {
      work_get_session: { sessionId },
      work_list_sessions: { projectRoot: root },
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

  it("keeps sessionTruncation out of the MCP full report views (REST keeps it)", async () => {
    const { client, store, root, projectId } = await connect();
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "report-source",
      title: "Synthetic report Session",
      summary: "Fictional work for a report.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session.");
    const request = store.createReportSynthesisRequest({ period: "week", projectId });
    if (request.outcome !== "report_synthesis_request") throw new Error("Expected a request.");

    const report = JSON.parse(
      (await call(client, "work_read", "work_get_report", { projectId, period: "week", view: "full" })).text,
    );
    const context = JSON.parse(
      (
        await call(client, "work_write_idempotent", "work_get_report_context", {
          requestId: request.request.id,
          view: "full",
        })
      ).text,
    );

    expect(store.getReport({ projectId, period: "week" })).toHaveProperty("sessionTruncation");
    expect(report).toMatchObject({ outcome: "report" });
    expect(report).not.toHaveProperty("sessionTruncation");
    expect(context).toMatchObject({ outcome: "report_context" });
    expect(context.report).not.toHaveProperty("sessionTruncation");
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
    for (const window of ["outstanding.relatedPending", "report.sessions"]) {
      expect(Object.keys(COMPLETENESS_WINDOW_ACTIONS), window).toContain(window);
    }
  });

  it("names Knowledge over the write limits on a context read, with its own reason and action (#659 mcp-a round 3, N1)", async () => {
    const { client, store, root } = await connect();
    const recorded = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "legacy",
      kind: "gotcha",
      title: "Synthetic legacy rule",
      body: "Fictional body.",
      appliesTo: ["docs/legacy/**"],
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    // An imported or pre-limit list: 31 entries, one more than the write limit.
    (store as unknown as { db: { prepare(sql: string): { run(...values: unknown[]): unknown } } }).db
      .prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?")
      .run(JSON.stringify(Array.from({ length: 31 }, (_, index) => `docs/legacy/x${index}.md`)), recorded.knowledge.id);

    const read = await call(client, "work_read", "work_get_context", { projectRoot: root, paths: ["src/other.ts"] });
    const resource = await readText(client, COMPLETENESS_RESOURCE_URI);

    expect(JSON.parse(read.text).completeness).toEqual({
      state: "partial",
      reason: "over_write_limits",
      overWriteLimits: { knowledgeIds: [recorded.knowledge.id], more: false },
    });
    expect(resource).toContain("reason over_write_limits");
    expect(resource).toContain("work_update_knowledge");
    // The query-dependent advice is for a spent budget only; it does not help a stored entry over the limits.
    expect(COMPLETENESS_WINDOW_ACTIONS["knowledge.appliesTo.scan"]).not.toMatch(/write limits/);
    expect(resource.length).toBeLessThanOrEqual(COMPLETENESS_RESOURCE_CHARACTER_LIMIT);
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
