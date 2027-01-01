// The compact excerpt of a search hit is cut at 110 units; an emoji across the cut must not be halved. Synthetic data.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The `work_search` hits of a store holding one Session. */
async function searchOneSession(title: string, summary: string, q: string): Promise<Array<{ excerpt: string }>> {
  const directory = makeTemporaryDirectory("wi-excerpt-");
  const root = join(directory, "project");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
  );
  store.updateProject(store.addProject("Orchard", root).id, { status: "tracked" });
  store.finalizeSession({ projectRoot: root, idempotencyKey: "one", title, summary });
  await buildProjections(store);
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());

  const result = await client.callTool({
    name: "work_read",
    arguments: { operation: "work_search", arguments: { q } },
  });
  const [content] = result.content as Array<{ text: string }>;
  return (JSON.parse(content!.text) as { hits: Array<{ excerpt: string }> }).hits;
}

describe("a compact search excerpt", () => {
  it("keeps whole characters at its cut", async () => {
    const [hit] = await searchOneSession("needle", `needle${"🍊".repeat(100)}`, "needle");
    expect(hit!.excerpt.endsWith("…")).toBe(true);
    expect(hit!.excerpt).not.toMatch(/\p{Surrogate}/u);
  });

  it("is placed around a word with combining marks, not around one of its letters", async () => {
    const word = "ที่นี่";
    const [hit] = await searchOneSession(word, `ท ${"x ".repeat(100)}${word} end`, word);
    expect(hit!.excerpt).toContain(word);
  });

  it("is placed around the word when lowercasing lengthens the text before it", async () => {
    const [hit] = await searchOneSession("needle", `${"İ".repeat(100)} needle ${"y ".repeat(100)}`, "needle");
    expect(hit!.excerpt).toContain("needle");
  });
});
