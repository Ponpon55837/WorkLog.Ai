import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { URL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackupWorkerClient } from "../../apps/server/src/backup-worker-client.js";
import { projectExportTooLargeMessage } from "../../apps/server/src/http.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { MAX_PROJECT_DATA_ROWS } from "../../packages/core/src/index.js";
import { MAX_PROJECT_DATA_ROWS as IMPORT_ROW_LIMIT } from "../../packages/schema/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const roots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("project export limits in the background child", () => {
  it("carries the reason back to the API, which names the product limit", async () => {
    vi.stubEnv("WI_TEST_PROJECT_ROW_LIMIT", "2");
    vi.stubEnv("NODE_OPTIONS", `--import ${new URL("../helpers/lower-project-row-limit.mjs", import.meta.url).href}`);
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-export-child-"));
    roots.push(root);
    const databasePath = join(root, "source.sqlite");
    const projectRoot = join(root, "project");
    mkdirSync(projectRoot);
    const store = new WorkIntelligenceStore(databasePath);
    const project = store.addProject("Child fixture", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    store.finalizeSession({ projectRoot, idempotencyKey: "child", title: "Child Session", summary: "Synthetic." });
    const worker = new BackupWorkerClient(databasePath);
    const server = createServer(createApiHandler(store, { backgroundStore: worker }));
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
      const response = await fetch(`http://127.0.0.1:${address.port}/api/export`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-work-intelligence-locale": "zh-TW" },
        body: JSON.stringify({ scope: "all" }),
      });
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({
        code: "payload_too_large",
        error: "資料超過 200,000 筆，匯出的檔案會無法匯入。請改為一次匯出一個專案，或用整份備份。",
      });

      const directory = mkdtempSync(join(root, "export-"));
      const target = join(directory, "export.json");
      await expect(worker.exportProjectData({ type: "all" }, target)).rejects.toMatchObject({ limit: "rows" });
      await expect(worker.exportProjectData({ type: "all" }, target, 10)).rejects.toMatchObject({ limit: "bytes" });
      expect(existsSync(target)).toBe(false);
      expect(readdirSync(directory)).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await worker.close();
      store.close();
    }
  });

  it("uses the import's row limit", () => {
    expect(MAX_PROJECT_DATA_ROWS).toBe(IMPORT_ROW_LIMIT);
  });

  it.each([
    ["rows", "all", "zh-TW", "資料超過 200,000 筆，匯出的檔案會無法匯入。請改為一次匯出一個專案，或用整份備份。"],
    ["rows", "project", "zh-TW", "資料超過 200,000 筆，匯出的檔案會無法匯入。請改用整份備份。"],
    ["bytes", "all", "zh-TW", "檔案超過 256 MiB，匯出後會無法匯入。請改為一次匯出一個專案，或用整份備份。"],
    ["bytes", "project", "zh-TW", "檔案超過 256 MiB，匯出後會無法匯入。請改用整份備份。"],
    [
      "rows",
      "all",
      "en-US",
      "The data has more than 200,000 records, so the exported file could not be imported. Export one project at a time, or use a full backup.",
    ],
    [
      "rows",
      "project",
      "en-US",
      "The data has more than 200,000 records, so the exported file could not be imported. Use a full backup.",
    ],
    [
      "bytes",
      "all",
      "en-US",
      "The file is larger than 256 MiB, so it could not be imported after export. Export one project at a time, or use a full backup.",
    ],
    [
      "bytes",
      "project",
      "en-US",
      "The file is larger than 256 MiB, so it could not be imported after export. Use a full backup.",
    ],
  ] as const)("words a %s refusal of a %s export in %s", (limit, scope, language, message) => {
    expect(projectExportTooLargeMessage(limit, scope, language)).toBe(message);
  });
});
