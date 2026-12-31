import { execFileSync } from "node:child_process";
import { builtBeforeReads, buildProjections } from "../helpers/build-projections.js";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  DATABASE_BUSY_MESSAGE,
  DATABASE_DISK_FULL_MESSAGE,
  DATABASE_READ_ONLY_MESSAGE,
  LATEST_SCHEMA_VERSION,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { McpStoreAccess } from "../../apps/mcp/src/store-access.js";
import {
  getMcpRestartStatus,
  getMcpRuntimeDirectory,
  readMcpBuildIdentity,
} from "../../packages/shared/src/mcp-runtime.js";
import { createMcpRuntimeFixture, finalizeMcpRuntimeFixture } from "../helpers/mcp-runtime-fixture.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";
import { KnowledgeService } from "../../packages/storage/src/knowledge-service.js";
import { refusal } from "../../packages/storage/src/policy-helper.js";

const cleanups: Array<() => Promise<void> | void> = [];
const TOOL_CONTRACT_RESOURCE_URI = "work-intelligence://agent/tool-contracts";
const DISPATCHER_EXPECTATIONS = {
  work_read: {
    title: "Read Work Intelligence",
    annotations: { title: "Read Work Intelligence", readOnlyHint: true, openWorldHint: false },
    operationCount: 22,
  },
  work_write_idempotent: {
    title: "Write Work Intelligence records",
    annotations: {
      title: "Write Work Intelligence records",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    operationCount: 18,
  },
  work_write_additive: {
    title: "Add Work Intelligence records or proposals",
    annotations: {
      title: "Add Work Intelligence records or proposals",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    operationCount: 5,
  },
  work_write_overwrite: {
    title: "Update or void Work Intelligence records",
    annotations: {
      title: "Update or void Work Intelligence records",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    operationCount: 11,
  },
} as const;

interface ToolContractCatalog {
  document: string;
  dispatchers: Map<string, string>;
  sections: Map<string, string>;
}

const toolContractCatalogs = new WeakMap<Client, Promise<ToolContractCatalog>>();

async function connect(
  getRestartStatus?: () => { restartRequired: boolean; monitoringAvailable: boolean; message?: string },
  fileBacked = false,
) {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-test-"));
  const store = builtBeforeReads(
    new WorkIntelligenceStore(fileBacked ? join(root, "work-intelligence.sqlite") : ":memory:"),
  );
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION, undefined, getRestartStatus);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  return { client, store, root };
}

async function getToolContractCatalog(client: Client): Promise<ToolContractCatalog> {
  let pendingCatalog = toolContractCatalogs.get(client);
  if (!pendingCatalog) {
    pendingCatalog = (async () => {
      const readText = async (uri: string) => {
        const content = (await client.readResource({ uri })).contents[0];
        if (!content || !("text" in content)) throw new Error("The tool-contract resource must use text content.");
        return content.text;
      };
      const index = await readText(TOOL_CONTRACT_RESOURCE_URI);
      const operations = [...index.matchAll(/^- (work_\w+)(?::|$)/gm)].map((match) => match[1] ?? "");
      const sections = await Promise.all(
        operations.map((operation) => readText(`${TOOL_CONTRACT_RESOURCE_URI}/${operation}`)),
      );
      const dispatchers = new Map<string, string>();
      const operationSections = new Map<string, string>();

      for (const section of sections) {
        const operation = section.match(/^## (work_[^\n]+)/)?.[1];
        const dispatcher = section.match(/^Dispatcher: (work_[^\n]+)/m)?.[1];
        if (!operation || !dispatcher) throw new Error("A tool contract is missing its operation or dispatcher name.");
        dispatchers.set(operation, dispatcher);
        operationSections.set(operation, section);
      }
      return { document: sections.join("\n\n"), dispatchers, sections: operationSections };
    })();
    toolContractCatalogs.set(client, pendingCatalog);
  }
  return pendingCatalog;
}

async function callMcpOperation(client: Client, operation: string, args: Record<string, unknown>) {
  const dispatcher = (await getToolContractCatalog(client)).dispatchers.get(operation);
  if (!dispatcher) throw new Error(`No dispatcher is published for ${operation}.`);
  return client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
}

async function callJson<T = Record<string, unknown>>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = await callMcpOperation(client, name, args);
  const [content] = result.content as Array<{ type: string; text: string }>;
  return JSON.parse(content?.text ?? "null") as T;
}

async function callReadOperation<T = Record<string, unknown>>(
  client: Client,
  operation: "work_get_project_status" | "work_get_context",
  args: Record<string, unknown>,
): Promise<T> {
  const result = await client.callTool({ name: "work_read", arguments: { operation, arguments: args } });
  const [content] = result.content as Array<{ type: string; text: string }>;
  return JSON.parse(content?.text ?? "null") as T;
}

async function operationAnnotations(client: Client, operation: string): Promise<Record<string, unknown>> {
  const section = (await getToolContractCatalog(client)).sections.get(operation);
  const annotations = section?.match(/^Annotations: (.+)$/m)?.[1];
  if (!annotations) throw new Error(`The ${operation} contract has no annotations.`);
  return JSON.parse(annotations) as Record<string, unknown>;
}

function finalizePayload(root: string, key: string, title: string) {
  return {
    projectRoot: root,
    idempotencyKey: key,
    title,
    summary: `${title} summary.`,
    workSummary: { outcomes: [`${title} done.`], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" as const },
  };
}

function reportSummaryPayload(requestId: string, sourceSessionIds: string[]) {
  return {
    requestId,
    title: "Synthetic weekly report",
    executiveSummary: "Verified synthetic report outcomes.",
    highlights: [{ title: "Synthetic outcome", detail: "Completed synthetic work.", sourceSessionIds }],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds,
    generatedByAgent: "test-client",
    promptVersion: "report-synthesis-v3",
  };
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

describe("Work Intelligence MCP server", () => {
  it("completes the handshake and exposes classified database startup failures to the Agent", async () => {
    const startupFailure = {
      code: "DATABASE_SCHEMA_VERSION_TOO_NEW",
      message: "資料庫 schema 版本比此程式支援的版本新。請更新 Work Intelligence 後再開啟資料庫。",
    };
    const server = createWorkIntelligenceMcpServer(null, "9.9.9", LATEST_SCHEMA_VERSION, startupFailure);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());

    expect(client.getInstructions()).toContain(startupFailure.code);
    expect(client.getInstructions()).toContain(startupFailure.message);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(DISPATCHER_EXPECTATIONS).sort());

    const statusResult = await callMcpOperation(client, "work_get_project_status", { projectRoot: "/tmp" });
    const finalizeResult = await callMcpOperation(
      client,
      "work_finalize_session",
      finalizePayload("/tmp/startup-failure", "startup-failure-001", "Startup unavailable"),
    );
    const statusContent = statusResult.content as Array<{ type: string; text: string }>;
    const finalizeContent = finalizeResult.content as Array<{ type: string; text: string }>;
    expect(statusResult.isError).toBe(true);
    expect(finalizeResult.isError).toBe(true);
    expect(statusContent).toEqual(finalizeContent);
    expect(JSON.parse(statusContent[0]?.text ?? "null")).toEqual({
      code: startupFailure.code,
      error: startupFailure.message,
    });
    const skill = await client.readResource({ uri: "work-intelligence://agent/work-intelligence/SKILL.md" });
    expect(skill.contents[0]).toMatchObject({ mimeType: "text/markdown" });
  });

  it("continues finalizing through an old connection after a compatible implementation rebuild", async () => {
    const runtimeRoot = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-runtime-install-"));
    createMcpRuntimeFixture(runtimeRoot);
    const startupBuild = readMcpBuildIdentity(runtimeRoot);
    if (!startupBuild) throw new Error("The synthetic MCP runtime has no build identity.");
    const { client, store, root } = await connect(() => getMcpRestartStatus(runtimeRoot, startupBuild));
    cleanups.push(() => rmSync(getMcpRuntimeDirectory(runtimeRoot), { recursive: true, force: true }));
    cleanups.push(() => rmSync(runtimeRoot, { recursive: true, force: true }));

    const currentStatus = await callReadOperation<{ server: { restartRequired: boolean } }>(
      client,
      "work_get_project_status",
      { projectRoot: root },
    );
    expect(currentStatus.server.restartRequired).toBe(false);

    writeFileSync(
      join(runtimeRoot, "packages/storage/dist/index.js"),
      'export const runtime = "storage-after-start";\n',
    );
    finalizeMcpRuntimeFixture(runtimeRoot);
    const projectStatus = await callReadOperation<{ server: { restartRequired: boolean; message: string } }>(
      client,
      "work_get_project_status",
      { projectRoot: root },
    );
    const context = await callReadOperation<{ server: { restartRequired: boolean; message: string } }>(
      client,
      "work_get_context",
      { projectRoot: root },
    );

    expect(projectStatus.server).toMatchObject({
      restartRequired: false,
      updateAvailable: true,
      message: expect.stringContaining("有新版可用"),
    });
    expect(context.server).toEqual(projectStatus.server);
    const project = store.addProject("Compatible rebuild", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{ outcome: string; server: { updateAvailable: boolean } }>(
      client,
      "work_finalize_session",
      finalizePayload(root, "compatible-rebuild", "Compatible update"),
    );
    expect(finalized).toMatchObject({
      outcome: "finalized",
      server: { updateAvailable: true, restartRequired: false },
    });
  });

  it("advertises and preserves in-progress verification through MCP updates", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Progress fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{
      session: { id: string; verificationStatus: string };
      verificationFollowUp?: unknown;
    }>(client, "work_finalize_session", {
      ...finalizePayload(root, "progress-fixture", "Progress fixture"),
      verification: { status: "in_progress", summary: "Synthetic check is underway." },
    });
    expect(finalized.session.verificationStatus).toBe("in_progress");
    expect(finalized.verificationFollowUp).toBeUndefined();
    expect((await getToolContractCatalog(client)).sections.get("work_finalize_session")).toContain("in_progress");
    const updated = await callJson(client, "work_update_session_metadata", {
      sessionId: finalized.session.id,
      changedFiles: [],
      changedFilesMode: "merge",
      verification: { status: "passed" },
    });
    expect(updated).toMatchObject({
      outcome: "updated",
      session: {
        id: finalized.session.id,
        verificationStatus: "passed",
        changedFilesCount: 1,
        changedFilesDiffer: true,
      },
    });
    expect(store.getSessionById(finalized.session.id)?.changedFiles).toEqual(["src/a.ts"]);
    expect(updated).not.toHaveProperty("session.summary");
    expect(store.getSessionDetail(finalized.session.id)?.verificationHistory).toMatchObject([
      { source: "agent", previous: { status: "in_progress" }, resulting: { status: "passed" } },
    ]);
  });

  it("lists recalled Knowledge the save did not report and takes the report afterwards, once", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Unreported Knowledge", root);
    store.updateProject(project.id, { status: "tracked" });
    const ids = ["alpha", "beta", "gamma", "delta"].map((name) => {
      const result = store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `unreported-${name}`,
          kind: "gotcha",
          title: `Synthetic ${name} rule`,
          body: `The synthetic ${name} rule holds for ledger rounding.`,
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      return result.knowledge.id;
    });
    const [alpha, beta, gamma, delta] = ids as [string, string, string, string];
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    await callJson(client, "work_search_knowledge", { projectRoot: root, q: "synthetic rule", view: "compact" });
    expect(store.listAgentReads().items[0]).toMatchObject({ tool: "work_search_knowledge", knowledgeIds: [] });
    await callJson(client, "work_search_knowledge", { projectRoot: root, q: "synthetic rule" });
    type Receipt = {
      session: { id: string };
      counts?: Record<string, number>;
      unreportedKnowledge?: { items: Array<{ id: string }>; omitted?: number };
    };

    const payload = { ...finalizePayload(root, "unreported-save", "Unreported save"), startedAt };
    const saved = await callJson<Receipt>(client, "work_finalize_session", {
      ...payload,
      appliedKnowledgeIds: [alpha],
    });
    expect(saved).not.toHaveProperty("knowledgeFeedback");
    expect(saved.unreportedKnowledge?.items.map((item) => item.id).sort()).toEqual([beta, gamma, delta].sort());
    expect(saved.unreportedKnowledge).not.toHaveProperty("omitted");
    expect(saved.unreportedKnowledge).not.toHaveProperty("hint");

    const report = { sessionId: saved.session.id, appliedKnowledgeIds: [beta], contradictedKnowledgeIds: [gamma] };
    const reported = await callJson<Receipt & { outcome: string }>(client, "work_update_session_metadata", report);
    expect(reported).toMatchObject({ outcome: "updated", knowledgeFeedback: { applied: 1, contradicted: 1 } });
    const feedbackCount = () =>
      (
        (store as unknown as { db: DatabaseSync }).db
          .prepare("SELECT COUNT(*) AS count FROM knowledge_feedback WHERE session_id = ?")
          .get(saved.session.id) as {
          count: number;
        }
      ).count;
    expect(feedbackCount()).toBe(3);
    expect(await callJson(client, "work_update_session_metadata", report)).toMatchObject({
      knowledgeFeedback: { applied: 1, contradicted: 1 },
    });
    expect(feedbackCount()).toBe(3);

    const sent = { ...payload, appliedKnowledgeIds: [alpha] };
    const retry = await callJson<Receipt & { duplicate: boolean }>(client, "work_finalize_session", sent);
    expect(retry.duplicate).toBe(true);
    expect(retry.unreportedKnowledge?.items).toEqual([{ id: delta }]);
    expect(retry).not.toHaveProperty("knowledgeFeedback");

    await callJson(client, "work_update_session_metadata", {
      sessionId: saved.session.id,
      appliedKnowledgeIds: [delta],
    });
    const again = await callJson(client, "work_finalize_session", sent);
    expect(again).toMatchObject({ duplicate: true });
    expect(again).not.toHaveProperty("unreportedKnowledge");
  });

  it("fills a missing startedAt from the first call this server saw, once per segment", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Observed start", root);
    store.updateProject(project.id, { status: "tracked" });
    const otherRoot = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-observed-other-"));
    cleanups.push(() => rmSync(otherRoot, { recursive: true, force: true }));
    const other = store.addProject("Observed other", otherRoot);
    store.updateProject(other.id, { status: "tracked" });
    type Receipt = {
      outcome: string;
      session: { id: string; startedAt?: string; startedAtSource?: string };
      next?: string[];
    };

    const first = await callJson<Receipt>(
      client,
      "work_finalize_session",
      finalizePayload(root, "observed-1", "First"),
    );
    expect(first.session.startedAt).toBeUndefined();
    expect(first.next).toContain("started_at_missing");
    expect(first).not.toHaveProperty("suggestedCall");

    const before = Date.now();
    await callReadOperation(client, "work_get_context", { projectRoot: root, task: "Fictional task" });
    await callReadOperation(client, "work_get_context", { projectRoot: otherRoot, task: "Fictional other task" });
    const second = await callJson<Receipt>(
      client,
      "work_finalize_session",
      finalizePayload(root, "observed-2", "Second"),
    );
    expect(second.session.startedAtSource).toBe("server_observed");
    expect(Date.parse(second.session.startedAt ?? "")).toBeGreaterThanOrEqual(before - 1_000);
    expect(second.next ?? []).not.toContain("started_at_missing");
    const note = store
      .getSessionDetail(second.session.id)
      ?.events.find((event) => event.details?.field === "startedAt");
    expect(note?.details).toMatchObject({ source: "server_observed", tool: "work_get_context" });

    await callReadOperation(client, "work_get_context", { projectRoot: root, task: "Fictional task" });
    const conflict = await callJson<{ outcome: string }>(client, "work_finalize_session", {
      ...finalizePayload(root, "observed-2", "Second"),
      summary: "A different summary.",
    });
    expect(conflict.outcome).toBe("idempotency_conflict");
    const third = await callJson<Receipt>(
      client,
      "work_finalize_session",
      finalizePayload(root, "observed-3", "Third"),
    );
    expect(third.session.startedAtSource).toBe("server_observed");
    const fourth = await callJson<Receipt>(
      client,
      "work_finalize_session",
      finalizePayload(root, "observed-4", "Fourth"),
    );
    expect(fourth.session.startedAt).toBeUndefined();

    const reported = "2020-01-01T00:00:00.000Z";
    const withReported = await callJson<Receipt>(client, "work_finalize_session", {
      ...finalizePayload(otherRoot, "observed-5", "Reported"),
      startedAt: reported,
      completedAt: "2020-01-01T01:00:00.000Z",
    });
    expect(withReported.session.startedAt).toBeUndefined();
    expect(store.getSessionById(withReported.session.id)?.startedAt).toBe(reported);
    const otherNext = await callJson<Receipt>(
      client,
      "work_finalize_session",
      finalizePayload(otherRoot, "observed-6", "Other"),
    );
    expect(otherNext.session.startedAtSource).toBe("server_observed");

    const startedAt = new Date(Date.now() - 3_600_000).toISOString();
    const corrected = await callJson(client, "work_update_session_metadata", {
      sessionId: fourth.session.id,
      startedAt,
    });
    expect(corrected).toMatchObject({
      outcome: "updated",
      session: { id: fourth.session.id, startedAt, changedFilesCount: 1 },
    });
    expect(corrected).not.toHaveProperty("session.changedFilesDiffer");
    expect(store.getSessionById(fourth.session.id)?.changedFiles).toEqual(["src/a.ts"]);
  });

  it("returns a start-record receipt without executionStatus and completes it in place with the same key", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Start record", root);
    store.updateProject(project.id, { status: "tracked" });
    type Receipt = { session: Record<string, unknown> & { id: string }; next?: string[] };

    const start = await callJson<Receipt>(client, "work_finalize_session", {
      ...finalizePayload(root, "start-record-1", "Start"),
      changedFiles: [],
      verification: { status: "in_progress" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [] },
    });
    expect(start.session).not.toHaveProperty("executionStatus");
    expect(start.session.verificationStatus).toBe("in_progress");
    expect(start.next?.[0]).toBe("complete_start_record");
    expect(store.listOutstandingItems({ projectId: project.id })).toMatchObject({ items: [] });

    const done = await callJson<Receipt>(
      client,
      "work_finalize_session",
      finalizePayload(root, "start-record-1", "Start"),
    );
    expect(done.session.id).toBe(start.session.id);
    expect(done.session.executionStatus).toBe("completed");
    expect(done.next ?? []).not.toContain("complete_start_record");
    expect(store.listSessions({ projectId: project.id })).toHaveLength(1);
  });

  it("ends the segment when work_update_session_metadata completes a Session with completedAtNow", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Completed now", root);
    store.updateProject(project.id, { status: "tracked" });
    type Receipt = { session: { id: string; startedAt?: string; startedAtSource?: string } };

    const first = await callJson<Receipt>(client, "work_finalize_session", finalizePayload(root, "now-1", "First"));
    await callReadOperation(client, "work_get_context", { projectRoot: root, task: "Fictional task" });
    await callJson(client, "work_update_session_metadata", { sessionId: first.session.id, completedAtNow: true });

    const next = await callJson<Receipt>(client, "work_finalize_session", finalizePayload(root, "now-2", "Second"));
    expect(next.session.startedAt).toBeUndefined();
    expect(next.session.startedAtSource).toBeUndefined();
  });

  it("keeps the segment open when a finished save is sent again", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Sent again", root);
    store.updateProject(project.id, { status: "tracked" });
    type Receipt = { duplicate?: boolean; session: { id: string; startedAtSource?: string } };

    const saved = finalizePayload(root, "again-1", "First");
    await callJson<Receipt>(client, "work_finalize_session", saved);
    await callReadOperation(client, "work_get_context", { projectRoot: root, task: "Fictional task" });
    expect((await callJson<Receipt>(client, "work_finalize_session", saved)).duplicate).toBe(true);

    const next = await callJson<Receipt>(client, "work_finalize_session", finalizePayload(root, "again-2", "Second"));
    expect(next.session.startedAtSource).toBe("server_observed");
  });

  it.each([
    ["ends", "a batch update says the work has just finished", { completedAtNow: true }],
    ["keeps", "a batch update corrects an earlier completion time", { completedAt: "2020-01-01T01:00:00.000Z" }],
    ["keeps", "a batch update adds the verification alone", {}],
  ])("%s the segment when %s", async (effect, _case, change) => {
    const { client, store, root } = await connect();
    const project = store.addProject("Backfilled", root);
    store.updateProject(project.id, { status: "tracked" });
    type Receipt = { session: { id: string; startedAtSource?: string } };

    const open = await callJson<Receipt>(client, "work_finalize_session", {
      ...finalizePayload(root, "batch-1", "Start"),
      startedAt: "2020-01-01T00:00:00.000Z",
      changedFiles: [],
      verification: { status: "in_progress" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [] },
    });
    await callReadOperation(client, "work_get_context", { projectRoot: root, task: "Fictional task" });
    const applied = await callJson(client, "work_apply_metadata_backfill", {
      updates: [{ sessionId: open.session.id, verification: { status: "passed" }, ...change }],
    });
    expect(applied).toMatchObject({ updated: 1 });

    const next = await callJson<Receipt>(client, "work_finalize_session", finalizePayload(root, "batch-2", "Next"));
    expect(next.session.startedAtSource).toBe(effect === "ends" ? undefined : "server_observed");
  });

  it("observes segment starts identically through every dispatcher tool, shared with direct-shaped calls", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Observed dispatcher", root);
    store.updateProject(project.id, { status: "tracked" });
    type Receipt = {
      outcome: string;
      session: { id: string; startedAt?: string; startedAtSource?: string };
      next?: string[];
    };
    const callDispatcher = (dispatcher: string, operation: string, args: Record<string, unknown>) =>
      client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
    const finalizeViaDispatcher = async (projectRoot: string, key: string, title: string) => {
      const result = await callDispatcher(
        "work_write_idempotent",
        "work_finalize_session",
        finalizePayload(projectRoot, key, title),
      );
      const [content] = result.content as Array<{ type: string; text: string }>;
      return JSON.parse(content?.text ?? "null") as Receipt;
    };
    const observedTool = (receipt: Receipt) =>
      store.getSessionDetail(receipt.session.id)?.events.find((event) => event.details?.field === "startedAt")?.details
        ?.tool;

    await callDispatcher("work_read", "work_get_context", { projectRoot: root, task: "Fictional task" });
    const read = await finalizeViaDispatcher(root, "dispatch-read-1", "Read");
    expect(read.session.startedAtSource).toBe("server_observed");
    expect(Date.parse(read.session.startedAt ?? "")).not.toBeNaN();
    expect(read.next ?? []).not.toContain("started_at_missing");
    expect(observedTool(read)).toBe("work_get_context");
    const afterReset = await finalizeViaDispatcher(root, "dispatch-read-2", "Read again");
    expect(afterReset.session.startedAt).toBeUndefined();
    expect(afterReset.session.startedAtSource).toBeUndefined();
    expect(afterReset.next).toContain("started_at_missing");

    await callDispatcher("work_write_additive", "work_request_metadata_backfill", { projectRoot: root });
    const additive = await finalizeViaDispatcher(root, "dispatch-additive-1", "Additive");
    expect(additive.session.startedAt).toBeUndefined();
    expect(additive.session.startedAtSource).toBeUndefined();
    expect(additive.next).toContain("started_at_missing");

    await callDispatcher("work_write_overwrite", "work_update_knowledge", {
      projectRoot: root,
      knowledgeId: "fictional-missing-knowledge",
      status: "archived",
    });
    const overwrite = await finalizeViaDispatcher(root, "dispatch-overwrite-1", "Overwrite");
    expect(overwrite.session.startedAt).toBeUndefined();
    expect(overwrite.session.startedAtSource).toBeUndefined();
    expect(overwrite.next).toContain("started_at_missing");

    await callDispatcher("work_write_additive", "work_request_metadata_backfill", { projectRoot: root });
    await callDispatcher("work_read", "work_get_context", { projectRoot: root, task: "Fictional later task" });
    await callDispatcher("work_write_overwrite", "work_update_knowledge", {
      projectRoot: root,
      knowledgeId: "fictional-missing-knowledge",
      status: "archived",
    });
    const mixed = await finalizeViaDispatcher(root, "dispatch-mixed-1", "Mixed");
    expect(mixed.session.startedAtSource).toBe("server_observed");
    expect(observedTool(mixed)).toBe("work_get_context");
    const mixedNext = await finalizeViaDispatcher(root, "dispatch-mixed-2", "Mixed next");
    expect(mixedNext.session.startedAt).toBeUndefined();
    expect(mixedNext.next).toContain("started_at_missing");
  });

  describe("a closeout write does not start the next segment", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    type StartReceipt = { outcome: string; session: { id: string; startedAt?: string; startedAtSource?: string } };
    const startRecordPayload = (root: string, key: string) => ({
      ...finalizePayload(root, key, "Task B"),
      changedFiles: [],
      verification: { status: "in_progress" as const },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [] },
    });
    const closeoutWrite = (client: Client, root: string, sessionId: string) =>
      callJson(client, "work_record_knowledge", {
        projectRoot: root,
        sessionId,
        idempotencyKey: `closeout-${sessionId}`,
        kind: "gotcha",
        title: "Closeout knowledge",
        body: "Saved right after task A.",
      });

    it("takes the start of task B from the opening read, not from the closeout write", async () => {
      const { client, store, root } = await connect();
      const project = store.addProject("Closeout write", root);
      store.updateProject(project.id, { status: "tracked" });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.UTC(2030, 0, 1, 23, 17));
      const first = await callJson<StartReceipt>(client, "work_finalize_session", finalizePayload(root, "a-1", "A"));
      await closeoutWrite(client, root, first.session.id);
      vi.setSystemTime(Date.UTC(2030, 0, 1, 23, 53));
      await callJson(client, "work_recall", { q: "anything", projectRoot: root });
      const recallAt = new Date().toISOString();

      const start = await callJson<StartReceipt>(client, "work_finalize_session", startRecordPayload(root, "b-1"));

      expect(start.session.startedAtSource).toBe("server_observed");
      expect(start.session.startedAt && start.session.startedAt >= recallAt).toBe(true);
      const events = store.getSessionDetail(start.session.id)?.events ?? [];
      const note = events.find((event) => event.details?.field === "startedAt");
      expect(note?.details?.tool).toBe("work_recall");
      expect(events.some((event) => JSON.stringify(event).includes("work_record_knowledge"))).toBe(false);
    });

    it("leaves the start record without an observed start or git base when only a write came first", async () => {
      const { client, store, root } = await connect();
      const project = store.addProject("Write only", root);
      store.updateProject(project.id, { status: "tracked" });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.UTC(2030, 0, 1, 23, 17));
      const first = await callJson<StartReceipt>(client, "work_finalize_session", finalizePayload(root, "a-1", "A"));
      await closeoutWrite(client, root, first.session.id);
      vi.setSystemTime(Date.UTC(2030, 0, 1, 23, 53));

      const start = await callJson<StartReceipt>(client, "work_finalize_session", startRecordPayload(root, "b-1"));

      expect(start.session.startedAt).toBeUndefined();
      expect(start.session.startedAtSource).toBeUndefined();
      const events = store.getSessionDetail(start.session.id)?.events ?? [];
      expect(events.some((event) => event.details?.field === "segmentBase")).toBe(false);

      vi.setSystemTime(Date.UTC(2030, 0, 2, 0, 20));
      const done = await callJson<StartReceipt>(
        client,
        "work_finalize_session",
        finalizePayload(root, "b-1", "Task B"),
      );
      const doneEvents = store.getSessionDetail(done.session.id)?.events ?? [];
      const startNote = doneEvents.find((event) => event.details?.field === "startedAt");
      expect(startNote?.details?.tool).toBe("start_record");
      expect(done.session.startedAt).toBe(new Date(Date.UTC(2030, 0, 1, 23, 53)).toISOString());
    });
  });

  it("records server time with completedAtNow and rejects it together with completedAt", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-completed-now-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    cleanups.push(() => store.close());
    const project = store.addProject("Completed now", root);
    store.updateProject(project.id, { status: "tracked" });
    const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "fiction-agent-cli", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());

    const earlier = new Date(Date.now() - 3_600_000).toISOString();
    const finalized = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "completed-now-1", "Continued"),
      completedAt: earlier,
    });
    const sessionId = finalized.session.id;

    const rejected = await client.callTool({
      name: "work_update_session_metadata",
      arguments: { sessionId, completedAtNow: true, completedAt: earlier },
    });
    expect(rejected.isError).toBe(true);
    expect(store.getSessionById(sessionId)?.completedAt).toBe(earlier);

    const updated = await callJson<{ outcome: string; session: { completedAt: string } }>(
      client,
      "work_update_session_metadata",
      { sessionId, completedAtNow: true },
    );
    expect(updated.outcome).toBe("updated");
    expect(Date.parse(updated.session.completedAt)).toBeGreaterThan(Date.parse(earlier));
    expect(store.getSessionById(sessionId)?.completedAt).toBe(updated.session.completedAt);
  });

  it("records the connecting client name and the optional model on finalize without Agent input", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-agent-source-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    cleanups.push(() => store.close());
    const project = store.addProject("Agent source", root);
    store.updateProject(project.id, { status: "tracked" });
    const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "fiction-agent-cli", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());

    type Finalized = { session: { id: string; agentClient?: string; agentModel?: string } };
    const withModel = await callJson<Finalized>(client, "work_finalize_session", {
      ...finalizePayload(root, "agent-source-1", "With model"),
      agentModel: "fiction-model-1",
    });
    expect(withModel.session).not.toHaveProperty("agentClient");
    expect(withModel.session).not.toHaveProperty("agentModel");
    expect(store.getSessionDetail(withModel.session.id)?.session).toMatchObject({
      agentClient: "fiction-agent-cli",
      agentModel: "fiction-model-1",
    });
    const withoutModel = await callJson<Finalized>(
      client,
      "work_finalize_session",
      finalizePayload(root, "agent-source-2", "Without model"),
    );
    expect(store.getSessionDetail(withoutModel.session.id)?.session).toMatchObject({
      agentClient: "fiction-agent-cli",
    });
    expect(store.getSessionDetail(withoutModel.session.id)?.session.agentModel).toBeUndefined();
  });

  it("rejects stale writes after another connection migrates the database even when local dist is unchanged", async () => {
    const { client, store, root } = await connect(() => ({ restartRequired: false, monitoringAvailable: true }), true);
    const project = store.addProject("Externally migrated", root);
    store.updateProject(project.id, { status: "tracked" });
    // The other connection migrates and then closes, as a newer MCP process would. Keeping it open while this
    // connection writes lets Windows file locking on the WAL index stall BEGIN IMMEDIATE for the busy timeout.
    const migrator = new DatabaseSync(store.databasePath);
    try {
      migrator.exec("BEGIN IMMEDIATE");
      migrator.exec("ALTER TABLE sessions ADD COLUMN future_format TEXT NOT NULL DEFAULT ''");
      migrator
        .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
        .run(LATEST_SCHEMA_VERSION + 1, "synthetic_future_migration", new Date().toISOString());
      migrator.exec("COMMIT");
    } finally {
      migrator.close();
    }
    const result = await callMcpOperation(
      client,
      "work_finalize_session",
      finalizePayload(root, "stale-writer", "Stale"),
    );
    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content as Array<{ text: string }>)[0]?.text ?? "{}")).toMatchObject({
      code: "MCP_RESTART_REQUIRED",
      server: { restartRequired: true },
    });
    const reader = new DatabaseSync(store.databasePath, { readOnly: true });
    try {
      expect(reader.prepare("SELECT COUNT(*) AS count FROM sessions").get()?.count).toBe(0);
      expect(reader.prepare("SELECT COUNT(*) AS count FROM work_events").get()?.count).toBe(0);
    } finally {
      reader.close();
    }
  });

  it("rejects every write dispatcher when the running MCP contract requires reconnection", async () => {
    const { client, store, root } = await connect(() => ({ restartRequired: true, monitoringAvailable: true }));
    const project = store.addProject("Contract update", root);
    store.updateProject(project.id, { status: "tracked" });
    const result = await callMcpOperation(
      client,
      "work_finalize_session",
      finalizePayload(root, "stale-contract", "Stale"),
    );
    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content as Array<{ text: string }>)[0]?.text ?? "{}")).toMatchObject({
      code: "MCP_RESTART_REQUIRED",
    });
    expect(store.listSessions({ projectId: project.id })).toEqual([]);
  });

  it("returns a safe retryable error when another SQLite connection holds a write lock", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-busy-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = builtBeforeReads(new WorkIntelligenceStore(databasePath));
    const project = store.addProject("Busy MCP project", root);
    store.updateProject(project.id, { status: "tracked" });
    const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(
      () => rmSync(root, { recursive: true, force: true }),
      () => store.close(),
      () => client.close(),
    );

    const mcpDatabase = (store as unknown as { db: DatabaseSync }).db;
    mcpDatabase.exec("PRAGMA busy_timeout = 0");
    const lockConnection = new DatabaseSync(databasePath);
    lockConnection.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");

    try {
      const result = await callMcpOperation(
        client,
        "work_finalize_session",
        finalizePayload(root, "mcp-busy-lock", "Busy lock"),
      );
      const text = (result.content as Array<{ type: string; text: string }>)[0]?.text ?? "null";
      expect(result.isError).toBe(true);
      expect(JSON.parse(text)).toEqual({ code: "DATABASE_BUSY", error: "資料庫暫時忙碌，請稍後再試" });
      expect(text).not.toMatch(/sqlite|database is locked/i);
    } finally {
      lockConnection.exec("ROLLBACK");
      lockConnection.close();
    }

    expect(
      await callJson(client, "work_finalize_session", finalizePayload(root, "mcp-busy-lock", "Busy lock")),
    ).toMatchObject({
      outcome: "finalized",
    });
  });

  it("answers DATABASE_READ_ONLY for a write to a read-only database and keeps reads working", async () => {
    const { client, store, root } = await connect(undefined, true);
    const project = store.addProject("Read-only MCP project", root);
    store.updateProject(project.id, { status: "tracked" });
    const mcpDatabase = (store as unknown as { db: DatabaseSync }).db;
    // query_only fails writes with SQLITE_READONLY on every platform; chmod is ignored by root and differs on Windows.
    mcpDatabase.exec("PRAGMA query_only = ON");
    try {
      const write = await callMcpOperation(client, "work_finalize_session", finalizePayload(root, "ro-1", "Read-only"));
      const text = (write.content as Array<{ text: string }>)[0]?.text ?? "null";
      expect(write.isError).toBe(true);
      expect(JSON.parse(text)).toEqual({ code: "DATABASE_READ_ONLY", error: DATABASE_READ_ONLY_MESSAGE });
      expect(text).not.toMatch(/sqlite|readonly database/i);

      const status = await callReadOperation(client, "work_get_project_status", { projectRoot: root });
      expect(status).toMatchObject({ outcome: "project_status", tracked: true });
    } finally {
      mcpDatabase.exec("PRAGMA query_only = OFF");
    }
    expect(store.listSessions({ projectId: project.id })).toEqual([]);
  });

  it("answers DATABASE_DISK_FULL when a write runs out of disk space", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Full disk MCP project", root);
    store.updateProject(project.id, { status: "tracked" });
    // A full disk cannot be produced portably in a test; this is the error node:sqlite raises for SQLITE_FULL.
    vi.spyOn(store, "finalizeSession").mockImplementation(() => {
      throw Object.assign(new Error("database or disk is full"), {
        code: "ERR_SQLITE_ERROR",
        errcode: 13,
        errstr: "database or disk is full",
      });
    });

    const write = await callMcpOperation(client, "work_finalize_session", finalizePayload(root, "full-1", "Full"));
    expect(write.isError).toBe(true);
    expect(JSON.parse((write.content as Array<{ text: string }>)[0]?.text ?? "null")).toEqual({
      code: "DATABASE_DISK_FULL",
      error: DATABASE_DISK_FULL_MESSAGE,
    });
  });

  it("opens the database on the next call after a startup that found it locked", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-startup-busy-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const databasePath = join(root, "work-intelligence.sqlite");
    const initial = builtBeforeReads(new WorkIntelligenceStore(databasePath));
    const project = initial.addProject("Startup busy project", root);
    initial.updateProject(project.id, { status: "tracked" });
    initial.close();
    // Another process has the file for itself while this MCP server starts, and the first call has an upgrade to do.
    const old = new DatabaseSync(databasePath);
    // Migrations 58, 59, 82, 83 and 86 index migration 55's `walk_seq` columns, and a trigger of 85 names a table of 76,
    // so they are undone first, as are 91, which names a column of 85, 92, which indexes `updated_at`, and 94, whose
    // trigger fills a table of 85.
    for (const version of [96, 95, 94, 93, 92, 91, 86, 85, 84, 83, 82, 79, 78, 77]) undoSchemaMigration(old, version);
    undoSchemaMigration(old, 76);
    undoSchemaMigration(old, 59);
    undoSchemaMigration(old, 58);
    undoSchemaMigration(old, 55);
    old.close();

    const holder = new DatabaseSync(databasePath);
    holder.exec("BEGIN IMMEDIATE");
    let skippedMs = 0;
    const backup = { directory: join(root, "backups") };
    const access = new McpStoreAccess(
      databasePath,
      (opening) => builtBeforeReads(new WorkIntelligenceStore(databasePath, { backup, ...opening })),
      { retryIntervalMs: 0, now: () => performance.now() + skippedMs },
    );
    cleanups.push(() => access.close());
    const server = createWorkIntelligenceMcpServer(access, "9.9.9", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());
    expect(client.getInstructions()).not.toContain("Database startup failed");
    try {
      expect(await callJson(client, "work_get_project_status", { projectRoot: root })).toEqual({
        code: "DATABASE_BUSY",
        error: DATABASE_BUSY_MESSAGE,
      });
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    // Longer than the failed open took, which is how long the next one waits.
    skippedMs = 60_000;

    const status = await callReadOperation(client, "work_get_project_status", { projectRoot: root });
    expect(status).toMatchObject({ outcome: "project_status", tracked: true });
    expect(
      await callJson(client, "work_finalize_session", finalizePayload(root, "after-busy-start", "After busy start")),
    ).toMatchObject({ outcome: "finalized" });
  }, 30_000);

  it("advertises version, short instructions, annotations, and prompts", async () => {
    const { client } = await connect();

    expect(client.getServerVersion()).toMatchObject({ name: "work-intelligence", version: "9.9.9" });
    expect(client.getInstructions()).toContain(`Application version: 9.9.9; schema version: ${LATEST_SCHEMA_VERSION}.`);
    // Clients truncate long instructions; routing text must stay well under a few KB.
    expect(client.getInstructions()?.length ?? 0).toBeLessThan(2_500);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(DISPATCHER_EXPECTATIONS).sort());
    for (const tool of tools) {
      const expected = DISPATCHER_EXPECTATIONS[tool.name as keyof typeof DISPATCHER_EXPECTATIONS];
      expect(tool.title, tool.name).toBe(expected.title);
      expect(tool.annotations, tool.name).toEqual(expected.annotations);
      expect(tool.inputSchema).toMatchObject({
        type: "object",
        properties: {
          operation: { type: "string", enum: expect.any(Array) },
          arguments: { type: "object" },
        },
        required: ["operation"],
      });
      const operationIds = (tool.inputSchema as { properties?: { operation?: { enum?: unknown[] } } }).properties
        ?.operation?.enum;
      expect(operationIds).toHaveLength(expected.operationCount);
      expect(new Set(operationIds).size).toBe(expected.operationCount);
    }
    const catalog = await getToolContractCatalog(client);
    const withReportContract = [...catalog.sections.entries()]
      .filter(([, section]) => section.includes("Report synthesis contract v5"))
      .map(([operation]) => operation);
    expect(withReportContract.sort()).toEqual(["work_get_report_context", "work_save_report_summary"]);

    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name).sort()).toEqual(["finalize-work", "synthesize-report"]);

    const { resources } = await client.listResources();
    expect(resources.map((resource) => resource.uri).sort()).toEqual([
      "work-intelligence://agent/architecture-diagram-v1",
      "work-intelligence://agent/completeness",
      TOOL_CONTRACT_RESOURCE_URI,
      "work-intelligence://agent/work-intelligence/SKILL.md",
      "work-intelligence://agent/work-intelligence/references/agent-review.md",
      "work-intelligence://agent/work-intelligence/references/diagrams.md",
      "work-intelligence://agent/work-intelligence/references/knowledge.md",
      "work-intelligence://agent/work-intelligence/references/outstanding-cleanup.md",
      "work-intelligence://agent/work-intelligence/references/private-content.md",
      "work-intelligence://agent/work-intelligence/references/reading-records.md",
      "work-intelligence://agent/work-intelligence/references/repair-and-backfill.md",
      "work-intelligence://agent/work-intelligence/references/synthesis.md",
      "work-intelligence://agent/work-record-and-report-format.md",
      "work-intelligence://agent/worklog-report-writing/SKILL.md",
      "work-intelligence://agent/worklog-report-writing/references/en.md",
      "work-intelligence://agent/worklog-report-writing/references/zh-TW.md",
    ]);
    expect(client.getInstructions()).toContain("work-intelligence://agent/work-intelligence/SKILL.md");
  });

  it("saves and idempotently resubmits a report through the guarded MCP dispatcher", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Synthetic report project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession(finalizePayload(root, "report-source", "Synthetic report work"));
    if (finalized.outcome !== "finalized") throw new Error("Expected synthetic report source.");
    const created = await callJson<{ request: { id: string } }>(client, "work_request_report_synthesis", {
      period: "week",
      date: new Date(finalized.session.completedAt).toLocaleDateString("sv-SE"),
      projectId: project.id,
      idempotencyKey: "guarded-report-request",
    });
    await callJson(client, "work_get_report_context", { requestId: created.request.id });
    const payload = reportSummaryPayload(created.request.id, [finalized.session.id]);

    const saved = await callJson<{ outcome: string; duplicate: boolean; summary: { id: string } }>(
      client,
      "work_save_report_summary",
      payload,
    );
    expect(saved).toMatchObject({ outcome: "report_summary_saved", duplicate: false });
    expect(store.getReportSynthesisRequest(created.request.id)).toMatchObject({
      request: { status: "completed" },
      summary: { id: saved.summary.id, sourceSessionIds: [finalized.session.id] },
    });
    expect(await callJson(client, "work_save_report_summary", payload)).toMatchObject({
      outcome: "report_summary_saved",
      duplicate: true,
      summary: { id: saved.summary.id },
    });
  });

  it("returns an actionable result for a report block citing a Session missing from the top-level sources", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Synthetic citation project", root);
    store.updateProject(project.id, { status: "tracked" });
    const first = store.finalizeSession(finalizePayload(root, "citation-a", "Synthetic citation A"));
    const second = store.finalizeSession(finalizePayload(root, "citation-b", "Synthetic citation B"));
    if (first.outcome !== "finalized" || second.outcome !== "finalized") throw new Error("Expected sources.");
    const created = await callJson<{ request: { id: string } }>(client, "work_request_report_synthesis", {
      period: "week",
      date: new Date(first.session.completedAt).toLocaleDateString("sv-SE"),
      projectId: project.id,
      idempotencyKey: "citation-report-request",
    });
    await callJson(client, "work_get_report_context", { requestId: created.request.id });
    const bad = reportSummaryPayload(created.request.id, [first.session.id]);
    bad.highlights = [{ title: "Cited", detail: "Cites B.", sourceSessionIds: [second.session.id] }];

    expect(await callJson(client, "work_save_report_summary", bad)).toMatchObject({
      outcome: "report_summary_sources_incomplete",
      incompleteBlocks: { highlights: [0] },
      missingSessionCounts: { highlights: [1] },
    });
    expect(store.getReportSynthesisRequest(created.request.id)).toMatchObject({ request: { status: "processing" } });
    bad.sourceSessionIds = [first.session.id, second.session.id];
    expect(await callJson(client, "work_save_report_summary", bad)).toMatchObject({
      outcome: "report_summary_saved",
      duplicate: false,
    });
  });

  it("retries a cancelled report through the guarded MCP dispatcher", async () => {
    const { client, store } = await connect();
    const created = store.createReportSynthesisRequest({ period: "week", idempotencyKey: "guarded-report-retry" });
    if (created.outcome !== "report_synthesis_request") throw new Error("Expected synthetic report request.");
    store.cancelReportSynthesisRequest(created.request.id);

    const retried = await callJson<{ request: { id: string } }>(client, "work_retry_report_synthesis", {
      requestId: created.request.id,
    });
    expect(retried).toMatchObject({
      outcome: "report_synthesis_request_retried",
      previousRequestId: created.request.id,
      request: { status: "pending" },
    });
    expect(retried.request.id).not.toBe(created.request.id);
    expect(store.getReportSynthesisRequest(created.request.id)).toMatchObject({
      request: { status: "cancelled", failureReason: `Superseded by retry request ${retried.request.id}.` },
    });
  });

  it("rolls back a failed MCP report replacement and preserves the previous current summary", async () => {
    const { client, store, root } = await connect(undefined, true);
    const first = store.createReportSynthesisRequest({ period: "week", idempotencyKey: "report-before-failure" });
    if (first.outcome !== "report_synthesis_request") throw new Error("Expected synthetic report request.");
    const previous = store.saveReportSummary(reportSummaryPayload(first.request.id, []));
    if (previous.outcome !== "report_summary_saved") throw new Error("Expected synthetic report summary.");
    const replacement = store.createReportSynthesisRequest({ period: "week", idempotencyKey: "report-with-failure" });
    if (replacement.outcome !== "report_synthesis_request") throw new Error("Expected synthetic report request.");
    store.getReportSynthesisContext({ requestId: replacement.request.id });
    const connection = new DatabaseSync(join(root, "work-intelligence.sqlite"));
    cleanups.push(() => connection.close());
    connection.exec(`CREATE TRIGGER synthetic_report_failure BEFORE INSERT ON report_summaries
      BEGIN SELECT RAISE(ABORT, 'synthetic report insert failure'); END`);

    const failed = await callMcpOperation(
      client,
      "work_save_report_summary",
      reportSummaryPayload(replacement.request.id, []),
    );
    expect(failed.isError).toBe(true);
    expect(failed.content).toEqual([{ type: "text", text: "synthetic report insert failure" }]);
    expect(store.getReportSynthesisRequest(replacement.request.id)).toMatchObject({
      request: { status: "processing" },
    });
    expect(store.listReportSummaries()).toMatchObject({ summaries: [{ id: previous.summary.id, isCurrent: true }] });
    connection.exec("DROP TRIGGER synthetic_report_failure");
    expect(
      await callJson(client, "work_save_report_summary", reportSummaryPayload(replacement.request.id, [])),
    ).toMatchObject({
      outcome: "report_summary_saved",
      duplicate: false,
    });
    expect(store.listReportSummaries()).toMatchObject({ summaries: [{ requestId: replacement.request.id }] });
  });

  it("serves the complete skill and supporting format contract as standard MCP resources", async () => {
    const { client } = await connect();

    const skill = await client.readResource({ uri: "work-intelligence://agent/work-intelligence/SKILL.md" });
    const format = await client.readResource({ uri: "work-intelligence://agent/work-record-and-report-format.md" });
    const catalog = await client.readResource({ uri: TOOL_CONTRACT_RESOURCE_URI });
    const skillContent = skill.contents[0];
    const formatContent = format.contents[0];
    const catalogContent = catalog.contents[0];
    if (
      !skillContent ||
      !("text" in skillContent) ||
      !formatContent ||
      !("text" in formatContent) ||
      !catalogContent ||
      !("text" in catalogContent)
    ) {
      throw new Error("Agent resources must use text content.");
    }
    const skillText = skillContent.text;
    const formatText = formatContent.text;
    const catalogText = catalogContent.text;

    expect(skillText).toContain("## Privacy and project policy");
    expect(skillText).toContain("work-intelligence://agent/work-record-and-report-format.md");
    expect(skillText).not.toContain("../../../docs/work-record-and-report-format.md");
    expect(skillText).toBe(
      readFileSync(new URL("../../.agents/skills/work-intelligence/SKILL.md", import.meta.url), "utf8"),
    );
    expect(formatText).toContain("# Work record and report format");
    expect(formatText).toContain("nextSteps");
    expect(formatText).toBe(
      readFileSync(new URL("../../docs/work-record-and-report-format.md", import.meta.url), "utf8"),
    );
    expect(catalogText).toContain("# Work Intelligence MCP operation index");
    expect(catalogText).toMatch(/^## work_read$/m);
    expect(catalogText).toMatch(/^- work_recall$/m);
    expect(catalogText).not.toContain("Input schema");
    const recall = await client.readResource({ uri: `${TOOL_CONTRACT_RESOURCE_URI}/work_recall` });
    const recallText = (recall.contents[0] as { text?: string }).text ?? "";
    expect(recallText).toContain("## work_recall");
    expect(recallText).toContain("Dispatcher: work_read");
    expect(recallText).toContain("At least one of q or a non-empty paths array is required");
    await expect(client.readResource({ uri: `${TOOL_CONTRACT_RESOURCE_URI}/work_missing` })).rejects.toThrow();
    await expect(client.readResource({ uri: "work-intelligence://agent/missing.md" })).rejects.toThrow();
  });

  it("reads compiled agent resources when launched from an unrelated project directory", () => {
    const compiledServer = new URL("../../apps/mcp/dist/server.js", import.meta.url);
    if (!existsSync(fileURLToPath(compiledServer))) {
      throw new Error("Build the MCP server before running the compiled resource path test.");
    }
    const externalProject = mkdtempSync(join(tmpdir(), "unrelated-workspace-"));
    const requireFromMcp = createRequire(new URL("../../apps/mcp/package.json", import.meta.url));
    const clientModule = pathToFileURL(requireFromMcp.resolve("@modelcontextprotocol/sdk/client/index.js")).href;
    const transportModule = pathToFileURL(requireFromMcp.resolve("@modelcontextprotocol/sdk/inMemory.js")).href;
    const script = [
      `import { createWorkIntelligenceMcpServer } from ${JSON.stringify(compiledServer.href)};`,
      `import { Client } from ${JSON.stringify(clientModule)};`,
      `import { InMemoryTransport } from ${JSON.stringify(transportModule)};`,
      "const server = createWorkIntelligenceMcpServer(null, 'test', 1, { code: 'TEST_UNAVAILABLE', message: 'test' });",
      "const client = new Client({ name: 'external-cwd-test', version: '1.0.0' });",
      "const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();",
      "await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);",
      "const { resources } = await client.listResources();",
      "const skill = await client.readResource({ uri: 'work-intelligence://agent/work-intelligence/SKILL.md' });",
      "const format = await client.readResource({ uri: 'work-intelligence://agent/work-record-and-report-format.md' });",
      "console.log(JSON.stringify({ resources: resources.map(({ uri }) => uri), skill: skill.contents[0], format: format.contents[0] }));",
      "await client.close();",
      "await server.close();",
    ].join("\n");

    try {
      const output = execFileSync(process.execPath, ["--input-type=module", "--eval", script], {
        cwd: externalProject,
        encoding: "utf8",
        timeout: 15_000,
      });
      const result = JSON.parse(output) as {
        resources: string[];
        skill: { text?: string };
        format: { text?: string };
      };
      expect(result.resources).toContain("work-intelligence://agent/work-intelligence/SKILL.md");
      expect(result.skill.text).toBe(
        readFileSync(new URL("../../.agents/skills/work-intelligence/SKILL.md", import.meta.url), "utf8"),
      );
      expect(result.format.text).toBe(
        readFileSync(new URL("../../docs/work-record-and-report-format.md", import.meta.url), "utf8"),
      );
    } finally {
      rmSync(externalProject, { recursive: true, force: true });
    }
  });

  it("reports project status and lists, reads, and scopes Sessions", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("MCP project", root);

    expect(await callJson(client, "work_get_project_status", { projectRoot: root })).toMatchObject({
      outcome: "project_status",
      projectStatus: "unregistered",
      tracked: false,
    });
    store.updateProject(project.id, { status: "tracked" });
    expect(await callJson(client, "work_get_project_status", { projectRoot: root })).toMatchObject({
      tracked: true,
      projectStatus: "tracked",
      project: { id: project.id },
      clock: {
        serverTime: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
        timeZone: expect.any(String),
        utcOffset: expect.stringMatching(/^[+-]\d{2}:\d{2}$/),
      },
    });

    const future = new Date(Date.now() + 8 * 3_600_000).toISOString();
    const rejected = await callMcpOperation(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-future-001", "Future"),
      completedAt: future,
    });
    expect(rejected.isError).toBe(true);
    expect(JSON.stringify(rejected.content)).toContain("after the server time");
    expect(store.listSessions({ voided: "include" }).some((session) => session.title === "Future")).toBe(false);

    const firstPayload = {
      ...finalizePayload(root, "mcp-list-001", "First"),
      summary: "A".repeat(450),
      workSummary: {
        outcomes: ["First done."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["unfinished ".repeat(30)],
      },
    };
    const finalized = await callJson<{ session: { id: string } }>(client, "work_finalize_session", firstPayload);
    await callJson(client, "work_finalize_session", finalizePayload(root, "mcp-list-002", "Second"));

    expect(await callJson(client, "work_list_sessions", { q: "First" })).toMatchObject({
      items: [{ title: "First" }],
    });

    // By cursor: no page numbers, and completeness appears only while the list is not complete.
    const cursorFirst = await callJson<{
      items: Array<{ title: string }>;
      pageInfo?: unknown;
      completeness?: { state: string; nextCursor?: string };
    }>(client, "work_list_sessions", { projectRoot: root, limit: 1 });
    expect(cursorFirst.items).toHaveLength(1);
    expect(cursorFirst.pageInfo).toBeUndefined();
    expect(cursorFirst.completeness).toMatchObject({ state: "partial", nextCursor: expect.any(String) });
    const cursorLast = await callJson<{ items: Array<{ title: string }>; completeness?: unknown }>(
      client,
      "work_list_sessions",
      { projectRoot: root, limit: 1, cursor: cursorFirst.completeness!.nextCursor },
    );
    expect(cursorLast.items).toHaveLength(1);
    expect(cursorLast.items[0]!.title).not.toBe(cursorFirst.items[0]!.title);
    expect(cursorLast.completeness).toBeUndefined();

    const compact = await callJson<{
      items: Array<{
        title: string;
        summary: string;
        changedFilesCount: number;
        verificationStatus: string;
        openItems: string[];
        changedFiles?: unknown;
        workSummary?: unknown;
        events?: unknown;
      }>;
    }>(client, "work_list_sessions", { q: "First" });
    expect(compact.items[0]).toMatchObject({
      title: "First",
      changedFilesCount: 1,
      verificationStatus: "passed",
    });
    expect(compact.items[0]?.summary).toHaveLength(400);
    expect(compact.items[0]?.summary.endsWith("…")).toBe(true);
    expect(compact.items[0]?.openItems[0]).toHaveLength(200);
    expect(compact.items[0]).not.toHaveProperty("changedFiles");
    expect(compact.items[0]).not.toHaveProperty("workSummary");
    expect(compact.items[0]).not.toHaveProperty("events");

    const detail = await callJson(client, "work_get_session", { sessionId: finalized.session.id });
    expect(detail).toMatchObject({
      outcome: "session_detail",
      session: {
        id: finalized.session.id,
        changedFiles: ["src/a.ts"],
        workSummary: { outcomes: ["First done."] },
      },
    });
    expect(await callJson(client, "work_get_session", { sessionId: "missing" })).toMatchObject({
      outcome: "not_found",
    });

    store.updateProject(project.id, { status: "paused" });
    expect(await callJson(client, "work_get_session", { sessionId: finalized.session.id })).toMatchObject({
      outcome: "skipped",
      projectStatus: "paused",
    });
    expect(await callJson(client, "work_list_sessions", { projectRoot: root })).toMatchObject({
      outcome: "skipped",
      projectStatus: "paused",
    });
  });

  it("finds Sessions by a recorded commit sha or an unambiguous prefix inside the scope", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Commit lookup project", root);
    store.updateProject(project.id, { status: "tracked" });
    const sha = (prefix: string) => prefix.padEnd(40, "0");
    for (const [key, commitSha] of [
      ["commit-a", sha("abc1234a")],
      ["commit-b", sha("abc1234b")],
      ["commit-c", sha("def5678")],
    ] as const) {
      await callJson(client, "work_finalize_session", {
        ...finalizePayload(root, key, key),
        git: { branch: "main", commitSha },
      });
    }

    expect(await callJson(client, "work_list_sessions", { projectRoot: root, commitSha: "DEF5678" })).toMatchObject({
      outcome: "sessions",
      items: [{ title: "commit-c" }],
    });
    expect(
      await callJson(client, "work_list_sessions", { projectRoot: root, commitSha: sha("abc1234b") }),
    ).toMatchObject({ items: [{ title: "commit-b" }] });
    expect(await callJson(client, "work_list_sessions", { projectRoot: root, commitSha: "abc1234" })).toEqual({
      outcome: "ambiguous_commit_sha",
      commitSha: "abc1234",
      reason: expect.any(String),
    });
    expect(await callJson(client, "work_list_sessions", { commitSha: "0123456" })).toEqual({
      outcome: "sessions",
      items: [],
      total: 0,
    });
    for (const commitSha of ["abc123", "abc1234g", "abc%", `${"a".repeat(65)}`]) {
      const rejected = await callMcpOperation(client, "work_list_sessions", { commitSha });
      expect(rejected.isError).toBe(true);
    }
  });

  it("confirms tracking with one project-scoped context call and leaks nothing when skipped", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Context status project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{ session: { id: string } }>(
      client,
      "work_finalize_session",
      finalizePayload(root, "context-status-001", "Context status secret"),
    );

    const tracked = await callJson(client, "work_get_context", { projectRoot: root, task: "status secret" });
    expect(tracked).toMatchObject({
      outcome: "context",
      projectStatus: "tracked",
      tracked: true,
      project: { id: project.id },
      clock: { serverTime: expect.any(String) },
      server: { restartRequired: false },
    });
    expect(JSON.stringify(tracked)).toContain(finalized.session.id);

    const skippedKeys = ["outcome", "projectRoot", "projectStatus", "reason", "server", "tracked"];
    for (const status of ["paused", "ignored"] as const) {
      store.updateProject(project.id, { status });
      const skipped = await callJson(client, "work_get_context", { projectRoot: root, task: "status secret" });
      expect(skipped).toMatchObject({ outcome: "skipped", projectStatus: status, tracked: false });
      expect(Object.keys(skipped).sort()).toEqual(skippedKeys);
      for (const leaked of [project.id, project.name, finalized.session.id, "Context status secret"]) {
        expect(JSON.stringify(skipped)).not.toContain(leaked);
      }
    }
    for (const missing of [join(root, "unregistered"), join(root, "missing", "folder")]) {
      const skipped = await callJson(client, "work_get_context", { projectRoot: missing });
      expect(skipped).toMatchObject({ outcome: "skipped", projectStatus: "unregistered", tracked: false });
      expect(Object.keys(skipped).sort()).toEqual(skippedKeys);
    }
  });

  it("names registered projects an unregistered projectRoot may have meant, and nothing else", async () => {
    const { client, store, root } = await connect();
    const register = (name: string, path: string, status: "tracked" | "paused" | "ignored" | "unregistered") => {
      const project = store.addProject(name, path);
      store.updateProject(project.id, { status });
      return project;
    };
    const moved = register("Atlas", join(root, "old", "atlas"), "tracked");
    const paused = register("Ledger", join(root, "old", "ledger"), "paused");
    register("Quiet", join(root, "old", "quiet"), "ignored");
    register("Pending", join(root, "old", "pending"), "unregistered");
    await callJson(client, "work_finalize_session", {
      ...finalizePayload(moved.rootPath, "mcp-matching-projects-source", "Matching projects secret"),
      changedFiles: [],
    });
    const hint = (project: { name: string; rootPath: string }, status: string) => ({
      name: project.name,
      rootPath: project.rootPath,
      status,
    });

    const noMatch = await callJson(client, "work_get_context", { projectRoot: join(root, "new", "unrelated") });
    expect(Object.keys(noMatch).sort()).toEqual([
      "outcome",
      "projectRoot",
      "projectStatus",
      "reason",
      "server",
      "tracked",
    ]);

    const byFolder = await callJson(client, "work_get_context", { projectRoot: join(root, "new", "ATLAS") });
    expect(byFolder).toMatchObject({ outcome: "skipped", projectStatus: "unregistered", tracked: false });
    expect(byFolder.matchingProjects).toEqual([hint(moved, "tracked")]);
    expect(byFolder.reason).toContain("ask the user whether one is meant");
    expect(JSON.stringify(byFolder)).not.toContain("Matching projects secret");
    expect(JSON.stringify(byFolder)).not.toContain(moved.id);

    const fromSubfolder = await callReadOperation(client, "work_get_project_status", {
      projectRoot: join(moved.rootPath, "packages", "web"),
    });
    expect(fromSubfolder).toMatchObject({ projectStatus: "unregistered", tracked: false });
    expect(fromSubfolder.matchingProjects).toEqual([hint(moved, "tracked")]);

    const byName = await callJson(client, "work_search_knowledge", { projectRoot: join(root, "laptop", "ledger") });
    expect(byName.matchingProjects).toEqual([hint(paused, "paused")]);
    for (const ignoredOrPending of ["quiet", "pending"]) {
      const skipped = await callJson(client, "work_get_context", { projectRoot: join(root, "new", ignoredOrPending) });
      expect(skipped).not.toHaveProperty("matchingProjects");
    }

    const write = await callJson(client, "work_finalize_session", {
      ...finalizePayload(join(root, "copy", "atlas"), "mcp-matching-projects-write", "Unregistered write"),
      changedFiles: [],
    });
    expect(write).toMatchObject({ outcome: "skipped", projectStatus: "unregistered" });
    expect(write.matchingProjects).toBe(1);
    // The receipt counts them; work_get_project_status names them (the tool the work_finalize_session contract points to).
    const readBack = await callReadOperation(client, "work_get_project_status", {
      projectRoot: join(root, "copy", "atlas"),
    });
    expect(readBack.matchingProjects).toEqual([hint(moved, "tracked")]);
    expect(store.listProjects().map((project) => project.rootPath)).not.toContain(join(root, "copy", "atlas"));
    expect(store.getProjectByRootPath(join(root, "copy", "atlas"))).toBeUndefined();
    expect(store.listSessions({ limit: 10 }).map((session) => session.title)).not.toContain("Unregistered write");

    // At the limit nothing is left out; over it, a read says how many are not listed and a receipt counts them all.
    const many = { projectRoot: join(root, "many") };
    const manyMatching = async (tool: string) =>
      callJson<{ matchingProjects: unknown[]; matchingProjectsOmitted?: number }>(client, tool, many);
    for (const made of [5, 8]) {
      for (let index = made === 5 ? 0 : 5; index < made; index += 1) {
        register(`Many ${index}`, join(root, "many", `p${index}`), "tracked");
      }
      const parent = await manyMatching("work_get_context");
      expect(parent.matchingProjects).toHaveLength(5);
      expect(parent.matchingProjectsOmitted).toBe(made === 5 ? undefined : 3);
      const counted = await callJson(client, "work_finalize_session", {
        ...finalizePayload(many.projectRoot, `mcp-matching-projects-${made}`, "Unregistered write"),
        changedFiles: [],
      });
      expect(counted.matchingProjects).toBe(made);
    }
  });

  it("uses pending outstanding item state for paged Session digest open items", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Digest status project", root);
    store.updateProject(project.id, { status: "tracked" });
    const completedText = "This old nextSteps entry is already complete.";
    const notNeededText = "This old nextSteps entry is no longer needed.";
    const pendingText = "This remains open after review.";
    const voidedPendingText = "A voided source must not expose this item.";
    const source = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-digest-state-source", "Digest status source"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Created a source with mixed item states."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [completedText, notNeededText, pendingText],
      },
    });
    const voidedSource = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-digest-state-voided", "Voided digest source"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Created a source to void."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [voidedPendingText],
      },
    });
    const itemList = store.listOutstandingItems({ projectRoot: root, status: "pending", pageSize: 0 });
    if (itemList.outcome !== "outstanding_items") throw new Error("Expected pending source items.");
    const itemByText = new Map(itemList.items.map((item) => [item.text, item]));
    const completed = itemByText.get(completedText);
    const notNeeded = itemByText.get(notNeededText);
    const voidedPending = itemByText.get(voidedPendingText);
    if (!completed || !notNeeded || !voidedPending) throw new Error("Expected all synthetic source items.");
    store.updateOutstandingItemStatus(completed.id, "completed", "web");
    store.updateOutstandingItemStatus(notNeeded.id, "not_needed", "web");
    store.setSessionVoid({ sessionId: voidedSource.session.id, voided: true, reason: "Synthetic source correction." });

    const pendingBatch = vi.spyOn(store, "pendingOutstandingItemsForSessions");
    const listed = await callJson<{
      items: Array<{ id: string; title: string; openItems: string[] }>;
    }>(client, "work_list_sessions", { projectRoot: root, voided: "include", limit: 100 });
    expect(pendingBatch).toHaveBeenCalledTimes(1);
    expect(pendingBatch).toHaveBeenCalledWith(listed.items.map((session) => session.id));
    expect(listed.items.find((session) => session.id === source.session.id)?.openItems).toEqual([pendingText]);
    expect(listed.items.find((session) => session.id === voidedSource.session.id)?.openItems).toEqual([]);
    expect(JSON.stringify(listed)).not.toContain(completedText);
    expect(JSON.stringify(listed)).not.toContain(notNeededText);
    expect(JSON.stringify(listed)).not.toContain(voidedPendingText);
  });

  // File-backed SQLite store: under coverage on Windows this can exceed the default 5 s.
  it("caps outstanding item text at 4,000 UTF-16 code units without splitting a surrogate pair", async () => {
    const { client, store, root } = await connect(undefined, true);
    const project = store.addProject("Long outstanding text project", root);
    store.updateProject(project.id, { status: "tracked" });
    const source = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-long-outstanding-source", "Long outstanding source"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Created a source for response-boundary coverage."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["temporary source item"],
      },
    });
    const longText = `${"x".repeat(3_998)}😀tail`;
    const database = new DatabaseSync(store.databasePath);
    try {
      database
        .prepare("UPDATE outstanding_items SET text = ? WHERE source_session_id = ?")
        .run(longText, source.session.id);
    } finally {
      database.close();
    }

    const listed = await callJson<{
      items: Array<{ text: string; textTruncated?: boolean }>;
    }>(client, "work_list_outstanding_items", { projectRoot: root });
    expect(listed.items[0]?.text).toBe(`${"x".repeat(3_998)}…`);
    expect(listed.items[0]?.text.length).toBeLessThanOrEqual(4_000);
    expect(listed.items[0]?.text).not.toMatch(/[\uD800-\uDBFF]$/u);
    expect(listed.items[0]?.textTruncated).toBe(true);
  }, 15_000);

  it("routes cleanup reads and idempotent verdict submissions that apply directly", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("MCP cleanup proposal project", root);
    store.updateProject(project.id, { status: "tracked" });
    const source = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-cleanup-source", "Cleanup source"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Created the synthetic cleanup obligation."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["Verify the cleanup proposal remains only a proposal."],
      },
      completedAt: "2026-09-01T12:00:00.000Z",
    });
    const evidence = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-cleanup-evidence", "Cleanup evidence"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Verified the synthetic obligation."],
        scope: [],
        decisions: [],
        verification: ["The synthetic outcome was verified."],
        nextSteps: [],
      },
      completedAt: "2026-09-02T12:00:00.000Z",
    });
    const sourceItems = store.listOutstandingItems({ projectId: project.id, status: "pending", pageSize: 10 });
    if (sourceItems.outcome !== "outstanding_items" || sourceItems.items.length !== 1) {
      throw new Error("Expected one synthetic pending item.");
    }
    const itemId = sourceItems.items[0]!.id;
    const created = store.createOutstandingCleanupRequest({
      projectId: project.id,
      idempotencyKey: "mcp-cleanup-request",
    });
    if (created.outcome !== "outstanding_cleanup_request_created") throw new Error("Expected a cleanup request.");

    expect(await operationAnnotations(client, "work_list_outstanding_cleanup_requests")).toMatchObject({
      readOnlyHint: true,
      openWorldHint: false,
    });
    expect(await operationAnnotations(client, "work_get_outstanding_cleanup_context")).toMatchObject({
      readOnlyHint: true,
      openWorldHint: false,
    });
    expect(await operationAnnotations(client, "work_submit_outstanding_cleanup_proposals")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });

    expect(await operationAnnotations(client, "work_request_outstanding_cleanup")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    });
    expect(
      await callJson(client, "work_request_outstanding_cleanup", {
        projectRoot: root,
        idempotencyKey: "mcp-agent-cleanup-request",
      }),
    ).toMatchObject({ outcome: "outstanding_cleanup_request_active", request: { id: created.request.id } });

    const listed = await callJson<{ outcome: string; items: Array<{ id: string }> }>(
      client,
      "work_list_outstanding_cleanup_requests",
      { projectId: project.id },
    );
    expect(listed).toMatchObject({ outcome: "outstanding_cleanup_requests", items: [{ id: created.request.id }] });
    const context = await callJson<{
      outcome: string;
      items: Array<{ id: string; sourceSessionId: string; stale: boolean }>;
      sessions: Array<{ id: string }>;
    }>(client, "work_get_outstanding_cleanup_context", { requestId: created.request.id });
    expect(context).toMatchObject({
      outcome: "outstanding_cleanup_context",
      items: [expect.objectContaining({ id: itemId, sourceSessionId: source.session.id, stale: false })],
    });
    expect(context.sessions.map(({ id }) => id)).toContain(evidence.session.id);
    expect(await callJson(client, "work_get_outstanding_cleanup_context", { projectRoot: root })).toEqual(context);
    const both = await callMcpOperation(client, "work_get_outstanding_cleanup_context", {
      requestId: created.request.id,
      projectRoot: root,
    });
    expect(both.isError).toBe(true);
    const neither = await callMcpOperation(client, "work_get_outstanding_cleanup_context", {});
    expect(neither.isError).toBe(true);

    const unknownField = await callMcpOperation(client, "work_list_outstanding_cleanup_requests", {
      projectId: project.id,
      unexpectedFilter: true,
    });
    expect(unknownField.isError).toBe(true);
    expect(JSON.stringify(unknownField.content)).toContain("Unknown argument(s)");

    const beforeEvents = store.exportProjectData({ projectIds: [project.id] }).tables.outstanding_item_events;
    const proposalInput = {
      requestId: created.request.id,
      idempotencyKey: "mcp-cleanup-submit",
      examinedItemIds: [itemId],
      proposals: [
        {
          itemId,
          status: "completed",
          reason: "The later Session verifies the obligation was completed.",
          evidenceSessionIds: [evidence.session.id],
        },
      ],
    };
    const submitted = await callJson<{
      outcome: string;
      duplicate: boolean;
      examined: number;
      proposals: number;
      request: { status: string };
    }>(client, "work_submit_outstanding_cleanup_proposals", proposalInput);
    expect(submitted).toMatchObject({
      outcome: "outstanding_cleanup_proposals_submitted",
      duplicate: false,
      examined: 1,
      proposals: 1,
    });
    const storedProposalIds = () => {
      const listed = store.listOutstandingCleanupProposals({ requestId: created.request.id, pageSize: 10 });
      if (listed.outcome !== "outstanding_cleanup_proposals") throw new Error("Expected proposals.");
      return listed.proposals.map((proposal) => proposal.id);
    };
    const proposalIds = storedProposalIds();
    expect(proposalIds).toHaveLength(1);
    const replay = await callJson<typeof submitted>(client, "work_submit_outstanding_cleanup_proposals", proposalInput);
    expect(replay).toEqual({ ...submitted, duplicate: true });
    expect(storedProposalIds()).toEqual(proposalIds);
    const conflict = await callJson<{ outcome: string; reason: string }>(
      client,
      "work_submit_outstanding_cleanup_proposals",
      {
        ...proposalInput,
        proposals: [{ ...proposalInput.proposals[0]!, status: "not_needed" }],
      },
    );
    expect(conflict).toMatchObject({ outcome: "rejected", reason: "idempotency_conflict" });
    expect(await callJson(client, "work_get_outstanding_cleanup_context", { projectRoot: root })).toEqual({
      outcome: "no_open_request",
      projectId: project.id,
    });
    store.updateProject(project.id, { status: "paused" });
    expect(await callJson(client, "work_get_outstanding_cleanup_context", { projectRoot: root })).toMatchObject({
      outcome: "skipped",
      projectStatus: "paused",
    });
    store.updateProject(project.id, { status: "tracked" });

    expect(store.listOutstandingItems({ projectId: project.id, status: "completed", pageSize: 10 })).toMatchObject({
      items: [expect.objectContaining({ id: itemId, status: "completed" })],
    });
    const afterEvents = store.exportProjectData({ projectIds: [project.id] }).tables.outstanding_item_events;
    expect(afterEvents).toHaveLength(beforeEvents.length + 1);
    expect(afterEvents.at(-1)).toMatchObject({
      item_id: itemId,
      source: "agent",
      cleanup_request_id: created.request.id,
      cleanup_proposal_id: proposalIds[0],
      to_status: "completed",
    });
    expect(store.listOutstandingCleanupProposals({ requestId: created.request.id, pageSize: 10 })).toMatchObject({
      outcome: "outstanding_cleanup_proposals",
      proposals: [
        expect.objectContaining({
          id: proposalIds[0],
          reviewStatus: "accepted",
          kind: "resolution",
          itemStatus: "completed",
        }),
      ],
    });
  });

  it("accepts evidence completed after the cleanup request, lists it in the context, and explains rejected evidence and held items", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("MCP cleanup later evidence project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalizeWith = (key: string, nextSteps: string[], completedAt?: string) =>
      callJson<{ session: { id: string } }>(client, "work_finalize_session", {
        ...finalizePayload(root, key, key),
        changedFiles: [],
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
        ...(completedAt ? { completedAt } : {}),
      });
    await finalizeWith(
      "mcp-later-source",
      ["Publish after CI passes", "Second obligation"],
      "2026-09-01T12:00:00.000Z",
    );
    const earlier = await finalizeWith("mcp-later-earlier", [], "2026-08-01T12:00:00.000Z");
    const pending = store.listOutstandingItems({ projectId: project.id, status: "pending", pageSize: 10 });
    if (pending.outcome !== "outstanding_items") throw new Error("Expected pending items.");
    const itemIds = pending.items.map((item) => item.id);
    const created = store.createOutstandingCleanupRequest({
      projectId: project.id,
      idempotencyKey: "mcp-later-request",
    });
    if (created.outcome !== "outstanding_cleanup_request_created") throw new Error("Expected a cleanup request.");
    await new Promise((resolve) => setTimeout(resolve, 15));
    const published = await finalizeWith("mcp-later-published", []);

    const context = await callJson<{
      sessions: Array<{ id: string }>;
      completedAfterRequest: { total: number; sessions: Array<{ id: string; title: string; completedAt: string }> };
    }>(client, "work_get_outstanding_cleanup_context", { requestId: created.request.id });
    expect(context.sessions.map(({ id }) => id)).not.toContain(published.session.id);
    expect(context.completedAfterRequest).toMatchObject({
      total: 1,
      sessions: [{ id: published.session.id, title: "mcp-later-published" }],
    });

    const held = await callJson<{
      unchanged: Record<string, Record<string, number[]>>;
      cleanupRequestIds: string[];
    }>(client, "work_resolve_outstanding_items", {
      sessionId: published.session.id,
      resolvedOutstandingItemIds: [itemIds[0]],
    });
    expect(held.unchanged).toEqual({ resolvedOutstandingItemIds: { held_by_cleanup: [0] } });
    expect(held.cleanupRequestIds).toEqual([created.request.id]);
    // What to do about it is said where the code is explained.
    const { sections } = await getToolContractCatalog(client);
    expect(sections.get("work_resolve_outstanding_items")).toMatch(
      /held_by_cleanup[^;.]*work_submit_outstanding_cleanup_proposals/,
    );

    const verdict = (itemId: string, evidenceSessionIds: string[]) => ({
      itemId,
      status: "completed",
      reason: "The cited synthetic Session verifies this obligation.",
      evidenceSessionIds,
    });
    const rejected = await callJson<{
      outcome: string;
      reason: string;
      evidenceIssues: Record<string, string[]>;
    }>(client, "work_submit_outstanding_cleanup_proposals", {
      requestId: created.request.id,
      idempotencyKey: "mcp-later-submit-bad",
      examinedItemIds: itemIds,
      proposals: [verdict(itemIds[0]!, [published.session.id]), verdict(itemIds[1]!, [earlier.session.id])],
    });
    expect(rejected).toMatchObject({ outcome: "rejected", reason: "invalid_evidence" });
    // The second verdict's first citation.
    expect(rejected.evidenceIssues).toEqual({ not_later_than_source: ["1.0"] });
    expect(store.listOutstandingItems({ projectId: project.id, status: "pending", pageSize: 10 })).toMatchObject({
      pageInfo: { total: 2 },
    });

    const accepted = await callJson<{ outcome: string; duplicate: boolean }>(
      client,
      "work_submit_outstanding_cleanup_proposals",
      {
        requestId: created.request.id,
        idempotencyKey: "mcp-later-submit-good",
        examinedItemIds: itemIds,
        proposals: [verdict(itemIds[0]!, [published.session.id])],
      },
    );
    expect(accepted).toMatchObject({ outcome: "outstanding_cleanup_proposals_submitted", duplicate: false });
    expect(store.listOutstandingItems({ projectId: project.id, status: "completed", pageSize: 10 })).toMatchObject({
      items: [expect.objectContaining({ id: itemIds[0] })],
    });
  });

  it("lists tracked pending items read-only and finalizes only same-project pending item ids", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Outstanding item project", root);
    store.updateProject(project.id, { status: "tracked" });
    const otherRoot = join(root, "private-project");
    const otherProject = store.addProject("Private project name", otherRoot);
    store.updateProject(otherProject.id, { status: "tracked" });
    const ownText = "Finish the verified same-project follow-up.";
    const privateText = "Private project follow-up text must never appear in another scope.";

    const ownSource = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-outstanding-source-own", "Outstanding item source"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Saved the synthetic source Session."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [ownText],
      },
    });
    const otherSource = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(otherRoot, "mcp-outstanding-source-other", "Private source title"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Saved the private synthetic source Session."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [privateText],
      },
    });

    const beforeItems = store.listOutstandingItems({ projectRoot: root });
    const beforeProjectRoots = store.listProjects().map(({ id, rootPath }) => ({ id, rootPath }));
    const listed = await callJson<{
      outcome: string;
      status: string;
      project?: { id: string; name?: string };
      sessions: Record<string, { title: string; completedAt: string }>;
      items: Array<{ id: string; projectId?: string; projectName?: string; sourceSessionId: string; text: string }>;
      total: number;
    }>(client, "work_list_outstanding_items", { projectRoot: root });
    expect(await operationAnnotations(client, "work_list_outstanding_items")).toMatchObject({
      readOnlyHint: true,
      openWorldHint: false,
    });
    expect(listed).toMatchObject({ outcome: "outstanding_items", total: 1 });
    expect(listed).not.toHaveProperty("pageInfo");
    expect(listed.project).toEqual({ id: project.id, name: "Outstanding item project" });
    expect(listed.items[0]).not.toHaveProperty("projectId");
    expect(listed.items[0]).not.toHaveProperty("projectName");
    expect(listed.status).toBe("pending");
    expect(listed.items).toEqual([expect.objectContaining({ sourceSessionId: ownSource.session.id, text: ownText })]);
    expect(Object.keys(listed.sessions)).toEqual([ownSource.session.id]);
    expect(listed.sessions[ownSource.session.id]?.title).toBe("Outstanding item source");
    expect(listed.sessions[ownSource.session.id]?.completedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(JSON.stringify(listed)).not.toContain(privateText);
    expect(JSON.stringify(listed)).not.toContain("Private source title");
    expect(store.listOutstandingItems({ projectRoot: root })).toEqual(beforeItems);
    expect(store.listProjects().map(({ id, rootPath }) => ({ id, rootPath }))).toEqual(beforeProjectRoots);

    const untracked = await callJson<{ outcome: string; projectStatus: string }>(
      client,
      "work_list_outstanding_items",
      { projectRoot: join(root, "untracked") },
    );
    expect(untracked).toMatchObject({ outcome: "skipped", projectStatus: "unregistered" });
    expect(JSON.stringify(untracked)).not.toContain(ownText);
    expect(JSON.stringify(untracked)).not.toContain(privateText);

    const otherItem = store.listOutstandingItems({ projectRoot: otherRoot });
    if (otherItem.outcome !== "outstanding_items") throw new Error("Expected the private synthetic item.");
    const privateItemId = otherItem.items[0]?.id;
    const ownItemId = listed.items[0]?.id;
    if (!privateItemId || !ownItemId) throw new Error("Expected both synthetic item ids.");
    expect(otherItem.items[0]?.sourceSessionId).toBe(otherSource.session.id);

    const crossProject = await callJson<{
      unresolved: { items: Array<Record<string, unknown>> };
    }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-outstanding-cross-project", "Reject cross-project id"),
      resolvedOutstandingItemIds: [privateItemId],
    });
    expect(crossProject.unresolved.items).toEqual([
      { list: "resolvedOutstandingItemIds", code: "other_project", index: 0 },
    ]);
    expect(JSON.stringify(crossProject)).not.toContain(privateItemId);
    expect(JSON.stringify(crossProject)).not.toContain(privateText);
    expect(JSON.stringify(crossProject)).not.toContain("Private source title");
    expect(JSON.stringify(crossProject)).not.toContain("Private project name");
    expect(JSON.stringify(crossProject)).not.toContain(otherProject.id);
    expect(JSON.stringify(crossProject)).not.toContain(otherSource.session.id);

    const missingId = "fictional-outstanding-item-does-not-exist";
    const nonexistent = await callJson<{
      unresolved: { items: Array<Record<string, unknown>> };
    }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-outstanding-nonexistent", "Reject nonexistent id"),
      resolvedOutstandingItemIds: [missingId],
    });
    expect(nonexistent.unresolved.items).toEqual([{ list: "resolvedOutstandingItemIds", code: "not_found", index: 0 }]);
    expect(JSON.stringify(nonexistent)).not.toContain(missingId);
    expect(JSON.stringify(nonexistent)).not.toContain(privateText);
    expect(JSON.stringify(nonexistent)).not.toContain("Private source title");

    const resolved = await callJson<{
      outcome: string;
      unresolved?: unknown;
    }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-outstanding-resolve-valid", "Resolve verified id"),
      resolvedOutstandingItemIds: [ownItemId],
    });
    expect(resolved).toMatchObject({ outcome: "finalized" });
    expect(resolved).not.toHaveProperty("unresolved");
    expect(resolved).not.toHaveProperty("resolvedOutstandingItemIds");
    expect(
      await callJson(client, "work_list_outstanding_items", { projectRoot: root, status: "pending" }),
    ).toMatchObject({ outcome: "outstanding_items", items: [], total: 0 });
    expect(
      await callJson<{ status: string; items: Array<{ id: string; text: string }> }>(
        client,
        "work_list_outstanding_items",
        { projectRoot: root, status: "completed" },
      ),
    ).toMatchObject({ status: "completed", items: [expect.objectContaining({ id: ownItemId, text: ownText })] });

    const nonPending = await callJson<{
      unresolved: { items: Array<Record<string, unknown>> };
    }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-outstanding-non-pending", "Reject non-pending id"),
      resolvedOutstandingItemIds: [ownItemId],
    });
    expect(nonPending.unresolved.items).toEqual([
      { id: ownItemId, list: "resolvedOutstandingItemIds", code: "already_completed" },
    ]);
    expect(JSON.stringify(nonPending)).not.toContain(ownText);
    expect(JSON.stringify(nonPending)).not.toContain("Private project follow-up");
  });

  // File-backed SQLite setup and this multi-write flow exceed 5 seconds under Windows coverage.
  it("surfaces related pending items and audits only explicit finalize supersessions", async () => {
    const { client, store, root } = await connect(undefined, true);
    const project = store.addProject("Encrypted cache work", root);
    store.updateProject(project.id, { status: "tracked" });
    const pausedRoot = `${root}-paused`;
    const pausedProject = store.addProject("Paused encrypted cache work", pausedRoot);
    store.updateProject(pausedProject.id, { status: "tracked" });

    const replacedText = "Replace the stale encrypted cache lookup with indexed pagination.";
    const remainingText = "Verify encrypted cache pagination after replacing the stale lookup.";
    const completedText = "Confirm encrypted cache backup compatibility already verified.";
    const notNeededText = "Check the encrypted cache legacy lock order no longer needed.";
    const voidedText = "Review the encrypted cache note from a voided source.";
    const pausedText = "Verify encrypted cache pagination in the paused workspace.";
    const guardText = "Rotate the synthetic integration key after each release.";

    const source = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-supersede-source", "Encrypted cache proposal"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Created fictional encrypted cache follow-up items."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [replacedText, remainingText, completedText, notNeededText, guardText],
      },
    });
    const voidedSource = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-supersede-voided-source", "Voided encrypted cache source"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Created a source that will be voided."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [voidedText],
      },
    });
    await callJson(client, "work_finalize_session", {
      ...finalizePayload(pausedRoot, "mcp-supersede-paused-source", "Paused encrypted cache source"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Created a source in the workspace that will be paused."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [pausedText],
      },
    });

    const sourceItems = store.listOutstandingItems({ projectRoot: root, pageSize: 100 });
    const pausedItems = store.listOutstandingItems({ projectRoot: pausedRoot, pageSize: 100 });
    if (sourceItems.outcome !== "outstanding_items" || pausedItems.outcome !== "outstanding_items") {
      throw new Error("Expected synthetic pending items before changing their scope or status.");
    }
    const itemByText = new Map(sourceItems.items.map((item) => [item.text, item]));
    const replaced = itemByText.get(replacedText);
    const remaining = itemByText.get(remainingText);
    const completed = itemByText.get(completedText);
    const notNeeded = itemByText.get(notNeededText);
    const guard = itemByText.get(guardText);
    const pausedItem = pausedItems.items.find((item) => item.text === pausedText);
    if (!replaced || !remaining || !completed || !notNeeded || !guard || !pausedItem) {
      throw new Error("Expected each synthetic outstanding item to be present.");
    }
    expect(replaced.sourceSessionId).toBe(source.session.id);
    expect(remaining.sourceSessionId).toBe(source.session.id);
    expect(pausedItem.projectId).toBe(pausedProject.id);
    store.updateOutstandingItemStatus(completed.id, "completed", "web");
    store.updateOutstandingItemStatus(notNeeded.id, "not_needed", "web");
    store.setSessionVoid({
      sessionId: voidedSource.session.id,
      voided: true,
      reason: "Synthetic source correction.",
    });
    store.updateProject(pausedProject.id, { status: "paused" });

    const before = await callReadOperation<{
      relevant?: { outstandingItems?: { items: Array<{ id: string; text: string }>; total: number } };
    }>(client, "work_get_context", { task: "encrypted cache pagination stale lookup" });
    const relevantItems = before.relevant?.outstandingItems?.items ?? [];
    expect(before.relevant?.outstandingItems?.total).toBeGreaterThanOrEqual(2);
    expect(relevantItems.map((item) => item.id)).toEqual(expect.arrayContaining([replaced.id, remaining.id]));
    for (const excludedText of [completedText, notNeededText, voidedText, pausedText]) {
      expect(relevantItems.map((item) => item.text)).not.toContain(excludedText);
    }

    const replacementText = "Record the verified encrypted cache pagination result.";
    const replacementPayload = {
      ...finalizePayload(root, "mcp-supersede-replacement", "Encrypted cache pagination replacement"),
      summary: "Replaced the stale encrypted cache lookup after verifying pagination.",
      changedFiles: [],
      workSummary: {
        outcomes: ["Recorded the verified replacement."],
        scope: [],
        decisions: [],
        verification: ["The synthetic replacement was verified."],
        nextSteps: [replacementText],
      },
      supersededOutstandingItemIds: [replaced.id],
    };
    const finalized = await callJson<{
      duplicate?: boolean;
      session: { id: string };
      related: { items: Array<{ id: string }> };
    }>(client, "work_finalize_session", replacementPayload);
    expect(finalized).not.toHaveProperty("supersededOutstandingItemIds");
    expect(finalized.related.items.length).toBeGreaterThan(0);
    expect(finalized.related.items.map((item) => item.id)).toContain(remaining.id);
    expect(finalized.related.items.map((item) => item.id)).not.toContain(replaced.id);
    expect(JSON.stringify(finalized)).not.toContain(replacementText);

    const noReplacement = await callJson<{
      outcome: string;
      code?: string;
      ids?: number;
    }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-supersede-empty-nextsteps", "No replacement evidence"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Recorded a synthetic result without replacement nextSteps."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [],
      },
      supersededOutstandingItemIds: [guard.id],
    });
    expect(noReplacement).toMatchObject({
      outcome: "rejected",
      code: "superseded_without_next_steps",
      ids: 1,
    });
    expect(JSON.stringify(noReplacement)).not.toContain(guard.id);
    expect(store.listOutstandingItems({ projectRoot: root, pageSize: 100 })).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: guard.id, status: "pending" })]),
    });

    const database = new DatabaseSync(store.databasePath);
    try {
      const targetEvents = database
        .prepare(
          `SELECT from_status AS fromStatus, to_status AS toStatus, source, actor_session_id AS actorSessionId
           FROM outstanding_item_events WHERE item_id = ? AND actor_session_id = ?`,
        )
        .all(replaced.id, finalized.session.id);
      expect(targetEvents).toEqual([
        {
          fromStatus: "pending",
          toStatus: "not_needed",
          source: "agent",
          actorSessionId: finalized.session.id,
        },
      ]);
      const guardEvents = database
        .prepare("SELECT COUNT(*) AS count FROM outstanding_item_events WHERE item_id = ? AND to_status = 'not_needed'")
        .get(guard.id) as { count: number };
      expect(guardEvents.count).toBe(0);

      const duplicate = await callJson<{ duplicate: boolean }>(client, "work_finalize_session", replacementPayload);
      expect(duplicate.duplicate).toBe(true);
      const eventsAfterDuplicate = database
        .prepare("SELECT COUNT(*) AS count FROM outstanding_item_events WHERE item_id = ? AND actor_session_id = ?")
        .get(replaced.id, finalized.session.id) as { count: number };
      expect(eventsAfterDuplicate.count).toBe(1);
    } finally {
      database.close();
    }
  }, 15_000);

  it("accepts at most 200 superseded outstanding item ids in the MCP schema", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Superseded item schema boundary", root);
    store.updateProject(project.id, { status: "tracked" });
    const maximumIds = Array.from({ length: 200 }, (_, index) => `missing-superseded-item-${index}`);
    const accepted = await callJson<{
      outcome: string;
      unresolved?: { items: Array<{ list: string; code: string; index: number }>; omitted?: number };
    }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-supersede-schema-max", "Maximum superseded id list"),
      changedFiles: [],
      workSummary: {
        outcomes: ["Checked the synthetic MCP input boundary."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["Replace the synthetic boundary check."],
      },
      supersededOutstandingItemIds: maximumIds,
    });
    expect(accepted.outcome).toBe("finalized");
    expect(
      accepted.unresolved?.items.every(
        (item) => item.list === "supersededOutstandingItemIds" && item.code === "not_found",
      ),
    ).toBe(true);
    expect((accepted.unresolved?.items.length ?? 0) + (accepted.unresolved?.omitted ?? 0)).toBe(maximumIds.length);
    expect(JSON.stringify(accepted)).not.toContain("missing-superseded-item-");

    const rejected = await callMcpOperation(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-supersede-schema-over-max", "Too many superseded ids"),
      supersededOutstandingItemIds: [...maximumIds, "missing-superseded-item-200"],
    });
    expect(rejected.isError).toBe(true);
    expect(JSON.parse((rejected.content as Array<{ text: string }>)[0]?.text ?? "{}")).toMatchObject({
      error: "Invalid finalize payload.",
    });
    expect(store.listSessions({ projectId: project.id })).toHaveLength(1);
  });

  it("lets an Agent create report and metadata requests that show up in context", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Request project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-request-001", "Needs metadata"),
      changedFiles: [],
      verification: { status: "not_run" },
      workSummary: {
        outcomes: ["Needs metadata done."],
        scope: [],
        decisions: [{ text: "MCP exposes only the pending count.", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });

    const report = await callJson<{ outcome: string; request: { id: string } }>(
      client,
      "work_request_report_synthesis",
      { projectRoot: root, period: "week" },
    );
    expect(report).toMatchObject({
      outcome: "report_synthesis_request",
      request: { scopeType: "project", projectName: "Request project" },
    });
    expect(store.getReportSynthesisRequest(report.request.id)).toMatchObject({ request: { projectId: project.id } });

    const backfill = await callJson<{ outcome: string }>(client, "work_request_metadata_backfill", {
      projectRoot: root,
    });
    expect(backfill.outcome).toBe("metadata_backfill_request");

    const context = await callJson<{
      pendingRequests: {
        reportSynthesis: Array<{ id: string }>;
        metadataBackfill: unknown[];
        agentDecisions: number;
      };
    }>(client, "work_get_context", { projectRoot: root });
    expect(context.pendingRequests.reportSynthesis.map((request) => request.id)).toEqual([report.request.id]);
    expect(context.pendingRequests.metadataBackfill).toHaveLength(1);
    expect(context.pendingRequests.agentDecisions).toBe(1);
    expect(JSON.stringify(context.pendingRequests)).not.toContain("MCP exposes only the pending count.");
    expect(await callJson(client, "work_get_session", { sessionId: finalized.session.id })).toMatchObject({
      decisions: [
        {
          text: "MCP exposes only the pending count.",
          origin: "agent_autonomous",
          reviewStatus: "pending",
        },
      ],
    });

    const otherRoot = join(root, "other");
    expect(
      await callJson(client, "work_request_report_synthesis", { projectRoot: otherRoot, period: "week" }),
    ).toMatchObject({ outcome: "skipped", projectStatus: "unregistered" });
  });

  it("pages Knowledge history per list and leaves out a complete page's completeness", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("History project", root);
    store.updateProject(project.id, { status: "tracked" });
    const recorded = await callJson<{ knowledge: { id: string } }>(client, "work_record_knowledge", {
      projectRoot: root,
      idempotencyKey: "mcp-history-knowledge",
      kind: "gotcha",
      title: "History paging rule",
      body: "Version one.",
    });
    const knowledgeId = recorded.knowledge.id;
    for (const body of ["Version two.", "Version three."])
      store.updateKnowledge({ projectRoot: root, knowledgeId, body }, "agent");

    type Page = {
      items: Array<{ id: string; action?: string }>;
      completeness?: { state: string; seen: string; nextCursor?: string };
    };
    const first = await callJson<{ outcome: string; history: Page; feedback: Page }>(
      client,
      "work_get_knowledge_history",
      { projectRoot: root, knowledgeId, limit: 2 },
    );
    expect(first.outcome).toBe("knowledge_history");
    expect(first.history.items.map((entry) => entry.action)).toEqual(["updated", "updated"]);
    expect(first.history.completeness).toMatchObject({ state: "partial", nextCursor: expect.any(String) });
    expect(first.feedback).toEqual({ items: [], total: 0 });
    const next = await callJson<{ outcome: string; list: string } & Page>(client, "work_get_knowledge_history", {
      projectRoot: root,
      knowledgeId,
      limit: 2,
      cursor: first.history.completeness!.nextCursor,
    });
    expect(next).toMatchObject({ outcome: "knowledge_history_page", list: "history", items: [{ action: "created" }] });
    expect(next.completeness).toBeUndefined();
  });

  it("recalls Sessions and Knowledge and focuses context on a task and paths", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Recall project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-recall-001", "Greenhouse humidity sensor"),
      changedFiles: ["src/sensors/humidity.ts"],
    });
    await callJson(client, "work_record_knowledge", {
      projectRoot: root,
      idempotencyKey: "mcp-recall-knowledge",
      kind: "gotcha",
      title: "Humidity sensor drifts after restart",
      body: "Recalibrate before reading.",
    });

    const recall = await callJson<{
      outcome: string;
      confidence: string;
      hits: Array<{ type: string; id: string }>;
    }>(client, "work_recall", { q: "humidity sensor", projectRoot: root });
    expect(recall.outcome).toBe("recall");
    expect(recall.confidence).toBe("high");
    expect(recall.hits.map((hit) => hit.type).sort()).toEqual(["knowledge", "session"]);

    const byPath = await callJson<{
      confidence: string;
      hits: Array<{ id: string; matchedPaths?: string[] }>;
    }>(client, "work_recall", { paths: [join(root, "src/sensors/humidity.ts")] });
    expect(byPath.confidence).toBe("high");
    expect(byPath.hits[0]).toMatchObject({ id: finalized.session.id, matchedPaths: ["src/sensors/humidity.ts"] });

    const weak = await callJson<{ confidence: string; hits: unknown[] }>(client, "work_recall", {
      q: "interstellar humidity",
      projectRoot: root,
    });
    expect(weak.confidence).toBe("low");
    expect(weak.hits.length).toBeGreaterThan(0);

    const noRecallHits = await callJson<{ confidence: string; hits: unknown[] }>(client, "work_recall", {
      q: "interstellar quantum memory accelerator",
      projectRoot: root,
    });
    expect(noRecallHits).toMatchObject({ confidence: "none", hits: [] });

    const invalid = await callMcpOperation(client, "work_recall", { projectRoot: root });
    expect(invalid.isError).toBe(true);

    const pastRange = await callJson<{ confidence: string; hits: unknown[] }>(client, "work_recall", {
      q: "humidity sensor",
      projectRoot: root,
      from: "2000-01-01",
      to: "2000-01-31",
    });
    expect(pastRange.hits).toEqual([]);
    expect(pastRange.confidence).toBe("none");

    const search = await callJson<{
      outcome: string;
      confidence: string;
      hits: Array<{ id: string }>;
    }>(client, "work_search", { q: "humidity sensor", projectRoot: root });
    expect(search).toMatchObject({ outcome: "search", confidence: "high" });
    expect(search.hits[0]?.id).toBe(finalized.session.id);
    const noSearchHits = await callJson<{ confidence: string; hits: unknown[] }>(client, "work_search", {
      q: "interstellar quantum memory accelerator",
      projectRoot: root,
    });
    expect(noSearchHits).toMatchObject({ confidence: "none", hits: [] });

    const reversed = await callMcpOperation(client, "work_search", {
      q: "humidity",
      from: "2000-02-01",
      to: "2000-01-01",
    });
    expect(reversed.isError).toBe(true);

    const context = await callJson<{
      relevant?: { confidence: string; knowledge: unknown[]; sessions: Array<{ id: string }> };
    }>(client, "work_get_context", { projectRoot: root, task: "humidity drift", paths: ["src/sensors/humidity.ts"] });
    expect(context.relevant?.confidence).toBe("high");
    expect(context.relevant?.knowledge).toHaveLength(1);
    expect(context.relevant?.sessions.map((session) => session.id)).toEqual([finalized.session.id]);

    const contextMiss = await callJson<{
      relevant?: { confidence: string; knowledge: unknown[]; sessions: unknown[] };
    }>(client, "work_get_context", { projectRoot: root, task: "interstellar quantum memory accelerator" });
    expect(contextMiss.relevant).toMatchObject({ confidence: "none", knowledge: [], sessions: [] });
  });

  it("uses search hit ids to read full sources and directs unsupported answers to 資料不足", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Fictional Source Desk", root);
    store.updateProject(project.id, { status: "tracked" });
    const unsupported = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-answerability-unsupported", "Amber battery shutdown check"),
      summary: "The amber battery was checked before scheduled shutdown, but no threshold value was captured.",
    });
    const supported = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-answerability-supported", "Bracken valve timing note"),
      summary: "After priming the fictional valve, wait twelve minutes before opening the outlet.",
    });

    const unsupportedRecall = await callJson<{
      confidence: string;
      hits: Array<{ id: string; type: string; excerpt: string }>;
    }>(client, "work_recall", {
      q: "amber battery temperature shutdown threshold",
      projectRoot: root,
    });
    expect(unsupportedRecall.confidence).toBe("high");
    expect(unsupportedRecall.hits[0]).toMatchObject({ id: unsupported.session.id, type: "session" });

    const unsupportedSource = await callJson<{ session: { id: string; summary: string } }>(client, "work_get_session", {
      sessionId: unsupportedRecall.hits[0]!.id,
    });
    expect(unsupportedSource.session).toMatchObject({ id: unsupported.session.id });
    expect(unsupportedSource.session.summary).toContain("no threshold value was captured");
    expect(unsupportedSource.session.summary).not.toMatch(/\d+\s*(?:°?C|degrees)/u);

    const lowConfidenceSearch = await callJson<{ confidence: string; hits: Array<{ id: string }> }>(
      client,
      "work_search",
      { q: "bracken cadence", projectRoot: root },
    );
    expect(lowConfidenceSearch.confidence).toBe("low");
    expect(lowConfidenceSearch.hits[0]?.id).toBe(supported.session.id);
    const supportedSource = await callJson<{ session: { id: string; summary: string } }>(client, "work_get_session", {
      sessionId: lowConfidenceSearch.hits[0]!.id,
    });
    expect(supportedSource.session.summary).toContain("wait twelve minutes");

    const context = await callJson<{
      relevant?: { confidence: string; sessions: Array<{ id: string }> };
      omitted?: Array<{ readWith: string }>;
    }>(client, "work_get_context", { projectRoot: root, task: "bracken cadence" });
    expect(context.relevant?.confidence).toBe("low");
    expect(context.relevant?.sessions[0]?.id).toBe(supported.session.id);

    const contracts = await getToolContractCatalog(client);
    for (const operation of ["work_recall", "work_search", "work_get_context"]) {
      const contract = contracts.sections.get(operation);
      expect(contract).toContain("work_get_session");
      expect(contract).toContain("資料不足");
    }
    expect(contracts.sections.get("work_get_context")).toContain("readWith");
  });

  it("voids and restores a Session and evidence through MCP", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Void project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{ session: { id: string } }>(
      client,
      "work_finalize_session",
      finalizePayload(root, "mcp-void-001", "Test record"),
    );
    const sessionId = finalized.session.id;

    const missingReason = await callMcpOperation(client, "work_void_session", { sessionId });
    expect(missingReason.isError).toBe(true);

    const voided = await callJson<{ session: { voidedAt: string } }>(client, "work_void_session", {
      sessionId,
      reason: "Recorded while testing the setup.",
    });
    expect(voided).toMatchObject({ outcome: "session_void_updated", duplicate: false, session: { id: sessionId } });
    expect(store.getSessionById(sessionId)?.voided).toEqual({
      at: voided.session.voidedAt,
      reason: "Recorded while testing the setup.",
    });
    expect(await callJson(client, "work_list_sessions", { projectRoot: root })).toMatchObject({ items: [] });
    expect(await callJson(client, "work_list_sessions", { projectRoot: root, voided: "only" })).toMatchObject({
      items: [{ id: sessionId }],
    });
    expect(await callJson(client, "work_void_session", { sessionId, voided: false })).toMatchObject({
      outcome: "session_void_updated",
      duplicate: false,
    });

    const evidence = await callJson<{ evidence: { id: string } }>(client, "work_attach_evidence", {
      sessionId,
      kind: "command",
      reference: "pnpm test",
    });
    const wrong = await callJson<{ evidence: { voidedAt: string } }>(client, "work_void_evidence", {
      evidenceId: evidence.evidence.id,
      reason: "Wrong command.",
    });
    expect(wrong).toMatchObject({ outcome: "evidence_void_updated", evidence: { id: evidence.evidence.id } });
    expect(store.getSessionDetail(sessionId)?.evidence).toMatchObject([
      { id: evidence.evidence.id, voided: { at: wrong.evidence.voidedAt, reason: "Wrong command." } },
    ]);
  });

  it("corrects a Session title through MCP but never offers permanent deletion", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Title project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{ session: { id: string } }>(
      client,
      "work_finalize_session",
      finalizePayload(root, "mcp-title-001", "Misleading title"),
    );
    const sessionId = finalized.session.id;

    expect(await operationAnnotations(client, "work_update_session_title")).toMatchObject({
      destructiveHint: true,
      idempotentHint: true,
    });
    const renamed = await callJson(client, "work_update_session_title", { sessionId, title: "Accurate title" });
    expect(renamed).toMatchObject({
      outcome: "title_updated",
      duplicate: false,
      previousTitle: "Misleading title",
      session: { id: sessionId },
    });
    expect(renamed).not.toHaveProperty("title");
    expect(renamed).not.toHaveProperty("session.title");
    expect(store.getSessionDetail(sessionId)?.session.title).toBe("Accurate title");
    expect(await callJson(client, "work_update_session_title", { sessionId, title: "Accurate title" })).toMatchObject({
      outcome: "title_updated",
      duplicate: true,
    });

    const { dispatchers } = await getToolContractCatalog(client);
    expect([...dispatchers.keys()].filter((operation) => /delete/i.test(operation))).toEqual([]);
  });

  it("links Sessions at finalize and through work_link_sessions", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Link project", root);
    store.updateProject(project.id, { status: "tracked" });
    const plan = await callJson<{ session: { id: string } }>(
      client,
      "work_finalize_session",
      finalizePayload(root, "mcp-link-plan", "Plan"),
    );
    const build = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-link-build", "Build"),
      parentSessionId: plan.session.id,
    });
    expect(build).not.toHaveProperty("unresolved");
    expect(await callJson(client, "work_get_session", { sessionId: plan.session.id })).toMatchObject({
      links: { items: [{ sessionId: build.session.id, relation: "continued_by" }] },
    });

    // The planning Session is linked again from its side with no relation: the implementation still continues it.
    expect(
      await callJson(client, "work_link_sessions", {
        sessionId: plan.session.id,
        relatedSessionId: build.session.id,
      }),
    ).toMatchObject({ outcome: "session_link_updated", duplicate: true, relation: "continued_by", links: 1 });

    expect(
      await callJson(client, "work_link_sessions", {
        sessionId: build.session.id,
        relatedSessionId: plan.session.id,
        linked: false,
      }),
    ).toMatchObject({ outcome: "session_link_updated", duplicate: false, links: 0 });
    expect(store.getSessionDetail(build.session.id)?.links.items).toEqual([]);
  });

  it("closes verified items through work_resolve_outstanding_items and reports continued items and rewording", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Resolve project", root);
    store.updateProject(project.id, { status: "tracked" });
    const source = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-resolve-source", "Source"),
      completedAt: "2026-01-01T10:00:00.000Z",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["PR #12 尚未合併", "Rotate signing certificate"],
      },
    });
    const actor = await callJson<{
      session: { id: string };
      continued?: { items: Array<{ id: string; sourceSessionId: string }> };
    }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-resolve-actor", "Actor"),
      completedAt: "2026-01-02T10:00:00.000Z",
      parentSessionId: source.session.id,
    });
    expect(actor.continued?.items).toHaveLength(2);
    expect(actor.continued?.items.every((entry) => entry.sourceSessionId === source.session.id)).toBe(true);
    // The receipt carries ids only; the text is read back with work_list_outstanding_items.
    const listedPending = await callJson<{ items: Array<{ id: string; text: string }> }>(
      client,
      "work_list_outstanding_items",
      { projectRoot: root, status: "pending" },
    );
    const item = listedPending.items.find((entry) => entry.text === "PR #12 尚未合併");
    expect(item).toBeDefined();
    expect(actor.continued?.items.map((entry) => entry.id)).toContain(item?.id);

    const resolved = await callJson(client, "work_resolve_outstanding_items", {
      sessionId: actor.session.id,
      resolvedOutstandingItemIds: [item?.id],
    });
    expect(resolved).toMatchObject({
      outcome: "outstanding_items_resolved",
      resolved: 1,
      superseded: 0,
      alreadyApplied: 0,
    });
    expect(resolved).not.toHaveProperty("unchanged");
    expect(store.listOutstandingItems({ status: "completed", pageSize: 10 })).toMatchObject({
      items: [expect.objectContaining({ id: item?.id })],
    });
    expect(
      await callJson(client, "work_resolve_outstanding_items", {
        sessionId: actor.session.id,
        resolvedOutstandingItemIds: [item?.id],
      }),
    ).toMatchObject({ duplicate: true, resolved: 0, alreadyApplied: 1 });
    expect(await operationAnnotations(client, "work_resolve_outstanding_items")).toMatchObject({
      destructiveHint: true,
      idempotentHint: true,
    });
    expect(
      await callJson(client, "work_update_session_work_summary", {
        sessionId: source.session.id,
        idempotencyKey: "mcp-reword-1",
        mode: "patch",
        workSummary: { nextSteps: ["Rotate the signing certificate before release"] },
      }),
    ).toMatchObject({ outstandingItems: { created: 0, retained: 0, reworded: 1, notNeeded: 0 } });
  });

  it("lets an Agent propose Knowledge candidates but not accept them", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Candidate project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{ session: { id: string } }>(
      client,
      "work_finalize_session",
      finalizePayload(root, "mcp-candidate-001", "Source"),
    );

    const request = await callJson<{ outcome: string; request: { id: string } }>(
      client,
      "work_request_knowledge_candidates",
      { projectRoot: root },
    );
    expect(request.outcome).toBe("knowledge_candidate_request");
    expect(await callJson(client, "work_get_knowledge_candidate_context", { projectRoot: root })).toMatchObject({
      outcome: "knowledge_candidate_context",
      sessions: [{ id: finalized.session.id }],
    });
    expect(
      await callJson(client, "work_submit_knowledge_candidates", {
        requestId: request.request.id,
        candidates: [
          {
            sourceSessionId: finalized.session.id,
            kind: "pattern",
            title: "Proposed pattern",
            body: "Body.",
            rationale: "Stated in the Session outcomes.",
          },
        ],
      }),
    ).toMatchObject({ outcome: "knowledge_candidates_submitted", candidates: { 0: { status: "proposed" } } });

    const catalog = await getToolContractCatalog(client);
    expect([...catalog.sections.keys()].some((operation) => /accept|decide/.test(operation))).toBe(false);
    expect(catalog.sections.get("work_submit_knowledge_candidates")).toContain(
      "work_get_knowledge_candidate_context(next.requestId)",
    );
    expect(catalog.sections.get("work_request_knowledge_candidates")).not.toContain("newest first");
  });

  it("runs an Agent review from request to verdicts and lists the Knowledge pages to update", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Review project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-review-001", "Source"),
      workSummary: {
        outcomes: ["Source done."],
        scope: [],
        decisions: [
          { text: "Keep the retry budget at three attempts", origin: "agent_autonomous" },
          { text: "Cache parsed manifests per run", origin: "agent_autonomous" },
        ],
        verification: [],
        nextSteps: [],
      },
    });
    await callJson(client, "work_request_knowledge_page_update", { projectRoot: root, slug: "pitfalls" });
    const catalog = await getToolContractCatalog(client);
    expect(catalog.dispatchers.get("work_request_agent_review")).toBe("work_write_idempotent");
    expect(catalog.dispatchers.get("work_get_agent_review_context")).toBe("work_write_idempotent");
    expect(catalog.dispatchers.get("work_submit_agent_review_verdicts")).toBe("work_write_overwrite");

    const request = await callJson<{ outcome: string; request: { id: string; status: string; itemCount: number } }>(
      client,
      "work_request_agent_review",
      { projectRoot: root, idempotencyKey: "mcp-review-request" },
    );
    expect(request).toMatchObject({ outcome: "agent_review_request", request: { status: "pending", itemCount: 2 } });
    expect(
      await callJson(client, "work_request_agent_review", { projectRoot: root, idempotencyKey: "mcp-review-again" }),
    ).toMatchObject({ outcome: "agent_review_request", duplicate: true, request: { id: request.request.id } });

    const context = await callJson<{
      outcome: string;
      request: { status: string };
      items: Array<{ itemKind: string; id: string; text?: string; state: string; seen: string }>;
    }>(client, "work_get_agent_review_context", { projectRoot: root });
    expect(context).toMatchObject({ outcome: "agent_review_context", request: { status: "processing" } });
    expect(context.items.map((item) => [item.itemKind, item.state])).toEqual([
      ["decision", "open"],
      ["decision", "open"],
    ]);
    const [kept, cached] = context.items;

    const verdicts = {
      requestId: request.request.id,
      idempotencyKey: "mcp-review-verdicts",
      verdicts: [
        {
          itemKind: "decision",
          itemId: kept!.id,
          seen: kept!.seen,
          verdict: "confirm",
          reason: `The Session ${finalized.session.id} outcomes state the budget was verified.`,
        },
      ],
    };
    expect(await callJson(client, "work_submit_agent_review_verdicts", verdicts)).toMatchObject({
      outcome: "agent_review_verdicts_submitted",
      duplicate: false,
      results: { applied: [0] },
      request: { status: "processing", appliedCount: 1, openCount: 1 },
    });
    expect(await callJson(client, "work_submit_agent_review_verdicts", verdicts)).toMatchObject({
      outcome: "agent_review_verdicts_submitted",
      duplicate: true,
    });

    for (let index = 0; index < 12; index += 1) {
      await callJson(client, "work_request_knowledge_page_update", {
        projectRoot: root,
        slug: `page-${index}`,
        title: `Page ${index}`,
        question: "What holds?",
      });
    }
    buildProjections(store);
    const completed = await callJson<{ completion?: { knowledgePages: Record<string, string[]> } }>(
      client,
      "work_submit_agent_review_verdicts",
      {
        requestId: request.request.id,
        idempotencyKey: "mcp-review-complete",
        verdicts: [
          {
            itemKind: "decision",
            itemId: cached!.id,
            seen: cached!.seen,
            verdict: "reject",
            reason: "Contradicted by later work.",
          },
        ],
        complete: true,
      },
    );
    expect(completed).toMatchObject({ request: { status: "completed", openCount: 0 } });
    const listed = Object.values(completed.completion?.knowledgePages ?? {}).flat();
    expect(listed).toContain("pitfalls");
    expect(listed).toHaveLength(12);
    expect(completed.completion).toMatchObject({
      total: 13,
      morePagesWaiting: 1,
      completeness: {
        state: "partial",
        reason: "scan_window",
        unresumable: { window: "agentReview.completionPages", examined: 12, limit: 12 },
      },
    });
  });

  describe("Agent review of Knowledge in doubt", () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    async function knowledgeInDoubt(names: string[]) {
      const { client, store, root } = await connect();
      const project = store.addProject("Orchard project", root);
      store.updateProject(project.id, { status: "tracked" });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.UTC(2030, 0, 1));
      const tick = () => vi.setSystemTime(Date.now() + 60_000);
      const ids = new Map<string, string>();
      for (const name of names) {
        tick();
        const recorded = store.recordKnowledge(
          {
            projectRoot: root,
            idempotencyKey: `mcp-knowledge-${name}`,
            kind: "gotcha",
            title: `Orchard ${name}`,
            body: `Orchard ${name} body.`,
            appliesTo: [`src/${name}/**`],
          },
          "agent",
        );
        if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
        ids.set(name, recorded.knowledge.id);
      }
      tick();
      await callJson(client, "work_finalize_session", {
        ...finalizePayload(root, "mcp-knowledge-later", "Later orchard work"),
        changedFiles: names.map((name) => `src/${name}/file.ts`),
      });
      tick();
      buildProjections(store);
      const request = await callJson<{ outcome: string; request: { id: string; knowledgeCount: number } }>(
        client,
        "work_request_agent_review",
        { projectRoot: root, idempotencyKey: "mcp-knowledge-request" },
      );
      const status = (id: string) => {
        for (const state of ["active", "archived"] as const) {
          const result = store.searchKnowledge({ projectRoot: root, status: state, limit: 100 });
          const found = result.outcome === "knowledge" ? result.items.find((item) => item.id === id) : undefined;
          if (found) return found;
        }
        throw new Error("Expected the Knowledge.");
      };
      return { client, store, root, ids, request, status, tick };
    }

    it("runs confirm, archive and supersede verdicts through context and submission", async () => {
      const { client, root, ids, request, status } = await knowledgeInDoubt(["hives", "bees", "wax"]);
      expect(request).toMatchObject({ outcome: "agent_review_request", request: { knowledgeCount: 3 } });

      const context = await callJson<{
        items: Array<{
          itemKind: string;
          id: string;
          state: string;
          seen: string;
          title: string;
          doubt: { possiblyStale?: { sessionCount: number } };
          laterSessions?: Array<{ title: string; paths: string[] }>;
          createdAt: string;
        }>;
      }>(client, "work_get_agent_review_context", { projectRoot: root });
      expect(context.items.map((item) => [item.itemKind, item.id, item.state])).toEqual(
        ["hives", "bees", "wax"].map((name) => ["knowledge", ids.get(name), "open"]),
      );
      expect(context.items[0]).toMatchObject({
        title: "Orchard hives",
        doubt: { possiblyStale: { sessionCount: 1 } },
        laterSessions: [{ title: "Later orchard work", paths: ["src/hives/file.ts"] }],
      });
      expect(context.items[0]!.createdAt).toBeTruthy();

      const seen = (name: string) => context.items.find((item) => item.id === ids.get(name))!.seen;
      const submitted = await callJson<{
        results: Record<string, number[]>;
        knowledgeIds: Record<string, string>;
        request: { status: string; appliedCount: number; openCount: number };
      }>(client, "work_submit_agent_review_verdicts", {
        requestId: request.request.id,
        idempotencyKey: "mcp-knowledge-verdicts",
        verdicts: [
          {
            itemKind: "knowledge",
            itemId: ids.get("hives"),
            seen: seen("hives"),
            verdict: "confirm",
            reason: "The current hive code still matches the Knowledge.",
          },
          {
            itemKind: "knowledge",
            itemId: ids.get("bees"),
            seen: seen("bees"),
            verdict: "archive",
            reason: "The later Session removed the bee handling this described.",
          },
          {
            itemKind: "knowledge",
            itemId: ids.get("wax"),
            seen: seen("wax"),
            verdict: "supersede",
            reason: "The later Session changed how wax is handled.",
            knowledge: { title: "Orchard wax now", body: "Wax is handled in the new module." },
          },
        ],
      });
      expect(submitted.results).toEqual({ applied: [0, 1, 2] });
      expect(submitted.knowledgeIds).toEqual({ 2: expect.any(String) });
      expect(submitted.request).toMatchObject({ status: "completed", appliedCount: 3, openCount: 0 });

      expect(status(ids.get("hives")!)).toMatchObject({ status: "active", lastConfirmedAt: expect.any(String) });
      expect(status(ids.get("bees")!).status).toBe("archived");
      expect(status(ids.get("wax")!).status).toBe("archived");
      expect(status(submitted.knowledgeIds[2]!)).toMatchObject({
        status: "active",
        kind: "gotcha",
        title: "Orchard wax now",
        appliesTo: ["src/wax/**"],
      });
    });

    it("keeps a Knowledge item open when its write is refused and applies it when resubmitted", async () => {
      const { client, root, ids, request, status } = await knowledgeInDoubt(["hives"]);
      const context = await callJson<{ items: Array<{ seen: string }> }>(client, "work_get_agent_review_context", {
        projectRoot: root,
      });
      const supersede = {
        itemKind: "knowledge",
        itemId: ids.get("hives"),
        seen: context.items[0]!.seen,
        verdict: "supersede",
        reason: "The later Session changed how hives are handled.",
        knowledge: { title: "Orchard hives now", body: "Hives are handled in the new module." },
      };
      vi.spyOn(KnowledgeService.prototype, "recordKnowledge").mockReturnValueOnce(
        refusal({ projectStatus: "tracked", reason: "Recording is off." }, { projectRoot: root }),
      );

      const refused = await callJson<{
        results: Record<string, number[]>;
        knowledgeOutcome: Record<string, number[]>;
        knowledgeReason: Record<string, number[]>;
        request: { status: string; openCount: number };
      }>(client, "work_submit_agent_review_verdicts", {
        requestId: request.request.id,
        idempotencyKey: "mcp-knowledge-refused",
        verdicts: [supersede],
      });
      expect(refused.results).toEqual({ knowledge_rejected: [0] });
      expect(refused.knowledgeOutcome).toEqual({ skipped: [0] });
      // A sentence of the policy gate, not a code: `skipped` above is what says why.
      expect(refused.knowledgeReason).toEqual({ other: [0] });
      expect(refused.request).toMatchObject({ openCount: 1 });
      expect(status(ids.get("hives")!).status).toBe("active");

      const applied = await callJson<{ results: Record<string, number[]>; request: { status: string } }>(
        client,
        "work_submit_agent_review_verdicts",
        { requestId: request.request.id, idempotencyKey: "mcp-knowledge-resubmitted", verdicts: [supersede] },
      );
      expect(applied.results).toEqual({ applied: [0] });
      expect(applied.request.status).toBe("completed");
      expect(status(ids.get("hives")!).status).toBe("archived");
    });

    it("advertises the Knowledge verdicts in the submit contract", async () => {
      const { client } = await connect();
      const contract = await getToolContractCatalog(client);
      const section = contract.sections.get("work_submit_agent_review_verdicts") ?? "";
      expect(section).toContain('"knowledge"');
      for (const verdict of ["confirm", "archive", "supersede"]) expect(section).toContain(`"${verdict}"`);
      expect(section).toContain("knowledge is only allowed with supersede");
      const guide = (
        await client.readResource({
          uri: "work-intelligence://agent/work-intelligence/references/agent-review.md",
        })
      ).contents as Array<{ text?: string }>;
      expect(guide[0]?.text).toContain("Never archive only because related files changed");
    });
  });

  it("refuses an Agent review for an untracked project and when no request is open", async () => {
    const { client, store, root } = await connect();
    expect(
      await callJson(client, "work_request_agent_review", {
        projectRoot: root,
        idempotencyKey: "mcp-review-untracked",
      }),
    ).toMatchObject({ outcome: "skipped" });

    const project = store.addProject("Quiet project", root);
    store.updateProject(project.id, { status: "tracked" });
    expect(await callJson(client, "work_get_agent_review_context", { projectRoot: root })).toMatchObject({
      outcome: expect.stringMatching(/^(not_found|rejected)$/),
    });
    expect(
      await callJson(client, "work_request_agent_review", { projectRoot: root, idempotencyKey: "mcp-review-empty" }),
    ).toMatchObject({ outcome: "agent_review_not_needed" });
    expect(await callMcpOperation(client, "work_get_agent_review_context", {})).toMatchObject({ isError: true });
  });

  it("lets an Agent rewrite a standing Knowledge page with cited Sessions, without a delete tool", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Page project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{ session: { id: string } }>(
      client,
      "work_finalize_session",
      finalizePayload(root, "mcp-page-001", "Source"),
    );

    expect(
      await callJson(client, "work_request_knowledge_page_update", { projectRoot: root, slug: "pitfalls" }),
    ).toMatchObject({
      outcome: "knowledge_page_update_requested",
      page: { slug: "pitfalls", status: "empty" },
    });
    expect(await callJson(client, "work_get_context", { projectRoot: root })).toMatchObject({
      pendingRequests: { knowledgePages: [{ slug: "pitfalls", updateRequested: true }] },
    });
    const pageContext = await callJson<{ reviewToken: string }>(client, "work_get_knowledge_page_context", {
      projectRoot: root,
      slug: "pitfalls",
    });
    expect(pageContext).toMatchObject({
      outcome: "knowledge_page_context",
      sessions: [{ id: finalized.session.id }],
    });
    const section = { heading: "Build", content: "Run the build first.", sourceSessionIds: [] as string[] };
    const invalid = await callMcpOperation(client, "work_save_knowledge_page", {
      projectRoot: root,
      slug: "pitfalls",
      idempotencyKey: "page-1",
      sections: [section],
    });
    expect(invalid.isError).toBe(true);
    expect(
      await callJson(client, "work_save_knowledge_page", {
        projectRoot: root,
        slug: "pitfalls",
        idempotencyKey: "page-1",
        sections: [{ ...section, sourceSessionIds: [finalized.session.id] }],
        reviewToken: pageContext.reviewToken,
      }),
    ).toMatchObject({ outcome: "knowledge_page_saved", page: { version: 1, status: "fresh" } });
    const written = await callJson<{ reviewToken: string }>(client, "work_get_knowledge_page_context", {
      projectRoot: root,
      slug: "pitfalls",
    });
    expect(
      await callJson(client, "work_mark_knowledge_page_checked", {
        projectRoot: root,
        slug: "pitfalls",
        throughSessionId: finalized.session.id,
        reviewToken: written.reviewToken,
      }),
    ).toMatchObject({
      outcome: "knowledge_page_checked",
      page: { version: 1, status: "fresh", checkedThrough: { sessionId: finalized.session.id } },
    });

    for (let index = 1; index <= 3; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
      const result = await callJson<{ next?: string[] }>(
        client,
        "work_finalize_session",
        finalizePayload(root, `mcp-page-new-${index}`, `New page data ${index}`),
      );
      if (index < 3) {
        expect(result.next ?? []).not.toContain("knowledge_page_maintenance");
      } else {
        expect(result.next).toContain("knowledge_page_maintenance");
      }
    }

    // The receipt carries the code only; the call the work_finalize_session table names shows what needs review.
    const maintenance = await callJson<{ review: string }>(client, "work_get_knowledge_page_context", {
      projectRoot: root,
      slug: "pitfalls",
      reviewOnly: true,
    });
    expect(maintenance).toMatchObject({ outcome: "knowledge_page_context" });
    expect(maintenance.review).not.toBe("none");

    expect(await operationAnnotations(client, "work_get_knowledge_page_context")).toMatchObject({ readOnlyHint: true });
    expect(await operationAnnotations(client, "work_save_knowledge_page")).toMatchObject({
      destructiveHint: false,
      idempotentHint: true,
    });
    expect(await operationAnnotations(client, "work_mark_knowledge_page_checked")).toMatchObject({
      destructiveHint: false,
      idempotentHint: true,
    });
    const catalog = await getToolContractCatalog(client);
    expect(
      [...catalog.sections.keys()].some(
        (operation) => /knowledge_page/.test(operation) && /delete|remove/.test(operation),
      ),
    ).toBe(false);
  });

  it("updates Knowledge page sections in place and answers with a compact receipt", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Section project", root);
    store.updateProject(project.id, { status: "tracked" });
    const first = await callJson<{ session: { id: string } }>(
      client,
      "work_finalize_session",
      finalizePayload(root, "mcp-section-001", "First source"),
    );
    const target = { projectRoot: root, slug: "pitfalls" };
    await callJson(client, "work_request_knowledge_page_update", target);
    const fullContext = await callJson<{ reviewToken: string }>(client, "work_get_knowledge_page_context", target);
    const cite = [first.session.id];
    await callJson(client, "work_save_knowledge_page", {
      ...target,
      idempotencyKey: "section-full",
      reviewToken: fullContext.reviewToken,
      sections: [
        { heading: "Build", content: "Run the build first.", sourceSessionIds: cite },
        { heading: "Tests", content: "Run the tests second.", sourceSessionIds: cite },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 2));
    await callJson(client, "work_finalize_session", finalizePayload(root, "mcp-section-002", "Second source"));
    await callJson(client, "work_request_knowledge_page_update", target);

    const focused = await callJson<{ reviewToken?: string; sections: Array<{ heading: string }> }>(
      client,
      "work_get_knowledge_page_context",
      { ...target, headings: ["build"] },
    );
    expect(focused.reviewToken).toEqual(expect.any(String));
    expect(focused.sections.map((section) => section.heading)).toEqual(["Build"]);

    const update = {
      ...target,
      idempotencyKey: "section-update",
      reviewToken: focused.reviewToken,
      upsertSections: [
        { heading: " build ", content: "Run the build, then the lint.", sourceSessionIds: cite },
        { heading: "Release", content: "Tag after the tests pass.", sourceSessionIds: cite },
      ],
      removeHeadings: ["Tests"],
    };
    const raw = await callMcpOperation(client, "work_save_knowledge_page", update);
    const [content] = raw.content as Array<{ type: string; text: string }>;
    const receipt = JSON.parse(content?.text ?? "null") as Record<string, unknown>;
    if (raw.structuredContent !== undefined) expect(raw.structuredContent).toEqual(receipt);
    expect(receipt).toMatchObject({
      outcome: "knowledge_page_saved",
      duplicate: false,
      page: { slug: "pitfalls", version: 2, status: "has_new_data", newSessionCount: 1 },
      sectionChanges: { replaced: [0], added: [1], removed: [0] },
    });
    expect(receipt.page).not.toHaveProperty("sections");
    expect(receipt.page).toMatchObject({ updateRequestsWaiting: 1 });
    expect(receipt).not.toHaveProperty("size");
    expect(receipt).not.toHaveProperty("splitSuggestion");
    expect(JSON.stringify(receipt)).not.toContain("sourcedThrough");

    expect(await callJson(client, "work_save_knowledge_page", update)).toMatchObject({
      duplicate: true,
      sectionChanges: { replaced: [0], added: [1], removed: [0] },
    });
    expect(
      await callJson(client, "work_save_knowledge_page", {
        ...update,
        upsertSections: [{ heading: "Release", content: "Different.", sourceSessionIds: cite }],
      }),
    ).toMatchObject({ outcome: "idempotency_conflict" });
    expect(
      await callJson(client, "work_save_knowledge_page", {
        ...target,
        idempotencyKey: "section-missing",
        reviewToken: focused.reviewToken,
        removeHeadings: ["Nope"],
      }),
    ).toMatchObject({ outcome: "version_conflict" });

    const fresh = await callJson<{ reviewToken: string }>(client, "work_get_knowledge_page_context", {
      ...target,
      headings: ["Build"],
    });
    expect(
      await callJson(client, "work_save_knowledge_page", {
        ...target,
        idempotencyKey: "section-missing-2",
        reviewToken: fresh.reviewToken,
        removeHeadings: ["Nope"],
      }),
    ).toMatchObject({ outcome: "section_not_found", missing: { removeHeadings: [0] } });

    type ContextBody = {
      page: { sections?: Array<Record<string, unknown>> };
      sections?: Array<Record<string, unknown>>;
    };
    const fullAfter = await callJson<ContextBody>(client, "work_get_knowledge_page_context", target);
    const focusedAfter = await callJson<ContextBody>(client, "work_get_knowledge_page_context", {
      ...target,
      query: "build",
    });
    for (const body of [fullAfter, focusedAfter]) {
      const sections = [...(body.page.sections ?? []), ...(body.sections ?? [])];
      expect(sections.length).toBeGreaterThan(0);
      for (const section of sections) expect(section).not.toHaveProperty("sourcedThrough");
    }
  });

  it("suggests moving sections to a custom page once a section update brings the page near its limits", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Split project", root);
    store.updateProject(project.id, { status: "tracked" });
    const source = await callJson<{ session: { id: string } }>(
      client,
      "work_finalize_session",
      finalizePayload(root, "mcp-split-001", "Split source"),
    );
    const target = { projectRoot: root, slug: "architecture" };
    const section = (heading: string, chars: number) => ({
      heading,
      content: `${heading}.`.padEnd(chars, "."),
      sourceSessionIds: [source.session.id],
    });
    await callJson(client, "work_request_knowledge_page_update", target);
    const read = await callJson<{ reviewToken: string }>(client, "work_get_knowledge_page_context", target);
    await callJson(client, "work_save_knowledge_page", {
      ...target,
      idempotencyKey: "split-full",
      reviewToken: read.reviewToken,
      sections: [section("Lamp", 3_500), section("Tides", 3_000)],
    });
    const focused = await callJson<{ reviewToken: string }>(client, "work_get_knowledge_page_context", {
      ...target,
      headings: ["Lamp"],
    });
    expect(focused).not.toHaveProperty("splitSuggestion");

    const receipt = await callJson<Record<string, unknown>>(client, "work_save_knowledge_page", {
      ...target,
      idempotencyKey: "split-update",
      reviewToken: focused.reviewToken,
      upsertSections: [section("Fog signals", 900)],
    });
    const suggestion = {
      size: { sectionCount: 3, maxSections: 12, contentChars: 7_400, maxContentChars: 8_000 },
      splitSuggestion: {
        near: ["content"],
        headings: ["Lamp", "Tides"],
        splitWith: expect.stringContaining("work_request_knowledge_page_update"),
      },
    };
    expect(receipt).toMatchObject({ outcome: "knowledge_page_saved", sectionChanges: { added: [0] } });
    expect(receipt).toMatchObject({ size: suggestion.size, splitSuggestion: { near: ["content"], headings: 2 } });
    expect(receipt.page).not.toHaveProperty("sections");
    for (const query of [{}, { query: "fog" }, { reviewOnly: true }]) {
      expect(await callJson(client, "work_get_knowledge_page_context", { ...target, ...query })).toMatchObject(
        suggestion,
      );
    }
  });

  it("tells the Agent that an emptied custom page can be deleted in the Web UI, never on a default page", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Empty page project", root);
    store.updateProject(project.id, { status: "tracked" });
    const emptySave = async (target: Record<string, string>, idempotencyKey: string) => {
      await callJson(client, "work_request_knowledge_page_update", target);
      const page = { projectRoot: root, slug: target.slug };
      const read = await callJson<{ reviewToken: string }>(client, "work_get_knowledge_page_context", page);
      await callJson(client, "work_save_knowledge_page", {
        ...page,
        idempotencyKey,
        reviewToken: read.reviewToken,
        sections: [{ heading: "Moorings", content: "資料不足", sourceSessionIds: [] }],
      });
      return callJson<Record<string, unknown>>(client, "work_get_knowledge_page_context", page);
    };

    const custom = await emptySave(
      { projectRoot: root, slug: "harbour-moorings", title: "Harbour moorings", question: "Where do boats moor?" },
      "empty-custom",
    );
    const builtIn = await emptySave({ projectRoot: root, slug: "pitfalls" }, "empty-default");

    expect(custom.emptyPageHint).toEqual(expect.stringContaining("delete it in the Web UI"));
    expect(builtIn).not.toHaveProperty("emptyPageHint");
  });

  it("answers the update requests a read showed, by a save or a check, and no later one", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Request project", root);
    store.updateProject(project.id, { status: "tracked" });
    const target = { projectRoot: root, slug: "pitfalls" };
    type Read = { reviewToken: string; page: { updateRequests?: Array<{ id: string }> } };
    const ask = () => callJson(client, "work_request_knowledge_page_update", target);
    const read = () => callJson<Read>(client, "work_get_knowledge_page_context", target);
    const ids = ({ page }: Read) => (page.updateRequests ?? []).map(({ id }) => id);
    const save = (key: string, token?: string) =>
      callJson(client, "work_save_knowledge_page", {
        ...target,
        idempotencyKey: key,
        ...(token === undefined ? {} : { reviewToken: token }),
        sections: [{ heading: "Moorings", content: "資料不足", sourceSessionIds: [] }],
      });

    await ask();
    await ask();
    const first = await read();
    expect(ids(first)).toHaveLength(2);
    await ask();
    await save("requests-1", first.reviewToken);
    const second = await read();
    expect(ids(second)).toHaveLength(1);
    expect(ids(first)).not.toContain(ids(second)[0]);

    expect(await save("requests-2")).toMatchObject({ warnings: ["missing_review_token"] });
    const third = await read();
    expect(ids(third)).toEqual(ids(second));
    await callJson(client, "work_mark_knowledge_page_checked", { ...target, reviewToken: third.reviewToken });
    expect((await read()).page).not.toHaveProperty("updateRequests");
  });

  it("orders page-limit guidance as cleanup first, then a custom page, and offers Agents no page deletion", async () => {
    const { client } = await connect();
    const catalog = await getToolContractCatalog(client);
    const save = catalog.sections.get("work_save_knowledge_page") ?? "";
    const read = catalog.sections.get("work_get_knowledge_page_context") ?? "";

    for (const contract of [save, read].map((text) => text.toLowerCase())) {
      const cleanup = contract.indexOf("remove what no longer answers the page question");
      expect(cleanup).toBeGreaterThan(-1);
      expect(cleanup).toBeLessThan(contract.indexOf("custom page", cleanup));
    }
    expect(save).toContain("first remove what no longer answers the page question");
    expect(save).toContain("never shorten or merge still-true text");
    expect(save).toContain("emptyPageHint");
    expect([...catalog.dispatchers.keys()].filter((operation) => /delete/.test(operation))).toEqual([]);
  });

  it("rejects a section update that mixes sections or lacks a reviewToken", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Section input project", root);
    store.updateProject(project.id, { status: "tracked" });
    const section = { heading: "Build", content: "Run it.", sourceSessionIds: [] as string[] };
    const base = { projectRoot: root, slug: "pitfalls", idempotencyKey: "section-invalid" };

    const mixed = await callMcpOperation(client, "work_save_knowledge_page", {
      ...base,
      reviewToken: "token",
      sections: [section],
      upsertSections: [section],
    });
    expect(mixed.isError).toBe(true);
    const noToken = await callMcpOperation(client, "work_save_knowledge_page", {
      ...base,
      upsertSections: [{ ...section, content: "資料不足" }],
    });
    expect(noToken.isError).toBe(true);
  });

  it("reads only the Knowledge page sections that need review and rejects it with a focused read", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Review-only project", root);
    store.updateProject(project.id, { status: "tracked" });
    const build = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-review-only-001", "Build source"),
      changedFiles: ["src/build.ts"],
    });
    const others: Array<{ session: { id: string } }> = [];
    for (const [index, topic] of ["Release", "Testing"].entries()) {
      others.push(
        await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
          ...finalizePayload(root, `mcp-review-only-other-${index}`, `${topic} source`),
          changedFiles: [`docs/${topic.toLowerCase()}.md`],
        }),
      );
    }
    const target = { projectRoot: root, slug: "pitfalls" };
    await callJson(client, "work_request_knowledge_page_update", target);
    const fullContext = await callJson<{ reviewToken: string }>(client, "work_get_knowledge_page_context", target);
    await callJson(client, "work_save_knowledge_page", {
      ...target,
      idempotencyKey: "review-only-full",
      reviewToken: fullContext.reviewToken,
      sections: [
        { heading: "Build", content: "Run the build first.", sourceSessionIds: [build.session.id] },
        { heading: "Deploy", content: "資料不足", sourceSessionIds: [] },
        ...["Release", "Testing"].map((heading, index) => ({
          heading,
          content: `${heading}: ${"Follow the recorded checklist and keep the fictional notes short. ".repeat(6)}`,
          sourceSessionIds: [others[index]!.session.id],
        })),
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 2));
    const later = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-review-only-002", "Build follow-up"),
      changedFiles: ["src/build.ts"],
    });

    const review = await callJson<{
      review: string;
      sections: Array<{ heading: string; reasons: string[]; newSessionIds?: string[] }>;
      otherSections: Array<{ heading: string; chars: number }>;
      sessions: Array<{ id: string; reasons: string[] }>;
      checkedThroughCandidate?: string;
      reviewToken: string;
    }>(client, "work_get_knowledge_page_context", { ...target, reviewOnly: true });
    expect(review).toMatchObject({
      review: "sections",
      sections: [{ heading: "Build", reasons: ["new_session_shared_files"], newSessionIds: [later.session.id] }],
      otherSections: [{ heading: "Deploy", chars: 4 }, { heading: "Release" }, { heading: "Testing" }],
      sessions: [{ id: later.session.id, checkout: "unknown" }],
      checkedThroughCandidate: later.session.id,
    });
    expect(
      await callJson(client, "work_save_knowledge_page", {
        ...target,
        idempotencyKey: "review-only-update",
        reviewToken: review.reviewToken,
        upsertSections: [
          { heading: "Build", content: "Run the build, then the lint.", sourceSessionIds: [later.session.id] },
        ],
      }),
    ).toMatchObject({ outcome: "knowledge_page_saved", sectionChanges: { replaced: [0] } });

    const combined = await callMcpOperation(client, "work_get_knowledge_page_context", {
      ...target,
      reviewOnly: true,
      headings: ["Build"],
    });
    expect(combined.isError).toBe(true);
    const [content] = combined.content as Array<{ type: string; text: string }>;
    expect(content?.text).toContain("send it without query and headings");
  });

  it("reads on in a page never written with the reviewToken of the last read as cursor", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Long project", root);
    store.updateProject(project.id, { status: "tracked" });
    for (let index = 0; index < 62; index += 1) {
      const saved = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `mcp-long-${index}`,
        title: `Long ${index}`,
        summary: "Fictional.",
        completedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
        verification: { status: "passed" },
      });
      if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    }
    const target = { projectRoot: root, slug: "architecture" };
    await callJson(client, "work_request_knowledge_page_update", target);
    const read = (cursor?: string) =>
      callJson<{ outcome: string; reviewToken: string; sessions: unknown[]; notListed?: { unreadHistory: number } }>(
        client,
        "work_get_knowledge_page_context",
        { ...target, ...(cursor === undefined ? {} : { cursor }) },
      );
    const first = await read();
    const left = 62 - first.sessions.length;
    expect(first.notListed).toMatchObject({ unreadHistory: left });
    const second = await read(first.reviewToken);
    expect(second.sessions).toHaveLength(left);
    expect(second).not.toHaveProperty("notListed");
    expect(await read(second.reviewToken)).toMatchObject({
      outcome: "invalid_cursor",
      reason: expect.stringContaining("nothing older"),
    });
  });

  it("returns previewSeen stubs for Sessions an earlier read showed when sessionsSeenIn is passed", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Seen project", root);
    store.updateProject(project.id, { status: "tracked" });
    const base = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-seen-base", "Seen base"),
    });
    const slugs = ["pitfalls", "architecture"];
    for (const slug of slugs) {
      const target = { projectRoot: root, slug };
      await callJson(client, "work_request_knowledge_page_update", target);
      const read = await callJson<{ reviewToken: string }>(client, "work_get_knowledge_page_context", target);
      await callJson(client, "work_save_knowledge_page", {
        ...target,
        idempotencyKey: `seen-${slug}`,
        reviewToken: read.reviewToken,
        sections: [{ heading: "Base", content: "Recorded base fact.", sourceSessionIds: [base.session.id] }],
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
    const fresh = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-seen-fresh", "Seen fresh"),
    });
    await new Promise((resolve) => setTimeout(resolve, 2));

    const first = await callJson<{ reviewToken: string; sessions: Array<{ id: string; workSummary?: unknown }> }>(
      client,
      "work_get_knowledge_page_context",
      { projectRoot: root, slug: slugs[0] },
    );
    const second = await callJson<{ sessions: unknown[]; warnings?: string[] }>(
      client,
      "work_get_knowledge_page_context",
      { projectRoot: root, slug: slugs[1], sessionsSeenIn: first.reviewToken },
    );
    const ignored = await callJson<{ sessions: Array<{ previewSeen?: true }>; warnings?: string[] }>(
      client,
      "work_get_knowledge_page_context",
      { projectRoot: root, slug: slugs[1], sessionsSeenIn: "not-a-token" },
    );

    expect(first.sessions).toMatchObject([{ id: fresh.session.id, workSummary: expect.anything() }]);
    expect(second.sessions).toEqual([
      { id: fresh.session.id, title: expect.any(String), checkout: "unknown", previewSeen: true },
    ]);
    expect(second.warnings).toBeUndefined();
    expect(ignored.sessions[0]).not.toHaveProperty("previewSeen");
    expect(ignored.warnings).toHaveLength(1);
  });

  it("explains how two graph nodes are related with a read-only path tool", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Path project", root);
    store.updateProject(project.id, { status: "tracked" });
    const first = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-path-001", "Plan"),
      changedFiles: ["docs/plan.md"],
    });
    await callJson(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-path-002", "Build"),
      changedFiles: ["docs/plan.md", "src/build.ts"],
    });

    // Before the path index is built the answer says it is not evidence; the running process builds it.
    type PathAnswer = { found: boolean; steps: Array<{ reason: string }>; completeness?: { state: string } };
    const findPath = () =>
      callJson<PathAnswer>(client, "work_get_graph_path", {
        projectRoot: root,
        from: `session:${first.session.id}`,
        to: `file:${project.id}:src/build.ts`,
      });
    expect(await findPath()).toMatchObject({ found: false, completeness: { state: "pending", reason: "rebuilding" } });
    store.startProjectionSweep();
    const path = await vi.waitFor(async () => {
      const answer = await findPath();
      expect(answer.completeness).toBeUndefined();
      return answer;
    }, 10_000);
    expect(path.found).toBe(true);
    expect(path.steps.at(-1)?.reason).toBe("Session「Build」修改了 src/build.ts");

    const graph = await callJson<{ edges: Array<{ provenance: string }> }>(client, "work_get_graph", {
      projectRoot: root,
    });
    expect(new Set(graph.edges.map((edge) => edge.provenance))).toEqual(new Set(["recorded"]));
    const paged = await callJson<{ completeness: { state: string; nextCursor?: string }; totalNodes?: number }>(
      client,
      "work_get_graph",
      { projectRoot: root, pageSize: 3, maxEdges: 2 },
    );
    expect(paged.completeness.state).toBe("partial");
    const later = await callJson<{ outcome: string; totalNodes?: number }>(client, "work_get_graph", {
      projectRoot: root,
      pageSize: 3,
      maxEdges: 2,
      cursor: paged.completeness.nextCursor,
    });
    expect(later).toMatchObject({ outcome: "graph" });
    expect(later.totalNodes).toBeUndefined();
    expect(await operationAnnotations(client, "work_get_graph_path")).toMatchObject({
      readOnlyHint: true,
    });
  });

  it("gives an Agent the recorded status in both graph answers, and marks a pass with gaps", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Gaps project", root);
    store.updateProject(project.id, { status: "tracked" });
    const saved = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-graph-gaps-001", "Pass with a gap"),
      verification: { status: "passed", gaps: ["The import was not tried."] },
    });
    type Node = { id: string; metadata: { verification?: string; partiallyVerified?: true } };
    const marked = { verification: "passed", partiallyVerified: true };
    const id = `session:${saved.session.id}`;
    const shown = store.getGraph({});
    if (shown.outcome !== "graph") throw new Error(shown.outcome);
    expect(shown.nodes.find((node) => node.id === id)?.metadata.verification).toBe("partial");

    const graph = await callJson<{ nodes: Node[] }>(client, "work_get_graph", { projectRoot: root });
    expect(graph.nodes.find((node) => node.id === id)?.metadata).toMatchObject(marked);
    const path = await callJson<{ steps: Array<{ from: Node; to: Node }> }>(client, "work_get_graph_path", {
      from: id,
      to: `project:${project.id}`,
    });
    const nodes = path.steps.flatMap((step) => [step.from, step.to]);
    expect(nodes.find((node) => node.id === id)?.metadata).toMatchObject(marked);
  });

  it("publishes architecture schema and validates architecture writes through the dispatcher", async () => {
    const { client, store, root } = await connect();
    const resource = await client.readResource({ uri: "work-intelligence://agent/architecture-diagram-v1" });
    expect(JSON.stringify(resource)).toContain("Path edgeIds must exist and connect in order");
    const project = store.addProject("Architecture fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const source = JSON.stringify({ version: 1, nodes: [{ id: "web", label: "Web" }] });
    const finalized = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "architecture", "Architecture"),
      diagrams: [{ title: "Web", kind: "architecture", formatVersion: 1, source }],
    });
    expect(store.getSessionDetail(finalized.session.id)?.diagrams[0]).toMatchObject({
      kind: "architecture",
      formatVersion: 1,
    });
    expect(
      await callJson(client, "work_attach_diagram", {
        sessionId: finalized.session.id,
        idempotencyKey: "valid",
        title: "Web",
        kind: "architecture",
        formatVersion: 1,
        source,
      }),
    ).toMatchObject({ outcome: "diagram_attached" });
    const invalid = await callMcpOperation(client, "work_attach_diagram", {
      sessionId: finalized.session.id,
      idempotencyKey: "invalid",
      title: "Web",
      kind: "architecture",
      formatVersion: 1,
      source: "{}",
    });
    expect(invalid.isError).toBe(true);
    for (const content of [
      { title: "Implicit", source },
      { title: "Legacy", kind: "mermaid", formatVersion: 1, source: "flowchart LR\n A --> B" },
      { title: "Missing version", kind: "architecture", source },
    ]) {
      expect(
        (
          await callMcpOperation(client, "work_attach_diagram", {
            sessionId: finalized.session.id,
            idempotencyKey: "rejected",
            ...content,
          })
        ).isError,
      ).toBe(true);
      expect(
        (
          await callMcpOperation(client, "work_finalize_session", {
            ...finalizePayload(root, "rejected", "Rejected"),
            diagrams: [content],
          })
        ).isError,
      ).toBe(true);
    }
    expect(store.getSessionDetail(finalized.session.id)?.diagrams).toHaveLength(2);
  });

  it("lets an Agent attach a diagram idempotently, without a delete tool", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Diagram project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await callJson<{ session: { id: string } }>(client, "work_finalize_session", {
      ...finalizePayload(root, "mcp-diagram-001", "Diagrammed"),
      diagrams: [
        {
          title: "At finalize",
          kind: "architecture",
          formatVersion: 1,
          source: JSON.stringify({ version: 1, nodes: [{ id: "api", label: "API" }] }),
        },
      ],
    });
    const payload = {
      sessionId: finalized.session.id,
      idempotencyKey: "diagram-1",
      title: "Later",
      kind: "architecture",
      formatVersion: 1,
      source: JSON.stringify({ version: 1, nodes: [{ id: "web", label: "Web" }] }),
    };
    expect(await callJson(client, "work_attach_diagram", payload)).toMatchObject({
      outcome: "diagram_attached",
      duplicate: false,
    });
    expect(await callJson(client, "work_attach_diagram", payload)).toMatchObject({ duplicate: true });
    expect(store.getSessionDetail(finalized.session.id)?.diagrams.map((diagram) => diagram.title)).toEqual([
      "At finalize",
      "Later",
    ]);
    expect(await operationAnnotations(client, "work_attach_diagram")).toMatchObject({
      destructiveHint: false,
      idempotentHint: true,
    });
    const catalog = await getToolContractCatalog(client);
    expect(
      [...catalog.sections.keys()].some((operation) => /diagram/.test(operation) && /void|delete/.test(operation)),
    ).toBe(false);
    expect(catalog.sections.get("work_finalize_session")).toContain("diagrams guide");
    const guide = (
      (await client.readResource({ uri: "work-intelligence://agent/work-intelligence/references/diagrams.md" }))
        .contents[0] as { text?: string }
    ).text;
    expect(guide).toContain("without being asked");
    expect(guide).toContain("Skip single-file fixes");
  });
});

describe("list search warnings over MCP", () => {
  it("passes warnings through the project-scoped Knowledge, Session and recall answers", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Warnings fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const long = `${"w".repeat(200)}tail`;
    store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "warnings-knowledge",
        kind: "gotcha",
        title: "Synthetic warning rule",
        body: `Synthetic ${long}.`,
      },
      "agent",
    );
    const knowledge = await callJson(client, "work_search_knowledge", { projectRoot: root, q: long });
    expect(knowledge).toMatchObject({ match: "strict", warnings: [expect.stringContaining("200 characters")] });
    const sessions = await callJson(client, "work_list_sessions", { projectRoot: root, q: long });
    expect(sessions).toMatchObject({ warnings: [expect.stringContaining("200 characters")] });
    const ordinary = await callJson(client, "work_search_knowledge", { projectRoot: root, q: "synthetic warning" });
    expect(ordinary).not.toHaveProperty("warnings");
  });
});

describe("compact Knowledge search over MCP", () => {
  it("returns short items with a pointer to the full record, and leaves the default answer unchanged", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Compact fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    for (const topic of ["alpha", "beta", "gamma"]) {
      store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `compact-${topic}`,
          kind: "procedure",
          title: `Synthetic ${topic} procedure`,
          body: `Synthetic ${topic} body that the compact view leaves out.`,
          tags: [topic],
          appliesTo: [`src/${topic}.ts`],
        },
        "agent",
      );
    }

    const byDefault = await callJson(client, "work_search_knowledge", { projectRoot: root, limit: 2 });
    expect(await callJson(client, "work_search_knowledge", { projectRoot: root, limit: 2, view: "full" })).toEqual(
      byDefault,
    );
    expect(byDefault).not.toHaveProperty("view");
    expect(JSON.stringify(byDefault)).toContain("body that the compact view leaves out");

    const scoped = await callJson<{
      view: string;
      readFull: string;
      items: Array<Record<string, unknown>>;
      completeness: { state: string; nextCursor?: string };
    }>(client, "work_search_knowledge", { projectRoot: root, limit: 2, view: "compact" });
    expect(scoped).toMatchObject({ outcome: "knowledge", view: "compact", completeness: { state: "partial" } });
    expect(scoped.readFull).toContain("work_get_knowledge_history");
    expect(scoped.items.map((item) => item.id)).toEqual(
      (byDefault.items as Array<{ id: string }>).map((item) => item.id),
    );
    expect(scoped.items[0]).toEqual({
      id: expect.any(String),
      kind: "procedure",
      status: "active",
      title: expect.stringMatching(/^Synthetic (alpha|beta|gamma) procedure$/),
      updatedAt: expect.any(String),
      appliesToCount: 1,
    });
    expect(JSON.stringify(scoped)).not.toContain("leaves out");

    const nextPage = await callJson<{ items: unknown[] }>(client, "work_search_knowledge", {
      projectRoot: root,
      cursor: scoped.completeness.nextCursor,
      limit: 2,
      view: "compact",
    });
    expect(nextPage.items).toHaveLength(1);

    const unscoped = await callJson<{ view: string; items: Array<Record<string, unknown>> }>(
      client,
      "work_search_knowledge",
      { view: "compact" },
    );
    expect(unscoped.view).toBe("compact");
    expect(unscoped.items[0]).toMatchObject({ projectId: project.id, projectName: "Compact fixture" });

    store.updateProject(project.id, { status: "paused" });
    const skipped = await callJson(client, "work_search_knowledge", { projectRoot: root, view: "compact" });
    expect(skipped).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
    expect(skipped).not.toHaveProperty("view");
  });
});
