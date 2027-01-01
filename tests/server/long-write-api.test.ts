import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackupWorkerClient } from "../../apps/server/src/backup-worker-client.js";
import { DeletionCatchUp } from "../../apps/server/src/deletion-catch-up.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { DATABASE_BUSY_MESSAGE, LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { LongWriteInProgressError } from "../../packages/storage/src/sqlite-errors.js";
import { ANSWERS_WITHIN_MS, holdLongWrite } from "../helpers/held-by-long-write.js";
import { LongWriteWorld } from "../helpers/long-write.js";
import { freePort } from "../helpers/old-writer-barrier.js";
import { letPass } from "../helpers/waits.js";
import { eventually } from "../helpers/eventually.js";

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
  it("has stopped paying only once its idle worker has ended and lets go of the file", async () => {
    const world = owing();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = worker(world);
    const catchUp = new DeletionCatchUp(world.open(), client);
    catchUp.start();
    await eventually(() => expect(owes(world)).toBe(false));
    const { lifetime } = client as unknown as { lifetime?: { child: { pid: number } } };
    const pid = lifetime!.child.pid;
    expect(() => process.kill(pid, 0)).not.toThrow();
    await catchUp.stop();
    expect(() => process.kill(pid, 0)).toThrow();
  }, 40_000);

  it("answers reads while writes wait, each write at the end of its own wait, and saves nothing of them", async () => {
    const world = new LongWriteWorld();
    worlds.push(world);
    const store = world.open();
    const { id } = world.project(store, "apiary");
    const enter = store.enterWrite.bind(store);
    const entered = vi
      .spyOn(store, "enterWrite")
      .mockImplementation((write) => enter(write, performance.now() + 1_500));
    const server = createServer(createApiHandler(store));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const holder = holdLongWrite(world.databasePath);
    const ask = async (method: string, path: string, body?: object) => {
      const started = performance.now();
      const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: answer.status, body: await answer.text(), ms: performance.now() - started };
    };
    try {
      const rename = () => ask("PATCH", `/api/projects/${id}`, { name: "renamed" });
      const writes = [rename(), rename()];
      await letPass(700, "the two writes are waiting before the third is sent");
      writes.push(rename());
      for (const [method, path] of [
        ["GET", "/api/health"],
        ["GET", "/api/projects"],
        ["HEAD", "/api/projects"],
        ["OPTIONS", "/api/projects"],
      ] as const) {
        expect((await ask(method, path)).ms, method).toBeLessThan(ANSWERS_WITHIN_MS);
      }
      expect(entered).toHaveBeenCalledTimes(3);
      for (const { status, body, ms } of await Promise.all(writes)) {
        expect(status).toBe(503);
        expect(body).toContain(new LongWriteInProgressError().message);
        expect(ms).toBeGreaterThan(1_300);
        expect(ms).toBeLessThan(2_600);
      }
    } finally {
      holder.release();
    }
    expect(store.getProjectById(id)?.name).toBe("apiary");
    expect((await ask("PATCH", `/api/projects/${id}`, { name: "renamed" })).status).toBe(200);
    expect(store.getProjectById(id)?.name).toBe("renamed");
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }, 20_000);

  it("answers reads while writes wait B for a lock nobody announced, each on its own", async () => {
    const world = new LongWriteWorld();
    worlds.push(world);
    const store = world.open();
    const { id } = world.project(store, "apiary");
    const server = createServer(createApiHandler(store));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    await world.worker({ type: "hold", announced: false });
    const started = performance.now();
    const writes = Array.from({ length: 4 }, () =>
      fetch(`http://127.0.0.1:${port}/api/projects/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "renamed" }),
      }),
    );
    await letPass(500, "the rename is waiting for the long write before the read is sent");
    const read = performance.now();
    expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(200);
    expect(performance.now() - read).toBeLessThan(ANSWERS_WITHIN_MS);
    for (const answer of await Promise.all(writes)) {
      expect(answer.status).toBe(503);
      expect(await answer.text()).toContain(DATABASE_BUSY_MESSAGE);
    }
    // Four waits of 5 s one after another, as the writes' own waits were, would be 20 s.
    expect(performance.now() - started).toBeLessThan(8_000);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }, 30_000);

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
    await eventually(() => expect(said).toHaveBeenCalledWith(expect.stringContaining("still has to be")));
    expect(owes(world)).toBe(true);
    holder.go();
    await holder.exited;

    catchUp.start();
    await eventually(() => expect(said).toHaveBeenCalledWith(expect.stringContaining("was rewritten")));
    expect(owes(world)).toBe(false);
    await catchUp.stop();
  }, 60_000);

  it("closes at once in the middle of the rewrite, which is left for the next start", async () => {
    const world = owing();
    // The worker waits for this one, so the rewrite has begun and cannot end.
    const holder = await world.worker({ type: "hold", announced: true });
    const port = await freePort();
    const api = world.sandbox.spawnEntry("apps/server/src/index.ts", [], { WORK_INTELLIGENCE_PORT: String(port) });
    await api.waitForLine(/listening on/);
    const started = performance.now();
    api.child.kill("SIGTERM");
    await api.exited;
    expect(performance.now() - started).toBeLessThan(4_000);
    holder.go();
    await holder.exited;
    // A worker left behind would pay now.
    await letPass(3_000, "a worker left behind would have paid by then");
    expect(owes(world)).toBe(true);
  }, 40_000);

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
