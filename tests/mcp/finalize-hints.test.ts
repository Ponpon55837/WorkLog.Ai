import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { toFinalizeReceipt } from "../../apps/mcp/src/finalize-receipt.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

type FinalizeResult = ReturnType<WorkIntelligenceStore["finalizeSession"]>;
type Finalized = Extract<FinalizeResult, { outcome: "finalized" }>;

const EARLY = "2026-05-01T08:00:00.000Z";
const LATE = "2026-05-02T08:00:00.000Z";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const SESSION: Finalized["session"] = {
  id: "session-hints-1",
  projectId: "project-hints",
  idempotencyKey: "hints-key",
  title: "Fictional title",
  summary: "Fictional summary.",
  workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
  status: "finalized",
  executionStatus: "completed",
  startedAt: "2026-06-01T08:00:00.000Z",
  completedAt: "2026-06-01T09:00:00.000Z",
  createdAt: "2026-06-01T09:00:00.000Z",
  updatedAt: "2026-06-01T09:00:00.000Z",
  changedFiles: [],
  changedFilesProvenance: [],
  changedFileChanges: [],
};

function finalized(overrides: Partial<Finalized> = {}): Finalized {
  return {
    outcome: "finalized",
    duplicate: false,
    session: SESSION,
    redactions: { total: 0, byKind: {} },
    resolvedOutstandingItemIds: [],
    supersededOutstandingItemIds: [],
    ...overrides,
  };
}

async function connect() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-hints-"));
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
  const project = store.addProject("Hint fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  return { client, root };
}

async function call(client: Client, dispatcher: string, operation: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
  const [content] = result.content as Array<{ text: string }>;
  return JSON.parse(content?.text ?? "null") as Record<string, any>;
}

function finalizeArgs(root: string, key: string, extra: Record<string, unknown> = {}) {
  return {
    projectRoot: root,
    idempotencyKey: key,
    title: key,
    summary: `Finished ${key}.`,
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
    completedAt: EARLY,
    ...extra,
  };
}

describe("knowledgeToReview in the receipt", () => {
  it("lists ids only, with no hint, title or path", () => {
    const receipt = toFinalizeReceipt(
      {},
      finalized({
        knowledgeToReview: [{ id: "knowledge-1", title: "Fictional rule", path: "src/ledger.ts" } as never],
      }),
    ) as { knowledgeToReview: { items: unknown[] }; knowledgeToReviewHint?: string };
    expect(receipt.knowledgeToReview.items).toEqual([{ id: "knowledge-1" }]);
    expect(receipt).not.toHaveProperty("knowledgeToReviewHint");
    expect(JSON.stringify(receipt)).not.toContain("Fictional rule");
    expect(JSON.stringify(receipt)).not.toContain("src/ledger.ts");
  });

  it("is absent without knowledgeToReview", () => {
    expect(toFinalizeReceipt({}, finalized())).not.toHaveProperty("knowledgeToReview");
    expect(toFinalizeReceipt({}, finalized({ knowledgeToReview: [] }))).not.toHaveProperty("knowledgeToReview");
  });
});

describe("related outstanding items in the receipt", () => {
  it("carry the id and source Session only, without text or a hint", () => {
    const related = {
      items: [{ id: "item-1", sourceSessionId: "session-0", text: "Fictional pending check." }],
      total: 1,
      hint: "context hint",
      completeness: { state: "complete" },
    };
    const receipt = toFinalizeReceipt(
      {},
      finalized({ relatedOutstandingItems: related as never, continuedOutstandingItems: related as never }),
    ) as { related: { items: unknown[] }; continued: { items: unknown[] } };
    for (const list of [receipt.related, receipt.continued]) {
      expect(list.items).toEqual([{ id: "item-1", sourceSessionId: "session-0" }]);
    }
    expect(JSON.stringify(receipt)).not.toContain("Fictional pending check.");
    expect(JSON.stringify(receipt)).not.toContain("context hint");
  });
});

describe("finalize warnings through MCP", () => {
  it("passes reasons, privateTagWarnings, and bounded timestamp warnings into the receipt", async () => {
    const { client, root } = await connect();
    await call(client, "work_write_idempotent", "work_finalize_session", {
      ...finalizeArgs(root, "hints-source", {
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Pending follow-up"] },
      }),
    });
    const ids = ["missing-a", "missing-b", "missing-c"];
    const receipt = await call(client, "work_write_idempotent", "work_finalize_session", {
      ...finalizeArgs(root, "hints-actor", {
        completedAt: LATE,
        summary: "Opened <private> without closing it.",
        resolvedOutstandingItemIds: ids,
      }),
    });
    expect(receipt.unresolved.items).toEqual([
      { list: "resolvedOutstandingItemIds", code: "not_found", index: 0 },
      { list: "resolvedOutstandingItemIds", code: "not_found", index: 1 },
      { list: "resolvedOutstandingItemIds", code: "not_found", index: 2 },
    ]);
    expect(JSON.stringify(receipt)).not.toContain("missing-a");
    expect(receipt.counts.privateTagsUnclosed).toBe(1);
    expect(receipt).not.toHaveProperty("privateTagWarnings");
    expect(JSON.stringify(receipt)).not.toContain("without closing it");

    const backfill = await call(
      client,
      "work_write_idempotent",
      "work_finalize_session",
      finalizeArgs(root, "hints-backfill", { completedAt: new Date(Date.now() - 72 * 3_600_000).toISOString() }),
    );
    expect(backfill.timestampWarnings).toEqual({ items: [{ code: "completed_long_ago" }] });
    expect(backfill).not.toHaveProperty("counts");
  });

  it("passes reasons through work_resolve_outstanding_items", async () => {
    const { client, root } = await connect();
    const actor = await call(
      client,
      "work_write_idempotent",
      "work_finalize_session",
      finalizeArgs(root, "hints-resolver"),
    );
    const resolved = await call(client, "work_write_overwrite", "work_resolve_outstanding_items", {
      sessionId: actor.session.id,
      resolvedOutstandingItemIds: ["missing-id"],
    });
    expect(resolved.unchanged).toEqual({ resolvedOutstandingItemIds: { not_found: [0] } });
  });
});
