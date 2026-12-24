import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { BarrierSandbox, freePort } from "../helpers/old-writer-barrier.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The queue rows only a sweep takes away: every row that is no `upsert`, once all projections have passed it. */
function reclaimable(db: DatabaseSync): number {
  return Number((db.prepare("SELECT COUNT(*) AS n FROM record_changes WHERE op <> 'upsert'").get() as { n: number }).n);
}

describe("every process that keeps a store open runs the projection sweep", () => {
  it.each([
    ["the API", "apps/server/src/index.ts"],
    ["the MCP server", "apps/mcp/src/index.ts"],
  ])("%s, with no request made to it", async (_name, entry) => {
    const sandbox = new BarrierSandbox();
    cleanups.push(() => sandbox.stopAll());
    const store = new WorkIntelligenceStore(sandbox.databasePath, { backup: { directory: join(sandbox.root, "b") } });
    store.addProject("Synthetic", sandbox.projectRoot);
    store.close();
    const db = new DatabaseSync(sandbox.databasePath);
    cleanups.push(() => db.close());
    db.exec("UPDATE projects SET status = 'tracked'");
    expect(reclaimable(db)).toBeGreaterThan(0);

    sandbox.spawnEntry(entry, [], { WORK_INTELLIGENCE_PORT: `${await freePort()}` });
    await expect.poll(() => reclaimable(db), { timeout: 20_000, interval: 50 }).toBe(0);
  });
});
