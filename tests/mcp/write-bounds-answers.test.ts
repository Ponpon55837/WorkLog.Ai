// A refused write over MCP says which value, how large, the limit, and what to do; the same key then stores.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { finalizeInput, textOf, V } from "../helpers/write-bounds.js";
import { fixture } from "../helpers/repro-fixture.js";

const workSummary = { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] };
const input = (root: string, more: object = {}) => finalizeInput(root, "k", { workSummary, ...more });
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function world() {
  const f = fixture();
  const { root } = f.project("orchard");
  const server = createWorkIntelligenceMcpServer(f.store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  const call = async (name: string, operation: string, args: object) => {
    const result = await client.callTool({ name, arguments: { operation, arguments: args } });
    const [content] = result.content as Array<{ text: string }>;
    return { isError: result.isError === true, body: JSON.parse(content!.text) as Record<string, unknown> };
  };
  return { f, root, call };
}

describe("write bounds over MCP", () => {
  it("names the event field, its size and the remedy, and the same key then stores", async () => {
    const { f, root, call } = await world();
    const finalize = (log: string) =>
      call(
        "work_write_idempotent",
        "work_finalize_session",
        input(root, { events: [{ type: "note", summary: "E", details: { log } }] }),
      );
    const refused = await finalize("cookie:a=\n".repeat(130_000));
    expect(refused).toMatchObject({
      isError: true,
      body: { code: "stored_value_too_large", field: "events[0].details", limit: V },
    });
    expect(refused.body.size).toBeGreaterThan(V);
    expect(refused.body.error).toContain("events[0].details");
    expect(f.db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    expect((await finalize("The conclusion.")).isError).toBe(false);
  });

  it("adds what is held when the write only appended", async () => {
    const { f, root, call } = await world();
    const finalized = await call("work_write_idempotent", "work_finalize_session", input(root));
    const sessionId = (finalized.body.session as { id: string }).id;
    f.db.prepare("UPDATE sessions SET summary = ?").run(textOf("w", V - 3));
    const refused = await call("work_write_overwrite", "work_update_session_summary", {
      sessionId,
      idempotencyKey: "a",
      mode: "append",
      summary: "more",
    });
    expect(refused).toMatchObject({ isError: true, body: { field: "summary", stored: V - 3, limit: V } });
  });

  it("leads from the receipt's merge of change statuses to a replacement that is stored", async () => {
    const { f, root, call } = await world();
    const finalized = await call("work_write_idempotent", "work_finalize_session", input(root));
    const sessionId = (finalized.body.session as { id: string }).id;
    f.db.prepare("UPDATE sessions SET changed_files_json = ?").run(JSON.stringify([textOf("w", V - 10)]));
    const metadata = (args: object) =>
      call("work_write_overwrite", "work_update_session_metadata", { sessionId, ...args });
    const changedFileChanges = [{ path: "src/a.ts", status: "modified" }];
    const refused = await metadata({ changedFilesMode: "merge", changedFileChanges });
    expect(refused).toMatchObject({ isError: true, body: { code: "stored_value_too_large", field: "changedFiles" } });
    expect(refused.body.error).toMatch(/changedFilesMode `replace`.*changedFiles/);
    const followed = await metadata({ changedFilesMode: "replace", changedFiles: ["src/a.ts"], changedFileChanges });
    expect(followed.isError).toBe(false);
    expect(f.db.prepare("SELECT changed_files_json AS files FROM sessions").get()).toEqual({ files: '["src/a.ts"]' });
  });
});
