import { createHash } from "node:crypto";
import { createServer, request as httpRequest, type Server } from "node:http";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  API_ERROR_CODES,
  type SystemAgentConnections,
  type UserServiceManager,
  type UserServiceStatus,
} from "../../packages/core/src/index.js";
import { APP_VERSION } from "../../packages/shared/src/app-version.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import {
  DATABASE_DISK_FULL_MESSAGE,
  DATABASE_READ_ONLY_MESSAGE,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { MAX_PROJECT_IMPORT_BYTES } from "../../apps/server/src/http.js";
import { transferRoot } from "../../apps/server/src/transfer-workspace.js";
import { createApiHandler, type ApiHandlerOptions } from "../../apps/server/src/server.js";
import { getUserServiceStatusAsync } from "../../apps/server/src/user-service.js";
import { BackupWorkerClient } from "../../apps/server/src/backup-worker-client.js";
import {
  getMcpRuntimeDirectory,
  getMcpRuntimeStatus,
  readMcpBuildIdentity,
  registerMcpProcess,
} from "../../packages/shared/src/mcp-runtime.js";
import { writeImportRequest, writeSyntheticProjectExport } from "../helpers/synthetic-project-export.js";
import { createMcpRuntimeFixture, finalizeMcpRuntimeFixture } from "../helpers/mcp-runtime-fixture.js";
import { buildProjections, builtBeforeReads } from "../helpers/build-projections.js";
import { everyProject } from "../helpers/every-project.js";

const resources: Array<{
  server: Server;
  store: WorkIntelligenceStore;
  root: string;
  mcpRuntimeRoot?: string;
  mcpCleanup?: () => void;
}> = [];

function isolatedUserServiceStatus(root: string): UserServiceStatus {
  const manager: UserServiceManager | null =
    process.platform === "darwin"
      ? "LaunchAgent"
      : process.platform === "linux"
        ? "systemd --user"
        : process.platform === "win32"
          ? "Task Scheduler"
          : null;
  return {
    supported: manager !== null,
    state: manager ? "not_installed" : "unsupported",
    manager,
    enabled: false,
    running: false,
    configPath: join(root, "service", "work-intelligence.conf"),
    databasePath: join(root, "service-data", "work-intelligence.sqlite"),
    backupDirectory: join(root, "service-data", "backups"),
    logPath: join(root, "service-logs", "server.log"),
  };
}

afterEach(async () => {
  for (const resource of resources.splice(0)) {
    await new Promise<void>((resolve) => resource.server.close(() => resolve()));
    resource.mcpCleanup?.();
    if (resource.mcpRuntimeRoot) {
      rmSync(getMcpRuntimeDirectory(resource.mcpRuntimeRoot), { recursive: true, force: true });
    }
    resource.store.close();
    rmSync(resource.root, { recursive: true, force: true });
  }
});

async function startApi(
  store: WorkIntelligenceStore,
  options: ApiHandlerOptions = {},
): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer(createApiHandler(store, options));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("The test API did not expose a TCP address.");
  }
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function readSseUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  marker: string,
  timeoutMs = 2_000,
): Promise<string> {
  const decoder = new TextDecoder();
  let output = "";
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`Timed out waiting for SSE marker: ${marker}`)), timeoutMs);
    });
    while (!output.includes(marker)) {
      const chunkPromise = reader.read();
      const chunk = await Promise.race([chunkPromise, timeoutPromise]);
      if (chunk.done) {
        throw new Error("The SSE stream ended before the expected event arrived.");
      }
      output += decoder.decode(chunk.value, { stream: true });
    }
    return output;
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

async function expectNoSseEvent(reader: ReadableStreamDefaultReader<Uint8Array>, timeoutMs = 80): Promise<void> {
  const timeout = Symbol("timeout");
  const result = await Promise.race([
    reader.read().then((value) => ({ kind: "read" as const, value })),
    new Promise<typeof timeout>((resolve) => setTimeout(() => resolve(timeout), timeoutMs)),
  ]);
  expect(result).toBe(timeout);
}

async function requestJson<T>(
  baseUrl: string,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method,
    headers: { "content-type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

describe("Work Intelligence REST API", () => {
  it("keeps health responsive while deduplicating service checks, expiring successes and retrying failures", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-status-"));
    const store = new WorkIntelligenceStore(":memory:");
    const status = isolatedUserServiceStatus(root);
    const agents: SystemAgentConnections = {
      codex: { mcpRegistered: "missing", canonicalSkill: "missing", legacySkill: "missing", hook: "missing" },
      claudeCode: { mcpRegistered: "missing", skill: "missing", hook: "missing" },
    };
    let complete!: (value: UserServiceStatus) => void;
    let calls = 0;
    const query = () => {
      calls++;
      if (calls === 1)
        return new Promise<UserServiceStatus>((resolve) => {
          complete = resolve;
        });
      if (calls === 2) return Promise.resolve({ ...status, state: "unavailable" as const });
      return Promise.resolve(status);
    };
    const { server, baseUrl } = await startApi(store, { userServiceStatus: query, agentConnections: () => agents });
    resources.push({ server, store, root });
    const first = fetch(`${baseUrl}/api/system/status`);
    while (!complete) await new Promise((resolve) => setTimeout(resolve, 1));
    const second = fetch(`${baseUrl}/api/system/status`);
    expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
    expect(calls).toBe(1);
    complete(status);
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(calls).toBe(1);
    expect((await fetch(`${baseUrl}/api/system/status`)).status).toBe(200);
    expect(calls).toBe(1);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30_001);
    try {
      expect((await fetch(`${baseUrl}/api/system/status`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/system/status`)).status).toBe(200);
      expect(calls).toBe(3);
    } finally {
      now.mockRestore();
    }
  });
  it("reports a timed-out service check as unavailable without caching it and retries on the next request", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-status-timeout-"));
    const store = new WorkIntelligenceStore(":memory:");
    const agents: SystemAgentConnections = {
      codex: { mcpRegistered: "missing", canonicalSkill: "missing", legacySkill: "missing", hook: "missing" },
      claudeCode: { mcpRegistered: "missing", skill: "missing", hook: "missing" },
    };
    const healthy = isolatedUserServiceStatus(root);
    let calls = 0;
    let settleHungQuery: (() => void) | undefined;
    const query = () => {
      calls++;
      if (calls > 2) return Promise.resolve(healthy);
      const hung = calls === 1;
      return getUserServiceStatusAsync({
        platform: "linux",
        homeDirectory: root,
        repositoryRoot: root,
        environment: { HOME: root, WORK_INTELLIGENCE_DB: join(root, "db.sqlite") },
        configFileExists: () => true,
        runCommand: () =>
          new Promise<string>((_resolve, reject) => {
            const fail = () => reject(Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" }));
            if (hung) settleHungQuery = fail;
            else fail();
          }),
      });
    };
    const { server, baseUrl } = await startApi(store, { userServiceStatus: query, agentConnections: () => agents });
    resources.push({ server, store, root });
    const first = fetch(`${baseUrl}/api/system/status`);
    while (!settleHungQuery) await new Promise((resolve) => setTimeout(resolve, 1));
    const concurrent = fetch(`${baseUrl}/api/system/status`);
    expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
    expect(calls).toBe(1);
    settleHungQuery();
    for (const response of [await first, await concurrent]) {
      expect(response.status).toBe(200);
      expect(((await response.json()) as { userService: UserServiceStatus }).userService.state).toBe("unavailable");
    }
    expect(calls).toBe(1);
    const retried = await requestJson<{ userService: UserServiceStatus }>(baseUrl, "/api/system/status");
    expect(calls).toBe(2);
    expect(retried.body.userService.state).toBe("unavailable");
    const recovered = await requestJson<{ userService: UserServiceStatus }>(baseUrl, "/api/system/status");
    expect(calls).toBe(3);
    expect(recovered.body.userService.state).toBe(healthy.state);
    await requestJson(baseUrl, "/api/system/status");
    expect(calls).toBe(3);
  });
  it("names every API error code in lowercase snake_case", () => {
    expect(API_ERROR_CODES.filter((code) => !/^[a-z_]+$/.test(code))).toEqual([]);
  });

  it("rejects untrusted browser origins and does not expose the database path", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-security-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    const rejected = await fetch(`${baseUrl}/api/health`, { headers: { origin: "http://evil.example" } });
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toMatchObject({ error: "Origin is not allowed.", code: "origin_not_allowed" });

    const rejectedEventOrigin = await fetch(`${baseUrl}/api/events`, {
      headers: { origin: "http://evil.example" },
    });
    expect(rejectedEventOrigin.status).toBe(403);
    expect(await rejectedEventOrigin.json()).toMatchObject({
      error: "Origin is not allowed.",
      code: "origin_not_allowed",
    });

    const allowed = await fetch(`${baseUrl}/api/health`, { headers: { origin: "http://127.0.0.1:5966" } });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:5966");
    expect(await allowed.json()).toMatchObject({
      ok: true,
      database: "connected",
      version: APP_VERSION,
      schemaVersion: LATEST_SCHEMA_VERSION,
    });
  });

  it("returns read-only system status with database, backup, maintenance, and SSE metrics", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-system-status-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const automatic = store.backupIfDue(new Date("2026-09-25T12:00:00.000Z"));
    const manual = store.createBackup();
    if (!automatic || manual.outcome !== "database_backups") {
      throw new Error("The system status fixture could not create both backup kinds.");
    }

    const database = new DatabaseSync(databasePath);
    database
      .prepare(
        `INSERT INTO database_maintenance_runs
          (id, started_at, completed_at, status, backup_file_name, indexed_sessions, indexed_knowledge,
           indexed_chunks, indexed_paths, failure_code)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "system-status-test",
        "2026-09-24T09:00:00.000Z",
        "2026-09-24T09:01:00.000Z",
        "completed",
        "maintenance.sqlite",
        5,
        2,
        14,
        4,
        null,
      );
    database.close();

    const repositoryRoot = createMcpRuntimeFixture(join(root, "runtime-install"));
    const runningBuild = readMcpBuildIdentity(repositoryRoot);
    if (!runningBuild) throw new Error("The synthetic API runtime has no build identity.");
    const stopMcpProcess = registerMcpProcess(repositoryRoot, runningBuild);
    writeFileSync(
      join(repositoryRoot, "packages/storage/dist/index.js"),
      'export const runtime = "storage-after-start";\n',
    );
    finalizeMcpRuntimeFixture(repositoryRoot);
    const expectedMcpStatus = getMcpRuntimeStatus(repositoryRoot);
    const expectedAgents: SystemAgentConnections = {
      codex: { mcpRegistered: "registered", canonicalSkill: "current", legacySkill: "missing", hook: "installed" },
      claudeCode: { mcpRegistered: "missing", skill: "stale", hook: "missing" },
    };
    const expectedUserService = isolatedUserServiceStatus(root);
    const { server, baseUrl } = await startApi(store, {
      repositoryRoot,
      agentConnections: () => expectedAgents,
      userServiceStatus: () => expectedUserService,
    });
    resources.push({ server, store, root, mcpRuntimeRoot: repositoryRoot, mcpCleanup: stopMcpProcess });
    const before = createHash("sha256").update(readFileSync(databasePath)).digest("hex");
    const streamResponse = await fetch(`${baseUrl}/api/events`);
    const reader = streamResponse.body?.getReader();
    expect(reader).toBeDefined();
    await reader?.read();

    const response = await requestJson<{
      version: string;
      schemaVersion: number;
      database: { path: string; bytes: number | null; state: string; schemaVersion: number | null };
      backups: {
        available: boolean;
        latestAutomatic: { kind: string; createdAt: string } | null;
        count: number;
        totalBytes: number;
      };
      maintenance: { status: string; backupFileName: string; indexedSessions: number } | null;
      userService: UserServiceStatus;
      mcp: {
        restartRequired: boolean;
        monitoringAvailable: boolean;
        activeProcesses: number;
        outdatedProcesses: number;
        message?: string;
      };
      agents: SystemAgentConnections;
      sseConnections: number;
      sqlite: { version: string; walResetFixed: boolean };
    }>(baseUrl, "/api/system/status");

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      version: APP_VERSION,
      schemaVersion: LATEST_SCHEMA_VERSION,
      database: { path: databasePath, state: "ok", schemaVersion: LATEST_SCHEMA_VERSION },
      backups: { available: true, latestAutomatic: { kind: "automatic", createdAt: "2026-09-25T12:00:00Z" }, count: 2 },
      maintenance: { status: "completed", backupFileName: "maintenance.sqlite", indexedSessions: 5 },
      userService: expectedUserService,
      mcp: expectedMcpStatus,
      agents: expectedAgents,
      sseConnections: 1,
      sqlite: { version: process.versions.sqlite, walResetFixed: true },
    });
    expect(response.body.database.bytes).toBeGreaterThan(0);
    expect(response.body.backups.totalBytes).toBe(automatic.created.bytes + manual.created.bytes);
    expect(response.body.backups.latestAutomatic?.kind).toBe("automatic");
    const after = createHash("sha256").update(readFileSync(databasePath)).digest("hex");
    expect(after).toBe(before);

    const registryDirectory = getMcpRuntimeDirectory(repositoryRoot);
    // A file where the registry directory belongs makes the write probe fail on every platform, also for root,
    // which ignores permission bits.
    rmSync(registryDirectory, { recursive: true, force: true });
    writeFileSync(registryDirectory, "");
    try {
      const unavailable = await requestJson<{ mcp: Record<string, unknown> }>(baseUrl, "/api/system/status");
      expect(unavailable.body.mcp).toMatchObject({
        restartRequired: true,
        monitoringAvailable: false,
        activeProcesses: 0,
        outdatedProcesses: 0,
        message: expect.stringContaining("無法確認"),
      });
    } finally {
      rmSync(registryDirectory, { force: true });
      mkdirSync(registryDirectory, { recursive: true, mode: 0o700 });
    }

    await reader?.cancel();
  });

  it("rejects non-loopback Host headers so DNS-rebound pages cannot read the API", async () => {
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root: mkdtempSync(join(tmpdir(), "work-intelligence-api-host-test-")) });
    const { port } = new URL(baseUrl);

    const statusForHost = (host: string, path = "/api/sessions") =>
      new Promise<number>((resolve, reject) => {
        const request = httpRequest({ host: "127.0.0.1", port, path, headers: { host } }, (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        });
        request.once("error", reject);
        request.end();
      });

    expect(await statusForHost("rebind.evil.example")).toBe(421);
    expect(await statusForHost(`evil.example:${port}`)).toBe(421);
    expect(await statusForHost("rebind.evil.example", "/api/events")).toBe(421);
    expect(await statusForHost(`127.0.0.1:${port}`)).toBe(200);
    expect(await statusForHost("localhost:5966")).toBe(200);
  });

  it("sends only agent-reads-changed when another connection records an Agent read", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-events-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const project = store.addProject("Synthetic event project", join(root, "event-project"));
    const { server, baseUrl } = await startApi(store, { eventPollIntervalMs: 10 });
    resources.push({ server, store, root });

    const response = await fetch(`${baseUrl}/api/events`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error("The SSE response did not expose a readable stream.");
    }

    try {
      expect(await readSseUntil(reader, ": connected")).toContain(": connected");
      const before = store.getChangeToken();
      const agentStore = new WorkIntelligenceStore(databasePath);
      try {
        agentStore.recordAgentRead({
          tool: "work_recall",
          agentClient: "synthetic-test-agent",
          projectId: project.id,
          result: { outcome: "recall", hits: [] },
        });
        const event = await readSseUntil(reader, "event: agent-reads-changed");
        expect(event).toContain("event: agent-reads-changed\ndata:\n\n");
        expect(event).not.toContain("event: changed\n");
        expect(event).not.toContain("synthetic-test-agent");
        expect(event).not.toContain(databasePath);
        expect(store.getChangeToken()).toMatchObject({
          databaseId: before.databaseId,
          dataRevision: before.dataRevision,
        });
        expect(store.getChangeToken().auditRevision).toBeGreaterThan(before.auditRevision);
      } finally {
        agentStore.close();
      }
    } finally {
      await reader.cancel();
    }
  });

  it("sends changed after another connection finalizes a Session", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-finalize-events-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const projectRoot = join(root, "finalize-project");
    const project = store.addProject("Synthetic finalize project", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const { server, baseUrl } = await startApi(store, { eventPollIntervalMs: 10 });
    resources.push({ server, store, root });

    const response = await fetch(`${baseUrl}/api/events`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("The SSE response did not expose a readable stream.");
    try {
      await readSseUntil(reader, ": connected");
      const before = store.getChangeToken();
      const writer = new WorkIntelligenceStore(databasePath);
      const result = writer.finalizeSession({
        projectRoot,
        idempotencyKey: "external-finalize-event",
        title: "Synthetic finalize event",
        summary: "A second connection finalized this synthetic Session.",
        completedAt: "2026-11-03T12:00:00.000Z",
      });
      writer.close();
      expect(result.outcome).toBe("finalized");

      const event = await readSseUntil(reader, "event: changed");
      expect(event).toContain("event: changed\ndata:\n\n");
      expect(event).not.toContain("Synthetic finalize event");
      expect(store.getChangeToken().dataRevision).toBeGreaterThan(before.dataRevision);
    } finally {
      await reader.cancel();
    }
  });

  it("announces a write made through the API as it is answered, without waiting for the next poll", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-own-write-events-test-"));
    const projectRoot = join(root, "announced-project");
    mkdirSync(projectRoot);
    const store = new WorkIntelligenceStore(join(root, "work-intelligence.sqlite"));
    const project = store.addProject("Synthetic announced project", projectRoot);
    const { server, baseUrl } = await startApi(store, { eventPollIntervalMs: 60_000 });
    resources.push({ server, store, root });

    const response = await fetch(`${baseUrl}/api/events`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("The SSE response did not expose a readable stream.");
    try {
      await readSseUntil(reader, ": connected");
      const written = await requestJson(baseUrl, `/api/projects/${project.id}`, {
        method: "PATCH",
        body: { status: "tracked" },
      });
      expect(written.status).toBe(200);
      expect(await readSseUntil(reader, "event: changed")).toContain("event: changed\ndata:\n\n");
    } finally {
      await reader.cancel();
    }
  });

  it("sends changed after another connection imports project data", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-import-events-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const { server, baseUrl } = await startApi(store, { eventPollIntervalMs: 10 });
    resources.push({ server, store, root });

    const response = await fetch(`${baseUrl}/api/events`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("The SSE response did not expose a readable stream.");
    const source = new WorkIntelligenceStore(":memory:");
    try {
      await readSseUntil(reader, ": connected");
      const sourceProject = source.addProject("Synthetic imported project", join(root, "imported-project"));
      const bundle = source.exportProjectData({ projectIds: [sourceProject.id] });
      const before = store.getChangeToken();
      const writer = new WorkIntelligenceStore(databasePath);
      try {
        const result = writer.importProjectData({ bundle });
        expect(result.additions.projects).toBe(1);
      } finally {
        writer.close();
      }

      const event = await readSseUntil(reader, "event: changed");
      expect(event).toContain("event: changed\ndata:\n\n");
      expect(event).not.toContain("Synthetic imported project");
      expect(store.getChangeToken().dataRevision).toBeGreaterThan(before.dataRevision);
    } finally {
      source.close();
      await reader.cancel();
    }
  });

  it("does not send changed for syncIndex writes and rolls back data revisions with the transaction", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-index-events-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const projectRoot = join(root, "index-project");
    const project = store.addProject("Synthetic index project", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot,
      idempotencyKey: "index-event-session",
      title: "Synthetic index event",
      summary: "A fictional session used to dirty the search index.",
      completedAt: "2026-11-03T12:00:00.000Z",
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected a synthetic finalized Session.");
    const { server, baseUrl } = await startApi(store, { eventPollIntervalMs: 10 });
    resources.push({ server, store, root });

    const response = await fetch(`${baseUrl}/api/events`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("The SSE response did not expose a readable stream.");
    try {
      await readSseUntil(reader, ": connected");
      const before = store.getChangeToken();
      const otherStore = new WorkIntelligenceStore(databasePath);
      otherStore.recall({ projectRoot, q: "fictional index" });
      expect(store.getChangeToken()).toEqual(before);

      const otherConnection = (otherStore as unknown as { db: DatabaseSync }).db;
      otherConnection.exec("BEGIN IMMEDIATE");
      otherConnection
        .prepare("UPDATE sessions SET summary = summary || ' rolled back' WHERE id = ?")
        .run(finalized.session.id);
      expect(store.getChangeToken()).toEqual(before);
      otherConnection.exec("ROLLBACK");
      expect(store.getChangeToken()).toEqual(before);
      otherStore.close();

      await expectNoSseEvent(reader);
    } finally {
      await reader.cancel();
    }
  });

  it("sends changed when a replaced database has a new id and lower data revision", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-revision-regression-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    store.addProject("Synthetic revision regression", join(root, "revision-regression"));
    const { server, baseUrl } = await startApi(store, { eventPollIntervalMs: 10 });
    resources.push({ server, store, root });

    const response = await fetch(`${baseUrl}/api/events`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("The SSE response did not expose a readable stream.");
    try {
      await readSseUntil(reader, ": connected");
      const before = store.getChangeToken();
      expect(before.dataRevision).toBeGreaterThan(0);
      const replacement = new DatabaseSync(databasePath);
      replacement
        .prepare(
          "UPDATE change_revisions SET database_id = lower(hex(randomblob(16))), data_revision = ? WHERE singleton = 1",
        )
        .run(before.dataRevision - 1);
      replacement.close();

      const event = await readSseUntil(reader, "event: changed");
      expect(event).toContain("event: changed\ndata:\n\n");
      expect(store.getChangeToken()).toMatchObject({
        databaseId: expect.not.stringMatching(before.databaseId),
        dataRevision: before.dataRevision - 1,
      });
    } finally {
      await reader.cancel();
    }
  });

  it("rejects excess simultaneous SSE streams with retry guidance", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-events-limit-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store, { maxEventClients: 1 });
    resources.push({ server, store, root });

    const first = await fetch(`${baseUrl}/api/events`);
    expect(first.status).toBe(200);
    const reader = first.body?.getReader();
    if (!reader) {
      throw new Error("The SSE response did not expose a readable stream.");
    }

    try {
      expect(await readSseUntil(reader, ": connected")).toContain(": connected");
      const rejected = await fetch(`${baseUrl}/api/events`);
      expect(rejected.status).toBe(503);
      expect(rejected.headers.get("retry-after")).toBe("5");
      expect(await rejected.json()).toEqual({ error: "SSE connection limit reached.", code: "service_unavailable" });
    } finally {
      await reader.cancel();
    }
  });

  it("returns a safe 503 when another SQLite connection holds the write lock", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-busy-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    const apiDatabase = (store as unknown as { db: DatabaseSync }).db;
    apiDatabase.exec("PRAGMA busy_timeout = 0");
    const lockConnection = new DatabaseSync(databasePath);
    lockConnection.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");

    try {
      const response = await requestJson<{ error: string }>(baseUrl, "/api/projects", {
        method: "POST",
        body: { name: "Locked project", rootPath: join(root, "locked-project") },
      });

      expect(response.status).toBe(503);
      expect(response.body).toEqual({ error: "資料庫暫時忙碌，請稍後再試", code: "database_busy" });
    } finally {
      lockConnection.exec("ROLLBACK");
      lockConnection.close();
    }
  });

  it("answers with the project a folder already has when it is added again by a link", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-same-folder-test-"));
    const store = new WorkIntelligenceStore(join(root, "work-intelligence.sqlite"));
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const folder = join(root, "same-folder");
    const link = join(root, "same-folder-link");
    mkdirSync(folder);
    symlinkSync(folder, link, "junction");
    const add = (name: string, rootPath: string) =>
      requestJson<{ id: string }>(baseUrl, "/api/projects", { method: "POST", body: { name, rootPath } });

    const first = await add("First", folder);
    const written = await add("Again", folder);
    const linked = await add("Linked", link);

    expect(first.status).toBe(201);
    expect(written).toMatchObject({ status: 201, body: first.body });
    expect(linked).toMatchObject({ status: 201, body: first.body });
    expect(store.listProjects()).toHaveLength(1);
  });

  it("returns database_read_only for a write to a read-only database and keeps reads working", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-read-only-test-"));
    const store = new WorkIntelligenceStore(join(root, "work-intelligence.sqlite"));
    store.addProject("Readable project", join(root, "readable-project"));
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const apiDatabase = (store as unknown as { db: DatabaseSync }).db;
    // query_only fails writes with SQLITE_READONLY on every platform; chmod is ignored by root and differs on Windows.
    apiDatabase.exec("PRAGMA query_only = ON");

    try {
      const write = await requestJson<{ error: string }>(baseUrl, "/api/projects", {
        method: "POST",
        body: { name: "Unsaved project", rootPath: join(root, "unsaved-project") },
      });
      expect(write.status).toBe(503);
      expect(write.body).toEqual({ error: DATABASE_READ_ONLY_MESSAGE, code: "database_read_only" });

      const read = await requestJson<Array<{ name: string }>>(baseUrl, "/api/projects");
      expect(read.status).toBe(200);
      expect(read.body.map((project) => project.name)).toEqual(["Readable project"]);
    } finally {
      apiDatabase.exec("PRAGMA query_only = OFF");
    }
  });

  it("returns database_disk_full with status 507 when a write runs out of space", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-disk-full-test-"));
    const store = new WorkIntelligenceStore(join(root, "work-intelligence.sqlite"));
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    // A full disk cannot be produced portably in a test; this is the error node:sqlite raises for SQLITE_FULL.
    vi.spyOn(store, "addProject").mockImplementation(() => {
      throw Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 });
    });

    const response = await requestJson<{ error: string }>(baseUrl, "/api/projects", {
      method: "POST",
      body: { name: "Full disk project", rootPath: join(root, "full-disk-project") },
    });
    expect(response.status).toBe(507);
    expect(response.body).toEqual({ error: DATABASE_DISK_FULL_MESSAGE, code: "database_disk_full" });
  });

  it("returns database_busy for consecutive cold-worker requests blocked by an exclusive lock", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-worker-busy-test-"));
    const workerDatabasePath = join(root, "worker.sqlite");
    const initialized = new WorkIntelligenceStore(workerDatabasePath);
    initialized.close();
    const configureJournal = new DatabaseSync(workerDatabasePath);
    configureJournal.exec("PRAGMA journal_mode = DELETE");
    configureJournal.close();

    const lockConnection = new DatabaseSync(workerDatabasePath);
    lockConnection.exec("BEGIN EXCLUSIVE");
    const store = new WorkIntelligenceStore(":memory:");
    const backgroundStore = new BackupWorkerClient(workerDatabasePath);
    const { server, baseUrl } = await startApi(store, { backgroundStore });
    resources.push({ server, store, root });

    try {
      for (let index = 0; index < 2; index += 1) {
        const response = await requestJson<{ error: string; code: string }>(baseUrl, "/api/backups", {
          method: "POST",
          body: {},
        });
        expect(response.status).toBe(503);
        expect(response.body).toEqual({ error: "資料庫暫時忙碌，請稍後再試", code: "database_busy" });
      }
    } finally {
      lockConnection.exec("ROLLBACK");
      lockConnection.close();
      await backgroundStore.close();
    }
  }, 30_000);

  it("returns the shared safe 503 when project deletion hits a SQLite write lock", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-delete-busy-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const project = store.addProject("Locked project", join(root, "locked-project"));
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    const apiDatabase = (store as unknown as { db: DatabaseSync }).db;
    apiDatabase.exec("PRAGMA busy_timeout = 0");
    const lockConnection = new DatabaseSync(databasePath);
    lockConnection.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");

    try {
      const response = await requestJson<{ error: string }>(baseUrl, `/api/projects/${project.id}`, {
        method: "DELETE",
        body: { confirmationName: project.name },
      });

      expect(response.status).toBe(503);
      expect(response.body).toEqual({ error: "資料庫暫時忙碌，請稍後再試", code: "database_busy" });
    } finally {
      lockConnection.exec("ROLLBACK");
      lockConnection.close();
    }
  });

  it("returns a safe client error for malformed JSON", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-body-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    const response = await fetch(`${baseUrl}/api/work/finalize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not-json",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "Invalid JSON request body.", code: "invalid_input" });

    const unsupported = await fetch(`${baseUrl}/api/work/finalize`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({}),
    });
    expect(unsupported.status).toBe(415);
    expect(await unsupported.json()).toMatchObject({
      error: "Content-Type must be application/json.",
      code: "unsupported_media_type",
    });
  });

  it("updates a finalized session summary in place and keeps policy gating", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const project = store.addProject("API summary project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-summary-finalize-001",
      title: "API summary update",
      summary: "Original API summary.",
      changedFiles: ["src/feature.ts"],
      verification: { status: "passed", summary: "API test passed." },
      events: [{ type: "verification", summary: "The API update must preserve this event." }],
    });
    if (finalized.outcome !== "finalized") {
      throw new Error("Expected a finalized API test session");
    }
    store.attachEvidence({
      sessionId: finalized.session.id,
      kind: "test",
      reference: "server.test.ts",
      summary: "REST API integration evidence.",
    });

    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    const update = await requestJson<{
      outcome: string;
      duplicate?: boolean;
      session?: { id: string; summary: string };
    }>(baseUrl, `/api/sessions/${finalized.session.id}/summary`, {
      method: "PATCH",
      body: {
        idempotencyKey: "api-summary-update-001",
        mode: "append",
        summary: "補充 API 更新同一筆 Session 的主摘要。",
      },
    });
    expect(update.status).toBe(200);
    expect(update.body).toMatchObject({
      outcome: "summary_updated",
      duplicate: false,
      session: {
        id: finalized.session.id,
        summary: "Original API summary.\n\n補充 API 更新同一筆 Session 的主摘要。",
      },
    });

    const retry = await requestJson<{ outcome: string; duplicate?: boolean }>(
      baseUrl,
      `/api/sessions/${finalized.session.id}/summary`,
      {
        method: "PATCH",
        body: {
          idempotencyKey: "api-summary-update-001",
          mode: "append",
          summary: "補充 API 更新同一筆 Session 的主摘要。",
        },
      },
    );
    expect(retry.body).toMatchObject({ outcome: "summary_updated", duplicate: true });

    const detail = await requestJson<{
      session: { summary: string; changedFiles: string[]; verification: { status: string } };
      events: Array<{ type: string }>;
      evidence: Array<{ reference: string }>;
    }>(baseUrl, `/api/sessions/${finalized.session.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      session: {
        summary: "Original API summary.\n\n補充 API 更新同一筆 Session 的主摘要。",
        changedFiles: ["src/feature.ts"],
        verification: { status: "passed" },
      },
      events: [expect.objectContaining({ type: "verification" }), expect.objectContaining({ type: "finalized" })],
      evidence: [expect.objectContaining({ reference: "server.test.ts" })],
    });

    store.updateProject(project.id, { status: "paused" });
    const skipped = await requestJson<{ outcome: string; projectStatus?: string }>(
      baseUrl,
      `/api/sessions/${finalized.session.id}/summary`,
      {
        method: "PATCH",
        body: { idempotencyKey: "api-summary-paused-001", summary: "Must not be written." },
      },
    );
    expect(skipped.body).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
  });

  it("updates a finalized workSummary in place through the API", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-work-summary-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const project = store.addProject("API workSummary project", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-work-summary-finalize-001",
      title: "API workSummary update",
      summary: "Original structured session.",
      workSummary: {
        outcomes: ["完成 API 測試。"],
        scope: ["只更新同一筆 Session。"],
        decisions: ["使用 patch 語意。"],
        verification: ["REST test 已通過。"],
        nextSteps: ["等待補充。"],
      },
      changedFiles: ["src/api.ts"],
      verification: { status: "passed" },
      events: [{ type: "verification", summary: "Preserve API event." }],
    });
    if (finalized.outcome !== "finalized") {
      throw new Error("Expected a finalized API workSummary session");
    }
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    const update = await requestJson<{
      outcome: string;
      duplicate?: boolean;
      session?: { id: string; workSummary: { nextSteps: string[] } };
    }>(baseUrl, `/api/sessions/${finalized.session.id}/work-summary`, {
      method: "PATCH",
      body: {
        idempotencyKey: "api-work-summary-update-001",
        mode: "patch",
        workSummary: { nextSteps: ["補充內容已完成。"] },
      },
    });
    expect(update.status).toBe(200);
    expect(update.body).toMatchObject({
      outcome: "work_summary_updated",
      duplicate: false,
      session: {
        id: finalized.session.id,
        workSummary: { nextSteps: ["補充內容已完成。"] },
      },
    });

    const retry = await requestJson<{ outcome: string; duplicate?: boolean }>(
      baseUrl,
      `/api/sessions/${finalized.session.id}/work-summary`,
      {
        method: "PATCH",
        body: {
          idempotencyKey: "api-work-summary-update-001",
          mode: "patch",
          workSummary: { nextSteps: ["補充內容已完成。"] },
        },
      },
    );
    expect(retry.body).toMatchObject({ outcome: "work_summary_updated", duplicate: true });

    const detail = await requestJson<{
      session: {
        id: string;
        summary: string;
        changedFiles: string[];
        verification: { status: string };
        workSummary: { nextSteps: string[] };
      };
      events: Array<{ type: string }>;
    }>(baseUrl, `/api/sessions/${finalized.session.id}`);
    expect(detail.body).toMatchObject({
      session: {
        id: finalized.session.id,
        summary: "Original structured session.",
        changedFiles: ["src/api.ts"],
        verification: { status: "passed" },
        workSummary: { nextSteps: ["補充內容已完成。"] },
      },
      // The last one keeps the Agent's text that the Web edit replaced.
      events: ["verification", "finalized", "note"].map((type) => expect.objectContaining({ type })),
    });
  });

  it("lists and counts Sessions of tracked projects only", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-tracked-only-test-"));
    const pausedRoot = join(root, "paused");
    mkdirSync(pausedRoot);
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const tracked = store.addProject("Tracked project", root);
    const paused = store.addProject("Paused project", pausedRoot);
    store.updateProject(tracked.id, { status: "tracked" });
    store.updateProject(paused.id, { status: "tracked" });
    const visible = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "tracked-visible",
      title: "Visible Session",
      summary: "Tracked.",
      changedFiles: ["src/full-list.ts"],
      workSummary: {
        outcomes: ["REST keeps complete list rows."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [],
      },
    });
    const hidden = store.finalizeSession({
      projectRoot: pausedRoot,
      idempotencyKey: "paused-hidden",
      title: "Hidden Session",
      summary: "Paused later.",
    });
    expect(visible).toMatchObject({ outcome: "finalized" });
    expect(hidden).toMatchObject({ outcome: "finalized" });
    store.updateProject(paused.id, { status: "paused" });

    const list = await requestJson<{
      items: Array<{ title: string; changedFiles: string[]; workSummary: { outcomes: string[] } }>;
      pageInfo: { total: number };
    }>(baseUrl, "/api/sessions");
    expect(list.status).toBe(200);
    expect(list.body.items.map((item) => item.title)).toEqual(["Visible Session"]);
    expect(list.body.items[0]).toMatchObject({
      changedFiles: ["src/full-list.ts"],
      workSummary: { outcomes: ["REST keeps complete list rows."] },
    });
    expect(list.body.pageInfo.total).toBe(1);

    const scoped = await requestJson<{ items: unknown[] }>(baseUrl, `/api/sessions?projectId=${paused.id}`);
    expect(scoped.body.items).toEqual([]);

    const dashboard = await requestJson<{ finalizedSessions: number; recentSessions: Array<{ title: string }> }>(
      baseUrl,
      "/api/dashboard",
    );
    expect(dashboard.body.finalizedSessions).toBe(1);
    expect(dashboard.body.recentSessions.map((item) => item.title)).toEqual(["Visible Session"]);
  });

  it("lists Agent reads and per-record read history with ids only", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-agent-reads-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Agent reads project", root);
    store.updateProject(project.id, { status: "tracked" });
    const hit = { type: "session", id: "fiction-session-1", projectId: project.id, title: "NEVER-RETURNED" };
    store.recordAgentRead({
      tool: "work_recall",
      agentClient: "fiction-client",
      result: { outcome: "recall", hits: [hit] },
    });
    store.recordAgentRead({ tool: "work_search", result: { outcome: "search", hits: [hit] } });

    const page = await requestJson<{ items: Array<Record<string, unknown>>; pageInfo: { total: number } }>(
      baseUrl,
      "/api/agent-reads?pageSize=1",
    );
    expect(page.status).toBe(200);
    expect(page.body.pageInfo.total).toBe(2);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.items[0]).toMatchObject({ projectName: "Agent reads project", sessionIds: ["fiction-session-1"] });
    expect(JSON.stringify(page.body)).not.toContain("NEVER-RETURNED");

    const filtered = await requestJson<{ items: unknown[] }>(baseUrl, "/api/agent-reads?agent=fiction-client");
    expect(filtered.body.items).toHaveLength(1);
    expect((await requestJson(baseUrl, "/api/agent-reads?pageSize=500")).status).toBe(400);

    const history = await requestJson<{ total: number; items: Array<{ tool: string }> }>(
      baseUrl,
      "/api/sessions/fiction-session-1/agent-reads",
    );
    expect(history.body.total).toBe(2);
    expect(history.body.items.map((item) => item.tool).sort()).toEqual(["work_recall", "work_search"]);
    const none = await requestJson<{ total: number }>(baseUrl, "/api/knowledge/missing/agent-reads");
    expect(none.body).toEqual({ total: 0, items: [] });
  });

  it("summarizes Agent read latency and failure codes per tool and masks internal errors", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-agent-read-stats-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Agent read stats project", root);
    store.updateProject(project.id, { status: "tracked" });
    store.recordAgentRead({
      tool: "work_recall",
      agentClient: "fiction-client",
      projectId: project.id,
      result: { outcome: "recall", hits: [] },
      durationMs: 40,
      responseChars: 2500,
    });
    store.recordAgentRead({ tool: "work_recall", projectId: project.id, errorCode: "database_busy", durationMs: 10 });
    store.recordAgentRead({ tool: "work_search", result: { outcome: "search", hits: [] } });

    const stats = await requestJson<{ tools: Array<Record<string, unknown>> }>(baseUrl, "/api/agent-reads/stats");
    expect(stats.status).toBe(200);
    expect(stats.body.tools).toEqual([
      {
        tool: "work_recall",
        count: 2,
        errorCount: 1,
        timedCount: 2,
        p50Ms: 10,
        p95Ms: 40,
        maxMs: 40,
        responseChars: { count: 1, p50: 2500, p95: 2500, total: 2500 },
        errorCodes: { database_busy: 1 },
      },
      expect.objectContaining({ tool: "work_search", count: 1, timedCount: 0, p95Ms: null }),
    ]);
    const filtered = await requestJson<{ tools: Array<{ tool: string; count: number }> }>(
      baseUrl,
      `/api/agent-reads/stats?projectId=${encodeURIComponent(project.id)}&agent=fiction-client`,
    );
    expect(filtered.body.tools.map(({ tool, count }) => ({ tool, count }))).toEqual([
      { tool: "work_recall", count: 1 },
    ]);

    const invalid = await requestJson<{ code: string }>(baseUrl, `/api/agent-reads/stats?agent=${"x".repeat(101)}`);
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe("invalid_input");

    vi.spyOn(store, "summarizeAgentReads").mockImplementationOnce(() => {
      throw new Error("private read audit storage detail");
    });
    const hidden = await requestJson<{ error: string; code: string }>(baseUrl, "/api/agent-reads/stats");
    expect(hidden.status).toBe(500);
    expect(hidden.body).toMatchObject({ error: "Internal server error.", code: "internal_error" });
    expect(JSON.stringify(hidden.body)).not.toContain("private read audit storage detail");
  });

  it("filters Sessions by Agent client and lists the available clients", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-agent-source-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Agent source project", root);
    store.updateProject(project.id, { status: "tracked" });
    const base = { projectRoot: root, summary: "Fictional agent source work.", changedFiles: [] as string[] };
    store.finalizeSession(
      { ...base, idempotencyKey: "a1", title: "From fiction client" },
      { agentClient: "fiction-client" },
    );
    store.finalizeSession({ ...base, idempotencyKey: "a2", title: "Unknown client" });

    const agents = await requestJson<{ agents: string[] }>(baseUrl, "/api/sessions/agents");
    expect(agents).toMatchObject({ status: 200, body: { agents: ["fiction-client"] } });

    const filtered = await requestJson<{ items: Array<{ title: string; agentClient?: string }> }>(
      baseUrl,
      "/api/sessions?agent=fiction-client",
    );
    expect(filtered.body.items).toEqual([
      expect.objectContaining({ title: "From fiction client", agentClient: "fiction-client" }),
    ]);
    const none = await requestJson<{ items: unknown[] }>(baseUrl, "/api/sessions?agent=missing-client");
    expect(none.body.items).toEqual([]);

    // Cursor mode: the same rows without a total; `completeness` always present on REST.
    const byCursor = await requestJson<{ items: unknown[]; completeness: { state: string }; pageInfo?: unknown }>(
      baseUrl,
      "/api/sessions?limit=1",
    );
    expect(byCursor).toMatchObject({ status: 200, body: { completeness: { state: "partial" } } });
    expect(byCursor.body.items).toHaveLength(1);
    expect(byCursor.body.pageInfo).toBeUndefined();
    expect((await requestJson(baseUrl, "/api/sessions?limit=1&page=2")).status).toBe(400);
    expect((await requestJson(baseUrl, "/api/sessions?cursor=bad%20cursor")).status).toBe(400);
    expect(await requestJson(baseUrl, "/api/sessions?cursor=abcdef")).toMatchObject({
      status: 200,
      body: { outcome: "invalid_cursor" },
    });
  });

  it("adds the Knowledge each Session of the page is the source of, in both list modes", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-created-knowledge-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Created Knowledge project", root);
    store.updateProject(project.id, { status: "tracked" });
    const base = { projectRoot: root, summary: "Fictional work.", changedFiles: [] as string[] };
    const source = store.finalizeSession({ ...base, idempotencyKey: "c1", title: "Source" });
    store.finalizeSession({ ...base, idempotencyKey: "c2", title: "Without Knowledge" });
    if (source.outcome !== "finalized") throw new Error("Expected a Session.");
    for (const key of ["k1", "k2"]) {
      store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: key,
          kind: "gotcha",
          title: `Fictional ${key}`,
          body: "Fictional body.",
          sessionId: source.session.id,
        },
        "agent",
      );
    }
    const expected = { [source.session.id]: 2 };
    const byPage = await requestJson<{ createdKnowledge: Record<string, number> }>(baseUrl, "/api/sessions");
    expect(byPage.body.createdKnowledge).toEqual(expected);
    const byCursor = await requestJson<{ createdKnowledge: Record<string, number> }>(baseUrl, "/api/sessions?limit=5");
    expect(byCursor.body.createdKnowledge).toEqual(expected);
  });

  it("lists, paginates, and updates outstanding items through the Web API", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-outstanding-items-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const project = store.addProject("Outstanding items API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-outstanding-items-finalize",
      title: "Outstanding items source",
      summary: "Creates two pending items for the REST list.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["First API item.", "Second API item."],
      },
    });
    if (finalized.outcome !== "finalized") {
      throw new Error("Expected the outstanding-items source Session to finalize.");
    }
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    const pending = await requestJson<{
      outcome: string;
      items: Array<{
        id: string;
        text: string;
        status: string;
        sourceSessionId: string;
        sourceSessionTitle: string;
        sourceSessionCompletedAt: string;
      }>;
      pageInfo: { page: number; pageSize: number; total: number };
    }>(baseUrl, `/api/outstanding-items?projectId=${project.id}&status=pending&page=1&pageSize=1`);
    expect(pending.status).toBe(200);
    expect(pending.body).toMatchObject({
      outcome: "outstanding_items",
      items: [
        {
          text: "First API item.",
          status: "pending",
          sourceSessionId: finalized.session.id,
          sourceSessionTitle: "Outstanding items source",
        },
      ],
      pageInfo: { page: 1, pageSize: 1, total: 2 },
    });
    const item = pending.body.items[0];
    if (!item) throw new Error("Expected the first pending item on page one.");

    const completedAt = new Date(item.sourceSessionCompletedAt);
    const completedDate = [
      completedAt.getFullYear().toString().padStart(4, "0"),
      (completedAt.getMonth() + 1).toString().padStart(2, "0"),
      completedAt.getDate().toString().padStart(2, "0"),
    ].join("-");
    const dateFiltered = await requestJson<{
      items: Array<{ text: string }>;
      pageInfo: { total: number };
    }>(baseUrl, `/api/outstanding-items?projectId=${project.id}&from=${completedDate}&to=${completedDate}&pageSize=0`);
    expect(dateFiltered.status).toBe(200);
    expect(dateFiltered.body).toMatchObject({
      items: [{ text: "First API item." }, { text: "Second API item." }],
      pageInfo: { total: 2 },
    });

    // #635: REST reads one source Session's items, and an id that names none is not an empty list.
    const sourced = await requestJson<{ items: unknown[]; pageInfo: { total: number } }>(
      baseUrl,
      `/api/outstanding-items?sourceSessionId=${finalized.session.id}`,
    );
    expect(sourced.body).toMatchObject({
      items: [{ text: "First API item." }, { text: "Second API item." }],
      pageInfo: { total: 2 },
    });
    const sourcedIds = await requestJson<{ itemIds: string[] }>(
      baseUrl,
      `/api/outstanding-items/ids?sourceSessionId=${finalized.session.id}`,
    );
    expect(sourcedIds.body.itemIds).toHaveLength(2);
    for (const path of ["/api/outstanding-items", "/api/outstanding-items/ids"]) {
      const missing = await requestJson(baseUrl, `${path}?sourceSessionId=missing`);
      expect(missing.body).toMatchObject({ outcome: "not_found", argument: "sourceSessionId" });
    }

    const completed = await requestJson<{
      outcome: string;
      duplicate: boolean;
      item: { id: string; text: string; status: string; sourceSessionId: string };
    }>(baseUrl, `/api/outstanding-items/${item.id}`, { method: "PATCH", body: { status: "completed" } });
    expect(completed).toMatchObject({
      status: 200,
      body: {
        outcome: "outstanding_item_updated",
        duplicate: false,
        item: {
          id: item.id,
          text: "First API item.",
          status: "completed",
          sourceSessionId: finalized.session.id,
        },
      },
    });

    const remaining = await requestJson<{
      items: Array<{ id: string; text: string }>;
      pageInfo: { total: number };
    }>(baseUrl, `/api/outstanding-items?projectId=${project.id}`);
    expect(remaining.body).toMatchObject({ items: [{ text: "Second API item." }], pageInfo: { total: 1 } });
    const secondItem = remaining.body.items[0];
    if (!secondItem) throw new Error("Expected the remaining pending item.");

    const walked = await requestJson<{
      outcome: string;
      itemIds: string[];
      completeness: { state: string };
    }>(baseUrl, `/api/outstanding-items/ids?projectId=${project.id}&status=pending&limit=5`);
    expect(walked).toMatchObject({
      status: 200,
      body: { outcome: "outstanding_item_ids", itemIds: [secondItem.id], completeness: { state: "complete" } },
    });
    const badCursor = await requestJson<{ outcome: string }>(
      baseUrl,
      `/api/outstanding-items/ids?projectId=${project.id}&cursor=not-a-cursor`,
    );
    expect(badCursor).toMatchObject({ status: 200, body: { outcome: "invalid_cursor" } });
    expect((await requestJson(baseUrl, "/api/outstanding-items/ids?limit=5001")).status).toBe(400);
    expect((await requestJson(baseUrl, "/api/outstanding-items/ids?cursor=bad%20cursor")).status).toBe(400);

    const beforeBatchEvents = store.exportProjectData({ projectIds: [project.id] }).tables.outstanding_item_events;
    const batch = await requestJson<{
      outcome: string;
      duplicate: boolean;
      updatedItemIds: string[];
      items: Array<{ id: string; status: string }>;
    }>(baseUrl, "/api/outstanding-items/batch", {
      method: "PATCH",
      body: { itemIds: [item.id, secondItem.id], status: "completed" },
    });
    expect(batch).toMatchObject({
      status: 200,
      body: {
        outcome: "outstanding_items_updated",
        duplicate: false,
        updatedItemIds: [secondItem.id],
        items: [
          expect.objectContaining({ id: item.id, status: "completed" }),
          expect.objectContaining({ id: secondItem.id, status: "completed" }),
        ],
      },
    });
    const afterBatchEvents = store.exportProjectData({ projectIds: [project.id] }).tables.outstanding_item_events;
    expect(afterBatchEvents).toHaveLength(beforeBatchEvents.length + 1);

    const repeatedBatch = await requestJson<{ outcome: string; duplicate: boolean }>(
      baseUrl,
      "/api/outstanding-items/batch",
      { method: "PATCH", body: { itemIds: [item.id, secondItem.id], status: "completed" } },
    );
    expect(repeatedBatch).toMatchObject({
      status: 200,
      body: { outcome: "outstanding_items_updated", duplicate: true },
    });
    expect(store.exportProjectData({ projectIds: [project.id] }).tables.outstanding_item_events).toHaveLength(
      afterBatchEvents.length,
    );

    const conflict = await requestJson(baseUrl, "/api/outstanding-items/batch", {
      method: "PATCH",
      body: { itemIds: [item.id, secondItem.id], status: "pending", expectedStatus: "pending" },
    });
    expect(conflict).toMatchObject({
      status: 409,
      body: {
        code: "conflict",
        details: {
          reason: "status_conflict",
          invalidItemIds: [item.id, secondItem.id],
          items: [{ id: item.id, status: "completed", version: expect.any(String) }, { id: secondItem.id }],
        },
      },
    });
    const single = (body: object) =>
      requestJson<{ item: { version: string } }>(baseUrl, `/api/outstanding-items/${item.id}`, {
        method: "PATCH",
        body,
      });
    const { version } = (await single({ status: "completed" })).body.item;
    expect(await single({ status: "pending", versions: { [item.id]: "not-this-one" } })).toMatchObject({
      status: 409,
      body: { code: "conflict", details: { reason: "status_conflict", items: [{ id: item.id, version }] } },
    });
    expect(
      await single({ status: "completed", expectedStatus: "completed", versions: { [item.id]: version } }),
    ).toMatchObject({ status: 200, body: { outcome: "outstanding_item_updated", duplicate: true } });
    const invalidItems = await requestJson(baseUrl, "/api/outstanding-items/batch", {
      method: "PATCH",
      body: { itemIds: [item.id, "missing-api-outstanding-item"], status: "pending" },
    });
    expect(invalidItems.status).toBe(400);
    const invalidBody = await requestJson(baseUrl, "/api/outstanding-items/batch", {
      method: "PATCH",
      body: { itemIds: [item.id], status: "pending", extra: true },
    });
    expect(invalidBody.status).toBe(400);

    store.updateProject(project.id, { status: "paused" });
    const skippedList = await requestJson<{ outcome: string; projectStatus: string }>(
      baseUrl,
      `/api/outstanding-items?projectId=${project.id}`,
    );
    expect(skippedList.body).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
    const skippedUpdate = await requestJson<{ outcome: string; projectStatus: string }>(
      baseUrl,
      `/api/outstanding-items/${item.id}`,
      { method: "PATCH", body: { status: "not_needed" } },
    );
    expect(skippedUpdate.body).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
    const skippedBatch = await requestJson<{ outcome: string; projectStatus: string }>(
      baseUrl,
      "/api/outstanding-items/batch",
      { method: "PATCH", body: { itemIds: [item.id, secondItem.id], status: "pending" } },
    );
    expect(skippedBatch).toMatchObject({
      status: 200,
      body: { outcome: "skipped", projectStatus: "paused" },
    });
  });

  it("derives closedBy for outstanding items and validates the closedBy filter", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-outstanding-closed-by-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const project = store.addProject("Outstanding closedBy API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalize = (key: string, nextSteps: string[]) =>
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: key,
        summary: `Synthetic ${key}.`,
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
      });
    const finalized = finalize("api-closed-by-source", ["Dropped by source", "Closed by person"]);
    if (finalized.outcome !== "finalized") throw new Error("Expected the source Session to finalize.");
    finalize("api-closed-by-source", ["Dropped by source", "Closed by person"]);
    store.updateSessionWorkSummary(
      {
        sessionId: finalized.session.id,
        idempotencyKey: "api-closed-by-drop",
        mode: "replace",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Closed by person"] },
      },
      "agent",
    );
    const listed = store.listOutstandingItems({ projectId: project.id, status: "pending", pageSize: 0 });
    if (listed.outcome !== "outstanding_items") throw new Error("Expected the pending list.");
    const person = listed.items.find((item) => item.text === "Closed by person");
    if (!person) throw new Error("Expected the retained item.");
    store.updateOutstandingItemStatus(person.id, "not_needed", "web");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    const all = await requestJson<{ items: Array<{ text: string; closedBy?: string }> }>(
      baseUrl,
      `/api/outstanding-items?projectId=${project.id}&status=not_needed&pageSize=0`,
    );
    expect(all.body.items.map((item) => [item.text, item.closedBy]).sort()).toEqual([
      ["Closed by person", "user"],
      ["Dropped by source", "source_session"],
    ]);
    const sourceOnly = await requestJson<{ items: Array<{ text: string }>; pageInfo: { total: number } }>(
      baseUrl,
      `/api/outstanding-items?projectId=${project.id}&status=not_needed&closedBy=source_session`,
    );
    expect(sourceOnly.body).toMatchObject({ items: [{ text: "Dropped by source" }], pageInfo: { total: 1 } });
    const others = await requestJson<{ items: Array<{ text: string }> }>(
      baseUrl,
      `/api/outstanding-items?projectId=${project.id}&status=not_needed&closedBy=later_session,user,cleanup_review,migration`,
    );
    expect(others.body.items.map((item) => item.text)).toEqual(["Closed by person"]);
    for (const query of [
      "status=not_needed&closedBy=robot",
      "status=pending&closedBy=user",
      "status=not_needed&closedBy=,",
    ]) {
      const invalid = await requestJson(baseUrl, `/api/outstanding-items?projectId=${project.id}&${query}`);
      expect(invalid.status).toBe(400);
    }
  });

  it("validates outstanding item filters and masks storage errors", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-outstanding-items-validation-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    store.listOutstandingItems = () => {
      throw new Error("private outstanding item storage detail");
    };
    store.updateOutstandingItemStatus = () => {
      throw new Error("private outstanding item storage detail");
    };
    store.batchUpdateOutstandingItemStatus = () => {
      throw new Error("private outstanding item storage detail");
    };
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    const invalidFilters = await requestJson<{ code: string }>(baseUrl, "/api/outstanding-items?status=resolved");
    expect(invalidFilters.status).toBe(400);
    expect(invalidFilters.body.code).toBe("invalid_input");
    const invalidCalendarDate = await requestJson<{ code: string }>(baseUrl, "/api/outstanding-items?from=2026-02-30");
    expect(invalidCalendarDate.status).toBe(400);
    const reversedDateRange = await requestJson<{ code: string }>(
      baseUrl,
      "/api/outstanding-items?from=2026-09-30&to=2026-09-01",
    );
    expect(reversedDateRange.status).toBe(400);
    const invalidStatus = await requestJson<{ code: string }>(baseUrl, "/api/outstanding-items/item-1", {
      method: "PATCH",
      body: { status: "resolved" },
    });
    expect(invalidStatus.status).toBe(400);
    expect(invalidStatus.body.code).toBe("invalid_input");

    for (const result of [
      await requestJson<{ error: string; code: string }>(baseUrl, "/api/outstanding-items"),
      await requestJson<{ error: string; code: string }>(baseUrl, "/api/outstanding-items/item-1", {
        method: "PATCH",
        body: { status: "completed" },
      }),
    ]) {
      expect(result.status).toBe(500);
      expect(result.body).toMatchObject({ error: "Internal server error.", code: "internal_error" });
      expect(JSON.stringify(result.body)).not.toContain("private outstanding item storage detail");
    }
    const hiddenBatchError = await requestJson<{ error: string; code: string }>(
      baseUrl,
      "/api/outstanding-items/batch",
      { method: "PATCH", body: { itemIds: ["item-1"], status: "completed" } },
    );
    expect(hiddenBatchError.status).toBe(500);
    expect(hiddenBatchError.body).toMatchObject({ error: "Internal server error.", code: "internal_error" });
    expect(JSON.stringify(hiddenBatchError.body)).not.toContain("private outstanding item storage detail");
  });

  it("lists, confirms, and promotes Agent decisions through the Web review API", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-session-decisions-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Decision API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-session-decisions",
      title: "Agent decision API fixture",
      summary: "Exercises the Web-only decision review routes.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [
          { text: "Confirm the first autonomous choice.", origin: "agent_autonomous" },
          { text: "Promote the second autonomous choice.", origin: "agent_autonomous" },
        ],
        verification: [],
        nextSteps: [],
      },
      completedAt: "2026-09-26T12:00:00.000Z",
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected the API fixture Session to finalize.");

    const listed = await requestJson<{
      outcome: string;
      pendingCount: number;
      items: Array<{ id: string; text: string; sessionId: string; sessionTitle: string; origin: string }>;
    }>(baseUrl, `/api/session-decisions?projectRoot=${encodeURIComponent(root)}&status=pending`);
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({
      outcome: "session_decisions",
      pendingCount: 2,
      items: [
        {
          text: "Confirm the first autonomous choice.",
          sessionId: finalized.session.id,
          sessionTitle: finalized.session.title,
          origin: "agent_autonomous",
        },
        {
          text: "Promote the second autonomous choice.",
          sessionId: finalized.session.id,
          sessionTitle: finalized.session.title,
          origin: "agent_autonomous",
        },
      ],
    });

    const confirmTarget = listed.body.items.find((item) => item.text.startsWith("Confirm"));
    const promoteTarget = listed.body.items.find((item) => item.text.startsWith("Promote"));
    if (!confirmTarget || !promoteTarget) throw new Error("Expected both autonomous decisions in the inbox.");
    const confirmed = await requestJson<{ outcome: string; decision: { reviewStatus: string } }>(
      baseUrl,
      `/api/session-decisions/${confirmTarget.id}/review`,
      { method: "PATCH", body: { projectRoot: root, reviewStatus: "confirmed" } },
    );
    expect(confirmed).toMatchObject({
      status: 200,
      body: { outcome: "session_decision_reviewed", decision: { reviewStatus: "confirmed" } },
    });

    const knowledge = await requestJson<{ outcome: string; knowledge: { id: string } }>(baseUrl, "/api/knowledge", {
      method: "POST",
      body: {
        projectRoot: root,
        idempotencyKey: "api-session-decision-knowledge",
        kind: "decision",
        title: "Promoted API decision",
        body: "The Agent choice is preserved as reusable project Knowledge.",
        sessionId: finalized.session.id,
      },
    });
    expect(knowledge.body.outcome).toBe("knowledge_recorded");
    const promoted = await requestJson<{
      outcome: string;
      decision: { reviewStatus: string; knowledgeId: string };
    }>(baseUrl, `/api/session-decisions/${promoteTarget.id}/review`, {
      method: "PATCH",
      body: { projectRoot: root, reviewStatus: "promoted", knowledgeId: knowledge.body.knowledge.id },
    });
    expect(promoted).toMatchObject({
      status: 200,
      body: {
        outcome: "session_decision_reviewed",
        decision: { reviewStatus: "promoted", knowledgeId: knowledge.body.knowledge.id },
      },
    });
    const pending = await requestJson<{ pendingCount: number; items: unknown[] }>(
      baseUrl,
      `/api/session-decisions?projectRoot=${encodeURIComponent(root)}`,
    );
    expect(pending.body).toEqual({
      outcome: "session_decisions",
      project: { id: project.id, name: project.name },
      items: [],
      pendingCount: 0,
      total: 0,
      unspecifiedOriginCount: 0,
      completeness: { state: "complete" },
    });
  });

  it("lists the decisions that wait for a review where a request names no status, and all of a state it asks for", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-decision-default-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    store.updateProject(store.addProject("Decision default fixture", root).id, { status: "tracked" });
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-decision-default",
      title: "Decision default fixture",
      summary: "One decision of each origin.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [
          { text: "Water the pears.", origin: "agent_autonomous" },
          { text: "Plant the pears.", origin: "user_requested", places: [{ place: "The orchard" }] },
          "Buy the pears.",
        ],
        verification: [],
        nextSteps: [],
      },
    });
    const textsOf = async (filter: string) => {
      const path = `/api/session-decisions?projectRoot=${encodeURIComponent(root)}${filter}`;
      return (await requestJson<{ items: Array<{ text: string }> }>(baseUrl, path)).body.items.map(({ text }) => text);
    };
    expect(await textsOf("")).toEqual(["Water the pears."]);
    expect(await textsOf("&status=pending")).toEqual(["Water the pears."]);
    expect(await textsOf("&followUp=done")).toEqual(["Plant the pears."]);
  });

  it("searches the text of tracked projects' Knowledge pages", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-page-search-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Page search API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-page-search",
      title: "Page search API fixture",
      summary: "Source for the page.",
      workSummary: { outcomes: ["Page source."], scope: [], decisions: [], verification: [], nextSteps: [] },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected the API fixture Session to finalize.");
    const requested = store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
    if (requested.outcome !== "knowledge_page_update_requested") throw new Error("Expected a page.");
    store.updateKnowledgePage({
      pageId: requested.page.id,
      sections: [{ heading: "Layout", content: "The quorum lives here.", sourceSessionIds: [finalized.session.id] }],
    });

    const found = await requestJson(baseUrl, "/api/knowledge-pages/search?q=quorum");
    expect(found.body).toMatchObject({
      outcome: "knowledge_page_search",
      completeness: { state: "complete" },
      items: [
        {
          pageId: requested.page.id,
          projectName: "Page search API fixture",
          titleMatched: false,
          sections: [{ index: 0, heading: "Layout", headingUnique: true, excerpt: "The quorum lives here." }],
        },
      ],
    });
    expect(JSON.stringify(found.body)).not.toMatch(/more|needsReview/);
    store.setSessionVoid({ sessionId: finalized.session.id, voided: true, reason: "Recorded twice." });
    const marked = await requestJson(baseUrl, "/api/knowledge-pages/search?q=quorum");
    expect(marked.body).toMatchObject({ items: [{ pageId: requested.page.id, needsReview: true }] });
    for (const query of ["", "?q=", "?q=%20%20", `?q=${"a".repeat(201)}`]) {
      expect((await requestJson(baseUrl, `/api/knowledge-pages/search${query}`)).status).toBe(400);
    }
    expect((await requestJson(baseUrl, `/api/knowledge-pages/search?q=${"a".repeat(200)}`)).status).toBe(200);

    store.updateProject(project.id, { status: "paused" });
    expect((await requestJson(baseUrl, "/api/knowledge-pages/search?q=quorum")).body).toMatchObject({ items: [] });

    vi.spyOn(store, "searchKnowledgePages").mockImplementation(() => {
      throw new Error("SQLITE: /private/path secret");
    });
    const failed = await requestJson(baseUrl, "/api/knowledge-pages/search?q=quorum");
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain("secret");
  });

  it("lists, requests, edits, and versions standing Knowledge pages through the Web API", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-knowledge-pages-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Knowledge page API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-knowledge-pages",
      title: "Knowledge page API fixture",
      summary: "Source for the page.",
      workSummary: { outcomes: ["Page source."], scope: [], decisions: [], verification: [], nextSteps: [] },
      completedAt: "2026-09-26T12:00:00.000Z",
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected the API fixture Session to finalize.");

    const requested = await requestJson<{
      outcome: string;
      page: { id: string; status: string; updateRequests: Array<{ id: string }> };
    }>(baseUrl, "/api/knowledge-pages/update-requests", {
      method: "POST",
      body: { projectRoot: root, slug: "architecture" },
    });
    expect(requested.body).toMatchObject({ outcome: "knowledge_page_update_requested", page: { status: "empty" } });
    const invalid = await requestJson(baseUrl, "/api/knowledge-pages/update-requests", {
      method: "POST",
      body: { projectRoot: root, slug: "Not A Slug" },
    });
    expect(invalid.status).toBe(400);

    const pageId = requested.body.page.id;
    const edited = await requestJson(baseUrl, `/api/knowledge-pages/${pageId}`, {
      method: "PATCH",
      body: {
        sections: [{ heading: "Layout", content: "Hand-written.", sourceSessionIds: [finalized.session.id] }],
        seenRequestIds: requested.body.page.updateRequests.map(({ id }) => id),
      },
    });
    expect(edited.body).toMatchObject({ outcome: "knowledge_page_updated", page: { version: 1, lastAuthor: "web" } });
    const unsourced = await requestJson(baseUrl, `/api/knowledge-pages/${pageId}`, {
      method: "PATCH",
      body: { sections: [{ heading: "Layout", content: "No source.", sourceSessionIds: [] }] },
    });
    expect(unsourced.status).toBe(400);

    const listed = await requestJson<{ items: Array<{ slug: string; version: number }> }>(
      baseUrl,
      `/api/knowledge-pages?projectRoot=${encodeURIComponent(root)}`,
    );
    expect(listed.body.items).toEqual([expect.objectContaining({ slug: "architecture", version: 1 })]);

    // `limit` or `cursor` selects the list by last save: no page text, and the totals of the whole scope.
    buildProjections(store);
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "pitfalls" });
    const first = await requestJson<{ completeness: { nextCursor: string } }>(
      baseUrl,
      `/api/knowledge-pages?projectRoot=${encodeURIComponent(root)}&limit=1`,
    );
    expect(first.body).toEqual({
      outcome: "knowledge_page_list",
      items: [
        {
          id: expect.any(String),
          projectId: project.id,
          slug: "pitfalls",
          title: expect.any(String),
          version: 0,
          savedAt: expect.any(String),
          updateRequestedAt: expect.any(String),
          newSessionCount: 0,
          lateSessionCount: 0,
          needsReview: false,
        },
      ],
      totals: { pages: 2, waiting: 1 },
      completeness: { state: "partial", reason: "page_limit", nextCursor: expect.any(String) },
    });
    const second = await requestJson(
      baseUrl,
      `/api/knowledge-pages?projectRoot=${encodeURIComponent(root)}&limit=1&cursor=${first.body.completeness.nextCursor}`,
    );
    expect(second.body).toMatchObject({ items: [{ slug: "architecture" }], completeness: { state: "complete" } });
    const elsewhere = await requestJson(baseUrl, `/api/knowledge-pages?cursor=${first.body.completeness.nextCursor}`);
    expect(elsewhere.body).toMatchObject({ outcome: "invalid_cursor" });
    expect((await requestJson(baseUrl, "/api/knowledge-pages?limit=0")).status).toBe(400);

    const versions = await requestJson<{ versions: Array<{ id: string }> }>(
      baseUrl,
      `/api/knowledge-pages/${pageId}/versions`,
    );
    expect(versions.body).toEqual({
      outcome: "knowledge_page_version_list",
      pageId,
      versions: [
        { id: expect.any(String), version: 1, title: expect.any(String), author: "web", createdAt: expect.any(String) },
      ],
      completeness: { state: "complete" },
      total: 1,
    });
    // The summary switch of 1.7 is gone; a caller that still sends it gets the same list.
    const legacy = await requestJson(baseUrl, `/api/knowledge-pages/${pageId}/versions?view=summary&limit=1`);
    expect(legacy.body).toEqual(versions.body);
    const one = await requestJson(baseUrl, `/api/knowledge-pages/${pageId}/versions/${versions.body.versions[0]!.id}`);
    expect(one.body).toMatchObject({
      outcome: "knowledge_page_version",
      isCurrent: true,
      version: { version: 1, author: "web", sections: [expect.objectContaining({ heading: expect.any(String) })] },
    });
    const badCursor = await requestJson(baseUrl, `/api/knowledge-pages/${pageId}/versions?cursor=not-a-cursor`);
    expect(badCursor.body).toMatchObject({ outcome: "invalid_cursor" });
    const missing = await requestJson(baseUrl, "/api/knowledge-pages/no-such-page/versions");
    expect(missing.body).toMatchObject({ outcome: "not_found" });

    await requestJson(baseUrl, `/api/knowledge-pages/${pageId}`, {
      method: "PATCH",
      body: { sections: [{ heading: "Layout", content: "Second.", sourceSessionIds: [finalized.session.id] }] },
    });
    // `limit` is clamped to 1–100 and a value that is not a number reads as the default 50; none of them is a 400.
    for (const [limit, count] of [
      ["0", 1],
      ["1000", 2],
      ["abc", 2],
    ] as const) {
      const clamped = await requestJson<{ versions: unknown[] }>(
        baseUrl,
        `/api/knowledge-pages/${pageId}/versions?limit=${limit}`,
      );
      expect(clamped.status, `limit=${limit}`).toBe(200);
      expect(clamped.body.versions, `limit=${limit}`).toHaveLength(count);
    }
    const both = await requestJson<{ versions: Array<{ id: string }> }>(
      baseUrl,
      `/api/knowledge-pages/${pageId}/versions`,
    );
    const newest = await requestJson(baseUrl, `/api/knowledge-pages/${pageId}/versions/${both.body.versions[0]!.id}`);
    expect(newest.body).toMatchObject({ isCurrent: true, previousVersionId: both.body.versions[1]!.id });
    const oldest = await requestJson(baseUrl, `/api/knowledge-pages/${pageId}/versions/${both.body.versions[1]!.id}`);
    expect(oldest.body).not.toHaveProperty("previousVersionId");
    // The number the list's first page gives is the one the delete confirmation reads on its own.
    expect(both.body).toMatchObject({ total: 2 });
    const counted = await requestJson(baseUrl, `/api/knowledge-pages/${pageId}/version-count`);
    expect(counted).toMatchObject({
      status: 200,
      body: { outcome: "knowledge_page_version_count", pageId, versionCount: 2 },
    });
    const uncounted = await requestJson(baseUrl, "/api/knowledge-pages/no-such-page/version-count");
    expect(uncounted.body).toMatchObject({ outcome: "not_found" });
    // The count's storage failure reaches the browser as the generic internal error, without the storage detail.
    vi.spyOn(store, "countKnowledgePageVersions").mockImplementationOnce(() => {
      throw new Error("private version count storage detail");
    });
    const hidden = await requestJson<{ error: string; code: string }>(
      baseUrl,
      `/api/knowledge-pages/${pageId}/version-count`,
    );
    expect(hidden.status).toBe(500);
    expect(hidden.body).toMatchObject({ error: "Internal server error.", code: "internal_error" });
    expect(JSON.stringify(hidden.body)).not.toContain("private version count storage detail");
    // A page of a project that is no longer tracked is skipped, not counted.
    store.updateProject(project.id, { status: "paused" });
    const skipped = await requestJson(baseUrl, `/api/knowledge-pages/${pageId}/version-count`);
    expect(skipped).toMatchObject({ status: 200, body: { outcome: "skipped", projectStatus: "paused" } });
    expect(skipped.body).not.toHaveProperty("versionCount");
  });

  it("does not expose the internal section baseline in Knowledge page responses after a section update", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-knowledge-sections-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Knowledge section API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-knowledge-sections",
      title: "Knowledge section API fixture",
      summary: "Source for the page.",
      workSummary: { outcomes: ["Page source."], scope: [], decisions: [], verification: [], nextSteps: [] },
      completedAt: "2026-09-26T12:00:00.000Z",
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected the API fixture Session to finalize.");
    const cite = [finalized.session.id];
    const target = { projectRoot: root, slug: "architecture" };
    store.requestKnowledgePageUpdate(target);
    const context = store.getKnowledgePageContext(target);
    if (context.outcome !== "knowledge_page_context") throw new Error("Expected a full page context.");
    store.saveKnowledgePage({
      ...target,
      idempotencyKey: "api-sections-full",
      reviewToken: context.reviewToken,
      sections: [
        { heading: "Layout", content: "Packages and apps.", sourceSessionIds: cite },
        { heading: "Rules", content: "Declare before use.", sourceSessionIds: cite },
      ],
    });
    const focused = store.getKnowledgePageContext({ ...target, headings: ["Layout"] });
    if (focused.outcome !== "knowledge_page_context" || !("reviewToken" in focused)) {
      throw new Error("Expected a focused context with a reviewToken.");
    }
    const updated = store.saveKnowledgePage({
      ...target,
      idempotencyKey: "api-sections-update",
      reviewToken: focused.reviewToken,
      upsertSections: [{ heading: "Layout", content: "Packages, apps and tests.", sourceSessionIds: cite }],
    });
    expect(updated).toMatchObject({ outcome: "knowledge_page_saved", sectionChanges: { replaced: ["Layout"] } });

    const listed = await requestJson<{ items: Array<{ id: string; sections: Array<Record<string, unknown>> }> }>(
      baseUrl,
      `/api/knowledge-pages?projectRoot=${encodeURIComponent(root)}`,
    );
    const page = listed.body.items[0];
    expect(page?.sections.map((section) => section.content)).toEqual([
      "Packages, apps and tests.",
      "Declare before use.",
    ]);
    for (const section of page?.sections ?? []) expect(section).not.toHaveProperty("sourcedThrough");
    const versions = await requestJson<{ versions: Array<{ id: string }> }>(
      baseUrl,
      `/api/knowledge-pages/${page?.id}/versions`,
    );
    expect(versions.body.versions.length).toBeGreaterThan(0);
    // The list carries no sections; each version's sections come from its by-ID read.
    for (const summary of versions.body.versions) {
      const version = await requestJson<{ version: { sections: Array<Record<string, unknown>> } }>(
        baseUrl,
        `/api/knowledge-pages/${page?.id}/versions/${summary.id}`,
      );
      expect(version.body.version.sections.length).toBeGreaterThan(0);
      for (const section of version.body.version.sections) expect(section).not.toHaveProperty("sourcedThrough");
    }
  });

  it("lists the high-value Session backlog with Knowledge candidates and returns what remains after a request", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-candidate-backlog-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Candidate backlog API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    for (let index = 0; index < 12; index += 1) {
      const finalized = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `api-candidate-backlog-${index}`,
        title: `Backlog fixture ${index}`,
        summary: "Source for the backlog.",
        workSummary: {
          outcomes: ["Backlog source."],
          scope: [],
          decisions: index < 2 ? [{ text: `Decision ${index}`, origin: "user_requested" }] : [],
          verification: [],
          nextSteps: [],
        },
        completedAt: `2026-09-26T12:${String(index).padStart(2, "0")}:00.000Z`,
      });
      if (finalized.outcome !== "finalized") throw new Error("Expected the backlog fixture Session to finalize.");
    }

    const before = await requestJson(baseUrl, `/api/knowledge/candidates?projectRoot=${encodeURIComponent(root)}`);
    expect(before.body).toMatchObject({
      outcome: "knowledge_candidates",
      backlog: [{ projectId: project.id, uncoveredSessions: 12, highValueSessions: 2 }],
    });
    const unscoped = await requestJson(baseUrl, "/api/knowledge/candidates");
    expect(unscoped.body).toMatchObject({ backlog: [{ projectId: project.id, uncoveredSessions: 12 }] });

    const requested = await requestJson(baseUrl, "/api/knowledge/candidate-requests", {
      method: "POST",
      body: { projectRoot: root },
    });
    expect(requested.body).toMatchObject({
      outcome: "knowledge_candidate_request",
      duplicate: false,
      request: { sourceSessionIds: expect.arrayContaining([expect.any(String)]) },
      remaining: { uncoveredSessions: 10, highValueSessions: 0 },
    });
    const after = await requestJson(baseUrl, `/api/knowledge/candidates?projectRoot=${encodeURIComponent(root)}`);
    expect(after.body).toMatchObject({ backlog: [], openRequests: [{ status: "pending" }] });

    // The list reads on by cursor and counts every pending candidate in total.
    const request = (requested.body as { request: { id: string; sourceSessionIds: string[] } }).request;
    store.submitKnowledgeCandidates({
      requestId: request.id,
      candidates: ["One", "Two", "Three"].map((title) => ({
        sourceSessionId: request.sourceSessionIds[0]!,
        kind: "gotcha" as const,
        title: `Paged candidate ${title}`,
        body: `${title} body.`,
        rationale: "Paging fixture.",
      })),
    });
    const listUrl = `/api/knowledge/candidates?projectRoot=${encodeURIComponent(root)}&limit=2`;
    const first = await requestJson(baseUrl, listUrl);
    expect(first.body).toMatchObject({ total: 3, items: { length: 2 }, completeness: { state: "partial" } });
    const cursor = (first.body as { completeness: { nextCursor: string } }).completeness.nextCursor;
    const second = await requestJson(baseUrl, `${listUrl}&cursor=${encodeURIComponent(cursor)}`);
    // A cursor call answers with the list alone: no total, open requests or backlog.
    expect(second.body).toMatchObject({ items: { length: 1 }, completeness: { state: "complete" } });
    expect(Object.keys(second.body as object).sort()).toEqual(["completeness", "items", "outcome"]);
    const accepted = await requestJson(
      baseUrl,
      `/api/knowledge/candidates?projectRoot=${encodeURIComponent(root)}&status=accepted&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(accepted.body).toMatchObject({ outcome: "invalid_cursor", reason: "other_query" });
    expect((await requestJson(baseUrl, `${listUrl.replace("limit=2", "limit=0")}`)).status).toBe(400);
  });

  it("answers skipped_source_voided when a candidate of a voided Session is accepted (#605)", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-candidate-void-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Voided source", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "voided-source",
      title: "Fictional session",
      summary: "Fictional summary.",
      workSummary: { outcomes: [], scope: [], decisions: ["Decided."], verification: [], nextSteps: [] },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected the fixture Session to finalize.");
    const requested = store.requestKnowledgeCandidates(root);
    if (requested.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
    const submitted = store.submitKnowledgeCandidates({
      requestId: requested.request.id,
      candidates: [
        { sourceSessionId: finalized.session.id, kind: "gotcha", title: "Frost", body: "Cover.", rationale: "Kept." },
      ],
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Expected submitted candidates.");
    store.setSessionVoid({ sessionId: finalized.session.id, voided: true, reason: "Fictional mistake." });

    const decided = await requestJson(baseUrl, `/api/knowledge/candidates/${submitted.candidates[0]!.id}/decision`, {
      method: "POST",
      body: { decision: "accept" },
    });
    expect(decided).toMatchObject({
      status: 200,
      body: { outcome: "skipped_source_voided", candidate: { status: "proposed" }, reason: expect.any(String) },
    });
  });

  it("cancels an open Knowledge candidate request and rejects what cannot be cancelled", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-candidate-cancel-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Candidate cancel API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-candidate-cancel",
      title: "Cancel fixture",
      summary: "Source for the cancellation.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    });
    const requested = await requestJson(baseUrl, "/api/knowledge/candidate-requests", {
      method: "POST",
      body: { projectRoot: root },
    });
    const requestId = (requested.body as { request: { id: string } }).request.id;
    const path = `/api/knowledge/candidate-requests/${requestId}/cancel`;
    const cancelled = await requestJson(baseUrl, path, { method: "POST", body: {} });
    expect(cancelled.body).toMatchObject({
      outcome: "knowledge_candidate_request_cancelled",
      duplicate: false,
      request: { status: "cancelled" },
    });
    expect((await requestJson(baseUrl, path, { method: "POST", body: {} })).body).toMatchObject({ duplicate: true });
    const missing = await requestJson(baseUrl, "/api/knowledge/candidate-requests/missing/cancel", {
      method: "POST",
      body: {},
    });
    expect(missing.body).toMatchObject({ outcome: "not_found" });
    const after = await requestJson(baseUrl, `/api/knowledge/candidates?projectRoot=${encodeURIComponent(root)}`);
    expect(after.body).toMatchObject({ openRequests: [] });
  });

  it("serves hotspots with validated filters", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-hotspots-test-"));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Hotspot API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    for (const key of ["one", "two"]) {
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `api-hotspot-${key}`,
        title: `Hotspot ${key}`,
        summary: "Changed the same file.",
        changedFiles: ["src/Hive.ts"],
        verification: { status: key === "one" ? "failed" : "passed" },
        completedAt: "2026-09-26T12:00:00.000Z",
      });
    }

    const listed = await requestJson<{ outcome: string; items: Array<{ path: string; sessionCount: number }> }>(
      baseUrl,
      `/api/insights/hotspots?projectId=${project.id}&groupBy=file&from=2026-09-01&limit=5`,
    );
    expect(listed.body).toMatchObject({
      outcome: "hotspots",
      items: [{ path: "src/Hive.ts", sessionCount: 2, failedCount: 1 }],
    });
    const member = `/api/insights/hotspots/sessions?projectId=${project.id}&path=src/hive.ts&from=2026-09-01&limit=1`;
    type Members = { outcome: string; items: Array<{ title: string }>; completeness: { nextCursor?: string } };
    const first = await requestJson<Members>(baseUrl, member);
    expect(first.body).toMatchObject({ outcome: "hotspot_sessions", items: [{ title: "Hotspot two" }] });
    const second = await requestJson<Members>(baseUrl, `${member}&cursor=${first.body.completeness.nextCursor}`);
    expect(second.body).toMatchObject({ items: [{ title: "Hotspot one" }], completeness: { state: "complete" } });
    expect((await requestJson(baseUrl, `/api/insights/hotspots/sessions?projectId=${project.id}`)).status).toBe(400);
    const invalid = await requestJson(baseUrl, "/api/insights/hotspots?groupBy=folder");
    expect(invalid.status).toBe(400);
    const reversed = await requestJson(baseUrl, "/api/insights/hotspots?from=2026-09-30&to=2026-09-01");
    expect(reversed.status).toBe(400);
  });

  it("serves per-day activity counts with validated ranges", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-activity-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Activity API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    for (const key of ["one", "two"]) {
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `api-activity-${key}`,
        title: `Activity ${key}`,
        summary: "Finished some work.",
        completedAt: "2026-09-26T12:00:00.000Z",
      });
    }

    const listed = await requestJson(baseUrl, "/api/insights/activity?from=2026-09-01&to=2026-09-30");
    expect(listed.body).toMatchObject({ outcome: "activity", days: [{ date: "2026-09-26", sessions: 2 }] });
    const empty = await requestJson(baseUrl, "/api/insights/activity?from=2026-01-01&to=2026-01-31");
    expect(empty.body).toMatchObject({ outcome: "activity", days: [] });
    expect((await requestJson(baseUrl, "/api/insights/activity?from=2026-09-01")).status).toBe(400);
    expect((await requestJson(baseUrl, "/api/insights/activity?from=2026-09-30&to=2026-09-01")).status).toBe(400);
    expect((await requestJson(baseUrl, "/api/insights/activity?from=2025-01-01&to=2026-09-30")).status).toBe(400);
    expect((await requestJson(baseUrl, "/api/insights/activity?from=2025-08-27&to=2026-09-30")).status).toBe(200);
  });

  it("serves derived graph edges on request and explains graph paths", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-graph-path-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Graph path API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const sessionIds: string[] = [];
    for (const key of ["one", "two", "three"]) {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `api-graph-path-${key}`,
        title: `Graph ${key}`,
        summary: "Changed two files together.",
        changedFiles: ["src/a.ts", "src/b.ts"],
        verification: { status: "passed" },
      });
      if (result.outcome === "finalized") sessionIds.push(result.session.id);
    }

    const plain = await requestJson<{ edges: Array<{ kind: string }> }>(baseUrl, `/api/graph?projectId=${project.id}`);
    expect(plain.body.edges.some((edge) => edge.kind === "co_changed")).toBe(false);
    const derived = await requestJson<{ edges: Array<{ kind: string; provenance: string }> }>(
      baseUrl,
      `/api/graph?projectId=${project.id}&includeDerived=true`,
    );
    expect(derived.body.edges.filter((edge) => edge.kind === "co_changed")).toEqual([
      expect.objectContaining({ provenance: "derived" }),
    ]);

    // The running service builds the path index; here it is built before the question.
    buildProjections(store);
    const path = await requestJson<{ outcome: string; found: boolean; steps: unknown[] }>(
      baseUrl,
      `/api/graph/path?projectId=${project.id}&from=${encodeURIComponent(`file:${project.id}:src/a.ts`)}&to=${encodeURIComponent(`file:${project.id}:src/b.ts`)}&includeDerived=true`,
    );
    expect(path.body).toMatchObject({ outcome: "graph_path", found: true, steps: [expect.anything()] });
    const invalid = await requestJson(baseUrl, "/api/graph/path?from=&to=x");
    expect(invalid.status).toBe(400);

    // One walk: a page carries completeness and, while partial, the cursor; totals come with the first page only.
    type Page = { completeness: { state: string; nextCursor?: string }; totalNodes?: number; pageInfo: object };
    const first = await requestJson<Page>(baseUrl, `/api/graph?projectId=${project.id}&pageSize=3&maxEdges=2`);
    expect(first.body.completeness).toMatchObject({ state: "partial", reason: "page_limit" });
    expect(first.body.totalNodes).toBe(6);
    expect(first.body.pageInfo).not.toHaveProperty("offset");
    const next = await requestJson<Page>(
      baseUrl,
      `/api/graph?projectId=${project.id}&pageSize=3&maxEdges=2&cursor=${encodeURIComponent(first.body.completeness.nextCursor!)}`,
    );
    expect(next.status).toBe(200);
    expect(next.body.totalNodes).toBeUndefined();
    const refused = await requestJson(
      baseUrl,
      `/api/graph?pageSize=3&cursor=${encodeURIComponent(first.body.completeness.nextCursor!)}`,
    );
    expect(refused).toMatchObject({ status: 200, body: { outcome: "invalid_cursor", reason: "other_query" } });
  });

  it("serves the timeline and rejects ranges over a year", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-timeline-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Timeline API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-timeline",
      title: "Timeline fixture",
      summary: "One Session on the timeline.",
      verification: { status: "passed" },
      completedAt: "2026-09-10T12:00:00.000Z",
    });

    const timeline = await requestJson<{ outcome: string; sessions: Array<{ title: string }> }>(
      baseUrl,
      `/api/insights/timeline?projectId=${project.id}&from=2026-09-01&to=2026-09-30`,
    );
    expect(timeline.body).toMatchObject({ outcome: "timeline", sessions: [{ title: "Timeline fixture" }] });
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-timeline-2",
      title: "Earlier timeline fixture",
      summary: "An earlier Session on the timeline.",
      verification: { status: "failed" },
      completedAt: "2026-09-03T12:00:00.000Z",
    });
    const range = `projectId=${project.id}&from=2026-09-01&to=2026-09-30&timeZone=UTC`;
    const first = await requestJson<{ completeness: { nextCursor?: string }; totals: object }>(
      baseUrl,
      `/api/insights/timeline?${range}&limit=1`,
    );
    expect(first.body).toMatchObject({
      timeZone: "UTC",
      sessions: [{ title: "Timeline fixture" }],
      completeness: { state: "partial" },
      totals: {
        days: [
          { date: "2026-09-03", sessions: 1, failed: 1 },
          { date: "2026-09-10", sessions: 1, passed: 1 },
        ],
      },
    });
    const cursor = encodeURIComponent(first.body.completeness.nextCursor ?? "");
    const second = await requestJson(baseUrl, `/api/insights/timeline?${range}&limit=1&cursor=${cursor}`);
    expect(second.body).toMatchObject({
      sessions: [{ title: "Earlier timeline fixture" }],
      completeness: { state: "complete" },
    });
    expect(first.body).not.toHaveProperty("truncated");
    expect(second.body).toMatchObject({ totals: first.body.totals });
    const otherRange = await requestJson(
      baseUrl,
      `/api/insights/timeline?projectId=${project.id}&from=2026-09-02&to=2026-09-30&cursor=${cursor}`,
    );
    expect(otherRange).toMatchObject({ status: 200, body: { outcome: "invalid_cursor" } });
    expect((await requestJson(baseUrl, `/api/insights/timeline?${range}&limit=0`)).status).toBe(400);
    const taipei = await requestJson(
      baseUrl,
      `/api/insights/timeline?projectId=${project.id}&from=2026-09-01&to=2026-09-30&timeZone=Asia/Taipei`,
    );
    expect(taipei.body).toMatchObject({ timeZone: "Asia/Taipei" });
    const otherZone = await requestJson(
      baseUrl,
      `/api/insights/timeline?projectId=${project.id}&from=2026-09-01&to=2026-09-30&timeZone=Asia/Taipei&cursor=${cursor}`,
    );
    expect(otherZone.body).toMatchObject({ outcome: "invalid_cursor" });
    for (const path of [
      `/api/insights/timeline?${range.replace("UTC", "Mars/Base")}`,
      `/api/insights/activity?from=2026-09-01&to=2026-09-30&timeZone=%2B08:00`,
      `/api/sessions?from=2026-09-01&timeZone=Mars/Base`,
      `/api/reports?period=day&timeZone=Mars/Base`,
      `/api/outstanding-items?from=2026-09-01&timeZone=Mars/Base`,
    ]) {
      expect((await requestJson(baseUrl, path)).status, path).toBe(400);
    }
    const activity = await requestJson(
      baseUrl,
      `/api/insights/activity?from=2026-09-01&to=2026-09-30&timeZone=Asia/Taipei`,
    );
    expect(activity.body).toMatchObject({ outcome: "activity", timeZone: "Asia/Taipei" });
    const sessions = await requestJson(baseUrl, `/api/sessions?from=2026-09-01&to=2026-09-30&timeZone=Asia/Taipei`);
    expect(sessions.body).toMatchObject({ outcome: "sessions", timeZone: "Asia/Taipei" });
    const report = await requestJson(baseUrl, `/api/reports?period=day&date=2026-09-10&timeZone=Asia/Taipei`);
    expect(report.body).toMatchObject({ outcome: "report", timezone: "Asia/Taipei" });
    // The two Knowledge numbers are counted for a reader that asks: the Web report page.
    expect(report.body).not.toHaveProperty("knowledge");
    const counted = await requestJson(baseUrl, `/api/reports?period=day&date=2026-09-10&knowledgeCounts=true`);
    expect(counted.body).toMatchObject({ outcome: "report", knowledge: { created: 0, revised: 0 } });
    expect((await requestJson(baseUrl, `/api/reports?period=day&knowledgeCounts=yes`)).status).toBe(400);
    const tooLong = await requestJson(baseUrl, "/api/insights/timeline?from=2025-01-01&to=2026-09-30");
    expect(tooLong.status).toBe(400);
  });

  it("warns about transient nextSteps at REST finalize without changing them", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-next-steps-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Next steps fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const nextSteps = ["變更尚未 commit", "補上離線備份的還原演練"];
    const response = await requestJson<{
      session: { id: string };
      nextStepsWarnings?: { items: unknown[]; message: string };
    }>(baseUrl, "/api/work/finalize", {
      method: "POST",
      body: {
        projectRoot: root,
        idempotencyKey: "api-next-steps-warning",
        title: "Next steps warning",
        summary: "Saved with a transient next step.",
        changedFiles: [],
        verification: { status: "passed" },
        workSummary: { outcomes: ["完成"], scope: [], decisions: [], verification: [], nextSteps },
      },
    });
    expect(response.status).toBe(200);
    expect(response.body.nextStepsWarnings?.items).toEqual([{ index: 0, category: "uncommitted" }]);
    expect(store.getSessionDetail(response.body.session.id)?.session.workSummary?.nextSteps).toEqual(nextSteps);
  });

  it("validates architecture snapshots at REST finalize and keeps project policy", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-architecture-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Architecture fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const payload = {
      projectRoot: root,
      idempotencyKey: "architecture",
      title: "Architecture",
      summary: "Snapshot saved",
      changedFiles: [],
      verification: { status: "passed" },
      diagrams: [
        {
          title: "API",
          kind: "architecture",
          formatVersion: 1,
          source: JSON.stringify({ version: 1, nodes: [{ id: "api", label: "API" }] }),
        },
      ],
    };
    const invalid = await requestJson(baseUrl, "/api/work/finalize", {
      method: "POST",
      body: { ...payload, diagrams: [{ ...payload.diagrams[0], source: "{}" }] },
    });
    expect(invalid.status).toBe(400);
    for (const diagram of [
      { title: "Implicit", source: payload.diagrams[0]!.source },
      { title: "Missing version", kind: "architecture", source: payload.diagrams[0]!.source },
      { title: "Legacy", kind: "mermaid", formatVersion: 1, source: "flowchart LR\n A --> B" },
    ]) {
      const rejected = await requestJson(baseUrl, "/api/work/finalize", {
        method: "POST",
        body: { ...payload, diagrams: [diagram] },
      });
      expect(rejected.status).toBe(400);
    }
    const saved = await requestJson<{ session: { id: string } }>(baseUrl, "/api/work/finalize", {
      method: "POST",
      body: payload,
    });
    expect(saved.status).toBe(200);
    expect(store.getSessionDetail(saved.body.session.id)?.diagrams[0]).toMatchObject({
      kind: "architecture",
      formatVersion: 1,
    });
    store.updateProject(project.id, { status: "paused" });
    const skipped = await requestJson(baseUrl, "/api/work/finalize", {
      method: "POST",
      body: { ...payload, idempotencyKey: "paused" },
    });
    expect(skipped.body).toMatchObject({ outcome: "skipped" });
  });

  it("voids and restores a diagram through the Web API and requires a reason to void", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-diagram-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Diagram API fixture", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "api-diagram",
      title: "Diagram fixture",
      summary: "Has a diagram.",
      verification: { status: "passed" },
      diagrams: [
        {
          title: "Flow",
          kind: "architecture",
          formatVersion: 1,
          source: JSON.stringify({ version: 1, nodes: [{ id: "api", label: "API" }] }),
        },
      ],
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected finalize");
    const [diagram] = store.getSessionDetail(finalized.session.id)!.diagrams;

    const missingReason = await requestJson(baseUrl, `/api/diagrams/${diagram!.id}/void`, {
      method: "PATCH",
      body: { voided: true },
    });
    expect(missingReason.status).toBe(400);
    const voided = await requestJson(baseUrl, `/api/diagrams/${diagram!.id}/void`, {
      method: "PATCH",
      body: { voided: true, reason: "Wrong diagram." },
    });
    expect(voided.body).toMatchObject({
      outcome: "diagram_void_updated",
      diagram: { voided: { reason: "Wrong diagram." } },
    });
    const detail = await requestJson<{ diagrams: Array<{ voided?: unknown }> }>(
      baseUrl,
      `/api/sessions/${finalized.session.id}`,
    );
    expect(detail.body.diagrams[0]?.voided).toBeDefined();
  });

  it("validates project deletion names, requires a disk backup, and returns a safe backup file name", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-project-delete-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const emptyAudits = await requestJson<unknown[]>(baseUrl, "/api/project-deletion-audits");
    expect(emptyAudits.status).toBe(200);
    expect(emptyAudits.body).toEqual([]);
    const project = store.addProject("API Delete Fixture", join(root, "workspace"));

    const invalid = await requestJson<{ error: string; code: string }>(baseUrl, `/api/projects/${project.id}`, {
      method: "DELETE",
      body: { confirmationName: " " },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe("Invalid project deletion confirmation.");
    expect(invalid.body.code).toBe("invalid_project_deletion_confirmation");

    const missing = await requestJson<{ error: string; code: string }>(baseUrl, "/api/projects/missing-project", {
      method: "DELETE",
      body: { confirmationName: project.name },
    });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("project_not_found");

    const mismatch = await requestJson<{ error: string; code: string }>(baseUrl, `/api/projects/${project.id}`, {
      method: "DELETE",
      body: { confirmationName: "Wrong name" },
    });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error).toBe("The confirmation name does not match the project name.");
    expect(mismatch.body.code).toBe("project_name_mismatch");
    expect(store.getProjectById(project.id)).toBeDefined();

    const deleted = await requestJson<{
      outcome: string;
      projectId: string;
      deletedAt: string;
      backupFileName: string;
      deletedCounts: { projects: number };
    }>(baseUrl, `/api/projects/${project.id}`, {
      method: "DELETE",
      body: { confirmationName: project.name },
    });
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({
      outcome: "project_deleted",
      fileRewritten: true,
      backupFileName: expect.stringMatching(/pre-delete-.*\.sqlite$/),
      deletedCounts: { projects: 1 },
    });
    expect(existsSync(join(root, "backups", deleted.body.backupFileName))).toBe(true);
    expect(store.getProjectById(project.id)).toBeUndefined();

    const audits = await requestJson<
      Array<{ deletedAt: string; projectId: string; deletedCounts: { projects: number } }>
    >(baseUrl, "/api/project-deletion-audits");
    expect(audits.status).toBe(200);
    expect(audits.body).toHaveLength(1);
    expect(audits.body[0]).toMatchObject({
      deletedAt: deleted.body.deletedAt,
      projectId: project.id,
      deletedCounts: { projects: 1 },
    });
    expect(Object.keys(audits.body[0] ?? {}).sort()).toEqual(["deletedAt", "deletedCounts", "projectId"]);
    expect(JSON.stringify(audits.body)).not.toContain(project.name);
    expect(JSON.stringify(audits.body)).not.toContain(project.rootPath);
    const attemptedWrite = await requestJson<{ error: string }>(baseUrl, "/api/project-deletion-audits", {
      method: "POST",
      body: {},
    });
    expect(attemptedWrite.status).toBe(404);
  });

  it("returns an explicit safe failure when in-memory databases cannot be backed up", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-project-delete-memory-test-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Memory Delete Fixture", join(root, "workspace"));

    const result = await requestJson<{ error: string; code: string }>(baseUrl, `/api/projects/${project.id}`, {
      method: "DELETE",
      body: { confirmationName: project.name },
    });
    expect(result.status).toBe(503);
    expect(result.body.error).toBe(
      "The required pre-deletion backup could not be created; the project was not deleted.",
    );
    expect(result.body.code).toBe("project_backup_failed");
    expect(store.getProjectById(project.id)).toBeDefined();
  });

  it("does not expose SQLite details when the project deletion transaction rolls back", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-project-delete-rollback-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });
    const project = store.addProject("Rollback API Fixture", join(root, "workspace"));
    const sabotage = new DatabaseSync(databasePath);
    try {
      sabotage.exec(
        `CREATE TRIGGER reject_api_fixture_delete BEFORE DELETE ON projects
         WHEN OLD.id = '${project.id}'
         BEGIN SELECT RAISE(ABORT, 'private SQLite detail'); END;`,
      );
    } finally {
      sabotage.close();
    }

    const result = await requestJson<{ error: string; code: string }>(baseUrl, `/api/projects/${project.id}`, {
      method: "DELETE",
      body: { confirmationName: project.name },
    });
    expect(result.status).toBe(500);
    expect(result.body.error).toBe("Project deletion failed; the pre-deletion backup is preserved.");
    expect(result.body.code).toBe("project_delete_failed");
    expect(result.body.error).not.toContain("private SQLite detail");
    expect(store.getProjectById(project.id)).toBeDefined();
  });

  it("lists and creates backups and exports the database without exposing paths", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-backup-test-"));
    const store = new WorkIntelligenceStore(join(root, "work-intelligence.sqlite"));
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    expect(await requestJson(baseUrl, "/api/backups")).toMatchObject({
      status: 200,
      body: { outcome: "database_backups", backups: [] },
    });
    const created = await requestJson<{ created: { fileName: string } }>(baseUrl, "/api/backups", {
      method: "POST",
      body: {},
    });
    expect(created.status).toBe(201);
    expect(created.body.created.fileName).toMatch(/^work-intelligence-manual-\d{8}T\d{6}Z\.sqlite$/);
    expect(JSON.stringify(created.body)).not.toContain(root);

    const invalidDeleteBody = await requestJson<{ error: string }>(
      baseUrl,
      `/api/backups/${created.body.created.fileName}`,
      {
        method: "DELETE",
        body: { path: "../outside.sqlite" },
      },
    );
    expect(invalidDeleteBody.status).toBe(400);
    expect(invalidDeleteBody.body.error).toBe("刪除備份請求無效。");

    const traversalDelete = await requestJson<{ error: string }>(baseUrl, "/api/backups/%2E%2E%2Fsecret.sqlite", {
      method: "DELETE",
      body: {},
    });
    expect(traversalDelete.status).toBe(400);
    expect(traversalDelete.body.error).toBe("備份檔名無效。");

    const formDelete = await fetch(`${baseUrl}/api/backups/${encodeURIComponent(created.body.created.fileName)}`, {
      method: "DELETE",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=yes",
    });
    expect(formDelete.status).toBe(415);

    const deleted = await requestJson<{ outcome: string; deleted: { fileName: string }; backups: unknown[] }>(
      baseUrl,
      `/api/backups/${encodeURIComponent(created.body.created.fileName)}`,
      { method: "DELETE", body: {} },
    );
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({ outcome: "backup_deleted", deleted: created.body.created, backups: [] });
    expect(JSON.stringify(deleted.body)).not.toContain(root);
    expect(
      await requestJson<{ error: string }>(
        baseUrl,
        `/api/backups/${encodeURIComponent(created.body.created.fileName)}`,
        {
          method: "DELETE",
          body: {},
        },
      ),
    ).toMatchObject({ status: 404, body: { error: "找不到這份備份。" } });

    // A cross-site form post cannot send JSON, so it cannot trigger a backup or an export.
    const formPost = await fetch(`${baseUrl}/api/backups`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "a=1",
    });
    expect(formPost.status).toBe(415);

    const exported = await fetch(`${baseUrl}/api/export`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-disposition")).toMatch(/attachment; filename="work-intelligence-export-/);
    const bytes = Buffer.from(await exported.arrayBuffer());
    expect(bytes.subarray(0, 15).toString("utf8")).toBe("SQLite format 3");

    const post = (body: unknown) => requestJson(baseUrl, "/api/export", { method: "POST", body });
    const kept = store.addProject("Portable fixture", join(root, "portable"));
    const portable = await post({ projectIds: [kept.id, kept.id] });
    expect(portable.status).toBe(200);
    expect(portable.body).toMatchObject({
      format: "work-intelligence-export",
      scope: { projectIds: [kept.id] },
      tables: { projects: [{ id: kept.id }] },
    });

    // `{}` alone is the whole database: a list that ended up empty must not become it.
    for (const body of [{ projectIds: [] }, { projectIds: [""] }, { scope: "all" }, []])
      expect(await post(body)).toMatchObject({ status: 400, body: { code: "invalid_input" } });

    const missingProject = await requestJson<{ error: string; code: string }>(baseUrl, "/api/export", {
      method: "POST",
      body: { projectIds: ["missing-1", kept.id, "missing-2"] },
    });
    expect(missingProject.status).toBe(404);
    expect(missingProject.body.error).toContain("找不到要匯出的專案：missing-1、missing-2。");
    expect(missingProject.body.code).toBe("project_not_found");
  });

  it("returns unchanged project export content from a worker as transferred UTF-8 bytes", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-worker-export-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const source = new WorkIntelligenceStore(databasePath);
    source.addProject("Worker export fixture", join(root, "project"));
    const expectedContent = JSON.stringify(source.exportProjectData(everyProject(source)));
    const store = new WorkIntelligenceStore(":memory:");
    const backgroundStore = new BackupWorkerClient(databasePath);
    const { server, baseUrl } = await startApi(store, { backgroundStore });
    resources.push({ server, store, root });

    try {
      const response = await fetch(`${baseUrl}/api/export`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(everyProject(source)),
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      const content = new TextDecoder().decode(bytes);
      const bundle = JSON.parse(content) as ReturnType<typeof source.exportProjectData>;
      const expectedBundle = JSON.parse(expectedContent) as ReturnType<typeof source.exportProjectData>;

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("content-length")).toBe(String(bytes.byteLength));
      expect(bundle).toMatchObject({
        format: expectedBundle.format,
        formatVersion: expectedBundle.formatVersion,
        schemaVersion: expectedBundle.schemaVersion,
        scope: expectedBundle.scope,
      });
      expect(bundle.tables).toEqual(expectedBundle.tables);
      expect(content).toBe(JSON.stringify(bundle));
    } finally {
      await backgroundStore.close();
      source.close();
    }
  });

  it("answers 413 backup_worker_out_of_memory when the worker runs out of memory and keeps serving", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-worker-oom-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const source = new WorkIntelligenceStore(databasePath);
    const projectRoot = join(root, "project");
    mkdirSync(projectRoot);
    const project = source.addProject("Worker memory fixture", projectRoot);
    source.updateProject(project.id, { status: "tracked" });
    source.finalizeSession({
      projectRoot,
      idempotencyKey: "worker-memory-session",
      title: "Synthetic memory Session",
      summary: "Gives the export one Session to import.",
    });
    const bundle = source.exportProjectData(everyProject(source));
    const bundleFile = join(root, "large-export.json");
    writeSyntheticProjectExport(bundleFile, 4_000);
    const largeRequest = join(root, "large-request.json");
    writeImportRequest(bundleFile, largeRequest);
    const store = new WorkIntelligenceStore(":memory:");
    // The worker itself needs about 30 MB; the large file does not fit in 64 either.
    const backgroundStore = new BackupWorkerClient(databasePath, {}, LATEST_SCHEMA_VERSION, { heapMb: 48 });
    const { server, baseUrl } = await startApi(store, { backgroundStore, transferRoot: join(root, "tmp") });
    resources.push({ server, store, root });
    const state = backgroundStore as unknown as { lifetime?: { child: { pid?: number } } };

    try {
      const warmup = await requestJson<{ outcome: string }>(baseUrl, "/api/import/preview", {
        method: "POST",
        body: { bundle },
      });
      expect(warmup.status).toBe(200);
      const lostPid = state.lifetime?.child.pid;
      for (const path of ["/api/import/preview", "/api/import"]) {
        const response = await fetch(`${baseUrl}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: readFileSync(largeRequest),
        });
        expect(response.status).toBe(413);
        expect(await response.json()).toMatchObject({
          code: "backup_worker_out_of_memory",
          error: "匯入檔太大，背景處理記憶體不足；後端仍正常運作。",
        });
        expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
      }

      const preview = await requestJson<{ outcome: string }>(baseUrl, "/api/import/preview", {
        method: "POST",
        body: { bundle },
      });
      expect(preview.status).toBe(200);
      expect(preview.body.outcome).toBe("project_data_import_preview");
      expect(state.lifetime?.child.pid).not.toBe(lostPid);
      expect(readdirSync(join(root, "tmp"))).toEqual([]);
    } finally {
      await backgroundStore.close();
      source.close();
    }
  }, 120_000);

  it("refuses millions of tiny objects outside the tables in bounded memory, and keeps serving", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-import-structure-test-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const backgroundStore = new BackupWorkerClient(databasePath);
    const { server, baseUrl } = await startApi(store, { backgroundStore });
    resources.push({ server, store, root });

    try {
      for (const path of ["/api/import/preview", "/api/import"]) {
        // 48 MB of `{"a":1},` would need about 1 GiB as parsed objects; the stream refuses the value after 1 MiB.
        const padded = await fetch(`${baseUrl}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: `{"bundle":{"padding":[${'{"a":1},'.repeat(6_000_000)}0]}}`,
        });
        expect(padded.status).toBe(400);
        expect(await padded.json()).toMatchObject({
          code: "invalid_input",
          error: "匯入檔格式錯誤：內容結構異常或過於龐大。",
        });
      }
      expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
      expect(readdirSync(transferRoot(databasePath))).toEqual([]);
    } finally {
      await backgroundStore.close();
    }
  }, 60_000);

  it("previews and merges portable project data while the server is running", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-project-transfer-"));
    const projectRoot = join(root, "path-must-not-be-created");
    const remappedProjectRoot = join(root, "remapped-project-path");
    const source = new WorkIntelligenceStore(":memory:");
    const project = source.addProject("Portable API fixture", projectRoot);
    source.updateProject(project.id, { status: "tracked" });
    const finalized = source.finalizeSession({
      projectRoot,
      idempotencyKey: "portable-api-session",
      title: "可攜式匯入 API 測試",
      summary: "確認 API 預覽和匯入可在服務執行時完成。",
      completedAt: "2026-09-25T10:00:00.000Z",
    });
    if (finalized.outcome !== "finalized") {
      throw new Error(`Expected a finalized source Session, got ${finalized.outcome}.`);
    }
    const bundle = source.exportProjectData({ projectIds: [project.id] });
    const destination = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(destination);
    resources.push({ server, store: destination, root });

    try {
      const preview = await requestJson<{
        outcome: string;
        additions: { projects: number; sessions: number };
        selectedProjects: Array<{ name: string; rootPath: string; resolution: string }>;
      }>(baseUrl, "/api/import/preview", {
        method: "POST",
        body: { bundle, remap: [{ from: projectRoot, to: remappedProjectRoot }] },
      });
      expect(preview.status).toBe(200);
      expect(preview.body).toMatchObject({
        outcome: "project_data_import_preview",
        additions: { projects: 1, sessions: 1 },
        selectedProjects: [{ name: "Portable API fixture", rootPath: remappedProjectRoot, resolution: "new" }],
      });
      expect(JSON.stringify(preview.body)).not.toContain(`"rootPath":"${projectRoot}"`);

      const unsupportedSchema = await requestJson<{ error: string; code: string }>(baseUrl, "/api/import/preview", {
        method: "POST",
        body: { bundle: { ...bundle, schemaVersion: bundle.schemaVersion + 1 } },
      });
      expect(unsupportedSchema.status).toBe(400);
      expect(unsupportedSchema.body.error).toContain("schema 版本");
      expect(unsupportedSchema.body.code).toBe("unsupported_schema");

      const invalidBundle = await requestJson<{ error: string; code: string }>(baseUrl, "/api/import/preview", {
        method: "POST",
        body: { bundle, projectId: "missing-project" },
      });
      expect(invalidBundle.status).toBe(400);
      expect(invalidBundle.body.code).toBe("invalid_bundle");

      const rejectedOrigin = await fetch(`${baseUrl}/api/import/preview`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://evil.example" },
        body: JSON.stringify({ bundle }),
      });
      expect(rejectedOrigin.status).toBe(403);

      const imported = await requestJson<{ outcome: string; additions: { projects: number; sessions: number } }>(
        baseUrl,
        "/api/import",
        { method: "POST", body: { bundle, remap: [{ from: projectRoot, to: remappedProjectRoot }] } },
      );
      expect(imported.status).toBe(200);
      expect(imported.body).toMatchObject({
        outcome: "project_data_imported",
        changed: true,
        additions: { projects: 1, sessions: 1 },
      });
      expect(destination.listProjects().find((item) => item.id === project.id)?.status).toBe("paused");
      expect(destination.getSessionById(finalized.session.id)?.summary).toBe(finalized.session.summary);
      expect(existsSync(projectRoot)).toBe(false);

      const repeated = await requestJson<{ skipped: { projects: number; sessions: number } }>(
        baseUrl,
        "/api/import/preview",
        { method: "POST", body: { bundle, remap: [{ from: projectRoot, to: remappedProjectRoot }] } },
      );
      expect(repeated.status).toBe(200);
      expect(repeated.body.skipped).toMatchObject({ projects: 1, sessions: 1 });

      // Import routes have their own 256 MiB limit; other JSON routes keep the smaller default.
      const largerThanDefault = await fetch(`${baseUrl}/api/import/preview`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ padding: "x".repeat(1_600_000) }),
      });
      expect(largerThanDefault.status).toBe(400);

      const tooLarge = await new Promise<number>((resolve, reject) => {
        const outgoing = httpRequest(
          `${baseUrl}/api/import`,
          {
            method: "POST",
            headers: { "content-type": "application/json", "content-length": String(MAX_PROJECT_IMPORT_BYTES + 1) },
          },
          (incoming) => {
            incoming.resume();
            incoming.on("end", () => {
              outgoing.destroy();
              resolve(incoming.statusCode ?? 0);
            });
          },
        );
        outgoing.on("error", reject);
        outgoing.flushHeaders();
      });
      expect(tooLarge).toBe(413);
    } finally {
      source.close();
    }
  }, 30_000);

  it("returns a fixed 500 response when project-data storage throws an internal error", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-transfer-error-"));
    const store = new WorkIntelligenceStore(":memory:");
    store.addProject("Transfer error fixture", join(root, "project"));
    const bundle = store.exportProjectData(everyProject(store));
    const internalMessage = "UNIQUE constraint failed: sessions.idempotency_key";
    store.previewProjectDataImport = () => {
      throw new Error(internalMessage);
    };
    store.importProjectData = () => {
      throw new Error(internalMessage);
    };
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    for (const path of ["/api/import/preview", "/api/import"]) {
      const result = await requestJson<{ error: string; code: string }>(baseUrl, path, {
        method: "POST",
        body: { bundle },
      });
      expect(result.status).toBe(500);
      expect(result.body.error).toBe("Internal server error.");
      expect(result.body.code).toBe("internal_error");
      expect(JSON.stringify(result.body)).not.toContain(internalMessage);
    }
  });

  it("reports that an in-memory database has no backups", async () => {
    const store = new WorkIntelligenceStore(":memory:");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root: mkdtempSync(join(tmpdir(), "work-intelligence-api-backup-memory-")) });
    expect(await requestJson(baseUrl, "/api/backups")).toMatchObject({
      status: 409,
      body: {
        outcome: "backup_unavailable",
        code: "backup_unavailable",
        error: "An in-memory database cannot be backed up.",
      },
    });
  });

  it("returns the folder chosen in the native dialog, only for JSON posts", async () => {
    const store = new WorkIntelligenceStore(":memory:");
    let opened = 0;
    const server = createServer(
      createApiHandler(store, {
        pickFolder: async () => {
          opened += 1;
          return { outcome: "folder_picked", path: "/Users/me/apiary", name: "apiary" };
        },
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    resources.push({ server, store, root: mkdtempSync(join(tmpdir(), "work-intelligence-api-pick-")) });

    const formPost = await fetch(`${baseUrl}/api/system/pick-folder`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "x",
    });
    expect(formPost.status).toBe(415);
    expect(opened).toBe(0);
    expect(await requestJson(baseUrl, "/api/system/pick-folder", { method: "POST", body: {} })).toMatchObject({
      status: 200,
      body: { outcome: "folder_picked", path: "/Users/me/apiary", name: "apiary" },
    });
  });

  it("checks import folders with stat only and safely reassigns a tracked project location", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-project-location-"));
    const databasePath = join(root, "work-intelligence.sqlite");
    const oldProjectRoot = canonicalizeProjectRoot(join(root, "old-project-location"));
    const newProjectRoot = canonicalizeProjectRoot(join(root, "new-project-location"));
    const importTarget = canonicalizeProjectRoot(join(root, "portable-project-location"));
    mkdirSync(newProjectRoot);
    mkdirSync(importTarget);
    const sentinel = "folder-content-must-not-be-read-or-returned";
    writeFileSync(join(importTarget, "sentinel.txt"), sentinel, "utf8");

    const store = new WorkIntelligenceStore(databasePath);
    const project = store.addProject("Location API fixture", oldProjectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: oldProjectRoot,
      idempotencyKey: "api-location-fixture-session",
      title: "位置 API 測試記錄",
      summary: "驗證改位置需要同意並同步移動 handoff 路徑。",
      handoffPath: join(oldProjectRoot, "handoff.md"),
      handoffContent: "Synthetic location handoff.",
      completedAt: "2026-09-27T01:10:00.000Z",
    });
    expect(finalized.outcome).toBe("finalized");
    const { server, baseUrl } = await startApi(store);
    resources.push({ server, store, root });

    const denied = await requestJson<{ code: string }>(baseUrl, `/api/projects/${project.id}/location`, {
      method: "PATCH",
      body: { rootPath: newProjectRoot },
    });
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe("project_location_confirmation_required");
    expect(store.getProjectById(project.id)?.rootPath).toBe(oldProjectRoot);

    const invalid = await requestJson<{ code: string }>(baseUrl, `/api/projects/${project.id}/location`, {
      method: "PATCH",
      body: { rootPath: join(root, "missing-folder"), confirmedTrackedScope: true },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe("project_location_invalid");

    const moved = await requestJson<{ id: string; rootPath: string }>(baseUrl, `/api/projects/${project.id}/location`, {
      method: "PATCH",
      body: { rootPath: newProjectRoot, confirmedTrackedScope: true },
    });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ id: project.id, rootPath: newProjectRoot });
    expect(
      await requestJson<Array<{ id: string; rootPath: string; folderStatus: string }>>(baseUrl, "/api/projects"),
    ).toMatchObject({
      status: 200,
      body: [{ id: project.id, rootPath: newProjectRoot, folderStatus: "found" }],
    });

    const source = new WorkIntelligenceStore(":memory:");
    try {
      const sourceProject = source.addProject(
        "Portable location fixture",
        canonicalizeProjectRoot(join(root, "old-portable-root")),
      );
      const bundle = source.exportProjectData({ projectIds: [sourceProject.id] });
      const preview = await requestJson<{
        selectedProjects: Array<{ sourceRootPath: string; rootPath: string; folderStatus: string }>;
      }>(baseUrl, "/api/import/preview", {
        method: "POST",
        body: { bundle, remap: [{ from: sourceProject.rootPath, to: importTarget }] },
      });
      expect(preview.status).toBe(200);
      expect(preview.body.selectedProjects).toMatchObject([
        {
          sourceRootPath: sourceProject.rootPath,
          rootPath: importTarget,
          folderStatus: "found",
        },
      ]);
      expect(JSON.stringify(preview.body)).not.toContain(sentinel);
    } finally {
      source.close();
    }

    const db = new DatabaseSync(databasePath);
    try {
      expect(db.prepare("SELECT source_path FROM raw_snapshots WHERE project_id = ?").get(project.id)).toEqual({
        source_path: join(newProjectRoot, "handoff.md"),
      });
    } finally {
      db.close();
    }
  });
});
