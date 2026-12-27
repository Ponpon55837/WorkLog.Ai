import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackupWorkerClient } from "../../apps/server/src/backup-worker-client.js";
import { DeletionCatchUp } from "../../apps/server/src/deletion-catch-up.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { waitLeft } from "../../packages/storage/src/long-write.js";
import { LongWriteWorld } from "../helpers/long-write.js";
import { freePort } from "../helpers/old-writer-barrier.js";

const worlds: LongWriteWorld[] = [];

/** A database whose last permanent deletion ended before the file was rewritten. */
function owing(): LongWriteWorld {
  const world = new LongWriteWorld();
  worlds.push(world);
  world.close(world.open());
  const db = new DatabaseSync(world.databasePath);
  db.exec("UPDATE change_revisions SET rewrite_owed_revision = data_revision");
  db.close();
  return world;
}

function owes({ databasePath }: LongWriteWorld): boolean {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  const row = db.prepare("SELECT rewrite_owed_revision AS owed FROM change_revisions").get();
  db.close();
  return row?.owed !== null;
}

function worker({ databasePath, backupDirectory }: LongWriteWorld): BackupWorkerClient {
  return new BackupWorkerClient(databasePath, { directory: backupDirectory }, LATEST_SCHEMA_VERSION);
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const world of worlds.splice(0)) await world.dispose();
});

describe("the API and long writes", () => {
  it("gives a request 45 seconds for all it waits for", async () => {
    const store = owing().open();
    let left: number | undefined;
    vi.spyOn(store, "getAttention").mockImplementation(() => {
      left = waitLeft(Infinity);
      throw new Error("read enough");
    });
    const server = createServer(createApiHandler(store));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    await fetch(`http://127.0.0.1:${port}/api/attention`);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(left).toBeGreaterThan(40_000);
    expect(left).toBeLessThanOrEqual(45_000);
  });

  it("pays, once it listens, the rewrite an interrupted deletion owes, and exits cleanly", async () => {
    const world = owing();
    const port = await freePort();
    const api = world.sandbox.spawnEntry("apps/server/src/index.ts", [], { WORK_INTELLIGENCE_PORT: String(port) });
    await api.waitForLine(/listening on/);
    await api.waitForLine(/was rewritten after an interrupted permanent deletion/);
    expect(owes(world)).toBe(false);
    api.child.kill("SIGTERM");
    const exitCode = await api.exited;
    if (process.platform !== "win32") expect(exitCode).toBe(0);
  }, 40_000);

  it("leaves the debt while another long write is announced, and pays it at the next check", async () => {
    const world = owing();
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const catchUp = new DeletionCatchUp(world.open(), worker(world));
    const holder = await world.worker({ type: "hold", announced: true });
    catchUp.start();
    await vi.waitFor(() => expect(said).toHaveBeenCalledWith(expect.stringContaining("still has to be")), 20_000);
    expect(owes(world)).toBe(true);
    holder.go();
    await holder.exited;

    catchUp.start();
    await vi.waitFor(() => expect(said).toHaveBeenCalledWith(expect.stringContaining("was rewritten")), 20_000);
    expect(owes(world)).toBe(false);
    await catchUp.stop();
  }, 60_000);

  it("ends the rewrite in the middle when it stops, says nothing and leaves the debt for the next start", async () => {
    const world = owing();
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = worker(world);
    const catchUp = new DeletionCatchUp(world.open(), client);
    catchUp.start();
    expect(client.activity()).toEqual([]);
    await catchUp.stop();
    expect(said).not.toHaveBeenCalled();
    expect(owes(world)).toBe(true);
  });
});
