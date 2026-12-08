import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { parseMcpInput } from "../../apps/mcp/src/input.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const CONTRACT_URI = "work-intelligence://agent/tool-contracts";
const MCP_DOC = readFileSync(fileURLToPath(new URL("../../docs/mcp-tools.md", import.meta.url)), "utf8");

/** Request operations that take no `idempotencyKey`, each with the reason a key would add nothing. */
const REQUEST_WITHOUT_KEY: Readonly<Record<string, string>> = {
  work_request_knowledge_page_update: "keyed by the page slug: the project's open request for that slug is returned",
};

/** Submit or save operations that take no `idempotencyKey`, each with the reason a replay is already safe. */
const SUBMIT_WITHOUT_KEY: Readonly<Record<string, string>> = {
  work_submit_knowledge_candidates: "keyed by requestId: a completed request replays its stored candidates",
  work_save_report_summary: "keyed by requestId: a completed request replays its stored summary",
};

interface OperationContract {
  dispatcher: string;
  properties: Set<string>;
  required: Set<string>;
}

interface JsonSchemaNode {
  properties?: Record<string, unknown>;
  required?: string[];
  anyOf?: JsonSchemaNode[];
}

const cleanups: Array<() => Promise<void> | void> = [];
let contracts: Map<string, OperationContract>;
let indexLines: Map<string, string>;
let dispatcherOf: Map<string, string>;

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function connect() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-params-"));
  const store = new WorkIntelligenceStore(":memory:");
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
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

async function readText(client: Client, uri: string): Promise<string> {
  const content = (await client.readResource({ uri })).contents[0];
  return content && "text" in content ? content.text : "";
}

function collectKeys(node: JsonSchemaNode): { properties: string[]; required: string[] }[] {
  if (node.anyOf) return node.anyOf.flatMap(collectKeys);
  return [{ properties: Object.keys(node.properties ?? {}), required: node.required ?? [] }];
}

async function call(client: Client, operation: string, args: Record<string, unknown>) {
  const dispatcher = contracts.get(operation)?.dispatcher;
  if (!dispatcher) throw new Error(`No dispatcher is published for ${operation}.`);
  const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
  const [content] = result.content as Array<{ text: string }>;
  return { isError: result.isError === true, json: JSON.parse(content?.text ?? "null") as Record<string, unknown> };
}

function finalizePayload(root: string, key: string, title: string, nextSteps: string[] = []) {
  return {
    projectRoot: root,
    idempotencyKey: key,
    title,
    summary: `${title} summary.`,
    workSummary: { outcomes: [`${title} done.`], scope: [], decisions: [], verification: [], nextSteps },
    changedFiles: [],
    verification: { status: "passed" as const },
  };
}

beforeAll(async () => {
  const { client } = await connect();
  const index = await readText(client, CONTRACT_URI);
  indexLines = new Map();
  dispatcherOf = new Map();
  let heading = "";
  for (const line of index.split("\n")) {
    heading = /^## (work_\w+)$/.exec(line)?.[1] ?? heading;
    const name = /^- (work_\w+)(?::|$)/.exec(line)?.[1];
    if (name === undefined) continue;
    indexLines.set(name, line.slice(2));
    dispatcherOf.set(name, heading);
  }
  contracts = new Map();
  for (const name of indexLines.keys()) {
    const text = await readText(client, `${CONTRACT_URI}/${name}`);
    const schema = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)![1]!) as JsonSchemaNode;
    const branches = collectKeys(schema);
    const properties = new Set(branches.flatMap((branch) => branch.properties));
    const required = new Set(
      [...properties].filter((key) => branches.every((branch) => branch.required.includes(key))),
    );
    expect(text, name).toContain(`Dispatcher: ${dispatcherOf.get(name)}\n`);
    contracts.set(name, { dispatcher: dispatcherOf.get(name)!, properties, required });
  }
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("operation index", () => {
  it("lists every operation with the dispatcher and required keys of its own schema", () => {
    expect(indexLines.size).toBeGreaterThan(40);
    expect(new Set(dispatcherOf.values()).size).toBe(4);
    for (const [name, line] of indexLines) {
      const contract = contracts.get(name)!;
      expect(contract.dispatcher, name).toMatch(/^work_(read|write_\w+)$/);
      expect(line, name).toBe(contract.required.size > 0 ? `${name}: ${[...contract.required].join(", ")}` : name);
    }
  });

  it("states the keys that caused trial and error", () => {
    expect(indexLines.get("work_request_outstanding_cleanup")).toBe("work_request_outstanding_cleanup: projectRoot");
    expect(dispatcherOf.get("work_request_outstanding_cleanup")).toBe("work_write_idempotent");
    expect(indexLines.get("work_update_knowledge")).toBe("work_update_knowledge: projectRoot, knowledgeId");
    expect(dispatcherOf.get("work_update_knowledge")).toBe("work_write_overwrite");
    expect(indexLines.get("work_get_project_status")).toBe("work_get_project_status: projectRoot");
    expect(dispatcherOf.get("work_get_project_status")).toBe("work_read");
    expect(contracts.get("work_list_outstanding_cleanup_requests")!.properties.has("projectRoot")).toBe(true);
  });
});

describe("idempotencyKey rule", () => {
  it("makes the key optional on request operations and required on every other keyed operation", () => {
    for (const [name, contract] of contracts) {
      if (!contract.properties.has("idempotencyKey")) continue;
      if (name.startsWith("work_request_")) expect(contract.required.has("idempotencyKey"), name).toBe(false);
      else expect(contract.required.has("idempotencyKey"), name).toBe(true);
    }
  });

  it("gives every request, submit and save operation a key unless it is listed with a reason", () => {
    for (const [name, contract] of contracts) {
      const isRequest = name.startsWith("work_request_");
      const isSubmit = name.startsWith("work_submit_") || name.startsWith("work_save_");
      if (!isRequest && !isSubmit) continue;
      const exceptions = isRequest ? REQUEST_WITHOUT_KEY : SUBMIT_WITHOUT_KEY;
      expect(contract.properties.has("idempotencyKey") || name in exceptions, name).toBe(true);
    }
  });

  it("keeps the exception lists free of operations that now follow the rule", () => {
    for (const name of [...Object.keys(REQUEST_WITHOUT_KEY), ...Object.keys(SUBMIT_WITHOUT_KEY)]) {
      expect(contracts.has(name), name).toBe(true);
      expect(contracts.get(name)!.properties.has("idempotencyKey"), name).toBe(false);
    }
  });

  it("accepts request operations without a key", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Key rule project", root);
    store.updateProject(project.id, { status: "tracked" });
    await call(client, "work_finalize_session", finalizePayload(root, "key-rule-source", "Source", ["Open item."]));

    const cleanup = await call(client, "work_request_outstanding_cleanup", { projectRoot: root });
    expect(cleanup.isError).toBe(false);
    expect(cleanup.json.outcome).toBe("outstanding_cleanup_request_created");
    expect((await call(client, "work_request_outstanding_cleanup", { projectRoot: root })).json.outcome).toBe(
      "outstanding_cleanup_request_active",
    );
    const keyed = await call(client, "work_request_outstanding_cleanup", {
      projectRoot: root,
      idempotencyKey: "key-rule-cleanup",
    });
    expect(keyed.json.outcome).toBe("outstanding_cleanup_request_active");

    const review = await call(client, "work_request_agent_review", { projectRoot: root });
    expect(review.isError).toBe(false);
    expect(review.json.outcome).toBe("agent_review_not_needed");

    const candidates = await call(client, "work_request_knowledge_candidates", { projectRoot: root });
    expect(candidates.isError).toBe(false);
    const keyedCandidates = await call(client, "work_request_knowledge_candidates", {
      projectRoot: root,
      idempotencyKey: "key-rule-candidates",
    });
    expect(keyedCandidates.isError).toBe(false);
    expect(keyedCandidates.json.outcome).toBe(candidates.json.outcome);
  });
});

describe("docs/mcp-tools.md dispatcher tables", () => {
  it("lists the dispatcher the registry assigns to every operation in its Operation | Dispatcher tables", () => {
    expect(MCP_DOC.match(/^\| Operation \| Dispatcher \|/gm)).toHaveLength(3);
    const rows = [...MCP_DOC.matchAll(/^\| `(work_\w+)` \| `(work_\w+)` \|/gm)];
    expect(rows.length).toBeGreaterThanOrEqual(15);
    const stated = new Map(rows.map((row) => [row[1]!, row[2]!] as const));
    expect(rows).toHaveLength(stated.size);
    for (const [name, dispatcher] of stated) {
      expect(contracts.has(name), name).toBe(true);
      expect(dispatcher, name).toBe(contracts.get(name)!.dispatcher);
    }
  });
});

describe("unknown argument errors", () => {
  const schema = z.object({ projectRoot: z.string(), status: z.string().optional(), requestId: z.string().optional() });

  function message(input: unknown): string {
    const result = parseMcpInput(schema, input);
    if (result.success) throw new Error("Expected a rejection.");
    return result.error.issues.map((issue) => issue.message).join("\n");
  }

  it("lists the keys the operation accepts", () => {
    expect(message({ projectRoot: "/p", typo: 1 })).toContain("Accepted keys: projectRoot, status, requestId.");
  });

  it.each([
    ["projectId", "use `projectRoot`"],
    ["sessionId", "use `projectRoot`"],
    ["verdict", "use `status`"],
    ["kind", "use `status`"],
    ["id", "use `requestId`"],
  ])("names the likely intended key for %s", (key, hint) => {
    expect(message({ projectRoot: "/p", [key]: "x" })).toContain(`\`${key}\` is not a key here: ${hint}.`);
  });

  it("names no replacement that the operation does not accept", () => {
    expect(message({ projectRoot: "/p", itemKind: "x" })).not.toContain("is not a key here");
    const noRoot = z.object({ requestId: z.string() });
    const result = parseMcpInput(noRoot, { requestId: "r", projectId: "p" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.message).not.toContain("is not a key here");
  });

  it("explains the confusions seen in real calls through the dispatcher", async () => {
    const { client } = await connect();
    const finalize = await call(client, "work_finalize_session", { projectId: "p" });
    expect(JSON.stringify(finalize.json)).toContain("use `projectRoot`");
    const update = await call(client, "work_update_knowledge", { projectRoot: "/p", knowledgeId: "k", sessionId: "s" });
    expect(JSON.stringify(update.json)).toContain("use `projectRoot`");
    const proposal = await call(client, "work_submit_outstanding_cleanup_proposals", {
      requestId: "r",
      idempotencyKey: "k",
      examinedItemIds: ["i"],
      proposals: [{ itemId: "i", verdict: "completed", reason: "r", evidenceSessionIds: ["s"] }],
    });
    expect(JSON.stringify(proposal.json)).toContain("use `status`");
    expect(JSON.stringify(proposal.json)).toContain("Accepted keys: itemId, status, reason, evidenceSessionIds.");
    const review = await call(client, "work_submit_agent_review_verdicts", {
      requestId: "r",
      idempotencyKey: "k",
      verdicts: [{ kind: "decision", itemId: "i", verdict: "confirm", reason: "r" }],
    });
    expect(JSON.stringify(review.json)).toContain("use `itemKind`");
  });
});

describe("work_list_outstanding_cleanup_requests projectRoot filter", () => {
  it("filters to one project and applies the project policy gate", async () => {
    const { client, store, root } = await connect();
    const otherRoot = mkdtempSync(join(tmpdir(), "work-intelligence-params-other-"));
    cleanups.push(() => rmSync(otherRoot, { recursive: true, force: true }));
    const project = store.addProject("Filter project", root);
    const other = store.addProject("Other project", otherRoot);
    store.updateProject(project.id, { status: "tracked" });
    store.updateProject(other.id, { status: "tracked" });
    await call(client, "work_finalize_session", finalizePayload(root, "list-a", "A", ["Item A."]));
    await call(client, "work_finalize_session", finalizePayload(otherRoot, "list-b", "B", ["Item B."]));
    const first = await call(client, "work_request_outstanding_cleanup", { projectRoot: root });
    await call(client, "work_request_outstanding_cleanup", { projectRoot: otherRoot });

    const all = await call(client, "work_list_outstanding_cleanup_requests", {});
    expect(all.json.requests).toHaveLength(2);
    const filtered = await call(client, "work_list_outstanding_cleanup_requests", { projectRoot: root });
    expect(filtered.json).toMatchObject({
      outcome: "outstanding_cleanup_requests",
      requests: [{ id: (first.json.request as { id: string }).id }],
    });
    expect((filtered.json.requests as unknown[]).length).toBe(1);

    expect(
      (await call(client, "work_list_outstanding_cleanup_requests", { projectRoot: root, projectId: project.id }))
        .isError,
    ).toBe(true);

    store.updateProject(project.id, { status: "paused" });
    const gated = await call(client, "work_list_outstanding_cleanup_requests", { projectRoot: root });
    expect(gated.json).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
    expect(gated.json).not.toHaveProperty("requests");
  });
});

describe("work_resolve_outstanding_items not-found hints", () => {
  it("says sessionId failed and that a full id is needed for a short prefix, without resolving it", async () => {
    const { client, store, root } = await connect();
    const project = store.addProject("Short id project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = await call(client, "work_finalize_session", finalizePayload(root, "short-id", "Actor"));
    const sessionId = (finalized.json.session as { id: string }).id;

    const shortSession = await call(client, "work_resolve_outstanding_items", {
      sessionId: sessionId.slice(0, 8),
      resolvedOutstandingItemIds: ["00000000-0000-4000-8000-000000000000"],
    });
    expect(shortSession.json).toMatchObject({
      outcome: "not_found",
      sessionId: sessionId.slice(0, 8),
      argument: "sessionId",
    });
    expect(String(shortSession.json.hint)).toContain("full session id");

    const fullMissing = await call(client, "work_resolve_outstanding_items", {
      sessionId: "00000000-0000-4000-8000-000000000001",
      resolvedOutstandingItemIds: ["00000000-0000-4000-8000-000000000000"],
    });
    expect(fullMissing.json).toMatchObject({ outcome: "not_found", argument: "sessionId" });
    expect(fullMissing.json).not.toHaveProperty("hint");

    const shortItem = await call(client, "work_resolve_outstanding_items", {
      sessionId,
      resolvedOutstandingItemIds: ["ab12cd34", "ef56ab78"],
    });
    const warnings = shortItem.json.outstandingItemWarnings as { hint: string; reasons: Array<{ code: string }> };
    expect(warnings.reasons.map((reason) => reason.code)).toEqual(["not_found", "not_found"]);
    expect(warnings.hint).toContain("Not found in resolvedOutstandingItemIds: ab12cd34, ef56ab78.");
    expect(warnings.hint).toContain("full item id");

    const fullItem = await call(client, "work_resolve_outstanding_items", {
      sessionId,
      resolvedOutstandingItemIds: ["00000000-0000-4000-8000-000000000000"],
    });
    expect((fullItem.json.outstandingItemWarnings as { hint?: string }).hint).toBeUndefined();
  });
});
