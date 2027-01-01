import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { isDatabaseBusyError, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { transferRoot } from "../../apps/server/src/transfer-workspace.js";
import { buildProjections } from "../helpers/build-projections.js";
import { BarrierSandbox, freePort, REPOSITORY_ROOT, type Waiter } from "../helpers/old-writer-barrier.js";
import { writeImportRequest, writeSyntheticProjectExport } from "../helpers/synthetic-project-export.js";
import { betweenPolls } from "../helpers/waits.js";

const ENTRY = "tests/helpers/desktop-child-entry.ts";
const RUN_ID = "synthetic-run-id-0123456789abcdef-killapi";
// The export holds the 2,000 generated Sessions and the one template Session they are made from.
const IMPORTED_SESSIONS = 2_001;
const HOUR_MS = 60 * 60 * 1000;
const sandboxes: BarrierSandbox[] = [];

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.stopAll()));
});

function counts(databasePath: string): { sessions: number; projects: number; integrity: unknown } {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const count = (table: string) =>
      Number((database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count);
    return {
      sessions: count("sessions"),
      projects: count("projects"),
      integrity: database.prepare("PRAGMA integrity_check").get(),
    };
  } finally {
    database.close();
  }
}

function writeLockHeld(probe: DatabaseSync): boolean {
  try {
    probe.exec("BEGIN IMMEDIATE");
    probe.exec("ROLLBACK");
    return false;
  } catch (error) {
    if (isDatabaseBusyError(error)) return true;
    throw error;
  }
}

async function until(condition: () => boolean, what: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await betweenPolls(5);
  }
}

async function startApi(
  sandbox: BarrierSandbox,
  environment: Record<string, string> = {},
): Promise<{ child: Waiter; port: number }> {
  const child = sandbox.spawnIpc(join(REPOSITORY_ROOT, ENTRY), [], environment);
  await child.waitFor("hello");
  child.send({ type: "preflight", path: sandbox.databasePath });
  const verified = await child.waitFor<{ type: string; identity?: unknown }>("preflight-result");
  const port = await freePort();
  child.send({
    type: "start",
    runId: RUN_ID,
    port,
    database: { path: sandbox.databasePath, identity: verified.identity },
  });
  await child.waitFor("ready");
  return { child, port };
}

/** An environment in which every Node process, a worker of a worker included, notes its id; `running` reads them back. */
function recordProcesses(directory: string): { environment: Record<string, string>; running: () => number[] } {
  const list = join(directory, "processes.txt");
  const preload = join(directory, "record-process.mjs");
  writeFileSync(
    preload,
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(list)}, process.pid + "\\n");\n`,
  );
  return {
    environment: { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` },
    running: () => readFileSync(list, "utf8").trim().split("\n").map(Number).filter(isRunning),
  };
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function transferDirectories(root: string): string[] {
  return existsSync(root) ? readdirSync(root).filter((name) => /^(import|export)-/.test(name)) : [];
}

describe("the API process killed in the middle of an import", () => {
  it("leaves the whole import or none of it, and the next start removes the upload it left behind", async () => {
    const sandbox = new BarrierSandbox();
    sandboxes.push(sandbox);
    const store = new WorkIntelligenceStore(sandbox.databasePath);
    const projectRoot = join(sandbox.root, "destination");
    mkdirSync(projectRoot);
    const project = store.addProject("Kill test destination", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    store.finalizeSession({
      projectRoot,
      idempotencyKey: "kill-api-session",
      title: "Synthetic destination Session",
      summary: "Already in the database before the import.",
      completedAt: "2026-04-01T00:00:00.000Z",
    });
    // Nothing is left for the API's sweep, so it takes no lock of its own while the upload arrives.
    buildProjections(store);
    store.close();
    const bundleFile = join(sandbox.root, "export.json");
    writeSyntheticProjectExport(bundleFile, IMPORTED_SESSIONS - 1);
    const requestFile = join(sandbox.root, "request.json");
    writeImportRequest(bundleFile, requestFile);
    const before = counts(sandbox.databasePath);
    expect(before).toMatchObject({ sessions: 1, projects: 1 });

    const processes = recordProcesses(sandbox.root);
    const { child, port } = await startApi(sandbox, processes.environment);
    expect(processes.running()).toContain(child.child.pid);
    const probe = new DatabaseSync(sandbox.databasePath);
    probe.exec("PRAGMA busy_timeout = 0");
    try {
      let settled = false;
      const request = fetch(`http://127.0.0.1:${port}/api/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: readFileSync(requestFile),
      }).then(
        (response) => {
          settled = true;
          return response.status;
        },
        () => {
          settled = true;
          return "connection lost";
        },
      );
      // The import keeps its upload's directory for as long as it writes; a lock without one is another writer's, such as
      // the projection sweep's.
      await until(() => {
        if (settled) throw new Error("The import finished before its write lock was seen.");
        return transferDirectories(transferRoot(sandbox.databasePath)).length === 1 && writeLockHeld(probe);
      }, "the import to take the write lock");

      // SIGKILL cannot be handled; on Windows Node ends the process whatever the signal.
      child.child.kill("SIGKILL");
      await child.exited;
      expect(await request).toBe("connection lost");

      await until(() => !writeLockHeld(probe), "the orphaned import to release the write lock");
      // It lets the lock go before it ends, and may still change its directory, which makes that new again.
      await until(() => processes.running().length === 0, "the orphaned import to end");
    } finally {
      probe.close();
    }

    const after = counts(sandbox.databasePath);
    expect(after.integrity).toEqual({ integrity_check: "ok" });
    const whole = { sessions: before.sessions + IMPORTED_SESSIONS, projects: before.projects + 1 };
    const none = { sessions: before.sessions, projects: before.projects };
    expect([whole, none]).toContainEqual({ sessions: after.sessions, projects: after.projects });

    // The dead API could not remove its upload; a start more than an hour later (the directories are backdated) does.
    const root = transferRoot(sandbox.databasePath);
    const left = transferDirectories(root);
    expect(left).toHaveLength(1);
    const old = new Date(Date.now() - 2 * HOUR_MS);
    for (const name of left) utimesSync(join(root, name), old, old);
    const next = await startApi(sandbox);
    expect(transferDirectories(root)).toEqual([]);
    const health = await fetch(`http://127.0.0.1:${next.port}/api/health`);
    expect(health.status).toBe(200);
    expect(counts(sandbox.databasePath)).toEqual(after);
  }, 120_000);
});
