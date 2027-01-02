// The import and the export as a person meets them, in each language: over HTTP, with the background process that reads
// the file, and at the command line. Synthetic data only.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DISPLAY_LANGUAGE_HEADER,
  type ProjectDataExport,
  type ProjectDataImportPreview,
  type ProjectDataImportStaged,
} from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { BackupWorkerClient } from "../../apps/server/src/backup-worker-client.js";
import { runDatabaseCli } from "../../apps/server/src/cli-core.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import type { DisplayLanguage } from "../../scripts/entry/display-language.mjs";
import { everyProject } from "../helpers/every-project.js";
import { countedUp } from "../helpers/row-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const CHINESE = /[\p{Script=Han}，。：；（）「」、]/u;
const LANGUAGES = ["zh-TW", "en-US"] as const;
const NEWER = {
  "zh-TW": "匯入資料較新；選擇「較新者優先」即可更新本機資料。",
  "en-US": 'The imported data is newer; choose "Newer wins" to update the local data.',
};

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

interface Fixture {
  root: string;
  databasePath: string;
  store: WorkIntelligenceStore;
  /** This computer's data with a later summary of its one Session. */
  newer: ProjectDataExport;
}

function fixture(): Fixture {
  const root = makeTemporaryDirectory("wi-import-language-");
  roots.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const projectRoot = join(root, "orchard");
  mkdirSync(projectRoot);
  const project = store.addProject("Fictional orchard", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  store.finalizeSession({ projectRoot, idempotencyKey: "one", title: "Fictional work", summary: "First." });
  const newer = store.exportProjectData(everyProject(store));
  const session = newer.tables.sessions[0]!;
  session.summary = "Second.";
  session.vv = countedUp(session);
  session.updated_at = new Date(Date.parse(String(session.updated_at)) + 3_600_000).toISOString();
  session.content_updated_at = session.updated_at;
  return { root, databasePath, store, newer };
}

type Post = <T>(path: string, body: unknown, language: DisplayLanguage) => Promise<{ status: number; body: T }>;

async function serve({ root, databasePath, store }: Fixture): Promise<Post> {
  const backgroundStore = new BackupWorkerClient(databasePath, {}, LATEST_SCHEMA_VERSION);
  workers.push(backgroundStore);
  const server = createServer(createApiHandler(store, { transferRoot: join(root, "tmp"), backgroundStore }));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  return async (path, body, language) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", [DISPLAY_LANGUAGE_HEADER]: language },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as never };
  };
}

const reasonsOf = ({ conflictDetails, conflictGroups }: ProjectDataImportPreview): string[] =>
  [...conflictDetails, ...conflictGroups].map(({ reason }) => reason);

describe("an import over HTTP, in each language", () => {
  it("tells one staged file in the language of each request, and imports the same plan", async () => {
    const given = fixture();
    const post = await serve(given);
    const staged = await post<ProjectDataImportStaged>("/api/import/staged", given.newer, "en-US");
    expect(staged.status).toBe(201);
    expect(reasonsOf(staged.body.preview)).toEqual([NEWER["en-US"], NEWER["en-US"]]);
    const path = `/api/import/staged/${staged.body.stagingId}`;
    const digests = new Set([staged.body.preview.planDigest]);
    for (const language of ["zh-TW", "en-US", "zh-TW"] as const) {
      const { body } = await post<ProjectDataImportPreview>(`${path}/preview`, { strategy: "merge" }, language);
      expect(reasonsOf(body)).toEqual([NEWER[language], NEWER[language]]);
      digests.add(body.planDigest);
    }
    expect(digests.size).toBe(1);
    const both = await Promise.all(
      LANGUAGES.map((language) =>
        post<ProjectDataImportPreview>("/api/import/preview", { bundle: given.newer }, language),
      ),
    );
    expect(both.map(({ body }) => reasonsOf(body)[0])).toEqual(LANGUAGES.map((language) => NEWER[language]));
    const options = { strategy: "merge", expectedPlanDigest: [...digests][0] };
    const imported = await post<ProjectDataImportPreview>(path, options, "en-US");
    expect(imported.status).toBe(200);
    expect(reasonsOf(imported.body)).toEqual([NEWER["en-US"], NEWER["en-US"]]);
  });

  it("refuses in the language of the request, whatever the background process says", async () => {
    const given = fixture();
    const post = await serve(given);
    const { stagingId } = (await post<ProjectDataImportStaged>("/api/import/staged", given.newer, "zh-TW")).body;
    given.store.updateSessionTitle({ sessionId: String(given.newer.tables.sessions[0]!.id), title: "Changed here" });
    const table = "sessions";
    const wrongValue = structuredClone(given.newer);
    wrongValue.tables[table][0]!.title = 7;
    // A value nobody can read refuses no file: it is taken and named (`project-data-import-entry-paths.test.ts`).
    const wrongShape = structuredClone(given.newer);
    wrongShape.tables[table][0]!.work_summary_json = "7";
    expect((await post("/api/import/preview", { bundle: wrongShape }, "en-US")).status).toBe(200);
    const noProject = structuredClone(given.newer);
    const tooLarge = structuredClone(given.newer);
    tooLarge.tables[table][0]!.summary = "x".repeat(33 * 1024 * 1024);
    const cases: { path: string; body: unknown; status: number; says: Record<DisplayLanguage, string> }[] = [
      {
        path: "/api/import/preview",
        body: { bundle: wrongValue },
        status: 400,
        says: {
          "zh-TW": "匯入檔格式錯誤：tables.sessions[0].title 必須是文字或允許的空值。",
          "en-US":
            "The import file is not valid: tables.sessions[0].title must be text, or empty where that is allowed.",
        },
      },
      {
        path: "/api/import/staged",
        body: "[not json",
        status: 400,
        says: { "zh-TW": "Invalid JSON request body.", "en-US": "Invalid JSON request body." },
      },
      {
        path: "/api/import",
        body: { bundle: { ...noProject, schemaVersion: LATEST_SCHEMA_VERSION + 1 } },
        status: 400,
        says: { "zh-TW": "匯入檔使用較新的 schema 版本", "en-US": "The import file uses the newer schema version" },
      },
      {
        path: "/api/import/preview",
        body: { bundle: tooLarge },
        status: 413,
        says: {
          "zh-TW": "匯入檔格式錯誤：tables.sessions[0] 超過單筆資料 32 MiB 的大小上限。",
          "en-US": "The import file is not valid: tables.sessions[0] exceeds the 32 MiB limit for one record.",
        },
      },
      {
        path: `/api/import/staged/${stagingId}`,
        body: { strategy: "newer-wins" },
        status: 409,
        says: { "zh-TW": "匯入前要先選擇各用哪一邊", "en-US": "Choose which side to use for each before importing" },
      },
      {
        path: `/api/import/staged/${stagingId}`,
        body: { strategy: "newer-wins", expectedPlanDigest: "0".repeat(64) },
        status: 409,
        says: { "zh-TW": "匯入計畫與你看到的預覽不同", "en-US": "the import plan differs from the preview you saw" },
      },
      {
        path: `/api/import/staged/${stagingId}/preview`,
        body: { projectId: "synthetic-absent-project" },
        status: 400,
        says: {
          "zh-TW": "所選專案不在匯入檔中。",
          "en-US": "The selected project is not in the import file.",
        },
      },
      {
        path: "/api/export",
        body: { projectIds: ["synthetic-absent-project"] },
        status: 404,
        says: {
          "zh-TW": "找不到要匯出的專案：synthetic-absent-project。",
          "en-US": "Projects to export not found: synthetic-absent-project.",
        },
      },
    ];
    for (const { path, body, status, says } of cases) {
      for (const language of LANGUAGES) {
        const answer = await post<{ error: string }>(path, body, language);
        expect(answer, path).toMatchObject({ status, body: { error: expect.stringContaining(says[language]) } });
        if (language === "en-US") expect(JSON.stringify(answer.body)).not.toMatch(CHINESE);
      }
    }
  });
});

describe.each(LANGUAGES)("an import at the command line (%s)", (language) => {
  async function run({ root, databasePath, store }: Fixture, ...argv: string[]): Promise<string> {
    const lines: string[] = [];
    await runDatabaseCli(argv, {
      language,
      withStore: (task) => task(store),
      backupLocation: { databasePath },
      invocationDirectory: root,
      standalone: false,
      log: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });
    return lines.join("\n");
  }

  it("says why rows stay out, and why a file is refused", async () => {
    const given = fixture();
    writeFileSync(join(given.root, "newer.json"), JSON.stringify(given.newer));
    const wrong = structuredClone(given.newer);
    wrong.tables.sessions[0]!.title = 7;
    writeFileSync(join(given.root, "wrong.json"), JSON.stringify(wrong));

    const preview = await run(given, "import", "newer.json", "--dry-run");
    expect(preview).toContain(NEWER[language]);
    const refused = await run(given, "import", "wrong.json", "--dry-run");
    expect(refused).toContain(
      language === "zh-TW"
        ? "匯入檔格式錯誤：tables.sessions[0].title 必須是文字或允許的空值。"
        : "The import file is not valid: tables.sessions[0].title must be text, or empty where that is allowed.",
    );
    if (language === "en-US") expect(preview + refused).not.toMatch(CHINESE);
  });
});
