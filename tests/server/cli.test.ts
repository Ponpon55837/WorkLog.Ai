import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { databaseUsage, runDatabaseCli, type DatabaseCliDependencies } from "../../apps/server/src/cli-core.js";
import { databasePath } from "../../apps/server/src/config.js";
import { transferRoot } from "../../apps/server/src/transfer-workspace.js";
import { PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import {
  DatabaseInitializationError,
  DatabaseMaintenanceError,
  DatabaseRedactionError,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { storedTimeRepairCommand } from "../../packages/storage/src/stored-times.js";
import { isolatedEnvironment } from "../helpers/isolated-environment.js";
import { everyProject } from "../helpers/every-project.js";
import { countedUp } from "../helpers/row-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function createRoot(): string {
  const root = makeTemporaryDirectory("work-intelligence-cli-");
  tempDirs.push(root);
  return root;
}

function createStore(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

function dependencies(
  store: WorkIntelligenceStore,
  invocationDirectory: string,
  messages: { log: string[]; error: string[] },
  confirmPortableImport?: () => Promise<boolean>,
): DatabaseCliDependencies {
  return {
    invocationDirectory,
    withStore: <T>(task: (activeStore: WorkIntelligenceStore) => T) => task(store),
    log: (message) => messages.log.push(message),
    error: (message) => messages.error.push(message),
    ...(confirmPortableImport ? { confirmPortableImport } : {}),
  };
}

function createPortableProject(store: WorkIntelligenceStore, root: string) {
  const projectRoot = join(root, "old-project");
  const project = store.addProject("命令列匯入專案", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot,
    idempotencyKey: "cli-session-1",
    title: "命令列可攜式匯出",
    summary: "驗證 CLI 匯出與匯入流程。",
    completedAt: "2026-09-25T10:00:00.000Z",
  });
  if (finalized.outcome !== "finalized") {
    throw new Error(`Expected a finalized Session, got ${finalized.outcome}.`);
  }
  return { project, finalized };
}

describe("database CLI test isolation", () => {
  it("stages imports under the isolated temp root, never under the checkout's data/", () => {
    // The import path the CLI uses (cli.ts createTransferDirectory(transferRoot(databasePath))) without any injection.
    const root = transferRoot(databasePath);
    const inside = relative(isolatedEnvironment.root, root);
    expect(inside === "" || inside.startsWith("..") || isAbsolute(inside)).toBe(false);
  });
});

describe("database maintenance CLI", () => {
  it("projections rebuild: prints each result, names none when there is none, and takes nothing else", async () => {
    const logs: string[] = [];
    const errors: string[] = [];
    const named: Array<string | undefined> = [];
    const deps: DatabaseCliDependencies = {
      log: (message) => logs.push(message),
      error: (message) => errors.push(message),
      runProjectionRebuild: (name) => {
        named.push(name);
        return name === "f"
          ? [
              { name: "f", rebuilt: true },
              { name: "s", rebuilt: false },
            ]
          : [];
      },
    };
    expect(await runDatabaseCli(["projections", "rebuild", "f"], deps)).toBe(0);
    expect(await runDatabaseCli(["projections", "rebuild"], deps)).toBe(0);
    expect(named).toEqual(["f", undefined]);
    expect(logs).toEqual([
      "投影 f 已重建。",
      "投影 s 由較新版本建立，沒有變更；請用較新的版本重建。",
      "這個版本沒有投影可重建。",
    ]);
    for (const args of [["projections"], ["projections", "reset"], ["projections", "rebuild", "f", "s"]]) {
      expect(await runDatabaseCli(args, deps)).toBe(1);
    }
    expect(errors).toHaveLength(3);
    expect(named).toHaveLength(2);
  });

  it("prints the completed maintenance backup and rebuilt index counts", async () => {
    const messages = { log: [] as string[], error: [] as string[] };
    const deps: DatabaseCliDependencies = {
      runMaintenance: () => ({
        backupFileName: "synthetic-backup.sqlite",
        startedAt: "2026-09-25T10:00:00.000Z",
        completedAt: "2026-09-25T10:01:00.000Z",
        indexedSessions: 4,
        indexedKnowledge: 2,
        indexedChunks: 12,
        indexedPaths: 3,
      }),
      log: (message) => messages.log.push(message),
      error: (message) => messages.error.push(message),
    };

    expect(await runDatabaseCli(["maintain"], deps)).toBe(0);
    expect(messages.log.join("\n")).toContain("synthetic-backup.sqlite");
    expect(messages.log.join("\n")).toContain("重新索引 4 筆 Session、2 筆 Knowledge");
    expect(messages.error).toEqual([]);
    expect(await runDatabaseCli(["maintain", "--force"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("看不懂的選項：--force");
  });

  it("lists the stored times an upgrade stopped on and reads them with db:repair-instants --read --as", async () => {
    const calls: unknown[] = [];
    const messages = { log: [] as string[], error: [] as string[] };
    const finding = {
      kind: "outside" as const,
      side: "before" as const,
      exact: "-000001-12-31T23:00:00.000Z",
      table: "sessions",
      column: "completed_at",
      value: "-000001-12-31T23:00:00.000Z",
      count: 2,
    };
    const empty = {
      kind: "unreadable" as const,
      table: "knowledge_pages",
      column: "sourced_through",
      value: "",
      count: 1,
    };
    const deps: DatabaseCliDependencies = {
      runStoredTimeRepair: (readings) => {
        calls.push(readings);
        return readings.length > 0
          ? {
              upgraded: true,
              rewritten: { "sessions.completed_at": 2, "knowledge_pages.sourced_through": 1 },
              remaining: [],
              warnings: [
                {
                  sessionId: "session-1",
                  kind: "started_after_completed" as const,
                  createdAt: "2026-01-01T00:00:00.000Z",
                  startedAt: "2026-01-01T00:00:00.000Z",
                  completedAt: "0000-01-01T00:00:00.000Z",
                },
                {
                  sessionId: "session-1",
                  kind: "completed_before_created" as const,
                  createdAt: "2026-01-01T00:00:00.000Z",
                  startedAt: "2026-01-01T00:00:00.000Z",
                  completedAt: "0000-01-01T00:00:00.000Z",
                },
              ],
            }
          : { upgraded: false, remaining: [finding, empty], warnings: [] };
      },
      log: (message) => messages.log.push(message),
      error: (message) => messages.error.push(message),
    };

    expect(await runDatabaseCli(["repair-instants"], deps)).toBe(0);
    const listing = messages.log.join("\n");
    expect(listing).toContain('sessions.completed_at "-000001-12-31T23:00:00.000Z" ×2 — outside:before');
    expect(listing).toContain('knowledge_pages.sourced_through "" ×1 — unreadable: not a time');
    expect(listing).toContain(
      'db:repair-instants "--read=-000001-12-31T23:00:00.000Z" "--as=<time>" "--read=" "--as=<time>"',
    );
    expect(
      await runDatabaseCli(
        [
          "repair-instants",
          "--read=-000001-12-31T23:00:00.000Z",
          "--as=0000-01-01T00:00:00Z",
          "--read=",
          "--as=2026-01-01T08:00+08:00",
        ],
        deps,
      ),
    ).toBe(0);
    expect(calls).toEqual([
      [],
      [
        { read: "-000001-12-31T23:00:00.000Z", as: "0000-01-01T00:00:00Z" },
        { read: "", as: "2026-01-01T08:00+08:00" },
      ],
    ]);
    expect(messages.log.at(-1)).toContain("升級完成");
    expect(messages.log.join("\n")).toContain("sessions.completed_at 2");
    // T7: the readings leave Session times out of order; they are applied, and each is named.
    expect(messages.log.join("\n")).toContain(
      "警告：Session session-1 的開始時間 2026-01-01T00:00:00.000Z 晚於完成時間 0000-01-01T00:00:00.000Z",
    );
    expect(messages.log.join("\n")).toContain(
      "警告：Session session-1 的完成時間 0000-01-01T00:00:00.000Z 早於建立時間 2026-01-01T00:00:00.000Z",
    );
    // Each --read pairs with the --as right after it, never by position in two lists.
    expect(
      await runDatabaseCli(["repair-instants", "--read=a", "--read=b", "--as=2026-01-01Z", "--as=2026-01-02Z"], deps),
    ).toBe(1);
    expect(messages.error.at(-1)).toContain('--read 的原文 "a" 後面要先接它的 --as');
    expect(
      await runDatabaseCli(
        ["repair-instants", `--read-hex=${Buffer.from('a"b', "utf8").toString("hex")}`, "--as=x"],
        deps,
      ),
    ).toBe(0);
    expect(calls.at(-1)).toEqual([{ read: 'a"b', as: "x" }]);
    expect(await runDatabaseCli(["repair-instants", "--read-hex=zz", "--as=x"], deps)).toBe(1);
    expect(await runDatabaseCli(["repair-instants", "--read-hex=ff", "--as=x"], deps)).toBe(1);
    expect(messages.error.at(-1)).toContain("不是一段 UTF-8 文字的十六進位寫法");
    calls.length = 2;
    expect(await runDatabaseCli(["repair-instants", "--read=x"], deps)).toBe(1);
    expect(await runDatabaseCli(["repair-instants", "--as=2026-01-01T00:00:00Z"], deps)).toBe(1);
    expect(await runDatabaseCli(["repair-instants", "sessions"], deps)).toBe(1);
    expect(await runDatabaseCli(["repair-instants", "--read=x", "--as="], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("db:repair-instants");
    expect(calls).toHaveLength(2);
  });

  it("prints no command for a value that is not text, and says how to change it (T4)", async () => {
    const messages = { log: [] as string[], error: [] as string[] };
    const blob = {
      kind: "unreadable" as const,
      table: "projects",
      column: "updated_at",
      value: { blobBytes: 4 },
      count: 1,
    };
    const deps: DatabaseCliDependencies = {
      runStoredTimeRepair: () => ({ upgraded: false, remaining: [blob], warnings: [] }),
      log: (message) => messages.log.push(message),
      error: (message) => messages.error.push(message),
    };
    expect(await runDatabaseCli(["repair-instants"], deps)).toBe(0);
    const listing = messages.log.join("\n");
    expect(listing).toContain("projects.updated_at a BLOB of 4 bytes");
    expect(listing).not.toContain("db:repair-instants");
    expect(listing).toContain("no reading can name it: change it to a time with a SQLite tool");
  });

  it("runs db:redact as a count-only dry-run unless --apply is explicit", async () => {
    const modes: boolean[] = [];
    const messages = { log: [] as string[], error: [] as string[] };
    const deps: DatabaseCliDependencies = {
      runRedaction: (apply) => {
        modes.push(apply);
        return {
          mode: apply ? "applied" : "dry_run",
          ...(apply ? { backupFileName: "redaction-backup.sqlite" } : {}),
          affectedSessions: 2,
          redactions: { total: 3, byKind: { github_token: 3 } },
        };
      },
      log: (message) => messages.log.push(message),
      error: (message) => messages.error.push(message),
    };

    expect(await runDatabaseCli(["redact"], deps)).toBe(0);
    expect(modes).toEqual([false]);
    expect(messages.log.join("\n")).toContain("唯讀預覽：涉及 2 筆 Session");

    expect(await runDatabaseCli(["redact", "--dry-run"], deps)).toBe(0);
    expect(modes).toEqual([false, false]);

    expect(await runDatabaseCli(["redact", "--apply"], deps)).toBe(0);
    expect(modes).toEqual([false, false, true]);
    expect(messages.log.join("\n")).toContain("redaction-backup.sqlite");
    expect(await runDatabaseCli(["redact", "--force"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("看不懂的選項：--force");
  });

  it("lists backup types, timestamps, sizes, and totals, then requires deletion confirmation", async () => {
    const root = createRoot();
    const store = new WorkIntelligenceStore(join(root, "work-intelligence.sqlite"));
    stores.push(store);
    const created = store.createBackup();
    if (created.outcome !== "database_backups") {
      throw new Error("Expected a disk backup");
    }
    const messages = { log: [] as string[], error: [] as string[] };
    const deps = {
      ...dependencies(store, root, messages),
      backupLocation: { databasePath: join(root, "work-intelligence.sqlite") },
    };

    expect(await runDatabaseCli(["backups"], deps)).toBe(0);
    expect(messages.log.join("\n")).toContain("手動");
    expect(messages.log.join("\n")).toContain(created.created.createdAt);
    expect(messages.log.join("\n")).toContain("總計 1 份");
    expect(messages.log.join("\n")).toContain(created.created.fileName);

    expect(await runDatabaseCli(["backups", "--delete", created.created.fileName], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("刪除備份前必須互動確認");
    expect(existsSync(join(root, "backups", created.created.fileName))).toBe(true);

    let lastBackupConfirmation = false;
    expect(
      await runDatabaseCli(["backups", "--delete", created.created.fileName], {
        ...deps,
        confirmBackupDeletion: async (backup, isLastBackup) => {
          expect(backup.fileName).toBe(created.created.fileName);
          expect(backup.kind).toBe("manual");
          lastBackupConfirmation = isLastBackup;
          return false;
        },
      }),
    ).toBe(0);
    expect(lastBackupConfirmation).toBe(true);
    expect(existsSync(join(root, "backups", created.created.fileName))).toBe(true);
    expect(messages.log.join("\n")).toContain("已取消刪除");

    expect(
      await runDatabaseCli(["backups", "--delete", created.created.fileName], {
        ...deps,
        confirmBackupDeletion: async () => true,
      }),
    ).toBe(0);
    expect(existsSync(join(root, "backups", created.created.fileName))).toBe(false);
    expect(messages.log.join("\n")).toContain("已刪除");
  });

  // The list is what a restore needs while the database itself cannot be opened for writing (an unfinished change).
  it("lists and deletes backups from the folder alone, without opening the database", async () => {
    const root = createRoot();
    const databasePath = join(root, "work-intelligence.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const created = store.createBackup();
    store.close();
    if (created.outcome !== "database_backups") throw new Error("Expected a disk backup");
    const messages = { log: [] as string[], error: [] as string[] };
    const deps: DatabaseCliDependencies = {
      invocationDirectory: root,
      withStore: () => {
        throw new DatabaseInitializationError("DATABASE_NEEDS_RECOVERY", "synthetic unfinished change");
      },
      backupLocation: { databasePath },
      log: (message) => messages.log.push(message),
      error: (message) => messages.error.push(message),
      confirmBackupDeletion: async () => true,
    };

    expect(await runDatabaseCli(["backups"], deps)).toBe(0);
    expect(messages.log.join("\n")).toContain(created.created.fileName);
    expect(await runDatabaseCli(["backups", "--delete", created.created.fileName], deps)).toBe(0);
    expect(existsSync(join(root, "backups", created.created.fileName))).toBe(false);
    expect(messages.error).toEqual([]);
  });

  it("exports all projects and a selected project to portable JSON", async () => {
    const root = createRoot();
    const store = createStore();
    const { project, finalized } = createPortableProject(store, root);
    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(store, root, messages);

    expect(await runDatabaseCli(["export", "--all", "--out", "exports/all.json"], deps)).toBe(0);
    const allBundle = JSON.parse(readFileSync(join(root, "exports/all.json"), "utf8")) as {
      scope: unknown;
      tables: { sessions: Array<{ id: string }> };
    };
    expect(allBundle.scope).toEqual({ projectIds: [project.id] });
    expect(allBundle.tables.sessions.map((session) => session.id)).toContain(finalized.session.id);

    expect(await runDatabaseCli(["export", "--project", project.name], deps)).toBe(0);
    const projectFile = readdirSync(root).find(
      (name) => name.startsWith("work-intelligence-project-") && name.endsWith(".json"),
    );
    expect(projectFile).toBeDefined();
    const projectBundle = JSON.parse(readFileSync(join(root, projectFile ?? ""), "utf8")) as { scope: unknown };
    expect(projectBundle.scope).toEqual({ projectIds: [project.id] });
    expect(messages.log).toHaveLength(2);
    expect(messages.log.join("\n")).toContain("JSON 未加密");
  });

  it("exports the projects named, each once, and never every project when no name was given", async () => {
    const root = createRoot();
    const store = createStore();
    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(store, root, messages);
    expect(await runDatabaseCli(["export", "--all"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("沒有可以匯出的專案。");

    const [alpha, beta] = ["Alpha", "Beta", "Gamma"].map((name) => store.addProject(name, join(root, name)));
    const written = () => readdirSync(root).filter((name) => name.endsWith(".json"));
    expect(await runDatabaseCli(["export", "--project="], deps)).toBe(1);
    expect(await runDatabaseCli(["export", "--project", "Alpha", "--project", "Delta"], deps)).toBe(1);
    expect(written()).toEqual([]);

    const chosen = ["--project", "Beta", "--project", alpha!.id, "--project", "Alpha"];
    expect(await runDatabaseCli(["export", ...chosen], deps)).toBe(0);
    expect(written()).toEqual([expect.stringMatching(/^work-intelligence-2-projects-\d{8}\.json$/)]);
    const bundle = JSON.parse(readFileSync(join(root, written()[0]!), "utf8")) as { scope: unknown };
    expect(bundle.scope).toEqual({ projectIds: [alpha!.id, beta!.id].sort() });
  });

  it("previews imports without writing, then imports only after confirmation", async () => {
    const root = createRoot();
    const source = createStore();
    const { project, finalized } = createPortableProject(source, root);
    const bundleFile = join(root, "portable.json");
    writeFileSync(bundleFile, JSON.stringify(source.exportProjectData({ projectIds: [project.id] })));

    const destination = createStore();
    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(destination, root, messages, async () => true);
    const newRoot = join(root, "new-project-location");
    const args = ["import", "portable.json", "--project", project.id, "--remap-root", `${project.rootPath}=${newRoot}`];

    expect(await runDatabaseCli([...args, "--dry-run"], deps)).toBe(0);
    expect(destination.listProjects()).toEqual([]);
    expect(messages.log.join("\n")).toContain("僅預覽，資料沒有變更");

    expect(await runDatabaseCli(args, deps)).toBe(0);
    expect(destination.listProjects()).toMatchObject([
      { id: project.id, status: "paused", rootPath: canonicalizeProjectRoot(newRoot) },
    ]);
    expect(destination.getSessionById(finalized.session.id)?.summary).toBe(finalized.session.summary);
    expect(messages.log.join("\n")).toContain("匯入完成");
    expect(existsSync(newRoot)).toBe(false);
  });

  it("lists every time of the file an import cannot store, however many there are", async () => {
    const root = createRoot();
    const source = createStore();
    const { project, finalized } = createPortableProject(source, root);
    const bundle = source.exportProjectData({ projectIds: [project.id] });
    const session = bundle.tables.sessions.find(({ id }) => id === finalized.session.id)!;
    const copies = Array.from({ length: 11 }, (_unused, index) => ({
      ...session,
      id: `${String(session.id)}-${index}`,
      completed_at: `day ${index}`,
      started_at: `start ${index % 6}`,
    }));
    bundle.tables.sessions.push(...copies);
    writeFileSync(join(root, "portable.json"), JSON.stringify(bundle));

    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(createStore(), root, messages, async () => true);
    expect(await runDatabaseCli(["import", "portable.json"], deps)).toBe(1);
    const said = messages.error.join("\n").split("\n");
    expect(said[0]).toContain(
      "匯入檔格式錯誤：22 stored time value(s) in the file are not valid times for this version",
    );
    const listed = said.filter((line) => line.startsWith("  sessions."));
    expect(listed.sort()).toEqual(
      [
        ...copies.map(({ completed_at }) => `  sessions.completed_at "${completed_at}" ×1 — unreadable: not a time`),
        ...[2, 2, 2, 2, 2, 1].map(
          (count, index) => `  sessions.started_at "start ${index}" ×${count} — unreadable: not a time`,
        ),
      ].sort(),
    );
    expect(said.some((line) => line.startsWith("Give each text its time in the database the file came from"))).toBe(
      true,
    );
  });

  it("names a project deleted here and puts it back with --take-back, by name or id", async () => {
    const root = createRoot();
    const source = createStore();
    const { project, finalized } = createPortableProject(source, root);
    const bundle = source.exportProjectData({ projectIds: [project.id] });
    writeFileSync(join(root, "portable.json"), JSON.stringify(bundle));
    const destination = new WorkIntelligenceStore(join(root, "destination.sqlite"));
    stores.push(destination);
    destination.importProjectData({ bundle });
    destination.deleteProject(project.id, project.name);

    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(destination, root, messages, async () => true);
    expect(await runDatabaseCli(["import", "portable.json", "--dry-run"], deps)).toBe(0);
    const left = destination.previewProjectDataImport({ bundle }).selectedProjects[0]?.deletedHere ?? {};
    const count = Object.values(left).reduce((total, rows) => total + rows, 0);
    expect(messages.log.join("\n")).toContain(`${count} 筆不會匯入。要放回來，請加上 --take-back ${project.id}`);
    expect(messages.log.join("\n")).toContain("衝突 0 筆");
    expect(await runDatabaseCli(["import", "portable.json", "--take-back", "no such project"], deps)).toBe(1);
    expect(destination.listProjects()).toEqual([]);
    expect(await runDatabaseCli(["import", "portable.json", "--take-back", project.name], deps)).toBe(0);
    expect(destination.getSessionById(finalized.session.id)?.id).toBe(finalized.session.id);
  });

  it("imports with the newer-wins strategy, reuses the local root, and prints grouped counts", async () => {
    const root = createRoot();
    const source = createStore();
    const { project, finalized } = createPortableProject(source, root);
    const bundleFile = join(root, "portable.json");
    const bundle = source.exportProjectData({ projectIds: [project.id] });
    writeFileSync(bundleFile, JSON.stringify(bundle));

    const destination = createStore();
    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(destination, root, messages, async () => true);
    const localRoot = join(root, "local-checkout");
    expect(
      await runDatabaseCli(["import", "portable.json", "--remap-root", `${project.rootPath}=${localRoot}`], deps),
    ).toBe(0);

    const session = bundle.tables.sessions.find((item) => item.id === finalized.session.id);
    if (!session) throw new Error("Expected the finalized Session in the export.");
    session.summary = "另一台電腦較新的摘要。";
    session.vv = countedUp(session);
    session.updated_at = new Date(Date.now() + 60_000).toISOString();
    session.content_updated_at = session.updated_at;
    writeFileSync(bundleFile, JSON.stringify(bundle));
    messages.log.length = 0;

    expect(await runDatabaseCli(["import", "portable.json", "--strategy", "newer-wins"], deps)).toBe(0);
    const output = messages.log.join("\n");
    expect(output).toContain("合併策略：較新者優先");
    expect(output).toContain("將以匯入資料更新 1 筆");
    // An imported root is stored as the canonical key, which is lower case on Windows.
    const storedLocalRoot = canonicalizeProjectRoot(localRoot);
    expect(output).toContain(`自動沿用本機路徑：${project.rootPath} → ${storedLocalRoot}`);
    expect(destination.getSessionById(finalized.session.id)?.summary).toBe("另一台電腦較新的摘要。");
    expect(destination.listProjects()).toMatchObject([{ id: project.id, rootPath: storedLocalRoot }]);

    expect(await runDatabaseCli(["import", "portable.json", "--strategy=overwrite", "--dry-run"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("--strategy 只接受 merge 或 newer-wins");
  });

  it.each([
    [undefined, "這裡改的標題", "換成檔案的 0 筆、保留本機 0 筆、沒選的 1 筆"],
    ["file", "檔案的標題", "換成檔案的 1 筆、保留本機 0 筆、沒選的 0 筆"],
    ["local", "這裡改的標題", "換成檔案的 0 筆、保留本機 1 筆、沒選的 0 筆"],
    ["newer", "檔案的標題", "換成檔案的 1 筆、保留本機 0 筆、沒選的 0 筆"],
  ])("says how many Sessions both sides changed and takes the side given: %s", async (take, title, taken) => {
    const root = createRoot();
    const source = createStore();
    const { project, finalized } = createPortableProject(source, root);
    const sessionId = finalized.session.id;
    const bundle = source.exportProjectData({ projectIds: [project.id] });
    const destination = createStore();
    destination.importProjectData({ bundle });
    destination.updateProject(project.id, { status: "tracked" });
    destination.updateSessionTitle({ sessionId, title: "這裡改的標題" });
    const session = bundle.tables.sessions.find((item) => item.id === sessionId)!;
    session.title = "檔案的標題";
    session.vv = countedUp(session);
    session.content_updated_at = session.updated_at = new Date(Date.now() + 60_000).toISOString();
    writeFileSync(join(root, "portable.json"), JSON.stringify(bundle));

    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(destination, root, messages, async () => true);
    const args = ["import", "portable.json", "--strategy", "newer-wins", ...(take ? ["--differences", take] : [])];
    expect(await runDatabaseCli(args, deps)).toBe(0);
    const output = messages.log.join("\n");
    expect(output).toContain("兩邊內容不同、無法判斷先後：1 筆");
    expect(output.includes("沒有指定用哪一邊")).toBe(take === undefined);
    expect(output).toContain(taken);
    expect(destination.getSessionById(sessionId)?.title).toBe(title);

    expect(await runDatabaseCli(["import", "portable.json", "--differences", "both"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("--differences 只能指定一次");
  });

  it("reports the outdated local decisions an import replaces, in the preview and the result", async () => {
    const root = createRoot();
    const source = createStore();
    const { project, finalized } = createPortableProject(source, root);
    const bundleFile = join(root, "portable.json");
    const bundle = source.exportProjectData({ projectIds: [project.id] });
    const session = bundle.tables.sessions.find((item) => item.id === finalized.session.id);
    if (!session) throw new Error("Expected the finalized Session in the export.");
    session.work_summary_json = JSON.stringify({
      outcomes: [],
      scope: [],
      decisions: ["M0"],
      verification: [],
      nextSteps: [],
    });
    const decision = (id: string, text: string) => ({
      id,
      session_id: finalized.session.id,
      project_id: project.id,
      position: 0,
      text,
      origin: "user_requested",
      review_status: "confirmed",
      reviewed_at: null,
      knowledge_id: null,
      reviewed_by: null,
      review_reason: null,
      review_request_id: null,
    });
    const destination = createStore();
    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(destination, root, messages, async () => true);
    const localRoot = join(root, "local-checkout");
    const args = ["import", "portable.json", "--remap-root", `${project.rootPath}=${localRoot}`];

    bundle.tables.session_decisions = [decision("w0", "W0")];
    writeFileSync(bundleFile, JSON.stringify(bundle));
    expect(await runDatabaseCli(args, deps)).toBe(0);
    expect(messages.log.join("\n")).not.toContain("取代本機過時決策");

    bundle.tables.session_decisions = [decision("m0", "M0")];
    writeFileSync(bundleFile, JSON.stringify(bundle));
    messages.log.length = 0;
    expect(await runDatabaseCli(args, deps)).toBe(0);
    expect(messages.log.filter((line) => line === "取代本機過時決策：1 筆（以 Session 摘要的決策為準）")).toHaveLength(
      2,
    );
  });

  it("asks for a missing project folder during an interactive portable import", async () => {
    const root = createRoot();
    const source = createStore();
    const { project } = createPortableProject(source, root);
    const bundleFile = join(root, "portable.json");
    writeFileSync(bundleFile, JSON.stringify(source.exportProjectData({ projectIds: [project.id] })));

    const destination = createStore();
    const messages = { log: [] as string[], error: [] as string[] };
    const selectedRoot = createRoot();
    let promptedFor = "";
    const deps: DatabaseCliDependencies = {
      ...dependencies(destination, root, messages, async () => true),
      chooseImportProjectLocation: async (selectedProject) => {
        promptedFor = selectedProject.sourceRootPath;
        return selectedRoot;
      },
    };

    expect(await runDatabaseCli(["import", "portable.json"], deps)).toBe(0);
    expect(promptedFor).toBe(project.rootPath);
    expect(destination.listProjects()).toMatchObject([
      { id: project.id, status: "paused", rootPath: canonicalizeProjectRoot(selectedRoot) },
    ]);
    expect(messages.log.join("\n")).toContain(`匯出路徑 ${project.rootPath}`);
    expect(messages.log.join("\n")).toContain("找到資料夾");
  });

  it("asks for no folder for a project the file itself holds only a placeholder of", async () => {
    const root = createRoot();
    const source = createStore();
    const { project } = createPortableProject(source, root);
    const bundle = source.exportProjectData({ projectIds: [project.id] });
    const placeholderRoot = `/dev/null/missing-project:${project.id}`;
    bundle.tables.projects[0]!.root_path = placeholderRoot;
    writeFileSync(join(root, "portable.json"), JSON.stringify(bundle));
    const destination = createStore();
    const asked: string[] = [];
    const deps: DatabaseCliDependencies = {
      ...dependencies(destination, root, { log: [], error: [] }, async () => true),
      chooseImportProjectLocation: async (selectedProject) => {
        asked.push(selectedProject.sourceRootPath);
        return "";
      },
    };

    expect(await runDatabaseCli(["import", "portable.json"], deps)).toBe(0);
    expect(asked).toEqual([]);
    expect(destination.listProjects()).toMatchObject([{ id: project.id, status: "paused", rootPath: placeholderRoot }]);
  });

  it("moves the file's project to the folder chosen while its own is another project's", async () => {
    const root = createRoot();
    const source = createStore();
    const { project } = createPortableProject(source, root);
    const bundle = source.exportProjectData({ projectIds: [project.id] });
    const placeholderRoot = `/dev/null/missing-project:${project.id}`;
    const destination = createStore();
    const placeholder = structuredClone(bundle);
    for (const table of PROJECT_DATA_TABLES) placeholder.tables[table] = [];
    placeholder.tables.projects = [
      {
        ...bundle.tables.projects[0]!,
        name: `找不到的專案 Missing project (${project.id.slice(0, 8)})`,
        root_path: placeholderRoot,
      },
    ];
    destination.importProjectData({ bundle: placeholder });
    destination.addProject("Holds the folder", project.rootPath);
    rmSync(project.rootPath, { recursive: true, force: true });
    writeFileSync(join(root, "portable.json"), JSON.stringify(bundle));
    const chosen = createRoot();
    const messages = { log: [] as string[], error: [] as string[] };
    const deps: DatabaseCliDependencies = {
      ...dependencies(destination, root, messages, async () => true),
      chooseImportProjectLocation: async () => chosen,
    };

    expect([await runDatabaseCli(["import", "portable.json"], deps), messages.error]).toEqual([0, []]);
    expect(destination.getProjectById(project.id)).toMatchObject({
      name: project.name,
      rootPath: canonicalizeProjectRoot(chosen),
      status: "paused",
    });
  });

  it("reports malformed commands and requires an interactive confirmation for real imports", async () => {
    const root = createRoot();
    const store = createStore();
    const { project } = createPortableProject(store, root);
    const bundleFile = join(root, "portable.json");
    writeFileSync(bundleFile, JSON.stringify(store.exportProjectData({ projectIds: [project.id] })));
    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(store, root, messages);

    expect(await runDatabaseCli([], deps)).toBe(0);
    expect(await runDatabaseCli(["unknown"], deps)).toBe(1);
    expect(await runDatabaseCli(["import", "--remap-root=relative"], deps)).toBe(1);
    expect(await runDatabaseCli(["import", "portable.json"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("互動確認");
    expect(await runDatabaseCli(["export", "--project", "missing-project"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("找不到專案");

    writeFileSync(bundleFile, "not JSON");
    expect(await runDatabaseCli(["import", "portable.json", "--dry-run"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("不是有效的 JSON");
  });

  it("refuses a file of millions of tiny containers in bounded memory, without writing", async () => {
    const root = createRoot();
    const store = createStore();
    // 16 MB of "{}," would need about 400 MiB as parsed objects; the stream refuses the value after 1 MiB.
    writeFileSync(join(root, "dense.json"), `[${"{},".repeat(5_500_000)}{}]`);
    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(store, root, messages, async () => true);

    expect(await runDatabaseCli(["import", "dense.json"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("匯入檔格式錯誤：內容結構異常或過於龐大。");
    expect(messages.log).toEqual([]);
    expect(store.listProjects()).toEqual([]);
  });

  it("refuses a file that is not JSON in the CLI's words", async () => {
    const root = createRoot();
    const store = createStore();
    writeFileSync(join(root, "broken.json"), '{"format":');
    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(store, root, messages, async () => true);

    expect(await runDatabaseCli(["import", "broken.json"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("匯入檔不是有效的 JSON。");
    expect(store.listProjects()).toEqual([]);
  });

  it("prints the safe newer-schema refusal when startup cannot open the database", async () => {
    const messages = { log: [] as string[], error: [] as string[] };
    const deps: DatabaseCliDependencies = {
      invocationDirectory: createRoot(),
      withStore: () => {
        throw new DatabaseInitializationError(
          "DATABASE_SCHEMA_VERSION_TOO_NEW",
          "資料庫 schema 版本 11 比此程式支援的版本 10 新。請更新 Work Intelligence 後再開啟資料庫。",
        );
      },
      log: (message) => messages.log.push(message),
      error: (message) => messages.error.push(message),
    };

    expect(await runDatabaseCli(["backup"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("請更新 Work Intelligence");
    expect(messages.error.join("\n")).not.toContain("SQLITE");
  });
});

describe("database CLI option safety", () => {
  const writingCommands = [
    ["maintain"],
    ["redact"],
    ["backup"],
    ["backups"],
    ["export"],
    ["export", "--all"],
    ["import", "portable.json"],
    ["restore", "snapshot.sqlite"],
  ] as const;
  const readOnlyCommands = [["backups"], ["redact", "--dry-run"], ["track"]] as const;

  function guardedSetup() {
    const root = createRoot();
    const messages = { log: [] as string[], error: [] as string[] };
    const calls: string[] = [];
    const deps: DatabaseCliDependencies = {
      invocationDirectory: root,
      withStore: () => {
        calls.push("withStore");
        throw new Error("the database must not be opened");
      },
      runMaintenance: () => {
        calls.push("runMaintenance");
        throw new Error("maintenance must not run");
      },
      runRedaction: () => {
        calls.push("runRedaction");
        throw new Error("redaction must not run");
      },
      confirmBackupDeletion: async () => {
        calls.push("confirmBackupDeletion");
        return true;
      },
      log: (message) => messages.log.push(message),
      error: (message) => messages.error.push(message),
    };
    return { root, messages, calls, deps };
  }

  it.each(writingCommands.flatMap((command) => (["--help", "-h"] as const).map((flag) => [command, flag] as const)))(
    "prints that command's usage to stdout and acts on nothing for %j %s",
    async (command, flag) => {
      const { root, messages, calls, deps } = guardedSetup();

      expect(await runDatabaseCli([command[0], flag], deps)).toBe(0);

      expect(calls).toEqual([]);
      expect(readdirSync(root)).toEqual([]);
      expect(messages.error).toEqual([]);
      expect(messages.log.join("\n")).toContain("用法：");
      expect(messages.log.join("\n")).toContain(command[0]);
    },
  );

  it.each(writingCommands.flatMap((command) => ["--foo", "-x"].map((option) => [command, option] as const)))(
    "refuses the unknown option for %j %s with an error and usage on stderr, without acting",
    async (command, option) => {
      const { root, messages, calls, deps } = guardedSetup();

      expect(await runDatabaseCli([...command, option], deps)).toBe(1);

      expect(calls).toEqual([]);
      expect(readdirSync(root)).toEqual([]);
      expect(messages.log).toEqual([]);
      expect(messages.error.join("\n")).toContain(`看不懂的選項：${option}`);
      expect(messages.error.join("\n")).toContain("用法：");
    },
  );

  it.each([
    ["export", "--all", "--out", "--help"],
    ["export", "--project", "x", "--out", "-x"],
    ["export", "--out=ok.json", "--bogus"],
    ["import", "portable.json", "--strategy", "--dry-run"],
    ["restore", "snapshot.sqlite", "--remap-root", "-x"],
    ["backups", "--delete", "--help"],
    ["backups", "--delete", "-x"],
  ])("never treats an option-like value as a file name or backup for %j", async (...argv) => {
    const { root, messages, calls, deps } = guardedSetup();

    const exitCode = await runDatabaseCli(argv, deps);

    expect(calls).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
    expect(exitCode).toBe(argv.includes("--help") ? 0 : 1);
    expect(messages.error.length > 0).toBe(exitCode === 1);
  });

  it("does not create a backup or export file when export, backup or backups get an option-like argument", async () => {
    const root = createRoot();
    const store = new WorkIntelligenceStore(join(root, "work-intelligence.sqlite"));
    stores.push(store);
    const before = readdirSync(root).sort();
    const messages = { log: [] as string[], error: [] as string[] };
    const deps = dependencies(store, root, messages);

    for (const argv of [
      ["backup", "--help"],
      ["backup", "-x"],
      ["export", "--help"],
      ["export", "-h"],
      ["export", "--foo"],
    ]) {
      await runDatabaseCli(argv, deps);
    }

    expect(readdirSync(root).sort()).toEqual(before);
    expect(store.listBackups()).toMatchObject({ backups: [] });
  });

  it.each([
    ["export", ""],
    ["export", "--all", ""],
    ["import", ""],
    ["restore", ""],
    ["backup", ""],
    ["backups", "--delete", ""],
    ["restore", "snapshot.sqlite", "--remap-root", ""],
  ])("refuses an empty argument for %j with a clear error, writing nothing", async (...argv) => {
    const { root, messages, calls, deps } = guardedSetup();

    expect(await runDatabaseCli(argv, deps)).toBe(1);

    expect(calls).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
    expect(messages.log).toEqual([]);
    expect(messages.error.join("\n")).toMatch(/不可以是空字串|需要一個值/);
  });

  it("tells how to pass a path or an option value that starts with a dash", async () => {
    const { messages, deps } = guardedSetup();

    expect(await runDatabaseCli(["export", "-snapshot.sqlite"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("看不懂的選項：-snapshot.sqlite");
    expect(messages.error.join("\n")).toContain("./-snapshot.sqlite");

    messages.error.length = 0;
    expect(await runDatabaseCli(["export", "--out", "-x.json"], deps)).toBe(1);
    expect(messages.error.join("\n")).toContain("--out 的值不可以像選項：-x.json");
    expect(messages.error.join("\n")).toContain("--out=-x.json");

    expect(databaseUsage(false, undefined, "zh-TW")).toContain("./-name");
    expect(databaseUsage(false, "export", "zh-TW")).toContain("--選項=-值");
  });

  it("refuses extra positional arguments to backup instead of ignoring them", async () => {
    const { messages, calls, deps } = guardedSetup();

    expect(await runDatabaseCli(["backup", "extra"], deps)).toBe(1);

    expect(calls).toEqual([]);
    expect(messages.error.join("\n")).toContain("不接受參數");
  });

  it.each(["--help", "-h"])("prints usage on stdout and exits 0 for the bare top-level %s", async (flag) => {
    const { messages, calls, deps } = guardedSetup();

    expect(await runDatabaseCli([flag], deps)).toBe(0);

    expect(calls).toEqual([]);
    expect(messages.log.join("\n")).toContain("用法：");
    expect(messages.error).toEqual([]);
  });

  it("reports an unknown command on stderr with usage and exits non-zero", async () => {
    const { messages, deps } = guardedSetup();

    expect(await runDatabaseCli(["bogus"], deps)).toBe(1);

    expect(messages.log).toEqual([]);
    expect(messages.error.join("\n")).toContain("未知的指令：bogus");
    expect(messages.error.join("\n")).toContain("用法：");
  });

  it.each(readOnlyCommands.flatMap((command) => (["--help", "-h"] as const).map((flag) => [command, flag] as const)))(
    "shows usage for read-only %j %s without opening the database",
    async (command, flag) => {
      const { messages, calls, deps } = guardedSetup();

      expect(await runDatabaseCli([command[0], flag], deps)).toBe(0);

      expect(calls).toEqual([]);
      expect(messages.log.join("\n")).toContain("用法：");
    },
  );

  it("scopes help to the subcommand but keeps its own options", async () => {
    const { messages, deps } = guardedSetup();

    await runDatabaseCli(["import", "--help"], deps);

    const text = messages.log.join("\n");
    expect(text).toContain("db:import");
    expect(text).toContain("--strategy");
    expect(text).not.toContain("db:backup ");
  });
});

describe("database CLI export and valued-option safety", () => {
  const SQLITE_MAGIC = "SQLite format 3";

  function exportSetup() {
    const root = createRoot();
    const store = new WorkIntelligenceStore(join(root, "work-intelligence.sqlite"));
    stores.push(store);
    createPortableProject(store, root);
    const messages = { log: [] as string[], error: [] as string[] };
    return { root, store, messages, deps: dependencies(store, root, messages), before: readdirSync(root).sort() };
  }

  it.each([[["export", "--out", "x.json"]], [["export", "--out=x.json"]], [["export", "--out", "x.json", "--all"]]])(
    "treats %j as a portable JSON export of all projects, never a SQLite copy",
    async (argv) => {
      const { root, store, messages, deps } = exportSetup();

      expect(await runDatabaseCli(argv, deps)).toBe(0);

      const content = readFileSync(join(root, "x.json"), "utf8");
      expect(content.startsWith(SQLITE_MAGIC)).toBe(false);
      expect(JSON.parse(content)).toMatchObject({ scope: everyProject(store) });
      expect(readdirSync(root)).not.toContain("--out");
      expect(readdirSync(root)).not.toContain("--out=x.json");
      expect(messages.error).toEqual([]);
    },
  );

  it("still writes a SQLite snapshot for the positional path form", async () => {
    const { root, deps } = exportSetup();

    expect(await runDatabaseCli(["export", "snapshot.sqlite"], deps)).toBe(0);

    expect(readFileSync(join(root, "snapshot.sqlite")).subarray(0, 15).toString("latin1")).toBe(SQLITE_MAGIC);
  });

  it.each([
    [["export", "--bogus"]],
    [["export", "--bogus", "x.json"]],
    [["export", "--", "weird"]],
    [["export", "-- weird"]],
    [["export", "-"]],
    [["export", "-x"]],
    [["export", "--project=x"]],
    [["export", "--out", "x.json", "--bogus"]],
    [["export", "--out"]],
    [["export", "--out="]],
    [["export", "--all", "--out"]],
    [["export", "--project"]],
    [["export", "--project", "--out", "x.json"]],
    [["export", "--out", "--all"]],
    [["export", "--out", "a.json", "--out", "b.json"]],
    [["export", "--out", "x.json", "extra.sqlite"]],
    [["export", "--all", "--project", "x"]],
    [["export", "a.sqlite", "b.sqlite"]],
    [["export"]],
  ])("fails %j with a Traditional Chinese error and writes nothing", async (argv) => {
    const { root, messages, deps, before } = exportSetup();

    expect(await runDatabaseCli(argv, deps)).toBe(1);

    expect(readdirSync(root).sort()).toEqual(before);
    expect(messages.log).toEqual([]);
    expect(messages.error.join("\n")).toMatch(/錯誤：.*[\u4e00-\u9fff]/u);
  });

  it.each([
    [["import", "x.json", "--project"]],
    [["import", "x.json", "--project="]],
    [["import", "x.json", "--project", "--dry-run"]],
    [["import", "--", "x.json"]],
    [["import", "-"]],
    [["restore", "--"]],
    [["restore", "-"]],
    [["restore", "snapshot.sqlite", "--remap-root="]],
    [["backups", "--delete"]],
    [["backups", "--delete="]],
    [["backups", "--delete=x"]],
    [["track", "--name"]],
    [["track", "--"]],
  ])("refuses %j before reading or writing any file", async (argv) => {
    const { root, messages, deps, before } = exportSetup();

    expect(await runDatabaseCli(argv, deps)).toBeGreaterThan(0);

    expect(readdirSync(root).sort()).toEqual(before);
    expect(messages.log).toEqual([]);
    expect(messages.error.length).toBeGreaterThan(0);
  });
});

describe("database in-use diagnosis", () => {
  const busyMessage = "資料庫目前無法取得獨佔鎖。";

  async function runBusy(
    command: "maintain" | "redact",
    busyDiagnosis: NonNullable<DatabaseCliDependencies["busyDiagnosis"]>,
  ): Promise<{ exitCode: number; error: string }> {
    const messages = { log: [] as string[], error: [] as string[] };
    const deps: DatabaseCliDependencies = {
      runMaintenance: () => {
        throw new DatabaseMaintenanceError("DATABASE_IN_USE", busyMessage);
      },
      runRedaction: () => {
        throw new DatabaseRedactionError("DATABASE_IN_USE", busyMessage);
      },
      busyDiagnosis,
      log: (message) => messages.log.push(message),
      error: (message) => messages.error.push(message),
    };
    const exitCode = await runDatabaseCli(command === "maintain" ? ["maintain"] : ["redact", "--apply"], deps);
    return { exitCode, error: messages.error.join("\n") };
  }

  it("lists the running server and the Agent MCP connection count", async () => {
    const result = await runBusy("maintain", {
      language: "zh-TW",
      port: 3999,
      probeServer: async () => true,
      getServiceStatus: () => ({ state: "unavailable" }),
      getMcpStatus: () => ({ activeProcesses: 3, monitoringAvailable: true }),
    });
    expect(result.exitCode).toBe(1);
    expect(result.error).toContain(busyMessage);
    expect(result.error).toContain("http://127.0.0.1:3999 執行");
    expect(result.error).toContain("按 Ctrl+C");
    expect(result.error).toContain("有 3 個 Agent MCP 連線");
    expect(result.error).toContain("依此 checkout 的 MCP 連線計算");
    expect(result.error).not.toContain("其他程式開著");
  });

  it("describes the login service stop and restore steps when the service is running", async () => {
    const result = await runBusy("maintain", {
      language: "zh-TW",
      platform: "win32",
      probeServer: async () => true,
      getServiceStatus: () => ({ state: "running" }),
      getMcpStatus: () => ({ activeProcesses: 0, monitoringAvailable: true }),
    });
    expect(result.error).toContain("登入自動啟動服務");
    expect(result.error).toContain("pnpm service:uninstall");
    expect(result.error).toContain("pnpm service:install");
    expect(result.error).toContain("工作排程器「結束」名為「Work Intelligence」");
    expect(result.error).not.toContain("Ctrl+C");
  });

  it("does not suggest Ctrl+C for a running macOS or Linux service", async () => {
    const result = await runBusy("maintain", {
      language: "zh-TW",
      platform: "linux",
      probeServer: async () => true,
      getServiceStatus: () => ({ state: "running" }),
      getMcpStatus: () => ({ activeProcesses: 0, monitoringAvailable: true }),
    });
    expect(result.error).toContain("pnpm service:install");
    expect(result.error).not.toContain("工作排程器");
    expect(result.error).not.toContain("按 Ctrl+C");
  });

  it("suggests Ctrl+C when the server is not the login service", async () => {
    const result = await runBusy("maintain", {
      language: "zh-TW",
      probeServer: async () => true,
      getServiceStatus: () => ({ state: "not_installed" }),
      getMcpStatus: () => ({ activeProcesses: 0, monitoringAvailable: true }),
    });
    expect(result.error).toContain("按 Ctrl+C");
    expect(result.error).not.toContain("pnpm service:uninstall");
  });

  it("lists both stop methods when the service status query throws", async () => {
    const result = await runBusy("maintain", {
      language: "zh-TW",
      probeServer: async () => true,
      getServiceStatus: () => {
        throw new Error("query failed");
      },
      getMcpStatus: () => ({ activeProcesses: 0, monitoringAvailable: true }),
    });
    expect(result.error).toContain("按 Ctrl+C");
    expect(result.error).toContain("pnpm service:uninstall");
    expect(result.error).not.toContain("query failed");
  });

  it("reports only the MCP connections when the server is stopped (redact --apply)", async () => {
    const result = await runBusy("redact", {
      language: "zh-TW",
      probeServer: async () => false,
      getMcpStatus: () => ({ activeProcesses: 1, monitoringAvailable: true }),
    });
    expect(result.exitCode).toBe(1);
    expect(result.error).toContain("有 1 個 Agent MCP 連線");
    expect(result.error).not.toContain("server 正在");
    expect(result.error).not.toContain("其他程式開著");
  });

  it("suggests other programs when nothing is detected", async () => {
    const result = await runBusy("maintain", {
      language: "zh-TW",
      probeServer: async () => false,
      getMcpStatus: () => ({ activeProcesses: 0, monitoringAvailable: true }),
    });
    expect(result.error).toContain("可能是其他程式開著這個資料庫檔");
    expect(result.error).not.toContain("無法判斷 MCP 連線數");
  });

  it("says the MCP count is unknown when monitoring is unavailable", async () => {
    const result = await runBusy("maintain", {
      language: "zh-TW",
      probeServer: async () => false,
      getMcpStatus: () => ({ activeProcesses: 0, monitoringAvailable: false }),
    });
    expect(result.error).toContain("無法判斷 MCP 連線數");
  });

  it("keeps the original error and exit code when the probes themselves throw", async () => {
    const result = await runBusy("maintain", {
      language: "zh-TW",
      probeServer: async () => {
        throw new Error("probe failed");
      },
      getMcpStatus: () => {
        throw new Error("status failed");
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.error).toContain(busyMessage);
    expect(result.error).not.toContain("probe failed");
    expect(result.error).not.toContain("status failed");
  });
});

describe("the printed db:repair-instants command on each shell (T5)", () => {
  const TEXTS = [
    "-000001-12-31T23:00:00.000Z",
    "",
    "2026-02-30T12:00:00.000Z",
    "2026-01-01 00:00:00",
    "it's",
    'say "x"',
    "100%",
    "%PATH%",
    "$HOME",
    "`date`",
    "a\\b",
    "x!y",
    "\u201cq\u201d",
    "\u2018q\u2019",
    "\uff12\uff10\uff12\uff16年",
    "line\nbreak",
    "tab\tx",
    "a&b|c<d>e^f(g);h,i@j#k{l}",
    "-x.y",
  ];
  const TIME = "2026-01-01T00:00:00Z";

  function command(): string {
    const findings = TEXTS.map((value) => ({ kind: "unreadable" as const, table: "t", column: "c", value, count: 1 }));
    return storedTimeRepairCommand(findings, false)!.replaceAll("<time>", TIME);
  }

  function argumentTokens(text: string): string[] {
    const tokens: string[] = [];
    let current = "";
    let quoted = false;
    for (const character of text) {
      if (character === '"') quoted = !quoted;
      if (!quoted && /\s/.test(character)) {
        if (current) tokens.push(current);
        current = "";
      } else current += character;
    }
    if (current) tokens.push(current);
    return tokens.slice(2);
  }

  // POSIX: the real shell expands the arguments.
  function posixArguments(text: string): string[] {
    const shell = spawnSync("/bin/sh", ["-c", `printf '%s\\0' ${argumentTokens(text).join(" ")}`], {
      encoding: "utf8",
    });
    expect(shell.status).toBe(0);
    return shell.stdout.split("\0").slice(0, -1);
  }

  // cmd.exe expands %NAME% everywhere and treats & | < > ^ ( ) as operators outside quotes; the program then splits
  // its command line by the Microsoft C runtime rules (backslashes only matter before a quote).
  function cmdArguments(text: string): string[] {
    expect(text).not.toContain("%");
    return argumentTokens(text).map((token) => {
      let value = "";
      let quoted = false;
      for (let index = 0; index < token.length; index += 1) {
        const character = token[index]!;
        if (character === "\\" || (!quoted && /[&|<>^()]/.test(character))) throw new Error(`cmd: ${token}`);
        if (character === '"') quoted = !quoted;
        else value += character;
      }
      return value;
    });
  }

  // PowerShell: an argument written as one double-quoted string is passed as its text when it holds no `$`, backtick
  // or quote of any kind (PowerShell also takes typographic quotes as quotes). Unquoted, `-x.y` would be split.
  function powerShellArguments(text: string): string[] {
    return argumentTokens(text).map((token) => {
      const inner = /^"(.*)"$/s.exec(token)?.[1];
      if (inner === undefined || /[$`"\u2018-\u201f]/.test(inner)) throw new Error(`PowerShell: ${token}`);
      return inner;
    });
  }

  // Each shell's rules are checked as a model on every machine; the shells this machine really has are also run.
  function realArguments(shell: "cmd.exe" | "PowerShell", text: string): string[] {
    const directory = makeTemporaryDirectory("wi-argv-");
    try {
      const script = join(directory, "argv.cjs");
      const output = join(directory, "argv.json");
      writeFileSync(
        script,
        `require("node:fs").writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)));`,
      );
      const args = argumentTokens(text).join(" ");
      const run =
        shell === "cmd.exe"
          ? spawnSync("cmd.exe", ["/d", "/s", "/c", `""${process.execPath}" "${script}" ${args}"`], {
              windowsVerbatimArguments: true,
            })
          : spawnSync("powershell.exe", [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              `& '${process.execPath}' '${script}' ${args}`,
            ]);
      expect(run.status, String(run.stderr)).toBe(0);
      return JSON.parse(readFileSync(output, "utf8")) as string[];
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  const shells: [string, (text: string) => string[]][] = [
    ["cmd.exe", cmdArguments],
    ["PowerShell", powerShellArguments],
    ...(process.platform === "win32"
      ? ([
          ["cmd.exe (real)", (text: string) => realArguments("cmd.exe", text)],
          ["PowerShell (real)", (text: string) => realArguments("PowerShell", text)],
        ] satisfies [string, (text: string) => string[]][])
      : ([["POSIX sh (real)", posixArguments]] satisfies [string, (text: string) => string[]][])),
  ];

  it.each(shells)(
    "reaches the program unchanged through %s, and the CLI reads every text back",
    async (_shell, argv) => {
      const calls: Array<readonly { read: string; as: string }[]> = [];
      const deps: DatabaseCliDependencies = {
        runStoredTimeRepair: (readings) => {
          calls.push(readings);
          return { upgraded: false, remaining: [], warnings: [] };
        },
        log: () => undefined,
        error: (message) => {
          throw new Error(message);
        },
      };
      expect(await runDatabaseCli(["repair-instants", ...argv(command())], deps)).toBe(0);
      expect(calls).toEqual([TEXTS.map((read) => ({ read, as: TIME }))]);
    },
  );

  it("writes a text every shell keeps as it is in plain view, and any other text in hex", () => {
    const printed = command();
    expect(printed).toContain('"--read=-000001-12-31T23:00:00.000Z" "--as=');
    expect(printed).toContain('"--read=2026-01-01 00:00:00"');
    expect(printed).toContain(`"--read-hex=${Buffer.from("100%", "utf8").toString("hex")}"`);
    expect(printed).toContain(`"--read-hex=${Buffer.from("line\nbreak", "utf8").toString("hex")}"`);
  });
});
