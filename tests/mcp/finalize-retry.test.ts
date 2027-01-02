import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, it, type ExpectStatic } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { describeFinalizeRetries, type Entry, type Reply } from "../helpers/finalize-retry-contract.js";
import { RetryBase, SHAPES } from "../helpers/finalize-retry-world.js";
import { BarrierSandbox, REPOSITORY_ROOT } from "../helpers/old-writer-barrier.js";
import { factsOf, factsWithoutIdsAndTimes } from "../helpers/retry-facts.js";
import { eventually } from "../helpers/eventually.js";

const MCP_ENTRY = join(REPOSITORY_ROOT, "tests/helpers/old-writer-barrier-mcp-entry.ts");
const CLIENT = { name: "finalize-retry", version: "1.0.0" };
/** Shorter than the server waits for the write lock, so the client gives up on a call that is still waiting. */
const GIVEN_UP_AFTER_MS = 500;

async function finalize(client: Client, input: FinalizeSessionInput, timeout?: number): Promise<Reply> {
  const response = await client.callTool(
    {
      name: "work_write_idempotent",
      arguments: { operation: "work_finalize_session", arguments: { ...input } },
    },
    undefined,
    timeout === undefined ? undefined : { timeout },
  );
  const { text } = (response.content as Array<{ text: string }>)[0]!;
  return response.isError ? { refused: text } : { answer: JSON.parse(text) as Record<string, unknown> };
}

async function openEntry(databasePath: string): Promise<Entry> {
  const store = new WorkIntelligenceStore(databasePath);
  const server = createWorkIntelligenceMcpServer(store, "0.0.0-retry", LATEST_SCHEMA_VERSION);
  const client = new Client(CLIENT);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    store,
    send: (input) => finalize(client, input),
    close: async () => {
      await client.close();
      store.close();
    },
  };
}

describeFinalizeRetries("the MCP tool", openEntry);

describe.concurrent("a finalize sent to a running MCP process", () => {
  let base: RetryBase;

  beforeAll(() => {
    base = new RetryBase();
  });
  afterAll(() => base.remove());

  /** A database, the MCP processes started on it, and a view of what it holds. */
  const world = () => {
    const path = base.copy();
    const sandbox = new BarrierSandbox();
    const store = new WorkIntelligenceStore(path);
    const clients: Client[] = [];
    const start = async () => {
      const client = new Client(CLIENT);
      clients.push(client);
      const env = sandbox.environment({ WORK_INTELLIGENCE_DB: path }) as Record<string, string>;
      const args = ["--import", sandbox.loaderUrl, MCP_ENTRY];
      await client.connect(new StdioClientTransport({ command: process.execPath, args, env, stderr: "ignore" }));
      return client;
    };
    const stop = async () => {
      for (const client of clients.splice(0)) await client.close();
    };
    const end = async () => {
      await stop();
      store.close();
      base.discard(path);
      rmSync(sandbox.root, { recursive: true, force: true });
    };
    return { path, store, start, stop, end };
  };

  /** Runs `act` while another connection holds the write lock. */
  const whileLocked = async (path: string, act: () => Promise<void>) => {
    const holder = new DatabaseSync(path);
    try {
      holder.exec("BEGIN IMMEDIATE");
      await act();
      holder.exec("ROLLBACK");
    } finally {
      holder.close();
    }
  };

  const onceStored = async (input: FinalizeSessionInput, expect: ExpectStatic) => {
    const { store, start, end } = world();
    try {
      expect(await finalize(await start(), input)).toMatchObject({ answer: { duplicate: false } });
      return factsWithoutIdsAndTimes(store);
    } finally {
      await end();
    }
  };

  const RETRIES = SHAPES.flatMap((shape) => [
    { shape, process: "still running" },
    { shape, process: "started again" },
  ]);

  it.for(RETRIES)(
    "stores $shape once when the wait for the lock ran out and it is sent again to the process $process",
    { timeout: 120_000 },
    async ({ shape, process }, { expect }) => {
      const input = base.requests[shape];
      const { path, store, start, stop, end } = world();
      try {
        const client = await start();
        const before = factsOf(store);
        await whileLocked(path, async () => {
          const reply = await finalize(client, input);
          expect(reply).toMatchObject({ refused: expect.stringContaining("DATABASE_BUSY") });
        });
        expect(factsOf(store)).toEqual(before);

        if (process === "started again") await stop();
        const again = process === "started again" ? await start() : client;
        expect(await finalize(again, input)).toMatchObject({ answer: { outcome: "finalized", duplicate: false } });
        expect(factsWithoutIdsAndTimes(store)).toEqual(await onceStored(input, expect));
      } finally {
        await end();
      }
    },
  );

  it.for(RETRIES)(
    "keeps $shape as one record when the client gave up before its reply and sends it again to the process $process",
    { timeout: 120_000 },
    async ({ shape, process }, { expect }) => {
      const input = base.requests[shape];
      const { path, store, start, stop, end } = world();
      try {
        const client = await start();
        const untouched = factsOf(store);
        await whileLocked(path, async () => {
          await expect(finalize(client, input, GIVEN_UP_AFTER_MS)).rejects.toThrow(/timed out/i);
        });
        // The call the client gave up on still ends in the server.
        await eventually(() => expect(factsOf(store)).not.toEqual(untouched));
        const stored = factsOf(store);

        if (process === "started again") await stop();
        const again = process === "started again" ? await start() : client;
        const reply = await finalize(again, input);
        expect(reply).toMatchObject({ answer: { outcome: "finalized", duplicate: true } });
        expect(factsOf(store)).toEqual(stored);
        expect(factsWithoutIdsAndTimes(store)).toEqual(await onceStored(input, expect));
      } finally {
        await end();
      }
    },
  );
});
