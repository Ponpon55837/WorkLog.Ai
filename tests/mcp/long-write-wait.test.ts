import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { McpStoreAccess } from "../../apps/mcp/src/store-access.js";
import {
  DatabaseInitializationError,
  LATEST_SCHEMA_VERSION,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { DEFAULT_BUSY_TIMEOUT_MS } from "../../packages/storage/src/database-open.js";
import { waitLeft } from "../../packages/storage/src/long-write.js";
import { LongWriteWorld } from "../helpers/long-write.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { inspectDatabase, StdioJsonRpcClient } from "../helpers/old-writer-barrier.js";

const worlds: LongWriteWorld[] = [];

function world(): LongWriteWorld {
  const created = new LongWriteWorld();
  worlds.push(created);
  return created;
}

afterEach(async () => {
  for (const each of worlds.splice(0)) await each.dispose();
});

describe("an MCP process and another process's long write", () => {
  it("answers initialize at once and lets the first call wait it out and upgrade", async () => {
    const shared = world();
    const { sandbox, databasePath } = shared;
    createOldSchemaDatabase(databasePath, sandbox.projectRoot);
    const holder = await shared.worker({ type: "hold", announced: true });
    const entry = sandbox.spawnEntry("apps/mcp/src/index.ts");
    const client = new StdioJsonRpcClient(entry);
    // `initialize` fails after 20 s; the upgrade this process will do is waited for up to 10 minutes elsewhere.
    await client.initialize();

    const settled = vi.fn();
    const first = client.request("tools/call", {
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: sandbox.projectRoot } },
    });
    void first.then(settled);
    await new Promise((wake) => setTimeout(wake, DEFAULT_BUSY_TIMEOUT_MS + 1000));
    expect(settled).not.toHaveBeenCalled();
    expect(inspectDatabase(databasePath).highestMigration).toBeLessThan(LATEST_SCHEMA_VERSION);
    holder.go();

    expect(JSON.stringify(await first)).toContain("tracked");
    expect(inspectDatabase(databasePath).highestMigration).toBe(LATEST_SCHEMA_VERSION);
  }, 60_000);

  it("leaves an old file as it is at the start, and upgrades it at the first call", async () => {
    const { sandbox, databasePath } = world();
    createOldSchemaDatabase(databasePath, sandbox.projectRoot);
    const client = new StdioJsonRpcClient(sandbox.spawnEntry("apps/mcp/src/index.ts"));
    await client.initialize();
    expect(inspectDatabase(databasePath).highestMigration).toBeLessThan(LATEST_SCHEMA_VERSION);
    await client.request("tools/call", {
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: sandbox.projectRoot } },
    });
    expect(inspectDatabase(databasePath).highestMigration).toBe(LATEST_SCHEMA_VERSION);
  }, 60_000);

  it("gives a tool call 45 seconds for all it waits for, the open included, and the start none", async () => {
    const { databasePath } = world();
    const left: Array<[atStart: boolean, ms: number]> = [];
    const access = new McpStoreAccess(
      (atStart) => {
        left.push([atStart, waitLeft(Infinity)]);
        if (atStart) throw new DatabaseInitializationError("DATABASE_BUSY", "busy");
        return new WorkIntelligenceStore(databasePath);
      },
      { retryIntervalMs: 0 },
    );
    const server = createWorkIntelligenceMcpServer(access, "9.9.9", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "long-write-wait", version: "1.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    await client.callTool({
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: databasePath } },
    });
    await client.close();
    access.close();

    expect(left.map(([atStart]) => atStart)).toEqual([true, false]);
    expect(left[0]![1]).toBe(0);
    expect(left[1]![1]).toBeGreaterThan(40_000);
    expect(left[1]![1]).toBeLessThanOrEqual(45_000);
  });
});
