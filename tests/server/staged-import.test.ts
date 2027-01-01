import { createServer, request as httpRequest, type Server } from "node:http";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ImportDifferencesPage,
  ProjectDataExport,
  ProjectDataImportPreview,
  ProjectDataImportResult,
  ProjectDataImportStaged,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { BackupWorkerClient } from "../../apps/server/src/backup-worker-client.js";
import { createApiHandler, type ApiHandlerOptions } from "../../apps/server/src/server.js";
import {
  MAX_STAGED_IMPORTS,
  STAGED_IMPORT_BUSY_MESSAGE,
  STAGED_IMPORT_NOT_FOUND_MESSAGE,
  STAGED_IMPORT_TTL_MS,
  StagedImportError,
  StagedImports,
} from "../../apps/server/src/staged-imports.js";
import { everyProject } from "../helpers/every-project.js";
import { countedUp } from "../helpers/row-versions.js";
import { betweenPolls, letPass } from "../helpers/waits.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";
import { eventually } from "../helpers/eventually.js";

const roots: string[] = [];
const servers: Server[] = [];
const stores: WorkIntelligenceStore[] = [];
const workers: BackupWorkerClient[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  await Promise.all(workers.splice(0).map((worker) => worker.close()));
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = makeTemporaryDirectory("work-intelligence-staged-import-");
  roots.push(root);
  return root;
}

function syntheticExport(root: string): string {
  const source = new WorkIntelligenceStore(":memory:");
  stores.push(source);
  for (const name of ["Staged alpha", "Staged beta"]) {
    const projectRoot = join(root, name.replace(" ", "-"));
    mkdirSync(projectRoot);
    const project = source.addProject(name, projectRoot);
    source.updateProject(project.id, { status: "tracked" });
    source.finalizeSession({
      projectRoot,
      idempotencyKey: `${name}-session`,
      title: `${name} Session`,
      summary: "Synthetic Session for the staged import.",
    });
  }
  return JSON.stringify(source.exportProjectData(everyProject(source)));
}

async function startApi(
  transferRoot: string,
  databasePath = ":memory:",
): Promise<{ baseUrl: string; store: WorkIntelligenceStore }> {
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const backgroundStore =
    databasePath === ":memory:" ? undefined : new BackupWorkerClient(databasePath, {}, LATEST_SCHEMA_VERSION);
  if (backgroundStore) workers.push(backgroundStore);
  const server = createServer(
    createApiHandler(store, { transferRoot, ...(backgroundStore ? { backgroundStore } : {}) }),
  );
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  return { baseUrl: `http://127.0.0.1:${address.port}`, store };
}

async function post<T>(baseUrl: string, path: string, body: string | object): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

/** Sends a raw POST with chosen headers (fetch cannot set Host) and resolves with the status code. */
function rawPost(baseUrl: string, path: string, headers: Record<string, string>, body: string): Promise<number> {
  const url = new URL(path, baseUrl);
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      { host: url.hostname, port: url.port, path: url.pathname, method: "POST", headers },
      (incoming) => {
        incoming.resume();
        incoming.on("end", () => resolve(incoming.statusCode ?? 0));
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

interface SharedSessionExports {
  projectOnly: ProjectDataExport;
  v1: ProjectDataExport;
  v2: ProjectDataExport;
}

function sharedSessionExports(root: string): SharedSessionExports {
  const source = new WorkIntelligenceStore(":memory:");
  stores.push(source);
  const projectRoot = join(root, "Shared-project");
  mkdirSync(projectRoot);
  const project = source.addProject("Shared project", projectRoot);
  source.updateProject(project.id, { status: "tracked" });
  const projectOnly = source.exportProjectData(everyProject(source));
  source.finalizeSession({
    projectRoot,
    idempotencyKey: "shared-session",
    title: "Shared Session",
    summary: "First version of the summary.",
  });
  const v1 = source.exportProjectData(everyProject(source));
  const v2 = structuredClone(v1);
  const session = v2.tables.sessions[0]!;
  session.summary = "Second version of the summary.";
  session.vv = countedUp(session);
  session.updated_at = new Date(Date.parse(String(session.updated_at)) + 3_600_000).toISOString();
  session.content_updated_at = session.updated_at;
  return { projectOnly, v1, v2 };
}

function sessionSummaries(store: WorkIntelligenceStore): string[] {
  return store.exportProjectData(everyProject(store)).tables.sessions.map((row) => String(row.summary));
}

function importDirect(store: WorkIntelligenceStore, bundle: ProjectDataExport): ProjectDataImportResult {
  return store.importProjectData({ bundle, strategy: "newer-wins" });
}

async function startApiWithShared(
  root: string,
): Promise<{ baseUrl: string; store: WorkIntelligenceStore; exports: SharedSessionExports }> {
  const exports = sharedSessionExports(root);
  const api = await startApi(join(root, "tmp"));
  importDirect(api.store, exports.projectOnly);
  return { ...api, exports };
}

function stagedDirectories(transferRoot: string): string[] {
  return existsSync(transferRoot) ? readdirSync(transferRoot).filter((name) => name.startsWith("import-")) : [];
}

describe("API handler activity with staged imports", () => {
  it("reports an idle preview as pending only, an upload being saved as import, and nothing once discarded", async () => {
    const root = tempRoot();
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const handler = createApiHandler(store, { transferRoot: root });
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    expect(handler.activity()).toEqual([]);
    expect(handler.hasPendingImport()).toBe(false);
    const staged = await post<ProjectDataImportStaged>(baseUrl, "/api/import/staged", syntheticExport(root));
    expect(staged.status).toBe(201);
    expect(handler.activity()).toEqual([]);
    expect(handler.hasPendingImport()).toBe(true);
    handler.discardStagedImports();
    expect(handler.hasPendingImport()).toBe(false);
    expect(stagedDirectories(root)).toEqual([]);
  });

  it("reports import while an upload is still being received", async () => {
    const root = tempRoot();
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const handler = createApiHandler(store, { transferRoot: root });
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
    const outgoing = httpRequest({
      host: "127.0.0.1",
      port: address.port,
      path: "/api/import/staged",
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "1000" },
    });
    outgoing.on("error", () => undefined);
    outgoing.write("{");
    const deadline = Date.now() + 5_000;
    while (handler.activity().length === 0 && Date.now() < deadline) await betweenPolls(10);
    expect(handler.activity()).toEqual(["import"]);
    expect(handler.hasPendingImport()).toBe(false);
    outgoing.destroy();
    handler.discardStagedImports();
  });
});

describe("a client that leaves while its upload is inspected", () => {
  it("does not keep the staged file: nothing is pending, no directory is left, and the slot is free", async () => {
    const root = tempRoot();
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started: () => void = () => undefined;
    const inspecting = new Promise<void>((resolve) => (started = resolve));
    const backgroundStore = {
      inspectStagedProjectDataImport: async () => {
        started();
        await gate;
        return { header: { scope: { projectIds: [] }, projects: [] }, preview: {} };
      },
    } as unknown as NonNullable<ApiHandlerOptions["backgroundStore"]>;
    const handler = createApiHandler(store, { transferRoot: root, backgroundStore });
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");

    const outgoing = httpRequest({
      host: "127.0.0.1",
      port: address.port,
      path: "/api/import/staged",
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    outgoing.on("error", () => undefined);
    outgoing.end(syntheticExport(root));
    await inspecting;
    outgoing.destroy();
    await letPass(100, "the server has seen the client go before the inspection goes on");
    release();
    await eventually(() => expect(handler.activity()).toEqual([]));

    expect(handler.hasPendingImport()).toBe(false);
    expect(stagedDirectories(root)).toEqual([]);
  });
});

describe("StagedImports", () => {
  it("reports itself in use while an upload is being saved or an operation reads a staged file", async () => {
    const staged = new StagedImports(tempRoot());
    expect(staged.inUse).toBe(false);
    const reservation = staged.reserve();
    expect(staged.inUse).toBe(true);
    writeFileSync(reservation.path, "{}");
    reservation.commit();

    let during = false;
    await staged.use(reservation.id, {}, async () => {
      during = staged.inUse;
    });
    expect(during).toBe(true);
    staged.remove(reservation.id);
    expect(staged.inUse).toBe(false);
    staged.clear();
  });

  it("reports an idle uploaded file as pending, not in use, until it expires", () => {
    let now = 1_000;
    const staged = new StagedImports(tempRoot(), () => now);
    expect(staged.pending).toBe(false);
    const reservation = staged.reserve();
    expect(staged.pending).toBe(false);
    writeFileSync(reservation.path, "{}");
    reservation.commit();
    expect(staged.inUse).toBe(false);
    expect(staged.pending).toBe(true);
    now += STAGED_IMPORT_TTL_MS - 1;
    expect(staged.pending).toBe(true);
    now += 1;
    expect(staged.pending).toBe(false);
    expect(staged.inUse).toBe(false);
    staged.clear();
  });

  it("is in use, and not pending, while an operation reads the staged file", async () => {
    const staged = new StagedImports(tempRoot());
    const reservation = staged.reserve();
    writeFileSync(reservation.path, "{}");
    reservation.commit();
    let during = { inUse: false, pending: true };
    await staged.use(reservation.id, {}, async () => {
      during = { inUse: staged.inUse, pending: staged.pending };
    });
    expect(during).toEqual({ inUse: true, pending: false });
    expect(staged.pending).toBe(true);
    staged.clear();
  });

  it("makes one preview at a time, and none for a client that left while it waited", async () => {
    const staged = new StagedImports(tempRoot());
    const reservation = staged.reserve();
    reservation.commit();
    const made: string[] = [];
    const release = new Map<string, () => void>();
    const left = new Set<string>();
    const ask = (name: string) =>
      staged.preview(
        reservation.id,
        {},
        () => left.has(name),
        async () => {
          made.push(name);
          await new Promise<void>((resolve) => release.set(name, resolve));
          if (name === "first") throw new Error("Fictional failure.");
          return name;
        },
      );
    const answers = ["first", "second", "third", "last"].map(ask);
    const settled = Promise.allSettled(answers);
    for (const name of ["first", "second", "third"]) left.add(name);
    await eventually(() => expect(made).toEqual(["last"]));
    release.get("last")!();
    expect((await settled).map((answer) => answer.status === "fulfilled" && answer.value)).toEqual([
      undefined,
      undefined,
      undefined,
      "last",
    ]);

    // One that fails does not hold up the next.
    left.clear();
    const [failing, next] = [ask("first"), ask("second")];
    await eventually(() => expect(made).toEqual(["last", "first"]));
    release.get("first")!();
    await expect(failing).rejects.toThrow("Fictional failure.");
    await eventually(() => expect(made).toEqual(["last", "first", "second"]));
    release.get("second")!();
    expect(await next).toBe("second");
    expect(staged.inUse).toBe(false);
  });

  it("removes the directory of an idle preview when the staged files are cleared", () => {
    const root = tempRoot();
    const staged = new StagedImports(root);
    const reservation = staged.reserve();
    writeFileSync(reservation.path, "{}");
    reservation.commit();
    expect(stagedDirectories(root)).toHaveLength(1);
    staged.clear();
    expect(stagedDirectories(root)).toEqual([]);
    expect(staged.pending).toBe(false);
  });

  it("expires a staged file after its time to live, and the id then answers not found", async () => {
    const root = tempRoot();
    let now = 1_000;
    const staged = new StagedImports(root, () => now);
    const reservation = staged.reserve();
    writeFileSync(reservation.path, "{}");
    reservation.commit();
    expect(reservation.expiresAt.getTime()).toBe(1_000 + STAGED_IMPORT_TTL_MS);

    await expect(staged.use(reservation.id, {}, async (upload) => upload.envelope)).resolves.toBe("bundle");
    now += STAGED_IMPORT_TTL_MS;
    await expect(staged.use(reservation.id, {}, async () => "late")).rejects.toMatchObject({
      statusCode: 404,
      message: STAGED_IMPORT_NOT_FOUND_MESSAGE,
    });
    expect(existsSync(reservation.directory)).toBe(false);
    expect(staged.size).toBe(0);
  });

  it("refuses ids it did not hand out, including malformed ones", async () => {
    const staged = new StagedImports(tempRoot());
    for (const id of ["", "../import-x", "a".repeat(43), "x".repeat(200)]) {
      await expect(staged.use(id, {}, async () => "never")).rejects.toBeInstanceOf(StagedImportError);
    }
  });

  it("keeps a file that is in use until the operation ends, even when it is removed", async () => {
    const staged = new StagedImports(tempRoot());
    const reservation = staged.reserve();
    reservation.commit();
    let release!: () => void;
    const running = staged.use(reservation.id, {}, () => new Promise<void>((resolve) => (release = resolve)));
    staged.remove(reservation.id);
    expect(existsSync(reservation.directory)).toBe(true);
    release();
    await running;
    expect(existsSync(reservation.directory)).toBe(false);
  });

  it(`keeps at most ${MAX_STAGED_IMPORTS}: a new upload removes the oldest idle one, and is refused when all are busy`, async () => {
    let now = 0;
    const staged = new StagedImports(tempRoot(), () => now);
    const first = staged.reserve();
    first.commit();
    now += 1;
    const second = staged.reserve();
    second.commit();
    now += 1;
    const third = staged.reserve();
    expect(existsSync(first.directory)).toBe(false);
    expect(existsSync(second.directory)).toBe(true);
    let release!: () => void;
    const running = staged.use(second.id, {}, () => new Promise<void>((resolve) => (release = resolve)));
    expect(() => staged.reserve()).toThrow(STAGED_IMPORT_BUSY_MESSAGE);
    release();
    await running;
    third.discard();
    expect(existsSync(third.directory)).toBe(false);
    staged.clear();
    expect(existsSync(second.directory)).toBe(false);
  });
});

describe("staged import over HTTP", () => {
  it("stages a raw export once, then previews with other choices and imports from the same file", async () => {
    const root = tempRoot();
    const transferRoot = join(root, "tmp");
    const { baseUrl, store } = await startApi(transferRoot);

    const staged = await post<ProjectDataImportStaged>(
      baseUrl,
      "/api/import/staged?strategy=merge",
      syntheticExport(root),
    );
    expect(staged.status).toBe(201);
    expect(staged.body.stagingId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(staged.body.expiresAt)).toBeGreaterThan(Date.now());
    expect(staged.body.header.scope).toEqual({
      projectIds: staged.body.header.projects.map((project) => project.id).sort(),
    });
    expect(staged.body.header.projects.map((project) => project.name).sort()).toEqual(["Staged alpha", "Staged beta"]);
    // Each with the folder it had in the file, which tells namesakes apart before one is chosen.
    expect(staged.body.header.projects.map((project) => project.rootPath).sort()).toEqual(
      staged.body.preview.selectedProjects.map((project) => project.sourceRootPath).sort(),
    );
    expect(staged.body.preview).toMatchObject({ outcome: "project_data_import_preview", strategy: "merge" });
    expect(staged.body.preview.additions.sessions).toBe(2);
    expect(stagedDirectories(transferRoot)).toHaveLength(1);

    const alpha = staged.body.header.projects.find((project) => project.name === "Staged alpha")!;
    const id = staged.body.stagingId;
    const preview = await post<ProjectDataImportStaged["preview"]>(baseUrl, `/api/import/staged/${id}/preview`, {
      projectId: alpha.id,
    });
    expect(preview.status).toBe(200);
    expect(preview.body.selectedProjects.map((project) => project.name)).toEqual(["Staged alpha"]);
    expect(preview.body.additions.sessions).toBe(1);
    expect(preview.body.selectedProjects[0]?.folderStatus).toBe("found");

    const imported = await post<ProjectDataImportResult>(baseUrl, `/api/import/staged/${id}`, { projectId: alpha.id });
    expect(imported.status).toBe(200);
    expect(imported.body.changed).toBe(true);
    expect(store.listProjects().map((project) => project.name)).toEqual(["Staged alpha"]);
    expect(stagedDirectories(transferRoot)).toEqual([]);
    const again = await post<{ code: string; error: string }>(baseUrl, `/api/import/staged/${id}/preview`, {});
    expect(again).toEqual({
      status: 404,
      body: expect.objectContaining({ code: "not_found", error: STAGED_IMPORT_NOT_FOUND_MESSAGE }),
    });
  });

  it("validates and imports a staged file in the background process", async () => {
    const root = tempRoot();
    const transferRoot = join(root, "tmp");
    const { baseUrl, store } = await startApi(transferRoot, join(root, "work-intelligence.sqlite"));
    const staged = await post<ProjectDataImportStaged>(baseUrl, "/api/import/staged", syntheticExport(root));
    expect(staged.status).toBe(201);
    expect(staged.body.preview.additions.sessions).toBe(2);
    const imported = await post<ProjectDataImportResult>(baseUrl, `/api/import/staged/${staged.body.stagingId}`, {});
    expect(imported.status).toBe(200);
    expect(store.listProjects()).toHaveLength(2);
    expect(stagedDirectories(transferRoot)).toEqual([]);
  });

  it.each(["in this process", "in the background process"])(
    "lists a Session both sides changed, refuses to import without a choice, and writes the side chosen (%s)",
    async (where) => {
      const root = tempRoot();
      const transferRoot = join(root, "tmp");
      const database = where === "in this process" ? undefined : join(root, "work-intelligence.sqlite");
      const { baseUrl, store } = await startApi(transferRoot, database);
      const { v1, v2 } = sharedSessionExports(root);
      importDirect(store, v1);
      store.updateProject(String(v1.tables.projects[0]!.id), { status: "tracked" });
      const sessionId = String(v1.tables.sessions[0]!.id);
      store.updateSessionTitle({ sessionId, title: "Renamed here" });

      const { body: staged } = await post<ProjectDataImportStaged>(
        baseUrl,
        "/api/import/staged?strategy=newer-wins",
        JSON.stringify(v2),
      );
      const path = `/api/import/staged/${staged.stagingId}`;
      const { differences, planDigest } = staged.preview;
      expect(differences).toMatchObject({
        preselected: "newer",
        groups: [{ table: "sessions", origin: "both_changed", count: 1 }],
      });
      const options = { strategy: "newer-wins", expectedPlanDigest: planDigest };
      const page = () => post<ImportDifferencesPage & { code: string }>(baseUrl, `${path}/differences`, { options });
      expect(await page()).toMatchObject({
        status: 200,
        body: {
          items: [
            {
              id: sessionId,
              name: "Renamed here",
              fields: [
                { field: "title", local: "Renamed here", file: "Shared Session" },
                { field: "summary", local: "First version of the summary.", file: "Second version of the summary." },
              ],
            },
          ],
          completeness: { state: "complete" },
        },
      });
      expect(await post(baseUrl, path, options)).toMatchObject({
        status: 409,
        body: { code: "import_choices_required" },
      });
      expect(await post(baseUrl, `${path}/differences`, { options, cursor: "elsewhere" })).toMatchObject({
        status: 400,
        body: { code: "invalid_input" },
      });

      const { projectId } = differences!.groups[0]!;
      const rules = [{ projectId, table: "sessions", take: "undecided" }];
      const choices = {
        digest: differences!.digest,
        rules,
        picks: [{ table: "sessions", id: sessionId, side: "file" }],
      };
      store.updateSessionTitle({ sessionId, title: "Renamed again" });
      expect(await page()).toMatchObject({ status: 409, body: { code: "import_plan_changed" } });
      expect(await post(baseUrl, path, { ...options, choices })).toMatchObject({
        status: 409,
        body: { code: "import_plan_changed" },
      });
      expect(store.getSessionById(sessionId)).toMatchObject({
        title: "Renamed again",
        summary: "First version of the summary.",
      });

      const next = await post<ProjectDataImportPreview>(baseUrl, `${path}/preview`, { strategy: "newer-wins" });
      const imported = await post<ProjectDataImportResult>(baseUrl, path, {
        strategy: "newer-wins",
        expectedPlanDigest: next.body.planDigest,
        choices: { ...choices, digest: next.body.differences!.digest },
      });
      expect(imported).toMatchObject({ status: 200, body: { taken: { file: 1, local: 0, undecided: 0 } } });
      expect(store.getSessionById(sessionId)).toMatchObject({
        title: "Shared Session",
        summary: "Second version of the summary.",
      });
      expect(stagedDirectories(transferRoot)).toEqual([]);
    },
  );

  it("does not keep a file that fails validation, and answers with the usual messages", async () => {
    const root = tempRoot();
    const transferRoot = join(root, "tmp");
    const { baseUrl } = await startApi(transferRoot);

    const notJson = await post<{ code: string }>(baseUrl, "/api/import/staged", "{ not json");
    expect(notJson.status).toBe(400);
    const wrongFormat = await post<{ code: string; error: string }>(baseUrl, "/api/import/staged", { format: "other" });
    expect(wrongFormat.status).toBe(400);
    expect(wrongFormat.body.code).toBe("invalid_input");
    expect(wrongFormat.body.error).toMatch(/^匯入檔格式錯誤：/);
    const badStrategy = await post<{ code: string }>(
      baseUrl,
      "/api/import/staged?strategy=everything",
      syntheticExport(root),
    );
    expect(badStrategy.status).toBe(400);
    expect(stagedDirectories(transferRoot)).toEqual([]);

    const text = await fetch(`${baseUrl}/api/import/staged`, { method: "POST", body: "{}" });
    expect(text.status).toBe(415);
    expect(stagedDirectories(transferRoot)).toEqual([]);
  });

  it("refuses a foreign Host or Origin before reading the body, so nothing is written", async () => {
    const root = tempRoot();
    const transferRoot = join(root, "tmp");
    const { baseUrl } = await startApi(transferRoot);
    const body = syntheticExport(root);
    const json = { "content-type": "application/json" };
    expect(await rawPost(baseUrl, "/api/import/staged", { ...json, host: "attacker.example" }, body)).toBe(421);
    expect(await rawPost(baseUrl, "/api/import/staged", { ...json, origin: "https://attacker.example" }, body)).toBe(
      403,
    );
    expect(stagedDirectories(transferRoot)).toEqual([]);
  });

  it("keeps the file after a refused choice, and removes it on cancel", async () => {
    const root = tempRoot();
    const transferRoot = join(root, "tmp");
    const { baseUrl } = await startApi(transferRoot);
    const staged = await post<ProjectDataImportStaged>(baseUrl, "/api/import/staged", syntheticExport(root));
    const id = staged.body.stagingId;

    const unknownProject = await post<{ code: string }>(baseUrl, `/api/import/staged/${id}/preview`, {
      projectId: "not-in-this-export",
    });
    expect(unknownProject.status).toBeGreaterThanOrEqual(400);
    expect(stagedDirectories(transferRoot)).toHaveLength(1);
    const unknownOption = await post<{ code: string }>(baseUrl, `/api/import/staged/${id}/preview`, { bundle: {} });
    expect(unknownOption.status).toBe(400);
    expect(stagedDirectories(transferRoot)).toHaveLength(1);

    const cancel = await fetch(`${baseUrl}/api/import/staged/${id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(cancel.status).toBe(204);
    expect(stagedDirectories(transferRoot)).toEqual([]);
    const formCancel = await fetch(`${baseUrl}/api/import/staged/${id}`, { method: "DELETE" });
    expect(formCancel.status).toBe(415);
  });
});

describe("staged import confirmation", () => {
  describe.each([
    ["in the API process", ":memory:"],
    ["in the background process", "disk"],
  ])("%s", (_name, mode) => {
    async function setup(): Promise<{
      baseUrl: string;
      store: WorkIntelligenceStore;
      transferRoot: string;
      exports: SharedSessionExports;
    }> {
      const root = tempRoot();
      const transferRoot = join(root, "tmp");
      const exports = sharedSessionExports(root);
      const api = await startApi(transferRoot, mode === "disk" ? join(root, "work-intelligence.sqlite") : ":memory:");
      importDirect(api.store, exports.projectOnly);
      return { ...api, transferRoot, exports };
    }

    it("refuses a confirmation whose preview was overtaken by another import, then confirms the new preview", async () => {
      const { baseUrl, store, transferRoot, exports } = await setup();
      const staged = await post<ProjectDataImportStaged>(
        baseUrl,
        "/api/import/staged?strategy=newer-wins",
        JSON.stringify(exports.v2),
      );
      expect(staged.body.preview.additions.sessions).toBe(1);
      expect(staged.body.preview.updates.sessions ?? 0).toBe(0);
      const id = staged.body.stagingId;
      const options = { strategy: "newer-wins" };

      expect(importDirect(store, exports.v1).additions.sessions).toBe(1);
      const backupsBefore = mode === "disk" ? store.listBackups() : undefined;

      const stale = await post<{ code: string; error: string }>(baseUrl, `/api/import/staged/${id}`, {
        ...options,
        expectedPlanDigest: staged.body.preview.planDigest,
      });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe("import_plan_changed");
      expect(sessionSummaries(store)).toEqual(["First version of the summary."]);
      expect(stagedDirectories(transferRoot)).toHaveLength(1);
      if (backupsBefore) expect(store.listBackups()).toEqual(backupsBefore);

      const fresh = await post<ProjectDataImportPreview>(baseUrl, `/api/import/staged/${id}/preview`, options);
      expect(fresh.body.additions.sessions ?? 0).toBe(0);
      expect(fresh.body.updates.sessions).toBe(1);
      expect(fresh.body.planDigest).not.toBe(staged.body.preview.planDigest);

      const applied = await post<ProjectDataImportResult>(baseUrl, `/api/import/staged/${id}`, {
        ...options,
        expectedPlanDigest: fresh.body.planDigest,
      });
      expect(applied.status).toBe(200);
      expect(sessionSummaries(store)).toEqual(["Second version of the summary."]);
      expect(stagedDirectories(transferRoot)).toEqual([]);
    });

    it("still confirms when only an unrelated project changed after the preview", async () => {
      const { baseUrl, store, transferRoot, exports } = await setup();
      const staged = await post<ProjectDataImportStaged>(
        baseUrl,
        "/api/import/staged?strategy=newer-wins",
        JSON.stringify(exports.v2),
      );
      const unrelatedRoot = join(transferRoot, "..", "Unrelated-project");
      mkdirSync(unrelatedRoot);
      const unrelated = store.addProject("Unrelated project", unrelatedRoot);
      store.updateProject(unrelated.id, { status: "tracked" });
      store.finalizeSession({
        projectRoot: unrelatedRoot,
        idempotencyKey: "unrelated-session",
        title: "Unrelated Session",
        summary: "Written after the preview.",
      });

      const applied = await post<ProjectDataImportResult>(baseUrl, `/api/import/staged/${staged.body.stagingId}`, {
        strategy: "newer-wins",
        expectedPlanDigest: staged.body.preview.planDigest,
      });
      expect(applied.status).toBe(200);
      expect(sessionSummaries(store)).toContain("Second version of the summary.");
    });
  });

  it("answers the same digest for the same choices and refuses it for another strategy", async () => {
    const root = tempRoot();
    const { baseUrl, store, exports } = await startApiWithShared(root);
    const staged = await post<ProjectDataImportStaged>(
      baseUrl,
      "/api/import/staged?strategy=newer-wins",
      JSON.stringify(exports.v2),
    );
    const id = staged.body.stagingId;
    const again = await post<ProjectDataImportPreview>(baseUrl, `/api/import/staged/${id}/preview`, {
      strategy: "newer-wins",
    });
    expect(again.body.planDigest).toBe(staged.body.preview.planDigest);
    const merge = await post<ProjectDataImportPreview>(baseUrl, `/api/import/staged/${id}/preview`, {
      strategy: "merge",
    });
    expect(merge.body.planDigest).not.toBe(staged.body.preview.planDigest);

    const refused = await post<{ code: string }>(baseUrl, `/api/import/staged/${id}`, {
      strategy: "merge",
      expectedPlanDigest: staged.body.preview.planDigest,
    });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("import_plan_changed");
    expect(sessionSummaries(store)).toEqual([]);
  });

  it("accepts the upload preview's digest when the confirmation spells the same choices differently", async () => {
    const root = tempRoot();
    const { baseUrl, store, exports } = await startApiWithShared(root);
    const staged = await post<ProjectDataImportStaged>(
      baseUrl,
      "/api/import/staged?strategy=newer-wins",
      JSON.stringify(exports.v2),
    );
    const projectId = String(exports.v2.tables.projects[0]?.id);
    const applied = await post<ProjectDataImportResult>(baseUrl, `/api/import/staged/${staged.body.stagingId}`, {
      projectId,
      remap: [],
      strategy: "newer-wins",
      expectedPlanDigest: staged.body.preview.planDigest,
    });
    expect(applied.status).toBe(200);
    expect(sessionSummaries(store)).toContain("Second version of the summary.");
  });

  it("applies without a digest as before, and rejects a malformed one", async () => {
    const root = tempRoot();
    const { baseUrl, store, exports } = await startApiWithShared(root);
    const staged = await post<ProjectDataImportStaged>(baseUrl, "/api/import/staged", JSON.stringify(exports.v1));
    const id = staged.body.stagingId;
    const malformed = await post<{ code: string }>(baseUrl, `/api/import/staged/${id}`, { expectedPlanDigest: "x" });
    expect(malformed.status).toBe(400);
    const applied = await post<ProjectDataImportResult>(baseUrl, `/api/import/staged/${id}`, {});
    expect(applied.status).toBe(200);
    expect(sessionSummaries(store)).toEqual(["First version of the summary."]);
  });

  it("checks the digest on the one-shot import and preview endpoints too", async () => {
    const root = tempRoot();
    const { baseUrl, store, exports } = await startApiWithShared(root);
    const preview = await post<ProjectDataImportPreview>(baseUrl, "/api/import/preview", {
      bundle: exports.v2,
      strategy: "newer-wins",
    });
    expect(preview.body.planDigest).toMatch(/^[0-9a-f]{64}$/);
    importDirect(store, exports.v1);

    const stale = await post<{ code: string }>(baseUrl, "/api/import", {
      bundle: exports.v2,
      strategy: "newer-wins",
      expectedPlanDigest: preview.body.planDigest,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("import_plan_changed");
    expect(sessionSummaries(store)).toEqual(["First version of the summary."]);
  });
});
