import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { processLanguage, writeDisplayLanguage } from "../../plugins/work-intelligence/scripts/display-language.mjs";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  writeDisplayLanguage("zh-TW");
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("text an Agent reads and saves", () => {
  it("stays 繁體中文 when the recorded language is English", async () => {
    writeDisplayLanguage("en-US");
    expect(processLanguage()).toBe("en-US");
    const root = mkdtempSync(join(tmpdir(), "wi-mcp-language-"));
    const store = new WorkIntelligenceStore(":memory:");
    const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(
      () => client.close(),
      () => store.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
    const project = store.addProject("Fictional orchard", root);
    store.updateProject(project.id, { status: "tracked" });
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "language",
      title: "Fictional work",
      summary: "Fictional work summary.",
      events: [{ type: "note", summary: "Fictional note" }],
    });
    if (saved.outcome !== "finalized") throw new Error("Expected tracked fixture");

    async function read(operation: string, args: Record<string, unknown>): Promise<string> {
      const result = await client.callTool({ name: "work_read", arguments: { operation, arguments: args } });
      return (result.content as Array<{ text: string }>)[0]!.text;
    }
    // The server reads calendar days in its own time zone.
    const date = new Date(saved.session.completedAt).toLocaleDateString("en-CA");
    const range = { from: date, to: date };
    const expected = `${date} 至 ${date}，1 個記錄中專案完成 1 個 Session`;
    expect(await read("work_get_report", range)).toContain(expected);
    expect(await read("work_get_report", { ...range, view: "full" })).toContain(expected);
    expect(await read("work_export_report", { ...range, format: "markdown" })).toContain(expected);

    const request = store.createReportSynthesisRequest({ period: "day", date, idempotencyKey: "language-request" });
    if (request.outcome !== "report_synthesis_request") throw new Error("Expected request");
    const context = store.getReportSynthesisContext({ requestId: request.request.id });
    if (context.outcome !== "report_context") throw new Error("Expected context");
    expect(context.report?.periodSummary).toContain("個記錄中專案完成 1 個 Session");
  });
});
