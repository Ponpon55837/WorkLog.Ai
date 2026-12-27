// What the MCP tools answer of a record whose title held a block that another computer hid (#659). Synthetic data only.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { ExchangedRecord, type Computer } from "../helpers/exchanged-record.js";

const SECRET = "quokkaVaultPhrase";
const BLOCK = `<private>${SECRET}</private>`;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function answers(made: ExchangedRecord, on: Computer): Promise<string> {
  const server = createWorkIntelligenceMcpServer(on.store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const texts: string[] = [];
  for (const [operation, input] of [
    ["work_get_session", { sessionId: made.sessionId }],
    ["work_list_sessions", { projectRoot: made.root }],
    ["work_search", { q: "Deploy", projectRoot: made.root }],
    ["work_recall", { q: "Deploy", projectRoot: made.root }],
    ["work_get_context", { projectRoot: made.root }],
  ] as const) {
    const result = await client.callTool({ name: "work_read", arguments: { operation, arguments: input } });
    expect(result.isError ?? false, `${operation} ${JSON.stringify(result.content)}`).toBe(false);
    texts.push(JSON.stringify(result.content));
  }
  await client.close();
  return texts.join("\n");
}

it("shows the block nowhere once the record was exchanged", async () => {
  const made = new ExchangedRecord(["one", "two"]);
  cleanups.push(() => made.close());
  const [one, two] = made.computers as [Computer, Computer];
  made.finish(one, { title: `Deploy ${BLOCK} here` });
  made.finish(two, { title: `Ship ${BLOCK} there` });
  expect(await answers(made, one)).toContain(SECRET);
  made.take(one, two);
  made.retitle(two, `Ship ${BLOCK} later`, true);
  made.take(one, two);
  made.take(two, one);
  for (const on of [one, two]) {
    const said = await answers(made, on);
    expect(said, on.name).toContain("Ship [REDACTED:private_block] later");
    expect(said, on.name).not.toContain(SECRET);
  }
});
