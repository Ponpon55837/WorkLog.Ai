import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { FINALIZE_RECEIPT_BUDGET } from "../../apps/mcp/src/finalize-receipt.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

// The receipt of a finalize sent again: what the first call wrote and left out is repeated, the rest is as of now, and
// a first write an earlier version kept nothing of is said to be unknown.

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const MISSING = "00000000-0000-4000-8000-0000000000bb";

async function connect() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "work-intelligence-first-write-")));
  const store = new WorkIntelligenceStore(":memory:");
  store.updateProject(store.addProject("Fictional orchard", root).id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "first-write-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  const finalize = async (key: string, extra: Record<string, unknown> = {}) => {
    const response = await client.callTool({
      name: "work_write_idempotent",
      arguments: {
        operation: "work_finalize_session",
        arguments: {
          projectRoot: root,
          idempotencyKey: key,
          title: `Title ${key}`,
          summary: `Summary ${key}.`,
          workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
          changedFiles: [],
          verification: { status: "passed" },
          ...extra,
        },
      },
    });
    const { text } = (response.content as Array<{ text: string }>)[0]!;
    expect(response.isError, text).not.toBe(true);
    expect(Math.max(text.length, JSON.stringify(response.structuredContent).length)).toBeLessThanOrEqual(
      FINALIZE_RECEIPT_BUDGET,
    );
    return JSON.parse(text) as Record<string, unknown>;
  };
  await finalize("seed", {
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Water the trees"] },
  });
  const listed = store.listOutstandingItems({ projectRoot: root });
  if (!("items" in listed)) throw new Error("Could not list the items.");
  return { store, finalize, item: listed.items[0]!.id };
}

const everyRefusal = (item: string) => ({
  summary: "Fictional work <private>orchard plan</private>, then <private> left open.",
  startedAt: "2026-01-01T00:00:00.000Z",
  completedAt: "2026-02-01T00:00:00.000Z",
  relatedSessionIds: [MISSING],
  appliedKnowledgeIds: [MISSING],
  resolvedOutstandingItemIds: [item, MISSING],
});

describe("the receipt of a finalize sent again", () => {
  it("is the first one but for `duplicate`, with every refusal of the first call", async () => {
    const { finalize, item } = await connect();
    const first = await finalize("whole", everyRefusal(item));
    expect(first).toMatchObject({
      duplicate: false,
      gitOmitted: "backfill",
      unresolved: { items: [{ list: "resolved", code: "not_found", index: 1 }] },
      counts: { redacted: 1, linkWarnings: 1, knowledgeWarnings: 1, timestampWarnings: 2, privateTagsUnclosed: 1 },
    });
    expect(await finalize("whole", everyRefusal(item))).toEqual({ ...first, duplicate: true });
  });

  it("adds nothing when the first call left nothing out", async () => {
    const { finalize } = await connect();
    const first = await finalize("minimal");
    expect(await finalize("minimal")).toEqual({ ...first, duplicate: true });
    expect(first).not.toHaveProperty("unresolved");
    expect(first).not.toHaveProperty("counts");
  });

  it("says the first write is unknown when an earlier version kept only its print", async () => {
    const { store, finalize, item } = await connect();
    await finalize("whole", everyRefusal(item));
    const cell = store.databaseHandle
      .prepare("SELECT request_fingerprint AS f FROM sessions WHERE idempotency_key = 'whole'")
      .get() as { f: string };
    store.databaseHandle
      .prepare("UPDATE sessions SET request_fingerprint = ? WHERE idempotency_key = 'whole'")
      .run((JSON.parse(cell.f) as { fingerprint: string }).fingerprint);
    const again = await finalize("whole", everyRefusal(item));
    expect(again).toMatchObject({ duplicate: true, next: expect.arrayContaining(["first_write_unknown"]) });
    expect(again).not.toHaveProperty("unresolved");
    expect(again).not.toHaveProperty("counts");
  });
});
