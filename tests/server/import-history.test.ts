import { createServer, type Server } from "node:http";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataImportHistory } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { importChoosing } from "../helpers/import-choices.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const roots: string[] = [];
const servers: Server[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function listen(store: WorkIntelligenceStore, root: string): Promise<string> {
  const server = createServer(createApiHandler(store, { transferRoot: root }));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  return `http://127.0.0.1:${address.port}`;
}

async function historyOverRest(store: WorkIntelligenceStore, root: string): Promise<string> {
  const response = await fetch(`${await listen(store, root)}/api/import/history`);
  expect(response.status).toBe(200);
  return response.text();
}

describe("GET /api/import/history", () => {
  it("answers with times and counts only", async () => {
    const root = makeTemporaryDirectory("work-intelligence-import-history-api-");
    roots.push(root);
    const projectRoot = join(root, "history-api");
    mkdirSync(projectRoot);
    const source = new WorkIntelligenceStore(":memory:");
    stores.push(source);
    const project = source.addProject("History API", projectRoot);
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    store.importProjectData({ bundle: source.exportProjectData(everyProject(source)) });
    const text = await historyOverRest(store, root);
    const body = JSON.parse(text) as ProjectDataImportHistory;
    expect(body.hasOlder).toBe(false);
    expect(Object.keys(body.items[0]!).sort()).toEqual([
      "additions",
      "changed",
      "conflicts",
      "deletedAlone",
      "deletedHere",
      "importedAt",
      "keptLocal",
      "renumbered",
      "replacedLocal",
      "sameSourceAsPrevious",
      "skipped",
      "strategy",
      "taken",
      "updates",
    ]);
    expect(body.items[0]).toMatchObject({ taken: null, deletedHere: {}, deletedAlone: {} });
    for (const hidden of ["source_digest", "sourceDigest", '"id"', project.id, "history-api"]) {
      expect(text).not.toContain(hidden);
    }
  });

  it("says of one import what its own answer said: the differences settled and the rows left out", async () => {
    const root = makeTemporaryDirectory("work-intelligence-import-history-api-");
    roots.push(root);
    const source = new WorkIntelligenceStore(":memory:");
    const store = new WorkIntelligenceStore(join(root, "here.sqlite")); // A deletion copies the file first.
    stores.push(source, store);
    const project = (name: string) => {
      mkdirSync(join(root, name));
      const { id } = source.addProject(name, join(root, name));
      source.updateProject(id, { status: "tracked" });
      return { id, name, rootPath: join(root, name) };
    };
    const [kept, gone] = [project("kept"), project("gone")];
    const session = (projectRoot: string, title: string) => {
      const saved = source.finalizeSession({
        projectRoot,
        idempotencyKey: title,
        title,
        summary: `${title} was synthetic work.`,
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        handoffContent: `Synthetic handoff of ${title}.`,
      });
      if (!("session" in saved)) throw new Error("Expected saved.");
      return saved.session.id;
    };
    const [differs, alone] = [session(kept.rootPath, "Differs"), session(kept.rootPath, "Alone")];
    session(gone.rootPath, "Went with its project");
    const bundle = source.exportProjectData(everyProject(source));
    store.importProjectData({ bundle: structuredClone(bundle) });
    store.updateProject(kept.id, { status: "tracked" }); // An import adds a project paused.
    store.setSessionVoid({ sessionId: alone, voided: true, reason: "Synthetic." });
    store.deleteSession(alone);
    store.deleteProject(gone.id, gone.name);

    bundle.tables.sessions.find((row) => row.id === differs)!.summary = "Other words under the same ID.";
    const result = importChoosing(store, { bundle });
    const { items } = JSON.parse(await historyOverRest(store, root)) as ProjectDataImportHistory;
    const latest = items[0]!;
    if (latest.unreadable) throw new Error("Expected a readable import");
    expect(result.taken).toEqual({ file: 0, local: 0, undecided: 1 });
    expect(latest.taken).toEqual(result.taken);
    expect(latest.deletedAlone).toEqual(result.deletedAlone);
    expect(latest.deletedAlone!.sessions).toBe(1);
    expect(latest.deletedHere).toEqual(result.selectedProjects.find((item) => item.id === gone.id)!.deletedHere);
    expect(latest.deletedHere!.sessions).toBe(1);
  });
});

describe("POST /api/import", () => {
  it("says in the language of the page that no backup could be made, and imports nothing", async () => {
    const root = makeTemporaryDirectory("work-intelligence-import-refusal-api-");
    roots.push(root);
    const source = new WorkIntelligenceStore(":memory:");
    const store = new WorkIntelligenceStore(join(root, "here.sqlite"));
    stores.push(source, store);
    mkdirSync(join(root, "orchard"));
    source.addProject("Orchard", join(root, "orchard"));
    const body = JSON.stringify({ bundle: source.exportProjectData(everyProject(source)) });
    writeFileSync(join(root, "backups"), "a file where the backup folder should be");
    const url = await listen(store, root);
    for (const [locale, error] of [
      ["zh-TW", "匯入前無法建立並檢查安全備份，資料沒有變更。"],
      ["en-US", "A safety backup could not be made and checked before the import. Nothing was changed."],
    ] as const) {
      const headers = { "content-type": "application/json", "x-work-intelligence-locale": locale };
      const response = await fetch(`${url}/api/import`, { method: "POST", headers, body });
      expect([response.status, await response.json()]).toEqual([503, { error, code: "project_backup_failed" }]);
    }
    expect(store.listImportHistory().items).toEqual([]);
  });
});
