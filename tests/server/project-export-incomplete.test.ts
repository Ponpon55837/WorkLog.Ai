// An export that would leave rows out is refused the same way by the background child, REST and the CLI.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BackupWorkerClient } from "../../apps/server/src/backup-worker-client.js";
import { runDatabaseCli } from "../../apps/server/src/cli-core.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const root = makeTemporaryDirectory("work-intelligence-export-incomplete-");
let store: WorkIntelligenceStore;
let worker: BackupWorkerClient;
let server: Server;
let projectIds: string[];
let decisionId: string;

const REFUSALS = [
  [
    "zh-TW",
    "有 1 筆資料和它所屬的紀錄對不上，匯出的檔案會少資料，所以沒有匯出。請改用整份備份。（session_decisions 1）",
  ],
  [
    "en-US",
    "1 record does not match the record it belongs to, so the exported file would miss data and nothing was exported. Use a full backup. (session_decisions 1)",
  ],
] as const;

beforeAll(async () => {
  store = new WorkIntelligenceStore(join(root, "source.sqlite"));
  projectIds = ["alpha", "beta", "gamma"].map((name) => {
    const projectRoot = join(root, name);
    mkdirSync(projectRoot);
    const { id } = store.addProject(name, projectRoot);
    store.updateProject(id, { status: "tracked" });
    store.finalizeSession({
      projectRoot,
      idempotencyKey: name,
      title: `Fictional ${name}`,
      summary: "Synthetic.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: `Fictional choice in ${name}`, origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
    return id;
  });
  // By hand: no product path writes a decision of another project than its Session's.
  const { id } = store.databaseHandle
    .prepare("SELECT id FROM session_decisions WHERE project_id = ?")
    .get(projectIds[0]!)!;
  decisionId = String(id);
  store.databaseHandle
    .prepare("UPDATE session_decisions SET project_id = ? WHERE id = ?")
    .run(projectIds[1]!, decisionId);
  worker = new BackupWorkerClient(store.databasePath);
  server = createServer(createApiHandler(store, { backgroundStore: worker }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await worker.close();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("a project export that would leave rows out", () => {
  it.each(REFUSALS)("answers 409 with the rows, from the background child, in %s", async (language, error) => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/export`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-work-intelligence-locale": language },
      body: JSON.stringify({ projectIds }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: "export_incomplete",
      error,
      details: { incomplete: [{ table: "session_decisions", count: 1, ids: [decisionId] }] },
    });
  });

  it.each(REFUSALS)("fails the command line with the same sentence and no file, in %s", async (language, error) => {
    const directory = makeTemporaryDirectory("cli-", root);
    const errors: string[] = [];
    const code = await runDatabaseCli(["export", "--all"], {
      invocationDirectory: directory,
      language,
      withStore: (task) => task(store),
      log: () => undefined,
      error: (message) => errors.push(message),
    });
    expect(code).toBe(1);
    expect(errors.join("\n")).toContain(error);
    expect(readdirSync(directory)).toEqual([]);
  });

  it("still exports a project the row has nothing to do with", async () => {
    const target = join(root, "gamma.json");
    await expect(worker.exportProjectData({ projectIds: [projectIds[2]!] }, target)).resolves.toBeDefined();
  });
});
