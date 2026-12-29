import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  DatabaseInitializationError,
  LATEST_SCHEMA_VERSION,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { BackupWorkerClient } from "../../apps/server/src/backup-worker-client.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import {
  BarrierSandbox,
  freePort,
  inspectDatabase,
  StdioJsonRpcClient,
  type DatabaseSnapshot,
} from "../helpers/old-writer-barrier.js";
import { everyProject } from "../helpers/every-project.js";

// Set OLD_WRITER_BARRIER_TABLE=1 to print the results table.
interface MigrationResult {
  type: string;
  ok: boolean;
  before: { pragmaSchemaVersion: number; highestMigration: number };
  after?: { pragmaSchemaVersion: number; highestMigration: number };
  error?: { name: string; message: string; sqliteCode?: number };
}

interface WriteResult {
  type: string;
  ok: boolean;
  outcome?: string;
  error?: { name: string; message: string; code?: string };
}

interface ResultRow {
  variant: string;
  schemaBefore: string;
  schemaAfter: string;
  response: string;
  rowsWrittenByRefusedWrite: number;
  integrity: string;
}

const MCP_ENTRY = "tests/helpers/old-writer-barrier-mcp-entry.ts";
const FUTURE_VERSION = LATEST_SCHEMA_VERSION + 1;
const RESTART_MESSAGE = "資料庫 schema 已更新，請重新啟動 Work Intelligence server。";
const TOO_NEW_MESSAGE = `資料庫 schema 版本 ${FUTURE_VERSION} 比此程式支援的版本 ${LATEST_SCHEMA_VERSION} 新。`;
const SYNTHETIC_TOKEN = `ghp_${"S".repeat(36)}`;
const sandboxes: BarrierSandbox[] = [];
const cleanups: Array<() => Promise<void> | void> = [];
const resultRows: ResultRow[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

afterAll(() => {
  if (process.env.OLD_WRITER_BARRIER_TABLE) console.table(resultRows);
});

function createSandbox(): BarrierSandbox {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  const store = new WorkIntelligenceStore(sandbox.databasePath);
  try {
    const project = store.addProject("Apiary", sandbox.projectRoot);
    store.updateProject(project.id, { status: "tracked" });
  } finally {
    store.close();
  }
  return sandbox;
}

async function migrateInAnotherProcess(
  sandbox: BarrierSandbox,
  options: { snapshot?: boolean; busyTimeoutMs?: number } = {},
): Promise<MigrationResult> {
  const migrator = sandbox.spawnWorker([
    "migrator",
    sandbox.databasePath,
    options.snapshot === false ? "" : sandbox.snapshotPath,
    String(FUTURE_VERSION),
    String(options.busyTimeoutMs ?? 5000),
  ]);
  const result = await migrator.waitFor<MigrationResult>("migration-result");
  await migrator.exited;
  return result;
}

function recordRow(variant: string, migration: MigrationResult, response: string, database: DatabaseSnapshot): void {
  resultRows.push({
    variant,
    schemaBefore: `pragma ${migration.before.pragmaSchemaVersion} / migration ${migration.before.highestMigration}`,
    schemaAfter: migration.after
      ? `pragma ${migration.after.pragmaSchemaVersion} / migration ${migration.after.highestMigration}`
      : "(migration did not apply)",
    response,
    rowsWrittenByRefusedWrite:
      database.sessionTitles.filter((title) => title.includes("refused")).length +
      database.projectNames.filter((name) => name.includes("Refused")).length,
    integrity: database.integrity,
  });
}

function backupDirectory(sandbox: BarrierSandbox): string {
  return join(sandbox.root, "backups");
}

function backupFiles(sandbox: BarrierSandbox): string[] {
  const directory = backupDirectory(sandbox);
  return existsSync(directory) ? readdirSync(directory).sort() : [];
}

/** Every entry of the backup folder with a hash of its bytes: equal before and after means nothing was added, removed or changed. */
function backupFolder(sandbox: BarrierSandbox): Record<string, string> {
  const directory = backupDirectory(sandbox);
  return Object.fromEntries(
    backupFiles(sandbox).map((name) => [
      name,
      createHash("sha256")
        .update(readFileSync(join(directory, name)))
        .digest("hex"),
    ]),
  );
}

/** An in-process API whose background worker keeps one backup per retention group and is already open. */
async function apiWithOpenWorker(sandbox: BarrierSandbox): Promise<string> {
  const backup = { directory: backupDirectory(sandbox), keep: 1, automaticKeep: 1 };
  const store = new WorkIntelligenceStore(sandbox.databasePath, { backup });
  cleanups.push(() => store.close());
  const worker = new BackupWorkerClient(sandbox.databasePath, backup, LATEST_SCHEMA_VERSION, {
    idleTimeoutMs: 600_000,
  });
  cleanups.push(() => worker.close());
  return listen(createApiHandler(store, { backgroundStore: worker }));
}

/** Every row of every table, hashed: equal before and after means no fact, index or queue row changed. */
function factsDigest(databasePath: string): string {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const digest = createHash("sha256");
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>;
    for (const { name } of tables) {
      digest.update(name);
      for (const row of db.prepare(`SELECT * FROM "${name}"`).iterate()) {
        digest.update(
          JSON.stringify(row, (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value)),
        );
      }
    }
    return digest.digest("hex");
  } finally {
    db.close();
  }
}

function createSandboxWithSecret(): BarrierSandbox {
  const sandbox = createSandbox();
  const store = new WorkIntelligenceStore(sandbox.databasePath);
  try {
    const result = store.finalizeSession({
      projectRoot: sandbox.projectRoot,
      idempotencyKey: "secret-holder",
      title: "Barrier probe secret-holder",
      summary: "Synthetic.",
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  } finally {
    store.close();
  }
  const db = new DatabaseSync(sandbox.databasePath);
  try {
    db.prepare("UPDATE sessions SET summary = ?").run(`deploy with ${SYNTHETIC_TOKEN}`);
  } finally {
    db.close();
  }
  return sandbox;
}

function sessionSummaries(databasePath: string): string[] {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return (db.prepare("SELECT summary FROM sessions").all() as Array<{ summary: string }>).map((row) => row.summary);
  } finally {
    db.close();
  }
}

async function runRedactApply(sandbox: BarrierSandbox): Promise<{ exit: number | null; stderr: string }> {
  const cli = sandbox.spawnEntry("apps/server/src/cli.ts", ["redact", "--apply"], {
    WORK_INTELLIGENCE_BACKUP_DIR: backupDirectory(sandbox),
    // TOO_NEW_MESSAGE is the zh-TW sentence; the command answers in the language of the machine.
    LC_ALL: "zh_TW.UTF-8",
  });
  const exit = await cli.exited;
  return { exit, stderr: cli.stderr() };
}

function importableBundle(sandbox: BarrierSandbox, name: string): unknown {
  const projectRoot = join(sandbox.root, name.toLowerCase());
  mkdirSync(projectRoot, { recursive: true });
  const source = new WorkIntelligenceStore(":memory:");
  try {
    const project = source.addProject(name, projectRoot);
    source.updateProject(project.id, { status: "tracked" });
    const result = source.finalizeSession({
      projectRoot,
      idempotencyKey: `import-${name}`,
      title: `Imported ${name}`,
      summary: "Synthetic.",
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    return source.exportProjectData(everyProject(source));
  } finally {
    source.close();
  }
}

async function listen(handler: ReturnType<typeof createApiHandler>): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP address.");
  return `http://127.0.0.1:${address.port}`;
}

async function postImport(
  baseUrl: string,
  bundle: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${baseUrl}/api/import`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ bundle }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function mcpFinalizeCall(key: string) {
  return {
    name: "work_write_idempotent",
    arguments: {
      operation: "work_finalize_session",
      arguments: {
        projectRoot: "",
        idempotencyKey: key,
        title: `Barrier probe ${key}`,
        summary: "Synthetic write from a long-lived old MCP server.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
      },
    },
  };
}

async function callMcpFinalize(
  client: StdioJsonRpcClient,
  projectRoot: string,
  key: string,
): Promise<{ isError: boolean; payload: Record<string, unknown> }> {
  const call = mcpFinalizeCall(key);
  call.arguments.arguments.projectRoot = projectRoot;
  const answer = await client.request("tools/call", call);
  const result = answer.result as { isError?: boolean; content: Array<{ text: string }> };
  return { isError: result.isError === true, payload: JSON.parse(result.content[0]?.text ?? "null") };
}

describe("the sandbox of the old writer barrier", () => {
  it("has stopped only once what its children started has ended too", async () => {
    const sandbox = createSandbox();
    const outlives = join(sandbox.root, "outlives.mjs");
    const lastWords = join(sandbox.root, "last-words");
    writeFileSync(
      outlives,
      `import { writeFileSync } from "node:fs";
process.on("disconnect", () => setTimeout(() => (writeFileSync(${JSON.stringify(lastWords)}, ""), process.exit(0)), 700));
process.send("ready");
`,
    );
    const starts = join(sandbox.root, "starts.mjs");
    writeFileSync(
      starts,
      `import { fork } from "node:child_process";
// Detached, or Windows ends it together with the process that started it.
const outlives = fork(${JSON.stringify(outlives)}, [], { stdio: ["ignore", "inherit", "pipe", "ipc"], execArgv: [], detached: true });
outlives.once("message", () => process.send({ type: "started" }));
`,
    );
    await sandbox.spawnIpc(starts).waitFor("started");
    await sandbox.stopAll();
    expect(existsSync(lastWords)).toBe(true);
  });
});

describe("old writer barrier (DT-04, design R4 section 10.4)", () => {
  it("1. long-lived MCP server over stdio refuses a write after another process migrated the database", async () => {
    const sandbox = createSandbox();
    const mcp = sandbox.spawnEntry(MCP_ENTRY);
    await mcp.waitForLine(/connected using/);
    const client = new StdioJsonRpcClient(mcp);
    await client.initialize();
    const baseline = await callMcpFinalize(client, sandbox.projectRoot, "baseline-ok");
    expect(baseline, JSON.stringify(baseline.payload)).toMatchObject({ isError: false });

    const migration = await migrateInAnotherProcess(sandbox);
    const refused = await callMcpFinalize(client, sandbox.projectRoot, "refused-after-migration");

    expect(migration).toMatchObject({ ok: true, after: { highestMigration: FUTURE_VERSION } });
    expect(migration.after?.pragmaSchemaVersion).toBeGreaterThan(migration.before.pragmaSchemaVersion);
    expect(refused.isError).toBe(true);
    expect(refused.payload).toMatchObject({ code: "MCP_RESTART_REQUIRED" });
    const database = inspectDatabase(sandbox.databasePath);
    expect(database.sessionTitles).toEqual(["Barrier probe baseline-ok"]);
    expect(database.integrity).toBe("ok");
    recordRow(
      "MCP stdio (real server, standalone wiring)",
      migration,
      `isError, code ${String(refused.payload.code)}`,
      database,
    );
  });

  it("2. long-lived HTTP API server answers 503 server_restart_required and writes nothing", async () => {
    const sandbox = createSandbox();
    const port = await freePort();
    const api = sandbox.spawnEntry("apps/server/src/index.ts", [], { WORK_INTELLIGENCE_PORT: String(port) });
    await api.waitForLine(/listening on/);
    const baseUrl = `http://127.0.0.1:${port}`;
    const post = (name: string) =>
      fetch(`${baseUrl}/api/projects`, {
        method: "POST",
        // Without it the answer is in the language of the machine that runs the test.
        headers: { "content-type": "application/json", "x-work-intelligence-locale": "zh-TW" },
        body: JSON.stringify({ name, rootPath: `${sandbox.root}/${name}` }),
      });
    expect((await post("Burrow")).status).toBe(201);

    const migration = await migrateInAnotherProcess(sandbox);
    const refused = await post("Refused");
    const body = await refused.json();
    const read = await fetch(`${baseUrl}/api/projects`);

    expect(refused.status).toBe(503);
    expect(body).toEqual({ error: RESTART_MESSAGE, code: "server_restart_required" });
    expect(read.status).toBe(200);
    const database = inspectDatabase(sandbox.databasePath);
    expect(database.projectNames).toEqual(["Apiary", "Burrow"]);
    expect(database.integrity).toBe("ok");
    recordRow(
      "HTTP API (apps/server/src/index.ts)",
      migration,
      `HTTP ${refused.status} ${JSON.stringify(body)}`,
      database,
    );
  });

  it("3a. long-lived store process (CLI-style writer or long task) is rejected at commit and keeps its snapshot readable", async () => {
    const sandbox = createSandbox();
    const writer = sandbox.spawnWorker(["store-writer", sandbox.databasePath, sandbox.projectRoot]);
    await writer.waitFor("ready");
    writer.send({ type: "write", key: "baseline-ok" });
    expect(await writer.waitFor<WriteResult>("write-result")).toMatchObject({ ok: true, outcome: "finalized" });

    const migration = await migrateInAnotherProcess(sandbox);
    writer.send({ type: "write", key: "refused-after-migration" });
    const refused = await writer.waitFor<WriteResult>("write-result");
    writer.send({ type: "close" });
    await writer.exited;

    expect(refused.ok).toBe(false);
    expect(refused.error).toMatchObject({ name: "DatabaseSchemaChangedError", code: "DATABASE_SCHEMA_CHANGED" });
    const database = inspectDatabase(sandbox.databasePath);
    expect(database.sessionTitles).toEqual(["Barrier probe baseline-ok"]);
    expect(database.integrity).toBe("ok");
    recordRow(
      "Long-lived Store process (CLI / long task commit)",
      migration,
      `${refused.error?.name} code ${refused.error?.code}`,
      database,
    );

    const snapshot = inspectDatabase(sandbox.snapshotPath);
    expect(snapshot).toMatchObject({ integrity: "ok", highestMigration: LATEST_SCHEMA_VERSION, hasFutureTable: false });
    expect(snapshot.sessionTitles).toEqual(["Barrier probe baseline-ok"]);
    const snapshotStore = new WorkIntelligenceStore(sandbox.snapshotPath);
    try {
      expect(snapshotStore.listProjects().map((project) => project.name)).toEqual(["Apiary"]);
    } finally {
      snapshotStore.close();
    }
  });

  it("3b. a long task already holding the write lock blocks the migration; its commit is legitimate and migrates after", async () => {
    const sandbox = createSandbox();
    const setup = new DatabaseSync(sandbox.databasePath);
    setup.exec("CREATE TABLE barrier_probe (id TEXT PRIMARY KEY)");
    setup.close();
    const holder = sandbox.spawnWorker(["lock-holder", sandbox.databasePath]);
    await holder.waitFor("lock-held");

    const blocked = await migrateInAnotherProcess(sandbox, { busyTimeoutMs: 0 });
    const snapshotWhileHeld = inspectDatabase(sandbox.snapshotPath);
    holder.send({ type: "commit" });
    await holder.waitFor("committed");
    const migration = await migrateInAnotherProcess(sandbox, { snapshot: false });

    expect(blocked.ok).toBe(false);
    expect(blocked.error?.sqliteCode).toBe(5);
    expect(blocked.after).toBeUndefined();
    expect(snapshotWhileHeld.integrity).toBe("ok");
    expect(migration).toMatchObject({ ok: true, after: { highestMigration: FUTURE_VERSION } });
    const probeRows = new DatabaseSync(sandbox.databasePath, { readOnly: true });
    try {
      expect(probeRows.prepare("SELECT id FROM barrier_probe").all()).toEqual([{ id: "held-by-long-task" }]);
    } finally {
      probeRows.close();
    }
    const database = inspectDatabase(sandbox.databasePath);
    expect(database).toMatchObject({ integrity: "ok", highestMigration: FUTURE_VERSION, hasFutureTable: true });
    recordRow(
      "Lock held by long task, migration attempted",
      blocked,
      `migration SQLITE_BUSY (${blocked.error?.sqliteCode}); task commit kept, 2nd migration ok`,
      database,
    );
  });

  it("4. an old process started after the migration refuses to open the database (CLI, MCP and Store)", async () => {
    const sandbox = createSandbox();
    const migration = await migrateInAnotherProcess(sandbox);

    let storeError: unknown;
    try {
      new WorkIntelligenceStore(sandbox.databasePath).close();
    } catch (error) {
      storeError = error;
    }
    const cli = sandbox.spawnEntry("apps/server/src/cli.ts", ["backup"]);
    const cliExit = await cli.exited;
    const mcp = sandbox.spawnEntry(MCP_ENTRY);
    const client = new StdioJsonRpcClient(mcp);
    await client.initialize();
    const refused = await callMcpFinalize(client, sandbox.projectRoot, "refused-late-start");
    await mcp.waitForLine(/DATABASE_SCHEMA_VERSION_TOO_NEW/);

    expect(storeError).toBeInstanceOf(DatabaseInitializationError);
    expect((storeError as DatabaseInitializationError).code).toBe("DATABASE_SCHEMA_VERSION_TOO_NEW");
    expect(cliExit).not.toBe(0);
    expect(cli.stderr()).toContain(String(FUTURE_VERSION));
    expect(refused.isError).toBe(true);
    expect(refused.payload).toMatchObject({ code: "DATABASE_SCHEMA_VERSION_TOO_NEW" });
    const database = inspectDatabase(sandbox.databasePath);
    expect(database.sessionTitles).toEqual([]);
    expect(database.integrity).toBe("ok");
    recordRow(
      "Old process started after migration (Store, CLI backup, MCP)",
      migration,
      `DATABASE_SCHEMA_VERSION_TOO_NEW; CLI exit ${cliExit}`,
      database,
    );
  });
  it("5. db:redact --apply refuses a database another process migrated, before its backup and first write", async () => {
    const control = createSandboxWithSecret();
    const controlRun = await runRedactApply(control);
    expect(controlRun, controlRun.stderr).toMatchObject({ exit: 0 });
    expect(backupFiles(control)).toHaveLength(1);
    expect(sessionSummaries(control.databasePath).join()).not.toContain(SYNTHETIC_TOKEN);

    const sandbox = createSandboxWithSecret();
    const migration = await migrateInAnotherProcess(sandbox);
    const facts = factsDigest(sandbox.databasePath);
    const backupsBefore = backupFiles(sandbox);
    const refused = await runRedactApply(sandbox);

    expect(migration).toMatchObject({ ok: true, after: { highestMigration: FUTURE_VERSION } });
    expect(refused.exit).not.toBe(0);
    expect(refused.stderr).toContain(TOO_NEW_MESSAGE);
    expect(factsDigest(sandbox.databasePath)).toBe(facts);
    expect(sessionSummaries(sandbox.databasePath)).toEqual([`deploy with ${SYNTHETIC_TOKEN}`]);
    expect(backupFiles(sandbox)).toEqual(backupsBefore);
    const database = inspectDatabase(sandbox.databasePath);
    expect(database.integrity).toBe("ok");
    recordRow(
      "CLI db:redact --apply (maintenance lock)",
      migration,
      `exit ${refused.exit}; ${TOO_NEW_MESSAGE}`,
      database,
    );
  });

  it("6a. a streamed import of a valid file is refused by the schema gate when the import worker opens after the migration", async () => {
    const sandbox = createSandbox();
    const port = await freePort();
    const api = sandbox.spawnEntry("apps/server/src/index.ts", [], {
      WORK_INTELLIGENCE_PORT: String(port),
      WORK_INTELLIGENCE_BACKUP_DIR: backupDirectory(sandbox),
    });
    await api.waitForLine(/listening on/);
    const bundle = importableBundle(sandbox, "Cellar");

    const migration = await migrateInAnotherProcess(sandbox);
    const facts = factsDigest(sandbox.databasePath);
    const backupsBefore = backupFiles(sandbox);
    const refused = await postImport(`http://127.0.0.1:${port}`, bundle);

    expect(refused).toMatchObject({ status: 503, body: { code: "server_restart_required" } });
    expect(factsDigest(sandbox.databasePath)).toBe(facts);
    expect(backupFiles(sandbox)).toEqual(backupsBefore);
    const database = inspectDatabase(sandbox.databasePath);
    expect(database.projectNames).toEqual(["Apiary"]);
    expect(database.integrity).toBe("ok");
    recordRow(
      "HTTP streamed import, worker opened after migration",
      migration,
      `HTTP ${refused.status} ${String(refused.body.code)}`,
      database,
    );
  });

  it("6b. a streamed import of a valid file is refused by the schema gate when the import worker was already open", async () => {
    const sandbox = createSandbox();
    const baseUrl = await apiWithOpenWorker(sandbox);
    expect(await postImport(baseUrl, importableBundle(sandbox, "Burrow"))).toMatchObject({ status: 200 });
    const bundle = importableBundle(sandbox, "Cellar");

    const migration = await migrateInAnotherProcess(sandbox);
    const facts = factsDigest(sandbox.databasePath);
    const backupsBefore = backupFolder(sandbox);
    expect(Object.keys(backupsBefore)).toHaveLength(1);
    const refused = await postImport(baseUrl, bundle);

    expect(refused).toMatchObject({ status: 503, body: { code: "server_restart_required" } });
    expect(factsDigest(sandbox.databasePath)).toBe(facts);
    expect(backupFolder(sandbox)).toEqual(backupsBefore);
    const database = inspectDatabase(sandbox.databasePath);
    expect(database.projectNames).toEqual(["Apiary", "Burrow"]);
    expect(database.integrity).toBe("ok");
    recordRow(
      "HTTP streamed import, worker open before migration",
      migration,
      `HTTP ${refused.status} ${String(refused.body.code)}`,
      database,
    );
  });

  it("6c. a manual backup is refused when the backup worker was already open, and the backup folder is left as it was", async () => {
    const sandbox = createSandbox();
    const baseUrl = await apiWithOpenWorker(sandbox);
    const createBackup = () =>
      fetch(`${baseUrl}/api/backups`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect((await createBackup()).status).toBe(201);

    const migration = await migrateInAnotherProcess(sandbox);
    const facts = factsDigest(sandbox.databasePath);
    const backupsBefore = backupFolder(sandbox);
    expect(Object.keys(backupsBefore)).toHaveLength(1);
    const refused = await createBackup();
    const body = (await refused.json()) as Record<string, unknown>;

    expect({ status: refused.status, code: body.code }).toEqual({ status: 503, code: "server_restart_required" });
    expect(factsDigest(sandbox.databasePath)).toBe(facts);
    expect(backupFolder(sandbox)).toEqual(backupsBefore);
    const database = inspectDatabase(sandbox.databasePath);
    expect(database.integrity).toBe("ok");
    recordRow(
      "HTTP manual backup, worker open before migration",
      migration,
      `HTTP ${refused.status} ${String(body.code)}`,
      database,
    );
  });
});
