import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { freePort } from "../helpers/old-writer-barrier.js";
import { tt } from "./helpers/i18n.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// A server of its own: the test holds the database's write lock, which would stall the other specs' writes.
let root = "";
let databasePath = "";
let baseUrl = "";
let server: ChildProcess | undefined;
let store: WorkIntelligenceStore;
let projectId = "";

function finalize(file: string): void {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: file,
    title: `Fictional work on ${file}`,
    summary: "Fictional evidence.",
    changedFiles: [file],
    completedAt: new Date().toISOString(),
  });
  expect(result.outcome).toBe("finalized");
}

test.beforeAll(async ({ request }) => {
  root = makeTemporaryDirectory("catch-up-fictional-");
  databasePath = join(root, "work-intelligence.sqlite");
  store = new WorkIntelligenceStore(databasePath, { backup: { directory: join(root, "backups") } });
  projectId = store.addProject("Catch-up Orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  finalize("src/early.ts");
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["tests/e2e/server.mjs"], {
    stdio: "ignore",
    env: {
      ...process.env,
      WORK_INTELLIGENCE_PORT: String(port),
      WORK_INTELLIGENCE_DB: databasePath,
      WORK_INTELLIGENCE_BACKUP: "off",
      WORK_INTELLIGENCE_BACKUP_DIR: join(root, "backups"),
      WORK_INTELLIGENCE_ALLOWED_ORIGINS: "",
      WORK_INTELLIGENCE_CONFIG_DIR: join(root, "config"),
      HOME: root,
      USERPROFILE: root,
    },
  });
  await expect
    .poll(
      () =>
        request.get(`${baseUrl}/api/health`).then(
          (response) => response.ok(),
          () => false,
        ),
      { timeout: 20_000 },
    )
    .toBe(true);
});

test.afterAll(async () => {
  store?.close();
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server!.once("exit", resolve));
    server.kill();
    await exited;
  }
  if (root) rmSync(root, { recursive: true, force: true });
});

test("a list that says its index is behind updates by itself once the index has caught up", async ({ page }) => {
  // This read waits for the write lock the test holds, and with it every other request.
  await page.route("**/api/attention*", (route) =>
    route.fulfill({ status: 503, json: { code: "service_unavailable" } }),
  );
  const stream = page.waitForResponse("**/api/events");
  await page.goto(`${baseUrl}/graph/hotspots?project=${projectId}`);
  await stream;
  const box = page.getByTestId("graph-hotspots");
  await expect(box.getByTestId("hotspot")).toHaveCount(1);
  await expect(box.getByTestId("pending-notice")).toBeHidden();
  let loads = 0;
  page.on("load", () => (loads += 1));

  const blocker = new DatabaseSync(databasePath, { timeout: 5_000 });
  try {
    finalize("src/late.ts");
    // The sweep of the server cannot write now, so what was just recorded stays out of the index.
    blocker.exec("BEGIN IMMEDIATE");
    await expect(box.getByTestId("pending-notice")).toHaveText(tt("common.indexBehind"));
    await expect(box.getByTestId("hotspot")).toHaveCount(1);
    blocker.exec("ROLLBACK");
  } finally {
    blocker.close();
  }

  await expect(box.getByTestId("hotspot").filter({ hasText: "src/late.ts" })).toBeVisible();
  await expect(box.getByTestId("pending-notice")).toBeHidden();
  expect(loads).toBe(0);
});
