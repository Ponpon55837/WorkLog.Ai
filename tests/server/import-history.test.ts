import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataImportHistory } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { everyProject } from "../helpers/every-project.js";

const roots: string[] = [];
const servers: Server[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("GET /api/import/history", () => {
  it("answers with times and counts only", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-import-history-api-"));
    roots.push(root);
    const projectRoot = join(root, "history-api");
    mkdirSync(projectRoot);
    const source = new WorkIntelligenceStore(":memory:");
    stores.push(source);
    const project = source.addProject("History API", projectRoot);
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    store.importProjectData({ bundle: source.exportProjectData(everyProject(source)) });
    const server = createServer(createApiHandler(store, { transferRoot: root }));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");

    const response = await fetch(`http://127.0.0.1:${address.port}/api/import/history`);
    const text = await response.text();
    expect(response.status).toBe(200);
    const body = JSON.parse(text) as ProjectDataImportHistory;
    expect(body.hasOlder).toBe(false);
    expect(Object.keys(body.items[0]!).sort()).toEqual([
      "additions",
      "changed",
      "conflicts",
      "importedAt",
      "keptLocal",
      "renumbered",
      "replacedLocal",
      "sameSourceAsPrevious",
      "skipped",
      "strategy",
      "updates",
    ]);
    for (const hidden of ["source_digest", "sourceDigest", '"id"', project.id, "history-api"]) {
      expect(text).not.toContain(hidden);
    }
  });
});
