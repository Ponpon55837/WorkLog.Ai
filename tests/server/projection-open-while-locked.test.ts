import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { PROJECTIONS, rebuildProjections, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { isProjectionCurrent } from "../../packages/storage/src/projector/projector.js";
import { BarrierSandbox, freePort, StdioJsonRpcClient } from "../helpers/old-writer-barrier.js";
import { eventually } from "../helpers/eventually.js";

/** How long a connection waits for a lock: whatever waits for the one held here takes at least this. */
const LOCK_WAIT_MS = 5_000;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Completeness = Record<string, unknown>;
/** The search of the running process: the ids it lists and what it says of its completeness. */
type Search = () => Promise<{ ids: string[]; completeness?: Completeness }>;

/** An index that was current, then one Session retitled with no process there to apply it. */
function behindDatabase() {
  const sandbox = new BarrierSandbox();
  cleanups.push(() => sandbox.stopAll());
  const store = new WorkIntelligenceStore(sandbox.databasePath, { backup: { directory: join(sandbox.root, "b") } });
  const project = store.addProject("Synthetic", sandbox.projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (key: string, title: string): string => {
    const result = store.finalizeSession({
      projectRoot: sandbox.projectRoot,
      idempotencyKey: key,
      title,
      summary: "Synthetic.",
      changedFiles: [],
      verification: { status: "passed" },
      git: { branch: "synthetic" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const kept = finalize("kept", "Wisteria ledger");
  const retitled = finalize("retitled", "Synthetic before");
  store.close();
  rebuildProjections({ databasePath: sandbox.databasePath, projections: PROJECTIONS });
  const db = new DatabaseSync(sandbox.databasePath);
  cleanups.push(() => db.close());
  db.prepare("UPDATE sessions SET title = 'Wisteria retitled' WHERE id = ?").run(retitled);
  return { sandbox, db, kept, retitled };
}

async function startApi(sandbox: BarrierSandbox): Promise<Search> {
  const port = await freePort();
  await sandbox
    .spawnEntry("apps/server/src/index.ts", [], { WORK_INTELLIGENCE_PORT: `${port}` })
    .waitForLine(/listening on/);
  return async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/search?q=wisteria`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { hits: Array<{ session: { id: string } }>; completeness?: Completeness };
    return { ids: body.hits.map(({ session }) => session.id), completeness: body.completeness };
  };
}

async function startMcp(sandbox: BarrierSandbox): Promise<Search> {
  const client = new StdioJsonRpcClient(sandbox.spawnEntry("apps/mcp/src/index.ts"));
  await client.initialize();
  return async () => {
    const answer = await client.request("tools/call", {
      name: "work_read",
      arguments: { operation: "work_search", arguments: { q: "wisteria", projectRoot: sandbox.projectRoot } },
    });
    const result = answer.result as { content: Array<{ text: string }>; isError?: boolean };
    expect(result.isError ?? false, result.content[0]?.text).toBe(false);
    const body = JSON.parse(result.content[0]!.text) as { hits: Array<{ id: string }>; completeness?: Completeness };
    return { ids: body.hits.map(({ id }) => id), completeness: body.completeness };
  };
}

async function timed<T>(run: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const from = performance.now();
  const value = await run();
  return { value, ms: performance.now() - from };
}

describe("a process opened while another holds the write lock until it has answered", () => {
  it.each([
    ["the API", startApi],
    ["the MCP server", startMcp],
  ])(
    "%s starts, reads, says the index is behind, and catches up with no further write",
    async (_name, start) => {
      const { sandbox, db, kept, retitled } = behindDatabase();
      const current = () => PROJECTIONS.every((projection) => isProjectionCurrent(db, projection));
      expect(current()).toBe(false);

      const holder = new DatabaseSync(sandbox.databasePath);
      cleanups.push(() => holder.close());
      holder.exec("BEGIN IMMEDIATE");
      const locked = await timed(() => start(sandbox));
      const search = locked.value;
      for (const { value: behind, ms } of [await timed(search), await timed(search)]) {
        expect(ms).toBeLessThan(LOCK_WAIT_MS);
        expect(behind.ids).toContain(kept);
        expect(behind.completeness).toMatchObject({ state: "pending", projection: "search", reason: "behind" });
      }
      expect(current()).toBe(false);
      // Rolled back: the release commits nothing, so no change tells the process to look again.
      holder.exec("ROLLBACK");

      await eventually(async () => expect(await current()).toBe(true));
      const caughtUp = await search();
      expect([...caughtUp.ids].sort()).toEqual([kept, retitled].sort());
      expect(caughtUp.completeness ?? { state: "complete" }).toEqual({ state: "complete" });
      // The start did not wait for the lock either: against one with no lock held, however slow the machine is.
      const free = await timed(() => start(sandbox));
      expect(locked.ms - free.ms).toBeLessThan(LOCK_WAIT_MS);
    },
    60_000,
  );
});
