import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { BarrierSandbox, freePort, StdioJsonRpcClient } from "../helpers/old-writer-barrier.js";
import { eventually } from "../helpers/eventually.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The queue rows only a sweep takes away: every row that is no `upsert`, once all projections have passed it. */
function reclaimable(db: DatabaseSync): number {
  return Number((db.prepare("SELECT COUNT(*) AS n FROM record_changes WHERE op <> 'upsert'").get() as { n: number }).n);
}

describe("every process that keeps a store open runs the projection sweep", () => {
  async function behind(): Promise<{ sandbox: BarrierSandbox; db: DatabaseSync }> {
    const sandbox = new BarrierSandbox();
    cleanups.push(() => sandbox.stopAll());
    const store = new WorkIntelligenceStore(sandbox.databasePath, { backup: { directory: join(sandbox.root, "b") } });
    store.addProject("Synthetic", sandbox.projectRoot);
    store.close();
    const db = new DatabaseSync(sandbox.databasePath);
    cleanups.push(() => db.close());
    db.exec("UPDATE projects SET name = 'Synthetic renamed'");
    expect(reclaimable(db)).toBeGreaterThan(0);
    return { sandbox, db };
  }

  const reclaimed = (db: DatabaseSync) => eventually(() => expect(reclaimable(db)).toBe(0));

  it("the API, with no request made to it", async () => {
    const { sandbox, db } = await behind();
    sandbox.spawnEntry("apps/server/src/index.ts", [], { WORK_INTELLIGENCE_PORT: `${await freePort()}` });
    await reclaimed(db);
  });

  it("the MCP server, from the tool call that opens its store", async () => {
    const { sandbox, db } = await behind();
    const client = new StdioJsonRpcClient(sandbox.spawnEntry("apps/mcp/src/index.ts"));
    await client.initialize();
    await client.request("tools/call", {
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: sandbox.projectRoot } },
    });
    await reclaimed(db);
  });
});
