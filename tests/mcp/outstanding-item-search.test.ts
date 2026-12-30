// The words of an outstanding item search as the Agent and the web send them (#747). What matches is in
// tests/storage/outstanding-item-text.test.ts.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { at, fixture } from "../helpers/repro-fixture.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Answer {
  outcome: string;
  items: Array<{ id: string; text: string }>;
  completeness?: { nextCursor?: string };
  total?: number;
  warnings?: string[];
}

async function world(count: number) {
  const f = fixture();
  const owner = f.project("orchard");
  for (let session = 0; session * 20 < count; session += 1) {
    f.finalize(owner, `s-${session}`, {
      completedAt: at(1, session % 24),
      files: ["src/a.ts"],
      nextSteps: Array.from({ length: 20 }, (_, position) =>
        `Step ${session}.${position} ${position % 2 ? "匯出" : "匯入"} `.padEnd(300, "x"),
      ),
    });
  }
  const server = createWorkIntelligenceMcpServer(f.store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "outstanding-item-search-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const api: Server = createServer(createApiHandler(f.store));
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () => new Promise((resolve) => api.close(resolve)),
    () => client.close(),
  );
  const agent = async (input: Record<string, unknown>) => {
    const result = await client.callTool({
      name: "work_read",
      arguments: { operation: "work_list_outstanding_items", arguments: { projectRoot: owner.root, ...input } },
    });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    expect(result.isError, text).not.toBe(true);
    expect(text.length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    return JSON.parse(text) as Answer;
  };
  const web = async <T>(path: string, query: Record<string, string>) => {
    const { port } = api.address() as AddressInfo;
    const search = new URLSearchParams({ projectId: owner.id, ...query });
    return (await (await fetch(`http://127.0.0.1:${port}/api/outstanding-items${path}?${search}`)).json()) as T;
  };
  return { agent, web };
}

describe("work_list_outstanding_items with q", () => {
  it("reads the web's items in the web's order, with the web's count", async () => {
    const { agent, web } = await world(400);
    for (const q of ["匯出", "STEP 3", "s-7 匯入", '"step 19.4 "', " ", "absent"]) {
      const first = await agent({ q });
      const ids = first.items.map((item) => item.id);
      for (let cursor = first.completeness?.nextCursor; cursor;) {
        const next = await agent({ q, cursor });
        expect(next).not.toHaveProperty("total");
        ids.push(...next.items.map((item) => item.id));
        cursor = next.completeness?.nextCursor;
      }
      const all = await web<{ itemIds: string[] }>("/ids", { q });
      const list = await web<{ pageInfo: { total: number } }>("", { q });
      expect(ids, q).toEqual(all.itemIds);
      expect([first.total, list.pageInfo.total], q).toEqual([ids.length, ids.length]);
    }
  });

  it("keeps the widest notes on unused words within the answer, on every page", async () => {
    const { agent } = await world(400);
    const q = `s t e p x ${"x".repeat(201)} . 匯 ${Array.from({ length: 80 }, (_, index) => index + 10).join(" ")}`;
    const first = await agent({ q });
    expect(first.warnings).toHaveLength(2);
    expect(first.total).toBe(400);
    const next = await agent({ q, cursor: first.completeness!.nextCursor });
    expect(next.warnings).toEqual(first.warnings);
  });

  it("refuses words longer than the other lists take", async () => {
    const { web } = await world(20);
    expect(await web("", { q: "x".repeat(501) })).toMatchObject({ code: "invalid_input" });
  });
});
