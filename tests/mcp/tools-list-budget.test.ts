import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { OUTSTANDING_ITEMS_PAGE_LIMIT } from "../../packages/core/src/index.js";
import { afterEach, describe, expect, it } from "vitest";
import { BOUNDED_MESSAGE_UNITS } from "../../packages/core/src/index.js";
import { countResponseChars } from "../../apps/mcp/src/result.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";

const TOOLS_LIST_CHARACTER_BUDGET = 4_800;
const CONTRACT_INDEX_CHARACTER_BUDGET = 3_600;
const LARGEST_OPERATION_CONTRACT_CHARACTER_BUDGET = 14_400;
const CONTRACT_INDEX_URI = "work-intelligence://agent/tool-contracts";
const PROJECT_ROOT = "/fictional/work-intelligence-mcp-tools-budget";
const cleanups: Array<() => Promise<void> | void> = [];
// The response as it travels: `structuredContent` once serialized, the `content` text twice. A key is quoted in both, so
// each of its 64 units costs at most 3 + 4 bytes and its "…" 3 + 3 (the bound `boundedText` documents).
const wireBytes = (response: unknown) => Buffer.byteLength(JSON.stringify(response));
const QUOTED_KEY_BYTES = 7 * 64 + 6;
// An ASCII key of 65 units costs 2 · 65 bytes in the two channels; any other key costs at most this much more.
const MOST_OVER_ASCII = QUOTED_KEY_BYTES - 2 * 65;

const EXPECTED_OPERATIONS = {
  work_read: [
    "work_get_project_status",
    "work_get_session",
    "work_list_sessions",
    "work_list_outstanding_items",
    "work_list_outstanding_cleanup_requests",
    "work_get_outstanding_cleanup_context",
    "work_recall",
    "work_search",
    "work_get_context",
    "work_get_file_history",
    "work_search_knowledge",
    "work_get_knowledge_history",
    "work_get_knowledge_page_context",
    "work_get_graph",
    "work_get_graph_path",
    "work_get_report",
    "work_export_report",
    "work_list_report_synthesis_requests",
    "work_preview_metadata_backfill",
    "work_list_metadata_backfill_requests",
    "work_preview_handoff_import",
  ],
  work_write_idempotent: [
    "work_finalize_session",
    "work_request_outstanding_cleanup",
    "work_submit_outstanding_cleanup_proposals",
    "work_attach_evidence",
    "work_attach_diagram",
    "work_record_knowledge",
    "work_request_knowledge_candidates",
    "work_get_knowledge_candidate_context",
    "work_request_agent_review",
    "work_get_agent_review_context",
    "work_request_knowledge_page_update",
    "work_save_knowledge_page",
    "work_mark_knowledge_page_checked",
    "work_get_report_context",
    "work_save_report_summary",
    "work_cancel_report_synthesis",
    "work_get_metadata_backfill_context",
    "work_cancel_metadata_backfill",
    "work_import_handoffs",
  ],
  work_write_additive: [
    "work_submit_knowledge_candidates",
    "work_request_report_synthesis",
    "work_retry_report_synthesis",
    "work_request_metadata_backfill",
  ],
  work_write_overwrite: [
    "work_update_session_metadata",
    "work_update_session_summary",
    "work_update_session_title",
    "work_update_session_work_summary",
    "work_void_session",
    "work_link_sessions",
    "work_resolve_outstanding_items",
    "work_void_evidence",
    "work_update_knowledge",
    "work_submit_agent_review_verdicts",
    "work_apply_metadata_backfill",
  ],
} as const;

const EXPECTED_DISPATCHER_ANNOTATIONS = {
  work_read: {
    title: "Read Work Intelligence",
    readOnlyHint: true,
    openWorldHint: false,
  },
  work_write_idempotent: {
    title: "Write Work Intelligence records",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  work_write_additive: {
    title: "Add Work Intelligence records or proposals",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  work_write_overwrite: {
    title: "Update or void Work Intelligence records",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
} as const;

const EXPECTED_OPERATION_ANNOTATIONS = {
  work_read: { readOnlyHint: true, openWorldHint: false },
  work_write_idempotent: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  work_write_additive: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  work_write_overwrite: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
} as const;

async function connect(language?: "zh-TW" | "en-US") {
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Fictional MCP contract project", PROJECT_ROOT);
  store.updateProject(project.id, { status: "tracked" });

  const server = createWorkIntelligenceMcpServer(
    store,
    "9.9.9-test",
    LATEST_SCHEMA_VERSION,
    undefined,
    undefined,
    language,
  );
  const client = new Client({ name: "tools-list-budget-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => client.close(),
    () => store.close(),
  );
  return { client, store };
}

async function callOperation(
  client: Client,
  dispatcher: string,
  operation: string,
  args: Record<string, unknown> = {},
) {
  return client.callTool({
    name: dispatcher,
    arguments: { operation, arguments: args },
  });
}

function resultText(result: unknown): string {
  if (typeof result !== "object" || result === null || !("content" in result)) {
    throw new Error("Tool call did not return a content result.");
  }
  const textContent = ((result as { content: unknown }).content as Array<{ type: string; text: string }>).find(
    (item) => item.type === "text",
  );
  return textContent?.text ?? "null";
}

function resultJson<T>(result: unknown): T {
  return JSON.parse(resultText(result)) as T;
}

function resourceOperationSections(document: string): Map<string, string> {
  const sections = document.split(/(?=^## work_)/m).filter((section) => section.startsWith("## work_"));
  return new Map(
    sections.map((section) => {
      const operationId = section.match(/^## (work_[^\n]+)/)?.[1];
      if (!operationId) throw new Error("Tool contract section has no operation id.");
      return [operationId, section];
    }),
  );
}

async function readText(client: Client, uri: string): Promise<string> {
  return ((await client.readResource({ uri })).contents as Array<{ text?: string }>)[0]?.text ?? "";
}

async function readAllOperationContracts(client: Client): Promise<string> {
  const index = await readText(client, CONTRACT_INDEX_URI);
  const operations = [...index.matchAll(/^- (work_\w+)(?::|$)/gm)].map((match) => match[1] ?? "");
  const contracts = await Promise.all(
    operations.map((operation) => readText(client, `${CONTRACT_INDEX_URI}/${operation}`)),
  );
  return contracts.join("\n\n");
}

function contractSchema(section: string): Record<string, unknown> {
  const match = section.match(/Input schema[^\n]*\n```json\n([\s\S]*?)\n```/);
  const schemaJson = match?.[1];
  if (!schemaJson) throw new Error("Tool contract is missing its JSON input schema.");
  return JSON.parse(schemaJson) as Record<string, unknown>;
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

describe("Work Intelligence MCP dispatcher tools/list budget", () => {
  it("keeps the complete tools/list payload within 4,800 UTF-16 code units and advertises the four dispatcher semantics", async () => {
    const { client } = await connect();
    const listing = await client.listTools();
    const serializedCharacterCount = JSON.stringify(listing).length;

    console.info(`MCP tools/list JSON.stringify length: ${serializedCharacterCount} UTF-16 code units`);
    expect(serializedCharacterCount).toBeLessThanOrEqual(TOOLS_LIST_CHARACTER_BUDGET);
    expect(listing.tools.map((tool) => tool.name).sort()).toEqual(Object.keys(EXPECTED_OPERATIONS).sort());
    expect(
      Object.keys(EXPECTED_OPERATIONS).reduce(
        (count, name) => count + EXPECTED_OPERATIONS[name as keyof typeof EXPECTED_OPERATIONS].length,
        0,
      ),
    ).toBe(55);

    for (const tool of listing.tools) {
      const expected = EXPECTED_DISPATCHER_ANNOTATIONS[tool.name as keyof typeof EXPECTED_DISPATCHER_ANNOTATIONS];
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(tool.annotations).toEqual(expected);
      expect(tool.annotations?.readOnlyHint).toBe(expected.readOnlyHint);
      expect(tool.annotations?.openWorldHint).toBe(false);
      if ("destructiveHint" in expected) {
        expect(tool.annotations?.destructiveHint).toBe(expected.destructiveHint);
      }
      if ("idempotentHint" in expected) {
        expect(tool.annotations?.idempotentHint).toBe(expected.idempotentHint);
      }
    }
  });

  it("publishes each of the 55 operation contracts exactly once with its dispatcher, description, schema, and validation notes", async () => {
    const { client } = await connect();
    const document = await readAllOperationContracts(client);
    const sections = resourceOperationSections(document);
    const expectedOperationIds = Object.values(EXPECTED_OPERATIONS).flat();
    const operationHeadingCount = [...document.matchAll(/^## work_/gm)].length;

    expect(operationHeadingCount).toBe(55);
    expect([...sections.keys()].sort()).toEqual([...expectedOperationIds].sort());
    expect(sections.size).toBe(55);

    for (const [dispatcher, operationIds] of Object.entries(EXPECTED_OPERATIONS)) {
      for (const operationId of operationIds) {
        const section = sections.get(operationId);
        expect(section).toBeDefined();
        expect(section).toContain(`Dispatcher: ${dispatcher}`);
        expect(section).toMatch(/Title: .+/);
        expect(section).toMatch(/Use and limits: .+/);

        const annotationLine = section?.match(/^Annotations: (.+)$/m)?.[1];
        const operationTitle = section?.match(/^Title: (.+)$/m)?.[1];
        expect(annotationLine).toBeDefined();
        expect(JSON.parse(annotationLine ?? "null")).toEqual({
          title: operationTitle,
          ...EXPECTED_OPERATION_ANNOTATIONS[dispatcher as keyof typeof EXPECTED_OPERATION_ANNOTATIONS],
        });
        expect(contractSchema(section ?? "")).toMatchObject({ type: "object", properties: expect.any(Object) });
      }
    }

    const recall = sections.get("work_recall") ?? "";
    expect(recall).toContain("Ranked recall across tracked-project Sessions");
    expect(recall).toContain("At least one of q or a non-empty paths array is required");
    expect(contractSchema(recall)).toHaveProperty("properties.q");
    expect(contractSchema(recall)).toHaveProperty("properties.paths");

    const report = sections.get("work_get_report") ?? "";
    expect(report).toContain("Build a deterministic day, week, month, quarter, or year report");
    expect(report).toContain(
      "Custom from/to dates must be supplied together, in order, and span no more than 366 days.",
    );
    expect(contractSchema(report)).toHaveProperty("properties.from");
    expect(contractSchema(report)).toHaveProperty("properties.to");

    const finalize = sections.get("work_finalize_session") ?? "";
    expect(finalize).toContain("A changedFileChanges entry with status=renamed must include previousPath.");
    expect(finalize).toContain("Timestamps with offsets are normalized to UTC; future values are rejected.");
    expect(finalize).toContain("resolvedOutstandingItemIds");
    expect(contractSchema(finalize).properties).toHaveProperty("resolvedOutstandingItemIds");

    const outstandingItems = sections.get("work_list_outstanding_items") ?? "";
    expect(outstandingItems).toContain("This is read-only");
    expect(outstandingItems).toContain("projectRoot is policy-gated before reading");
    expect(outstandingItems).toContain(
      "When completeness.state is partial, pass completeness.nextCursor as cursor and read again until it is complete",
    );
    expect(outstandingItems).not.toContain("capped at 5");
    expect(contractSchema(outstandingItems).properties).toHaveProperty("projectRoot");
    const outstandingProperties = contractSchema(outstandingItems).properties as Record<string, unknown>;
    // L = floor((B - F) / w_min), computed from the item's shape, not written down.
    expect(outstandingProperties.limit).toMatchObject({ minimum: 1, maximum: OUTSTANDING_ITEMS_PAGE_LIMIT });
    expect(outstandingProperties).toHaveProperty("cursor");
    for (const retired of ["projectId", "page", "pageSize"]) expect(outstandingProperties).not.toHaveProperty(retired);

    const context = sections.get("work_get_context") ?? "";
    expect(context).toContain("pendingOutstandingItems lists at most 5 pending nextSteps items (source Session id");
    expect(context).toContain("text capped at 500 characters");
    expect(context).toContain("work_list_outstanding_items walks the complete list by cursor");

    const sessionMetadata = sections.get("work_update_session_metadata") ?? "";
    expect(sessionMetadata).toContain("A changedFileChanges entry with status=renamed must include previousPath.");
    expect(sessionMetadata).toContain("Timestamps with offsets are normalized to UTC; future values are rejected.");

    const synthesis = sections.get("work_request_report_synthesis") ?? "";
    expect(synthesis).toContain("period=custom requires both from and to.");

    const metadataBackfill = sections.get("work_apply_metadata_backfill") ?? "";
    expect(metadataBackfill).toContain("Apply explicit changed-files, verification, and optional Git metadata updates");
    expect(metadataBackfill).toContain(
      "duplicate sessionIds are returned as failures after the first occurrence is processed.",
    );
    expect(metadataBackfill).toContain(
      "updates must contain 1 to 100 entries. For each sessionId, the handler processes the first update and returns each later duplicate as a failure in the result.",
    );
    expect(metadataBackfill).toContain(
      "Within each update, a changedFileChanges entry with status=renamed must include previousPath; timestamps with offsets are normalized to UTC, future values are rejected, and an invalid startedAt after completedAt is not applied and produces a warning.",
    );
    expect(contractSchema(metadataBackfill)).toHaveProperty("properties.updates.items.properties.sessionId");
    expect(contractSchema(metadataBackfill)).toHaveProperty(
      "properties.updates.items.properties.changedFileChanges.items.properties.previousPath",
    );
  });

  it.each(["zh-TW", "en-US"] as const)(
    "serves a compact operation index and bounded per-operation contracts instead of one full catalog (%s)",
    async (language) => {
      const { client } = await connect(language);
      const index = await readText(client, CONTRACT_INDEX_URI);
      const { resourceTemplates } = await client.listResourceTemplates();
      const expectedOperationIds = Object.values(EXPECTED_OPERATIONS).flat();
      const contracts = await Promise.all(
        expectedOperationIds.map(async (operation) => ({
          operation,
          length: (await readText(client, `${CONTRACT_INDEX_URI}/${operation}`)).length,
        })),
      );
      const largest = contracts.reduce((max, entry) => (entry.length > max.length ? entry : max));
      const finalizeLength = contracts.find((entry) => entry.operation === "work_finalize_session")?.length ?? 0;
      const outstandingItemsLength =
        contracts.find((entry) => entry.operation === "work_list_outstanding_items")?.length ?? 0;

      console.info(
        `MCP contract sizes (UTF-16 code units): ${JSON.stringify({
          index: index.length,
          finalize: finalizeLength,
          outstandingItems: outstandingItemsLength,
          largest,
          all: contracts.reduce((sum, entry) => sum + entry.length, 0),
        })}`,
      );
      expect(resourceTemplates.map((template) => template.uriTemplate)).toContain(`${CONTRACT_INDEX_URI}/{operation}`);
      expect(index.length).toBeLessThanOrEqual(CONTRACT_INDEX_CHARACTER_BUDGET);
      expect(largest.length).toBeLessThanOrEqual(LARGEST_OPERATION_CONTRACT_CHARACTER_BUDGET);
      for (const [dispatcher, operationIds] of Object.entries(EXPECTED_OPERATIONS)) {
        const section = index.split(`\n## ${dispatcher}\n`)[1]?.split("\n## ")[0] ?? "";
        for (const operationId of operationIds)
          expect(section, dispatcher).toMatch(new RegExp(`^- ${operationId}(?::|$)`, "m"));
      }
      await expect(readText(client, `${CONTRACT_INDEX_URI}/work_unknown_operation`)).rejects.toThrow();
    },
  );

  it("states the same dispatcher and operation counts in the architecture and MCP docs", () => {
    const dispatchers = Object.keys(EXPECTED_OPERATIONS).length;
    const operations = Object.values(EXPECTED_OPERATIONS).flat().length;
    const architecture = readFileSync(new URL("../../docs/architecture.md", import.meta.url), "utf8");
    const mcpTools = readFileSync(new URL("../../docs/mcp-tools.md", import.meta.url), "utf8");

    expect(architecture).toContain(`${dispatchers} 個依安全語義分類的 dispatcher 對應 ${operations} 個 operation`);
    expect(mcpTools).toContain(`\`tools/list\` 公告 ${dispatchers} 個 MCP tools`);
    expect(mcpTools).toContain(`${operations} 個 operation id 可呼叫`);
  });

  it("rejects unknown argument keys at every level instead of silently dropping them", async () => {
    const { client } = await connect();

    const invalidEnvelope = await client.callTool({
      name: "work_read",
      arguments: {
        operation: "work_get_project_status",
        arguments: { projectRoot: PROJECT_ROOT },
        typo: true,
      },
    });
    expect(invalidEnvelope.isError).toBe(true);
    expect(resultText(invalidEnvelope)).toContain("typo");

    const topLevel = await callOperation(client, "work_read", "work_list_sessions", {
      projectRoot: PROJECT_ROOT,
      pageCount: 5,
    });
    expect(topLevel.isError).toBe(true);
    expect(resultText(topLevel)).toContain("Unknown argument(s): pageCount");

    const outstandingScope = await callOperation(client, "work_read", "work_list_outstanding_items", {
      projectRoot: PROJECT_ROOT,
      projectId: "another-project",
    });
    expect(outstandingScope.isError).toBe(true);
    expect(resultText(outstandingScope)).toContain("Provide projectRoot or projectId, not both.");

    const oversizedOutstandingPage = await callOperation(client, "work_read", "work_list_outstanding_items", {
      limit: OUTSTANDING_ITEMS_PAGE_LIMIT + 1,
    });
    expect(oversizedOutstandingPage.isError).toBe(true);
    expect(resultText(oversizedOutstandingPage)).toContain("Invalid outstanding item query.");

    // Page numbers are retired for the Agent's walk: the refusal names the cursor and where it comes from.
    for (const retired of [{ page: 2 }, { pageSize: 5 }]) {
      const pageNumber = await callOperation(client, "work_read", "work_list_outstanding_items", retired);
      expect(pageNumber.isError).toBe(true);
      expect(resultText(pageNumber)).toContain(`Unknown argument(s): ${Object.keys(retired)[0]}`);
    }
    const retiredPage = await callOperation(client, "work_read", "work_list_outstanding_items", { page: 2 });
    expect(resultText(retiredPage)).toContain("use `cursor` (the previous page's `completeness.nextCursor`");

    const nested = await callOperation(client, "work_write_idempotent", "work_finalize_session", {
      projectRoot: PROJECT_ROOT,
      idempotencyKey: "fictional-unknown-nested-key",
      title: "Fictional",
      summary: "Fictional summary.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [], nextstep: [] },
      changedFiles: [],
      verification: { status: "not_run", note: "typo" },
    });
    expect(nested.isError).toBe(true);
    const nestedText = resultText(nested);
    expect(nestedText).toContain("Unknown argument(s) in workSummary: nextstep");
    expect(nestedText).toContain("Unknown argument(s) in verification: note");

    const unionMember = await callOperation(client, "work_write_idempotent", "work_finalize_session", {
      projectRoot: PROJECT_ROOT,
      idempotencyKey: "fictional-unknown-union-key",
      title: "Fictional",
      summary: "Fictional summary.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: ["legacy string", { text: "Agent choice", origin: "agent_autonomous", why: "extra" }],
        verification: [],
        nextSteps: [],
      },
      changedFiles: [],
      verification: { status: "not_run" },
    });
    expect(unionMember.isError).toBe(true);
    expect(resultText(unionMember)).toContain("Unknown argument(s) in workSummary.decisions.1: why");

    const valid = await callOperation(client, "work_read", "work_list_sessions", {
      projectRoot: PROJECT_ROOT,
      limit: 5,
    });
    expect(valid.isError).toBeFalsy();
  });

  it("answers an unknown key with a response whose size in bytes does not depend on the key's length or content", async () => {
    const { client } = await connect();
    // Bound: one named key, the "and N more" count (17), the hints a table fixes (974), the accepted keys a schema
    // fixes (the largest list is under 1,000 units) and fixed wording, in both channels, for the one finding each
    // call below sends.
    const BOUND = QUOTED_KEY_BYTES + 2 * (17 + 974 + 1_000 + 200) + 2_000;
    // The five contents that make a unit cost the most or break a pair: a control character, a quote, a three-byte
    // character, an unpaired surrogate, and a surrogate pair cut by the 64-unit limit.
    const keyKinds: Record<string, (length: number) => string> = {
      ascii: (length) => "k".repeat(length),
      control: (length) => "\u0001".repeat(length),
      quote: (length) => '"'.repeat(length),
      "three-byte": (length) => "中".repeat(length),
      "unpaired surrogate": (length) => "\ud83d".repeat(length),
      "cut pair": (length) => `${"a".repeat(63)}${"😀".repeat(length)}`.slice(0, length),
    };
    // Whatever its content, the key costs at most its quoted worst case more than an ASCII key of the same length did.
    const ascii = new Map<string, number>();
    let calls = 0;
    const checkSize = (kind: string, id: string, short: unknown, long: unknown) => {
      const label = `${kind} ${id}`;
      expect(wireBytes(long), label).toBe(wireBytes(short));
      expect(wireBytes(long), label).toBeLessThanOrEqual(BOUND);
      if (kind === "ascii") ascii.set(id, wireBytes(long));
      else expect(wireBytes(long) - ascii.get(id)!, label).toBeLessThanOrEqual(MOST_OVER_ASCII);
    };

    for (const [kind, keyOf] of Object.entries(keyKinds)) {
      const shortKey = keyOf(65);
      const longKey = keyOf(100_000);
      for (const dispatcher of Object.keys(EXPECTED_OPERATIONS)) {
        const short = await client.callTool({ name: dispatcher, arguments: { operation: "work_x", [shortKey]: 1 } });
        const long = await client.callTool({ name: dispatcher, arguments: { operation: "work_x", [longKey]: 1 } });
        expect(long.isError, `${kind} ${dispatcher}`).toBe(true);
        checkSize(kind, dispatcher, short, long);
        expect(resultText(long), `${kind} ${dispatcher}`).toContain("Accepted keys: operation, arguments.");
        calls += 1;
      }
      for (const [dispatcher, operationIds] of Object.entries(EXPECTED_OPERATIONS)) {
        for (const operationId of operationIds) {
          const short = await callOperation(client, dispatcher, operationId, { [shortKey]: 1 });
          const long = await callOperation(client, dispatcher, operationId, { [longKey]: 1 });
          expect(long.isError, `${kind} ${operationId}`).toBe(true);
          checkSize(kind, operationId, short, long);
          calls += 1;
        }
      }
    }
    expect(calls).toBe(Object.keys(keyKinds).length * (Object.keys(EXPECTED_OPERATIONS).length + 55));
  });

  it("lists at most 10 invalid fields of a write call, whatever fits inside the schema's own maxima", async () => {
    const { client } = await connect();
    const response = (await callOperation(client, "work_write_idempotent", "work_finalize_session", {
      projectRoot: PROJECT_ROOT,
      idempotencyKey: "fictional-bounded-errors",
      title: "Fictional",
      summary: "Fictional summary.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: Array.from({ length: 200 }, () => "p".repeat(1_001)),
      verification: { status: "passed" },
    })) as { isError?: boolean; content: Array<{ type: string; text?: string }>; structuredContent?: unknown };
    expect(response.isError).toBe(true);
    const details = resultJson<{ details: { fieldErrors: Record<string, string[]>; formErrors: string[] } }>(response);
    expect(details.details.fieldErrors.changedFiles).toHaveLength(10);
    expect(details.details.formErrors).toEqual(["190 more issue(s) are not listed."]);
    // Text and structuredContent both carry the error: 10 issues, each a path (<= 66) and a message (<= 100 here).
    expect(countResponseChars(response)).toBeLessThanOrEqual(2 * (10 * (66 + 100) + 500));
  });

  it("keeps the MCP wording of an unknown key through the one flattening exit, hints and accepted keys included", async () => {
    const { client } = await connect();
    const pageSize = await callOperation(client, "work_read", "work_list_sessions", {
      projectRoot: PROJECT_ROOT,
      pageSize: 5,
    });
    expect(pageSize.isError).toBe(true);
    const text = resultText(pageSize);
    // The finding is the one `safeParseStrict` built, by identity; a rewrite would say "Unknown field(s)" and lose these.
    expect(text).toContain("Unknown argument(s): pageSize. Unknown keys are rejected, not ignored.");
    expect(text).toContain("`pageSize` is not a key here: use `limit`.");
    expect(text).toMatch(/Accepted keys: [^"]*projectRoot/);
    expect(text).not.toContain("Unknown field(s)");
  });

  it("words no unknown-key message near the structural limit, for any operation (largest of 55 with 21 keys)", async () => {
    const { client } = await connect();
    // The hints look at every key, so send every key a table knows, and long names to fill the ten that are named.
    const confused = ["projectId", "sessionId", "id", "kind", "verdict", "page", "itemPage", "pageSize", "sessionPage"];
    const unknown = Object.fromEntries([
      ...confused.map((key) => [key, 1]),
      ...Array.from({ length: 12 }, (_, index) => [`${index}`.padEnd(100_000, "k"), 1]),
    ]);
    let largest = 0;
    for (const [dispatcher, operationIds] of Object.entries(EXPECTED_OPERATIONS)) {
      for (const operationId of operationIds) {
        const response = await callOperation(client, dispatcher, operationId, unknown);
        const details = resultJson<{ details?: { formErrors: string[]; fieldErrors: Record<string, string[]> } }>(
          response,
        ).details;
        const messages = [...(details?.formErrors ?? []), ...Object.values(details?.fieldErrors ?? {}).flat()];
        largest = Math.max(largest, ...messages.map((message) => message.length));
      }
    }
    // The rules give a few thousand units at most; the limit is a floor under them, not a size they reach.
    expect(largest).toBeGreaterThan(500);
    expect(largest).toBeLessThan(BOUNDED_MESSAGE_UNITS / 2);
  });

  it("keeps 101 findings of control-character keys within the byte formula (finalize, red team L-2)", async () => {
    const { client } = await connect();
    const keys = (kind: "ascii" | "control", salt: number) =>
      Array.from({ length: 11 }, (_, index) =>
        kind === "ascii"
          ? `k${salt}_${index}`.padEnd(70, "k")
          : `${String.fromCharCode(1 + ((index + salt) % 30))}${"\u0001".repeat(62)}${String.fromCharCode(1 + (index % 7))}${index}`,
      );
    const finalizeWithUnknownKeys = (kind: "ascii" | "control") =>
      callOperation(client, "work_write_idempotent", "work_finalize_session", {
        projectRoot: PROJECT_ROOT,
        idempotencyKey: `fictional-unknown-keys-${kind}`,
        title: "Fictional",
        summary: "Fictional summary.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
        ...Object.fromEntries(keys(kind, 99).map((key) => [key, 1])),
        // One finding at the top and one in each of 100 events: 101 findings of 11 keys each.
        events: Array.from({ length: 100 }, (_, index) => ({
          type: "execution",
          summary: "Fictional event.",
          ...Object.fromEntries(keys(kind, index).map((key) => [key, 1])),
        })),
      });
    const ascii = await finalizeWithUnknownKeys("ascii");
    const control = await finalizeWithUnknownKeys("control");
    expect(ascii.isError).toBe(true);
    expect(control.isError).toBe(true);
    // At most 10 findings are listed and each names at most 10 keys: 100 keys, each at most MOST_OVER_ASCII over ASCII.
    expect(wireBytes(control) - wireBytes(ascii)).toBeLessThanOrEqual(10 * 10 * MOST_OVER_ASCII);
  });

  it("routes every advertised operation through its assigned dispatcher", async () => {
    const { client } = await connect();
    const document = await readAllOperationContracts(client);
    const sections = resourceOperationSections(document);
    let callCount = 0;

    for (const [dispatcher, operationIds] of Object.entries(EXPECTED_OPERATIONS)) {
      for (const operationId of operationIds) {
        const result = await callOperation(client, dispatcher, operationId);
        const responseText = resultText(result);

        expect(responseText).not.toContain("UNKNOWN_OPERATION");
        expect(responseText).not.toContain("INVALID_OPERATION_CALL");

        const advertisedSchema = contractSchema(sections.get(operationId) ?? "");
        const requiredFields = (advertisedSchema.required as string[] | undefined) ?? [];
        if (requiredFields.length > 0) {
          expect(result.isError).toBe(true);
          const payload = resultJson<{ details?: { fieldErrors?: Record<string, unknown> } }>(result);
          for (const field of requiredFields) {
            expect(payload.details?.fieldErrors).toHaveProperty(field);
          }
        }
        callCount += 1;
      }
    }

    expect(callCount).toBe(55);
  });

  it("routes representative handlers and reports invalid operation arguments as tool errors", async () => {
    const { client } = await connect();

    const status = await callOperation(client, "work_read", "work_get_project_status", { projectRoot: PROJECT_ROOT });
    expect(status.isError).toBeFalsy();
    expect(resultJson<Record<string, unknown>>(status)).toMatchObject({ projectStatus: "tracked", tracked: true });

    const finalizedResult = await callOperation(client, "work_write_idempotent", "work_finalize_session", {
      projectRoot: PROJECT_ROOT,
      idempotencyKey: "tools-list-budget-finalize-001",
      title: "Fictional dispatcher verification",
      summary: "Verified the fictional MCP dispatcher routing.",
      workSummary: {
        outcomes: ["Dispatcher routing was verified."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [],
      },
      changedFiles: ["src/fictional-dispatcher.ts"],
      verification: { status: "passed" },
    });
    expect(finalizedResult.isError).toBeFalsy();
    const finalized = resultJson<{ session: { id: string } }>(finalizedResult);
    expect(finalized.session.id).toBeTruthy();

    const additive = await callOperation(client, "work_write_additive", "work_request_report_synthesis", {
      projectRoot: PROJECT_ROOT,
      period: "week",
      idempotencyKey: "tools-list-budget-report-request-001",
    });
    expect(additive.isError).toBeFalsy();

    const overwritten = await callOperation(client, "work_write_overwrite", "work_update_session_summary", {
      sessionId: finalized.session.id,
      idempotencyKey: "tools-list-budget-summary-001",
      mode: "append",
      summary: "A fictional follow-up confirmed the overwrite dispatcher.",
    });
    expect(overwritten.isError).toBeFalsy();
    expect(resultJson<Record<string, unknown>>(overwritten)).toMatchObject({ outcome: "summary_updated" });

    const duplicateMetadataIds = await callOperation(client, "work_write_overwrite", "work_apply_metadata_backfill", {
      updates: [
        { sessionId: finalized.session.id, changedFiles: ["src/fictional-dispatcher.ts"] },
        { sessionId: finalized.session.id, changedFiles: ["src/fictional-dispatcher.ts"] },
      ],
    });
    expect(duplicateMetadataIds.isError).toBeFalsy();
    expect(resultJson<{ failures: Record<string, number[]> }>(duplicateMetadataIds).failures).toEqual({
      duplicate_session: [1],
    });

    const missingRecallFields = await callOperation(client, "work_read", "work_recall");
    expect(missingRecallFields.isError).toBe(true);

    const missingFinalizeFields = await callOperation(client, "work_write_idempotent", "work_finalize_session");
    expect(missingFinalizeFields.isError).toBe(true);

    const unpairedCustomReportRange = await callOperation(client, "work_read", "work_get_report", {
      from: "2026-09-01",
    });
    expect(unpairedCustomReportRange.isError).toBe(true);

    const incompleteCustomSynthesisRange = await callOperation(
      client,
      "work_write_additive",
      "work_request_report_synthesis",
      {
        projectRoot: PROJECT_ROOT,
        period: "custom",
        from: "2026-09-01",
      },
    );
    expect(incompleteCustomSynthesisRange.isError).toBe(true);

    const unknownOperation = await callOperation(client, "work_read", "work_unknown_operation");
    expect(unknownOperation.isError).toBe(true);
  });
});
