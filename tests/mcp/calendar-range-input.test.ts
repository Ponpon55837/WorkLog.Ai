import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { calendarRangeIssue } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function connect(): Promise<{ store: WorkIntelligenceStore; client: Client }> {
  const store = new WorkIntelligenceStore(":memory:");
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => store.close(),
    () => client.close(),
  );
  return { store, client };
}

async function getReport(client: Client, args: Record<string, unknown>) {
  const result = await client.callTool({
    name: "work_read",
    arguments: { operation: "work_get_report", arguments: args },
  });
  const [content] = result.content as Array<{ text: string }>;
  return { isError: result.isError, body: JSON.parse(content!.text) as Record<string, unknown> };
}

describe("MCP calendar ranges", () => {
  it("refuses a custom report range out of order as invalid input", async () => {
    const { client } = await connect();
    const result = await getReport(client, { from: "2026-02-01", to: "2026-01-01" });
    expect(result.isError).toBe(true);
    expect(result.body).toMatchObject({
      error: "Invalid report query.",
      details: { fieldErrors: { to: [expect.any(String)] } },
    });
  });

  // The tool reads the store through getReportSources (the default, agent view) or getReport (view=full).
  for (const [view, method] of [
    ["agent", "getReportSources"],
    ["full", "getReport"],
  ] as const) {
    it(`reports a range the store refuses like a schema refusal, naming the field (view=${view})`, async () => {
      const { store, client } = await connect();
      vi.spyOn(store, method).mockReturnValue(
        calendarRangeIssue("too_long", "from", "This range covers at most 366 days."),
      );
      const result = await getReport(client, { from: "2026-01-01", to: "2026-01-31", view });
      expect(result).toEqual({
        isError: true,
        body: {
          error: "Invalid report query.",
          details: { formErrors: [], fieldErrors: { from: ["This range covers at most 366 days."] } },
        },
      });
    });
  }
});
