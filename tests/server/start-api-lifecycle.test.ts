import { rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { preflightDatabase, type DatabaseIdentity } from "../../apps/server/src/database-preflight.js";
import { readProjectCount, startApi, StartApiError, type StartedApi } from "../../apps/server/src/start-api.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const roots: string[] = [];
const servers: Server[] = [];
const apis: StartedApi[] = [];
const previousExitCode = process.exitCode;

async function occupiedPort(): Promise<number> {
  const server = createServer();
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no TCP address");
  return address.port;
}

async function databaseWith(create: (path: string) => void): Promise<{ path: string; identity: DatabaseIdentity }> {
  const root = makeTemporaryDirectory("work-intelligence-start-api-");
  roots.push(root);
  const path = join(root, "work.sqlite");
  create(path);
  const result = await preflightDatabase(path);
  if (!result.identity) throw new Error("the synthetic database has no identity");
  return { path, identity: result.identity };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  for (const api of apis.splice(0)) await api.shutdown();
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  process.exitCode = previousExitCode;
  vi.restoreAllMocks();
});

describe("startApi after a failed listen", () => {
  it("closes everything once: a later shutdown resolves, prints nothing new and leaves the exit code alone", async () => {
    const database = await databaseWith((path) => new WorkIntelligenceStore(path).close());
    const port = await occupiedPort();
    const api = startApi({ database, port, instanceRunId: "synthetic-run-id-0123456789abcdef-lifecycle" });
    apis.push(api);

    await expect(api.listening).rejects.toMatchObject({ kind: "listen", listenCode: "EADDRINUSE" });
    const printed = vi.mocked(console.error).mock.calls.length;
    process.exitCode = undefined;
    await expect(api.shutdown()).resolves.toBeUndefined();
    await expect(api.shutdown()).resolves.toBeUndefined();

    expect(vi.mocked(console.error).mock.calls.length).toBe(printed);
    expect(process.exitCode).toBeUndefined();
  });
});

describe("startApi's word that the store opened the file (G1)", () => {
  it("is given once the store opened the file, before the API listens", async () => {
    const database = await databaseWith((path) => new WorkIntelligenceStore(path).close());
    const onDatabaseOpened = vi.fn();
    const api = startApi({ database, port: 0, onDatabaseOpened });
    apis.push(api);
    // startApi opens the store before it returns; listening comes later.
    expect(onDatabaseOpened).toHaveBeenCalledTimes(1);
    await api.listening;
    expect(onDatabaseOpened).toHaveBeenCalledTimes(1);
  });

  it("is not given when the store cannot open the file", async () => {
    const database = await databaseWith((path) => {
      new WorkIntelligenceStore(path).close();
      const db = new DatabaseSync(path);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'from a newer App', ?)").run(
        LATEST_SCHEMA_VERSION + 1,
        "2026-01-01T00:00:00.000Z",
      );
      db.close();
    });
    const onDatabaseOpened = vi.fn();
    const api = startApi({ database, port: 0, onDatabaseOpened });
    apis.push(api);
    await expect(api.listening).rejects.toMatchObject({ kind: "store-open" });
    expect(onDatabaseOpened).not.toHaveBeenCalled();
  });
});

describe("startApi identity after the store opened", () => {
  it("reports the lineage of an empty file that the first open created", async () => {
    const database = await databaseWith((path) => writeFileSync(path, ""));
    expect(database.identity.lineageId).toBeNull();

    const api = startApi({ database, port: 0 });
    apis.push(api);
    const listening = await api.listening;

    expect(listening.databaseIdentity).toMatchObject({
      realPath: database.identity.realPath,
      fileId: database.identity.fileId,
    });
    expect(listening.databaseIdentity?.lineageId).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps the lineage a database already had", async () => {
    const database = await databaseWith((path) => new WorkIntelligenceStore(path).close());
    expect(database.identity.lineageId).not.toBeNull();

    const api = startApi({ database, port: 0 });
    apis.push(api);

    expect((await api.listening).databaseIdentity).toEqual(database.identity);
  });
});

describe("startApi project count", () => {
  it("reports how many projects the database holds", async () => {
    const database = await databaseWith((path) => {
      const store = new WorkIntelligenceStore(path);
      store.addProject("Synthetic One", "/synthetic/one");
      store.addProject("Synthetic Two", "/synthetic/two");
      store.close();
    });

    const api = startApi({ database, port: 0 });
    apis.push(api);

    expect((await api.listening).projectCount).toBe(2);
  });

  it("reports zero for an empty registry", async () => {
    const database = await databaseWith((path) => new WorkIntelligenceStore(path).close());
    const api = startApi({ database, port: 0 });
    apis.push(api);
    expect((await api.listening).projectCount).toBe(0);
  });

  it("leaves the field out when the count throws, so a start never fails over it", () => {
    const result = readProjectCount({
      countProjects: () => {
        throw new Error("no such table: projects");
      },
    });
    expect(result).toEqual({});
    expect("projectCount" in result).toBe(false);
  });
});

describe("startApi when setting up the service throws", () => {
  it("closes the store, reports kind setup and leaves a handle that shuts down", async () => {
    vi.resetModules();
    vi.doMock("../../apps/server/src/backup-worker-client.js", () => ({
      BackupWorkerClient: class {
        constructor() {
          throw new Error("worker could not start at /synthetic/secret");
        }
      },
    }));
    const { startApi: isolatedStartApi } = await import("../../apps/server/src/start-api.js");
    const database = await databaseWith((path) => new WorkIntelligenceStore(path).close());

    const api = isolatedStartApi({ database, port: 0 });
    await expect(api.listening).rejects.toBeInstanceOf(
      (await import("../../apps/server/src/start-api.js")).StartApiError,
    );
    await expect(api.listening).rejects.toMatchObject({ kind: "setup" });
    await expect(api.shutdown()).resolves.toBeUndefined();

    expect(process.exitCode).toBe(1);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("/synthetic/secret");
    new WorkIntelligenceStore(database.path).close();
    vi.doUnmock("../../apps/server/src/backup-worker-client.js");
    vi.resetModules();
  });
});

describe("StartApiError", () => {
  it("carries its kind", () => {
    expect(new StartApiError("setup", "x").kind).toBe("setup");
  });
});
