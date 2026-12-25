import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { UserServiceManager, UserServiceStatus } from "../../packages/core/src/index.js";
import { inspectDatabaseReadOnlyMetadata, resolveBackupDirectory } from "../../apps/server/src/database-inspection.js";
import {
  collectDoctorFindings as collectDoctorFindingsFromHost,
  inspectAgentConnections,
  inspectDatabaseReadOnly,
  inspectGlobalHooks,
  versionRequirementSatisfied,
  wideDatabasePermissions,
  nodeFinding,
  REQUIRED_DIST_FILES,
} from "../../apps/server/src/doctor-core.js";
import { shouldSuggestReclaim } from "../../apps/server/src/database-inspection.js";
import { commandForAgentHook, commandForLauncherHook, inspectAgentSkillCopies } from "@work-intelligence/agent-setup";
import {
  getMcpRuntimeDirectory,
  getMcpRuntimeStatus,
  readMcpBuildIdentity,
  registerMcpProcess,
} from "../../packages/shared/src/mcp-runtime.js";
import { SUPPORTED_NODE_RANGE } from "../../packages/shared/src/index.js";
import { getSqliteRuntimeStatus } from "../../apps/server/src/sqlite-runtime.js";
import { createMcpRuntimeFixture, finalizeMcpRuntimeFixture } from "../helpers/mcp-runtime-fixture.js";
import { F, openToy, run, seed } from "../helpers/projector-toy.js";

/** The lowest supported release, read from the range. */
const MINIMUM_NODE_VERSION = /^>=(\d+\.\d+\.\d+)/.exec(SUPPORTED_NODE_RANGE)![1]!;

const temporaryDirectories: string[] = [];
const UNUSED_PORT = "65533";
const CODEX_POST_TOOL_USE_MATCHER = "^(apply_patch|.*(work_finalize_session|work_write_idempotent))$";
const LEGACY_CODEX_POST_TOOL_USE_MATCHER = "^(apply_patch|.*work_finalize_session)$";
const CLAUDE_PRE_TOOL_USE_MATCHER = "^mcp__.*(work_finalize_session|work_write_idempotent)$";
const CODEX_PRE_TOOL_USE_MATCHER = "^.*(work_finalize_session|work_write_idempotent)$";

function isolatedUserServiceStatus(directory: string): UserServiceStatus {
  const manager: UserServiceManager | null =
    process.platform === "darwin"
      ? "LaunchAgent"
      : process.platform === "linux"
        ? "systemd --user"
        : process.platform === "win32"
          ? "Task Scheduler"
          : null;
  return {
    supported: manager !== null,
    state: manager ? "not_installed" : "unsupported",
    manager,
    enabled: false,
    running: false,
    configPath: join(directory, "service", "work-intelligence.conf"),
    databasePath: join(directory, "data", "work-intelligence.sqlite"),
    backupDirectory: join(directory, "data", "backups"),
    logPath: join(directory, "logs", "server.log"),
  };
}

function collectDoctorFindings(options: Parameters<typeof collectDoctorFindingsFromHost>[0] = {}) {
  const directory = options.repositoryRoot ?? options.homeDirectory ?? temporaryDirectory();
  // The doctor probes the API port; never let a test fall back to the real default port 3210.
  return collectDoctorFindingsFromHost({
    ...options,
    environment: { WORK_INTELLIGENCE_PORT: UNUSED_PORT, ...(options.environment ?? process.env) },
    userServiceStatus: options.userServiceStatus ?? isolatedUserServiceStatus(directory),
    // Never read the real login service's configuration.
    userServiceNode: options.userServiceNode ?? null,
  });
}

function temporaryDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), "work-intelligence-doctor-"));
  temporaryDirectories.push(path);
  return path;
}

afterEach(() => {
  for (const path of temporaryDirectories.splice(0)) {
    rmSync(path, { recursive: true, force: true });
  }
});

describe("pnpm doctor read-only checks", () => {
  it("reports a projection only when one is run or has a state row", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "toy.sqlite");
    const db = openToy(path);
    const titles = async (projections?: Parameters<typeof collectDoctorFindingsFromHost>[0]) =>
      (
        await collectDoctorFindings({
          repositoryRoot: join(directory, "repository"),
          homeDirectory: join(directory, "home"),
          environment: { HOME: join(directory, "home"), WORK_INTELLIGENCE_DB: path },
          ...projections,
        })
      ).filter((finding) => finding.title.startsWith("投影"));
    expect(await titles({ projections: [] })).toEqual([]);
    seed(db, F);
    run(db, "INSERT INTO projection_skips VALUES ('f', 'toy_item', 'a', 'oversized', NULL)");
    expect(await titles({ projections: [F] })).toMatchObject([{ title: "投影 f", severity: "warning" }]);
    expect((await titles({ projections: [F] }))[0]!.detail).toContain("略過 1 筆");
    run(db, "INSERT INTO projection_walks VALUES ('f', '', '', 'SECRETid')");
    const walking = (await titles({ projections: [F] }))[0]!.detail;
    expect(walking).toContain("全量建立中");
    expect(walking).not.toContain("SECRETid");
    // A stored row no build here runs is named even when this build runs no projection.
    expect((await titles({ projections: [] }))[0]!.detail).toContain("本版沒有這個投影");
    db.close();
  });

  it("reports the running Node.js and its bundled SQLite in one finding", async () => {
    const directory = temporaryDirectory();
    const findings = await collectDoctorFindings({
      repositoryRoot: join(directory, "repository"),
      homeDirectory: join(directory, "home"),
      environment: { HOME: join(directory, "home"), WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite") },
    });

    expect(findings.find((item) => item.title === "SQLite")).toBeUndefined();
    expect(findings.find((item) => item.title === "Node.js")).toMatchObject({
      severity: "ok",
      detail: expect.stringContaining(`，SQLite ${process.versions.sqlite}；`),
    });
  });

  it("names the missing node:sqlite capability, or the minimum, as the reason Node.js is unsupported", () => {
    const capable = { sqlite: true, fts5: true, version: "3.54.1" };
    expect(nodeFinding(MINIMUM_NODE_VERSION, capable, "zh-TW")).toMatchObject({
      severity: "ok",
      recommendation: undefined,
    });
    expect(nodeFinding("26.15.1", capable, "zh-TW")).toMatchObject({ severity: "ok", recommendation: undefined });

    // Below the minimum: the store refuses to open on the same comparison (tests/storage/node-sqlite-gate.test.ts).
    for (const version of ["24.14.0", "24.22.2", "24.6.0"]) {
      expect(nodeFinding(version, capable, "zh-TW")).toMatchObject({
        severity: "error",
        recommendation: `請改用符合 ${SUPPORTED_NODE_RANGE} 的 Node.js（原因：目前版本不在支援範圍 ${SUPPORTED_NODE_RANGE}）。`,
      });
    }
    expect(nodeFinding(MINIMUM_NODE_VERSION, { ...capable, fts5: false }, "zh-TW").recommendation).toContain("FTS5");
    expect(nodeFinding("22.4.0", { sqlite: false, fts5: false }, "zh-TW").recommendation).toContain(
      "缺少內建的 node:sqlite",
    );
  });

  it("warns about a WAL-reset-affected SQLite with the same verdict as /api/health", () => {
    // A Node.js at the minimum built against an older system SQLite (`--shared-sqlite`).
    const finding = nodeFinding(MINIMUM_NODE_VERSION, { sqlite: true, fts5: true, version: "3.46.1" }, "zh-TW");
    expect(getSqliteRuntimeStatus("3.46.1")).toEqual({ version: "3.46.1", walResetFixed: false, fixedIn: "3.50.7" });
    expect(getSqliteRuntimeStatus()).toEqual(getSqliteRuntimeStatus(process.versions.sqlite));
    expect(finding.severity).toBe("warning");
    expect(finding.detail).toContain("SQLite 3.46.1（可能受 WAL-reset 資料庫損毀問題影響）");
    expect(finding.recommendation).toContain("若 Node.js 使用系統的 SQLite，請讓它達到 3.50.7 以上。");
    expect(finding.detail).not.toContain("內建 SQLite");

    // Below the minimum the error wins; an unparsable version is affected but has no single fix to name.
    expect(nodeFinding("24.14.0", { sqlite: true, fts5: true, version: "3.50.4" }, "zh-TW").severity).toBe("error");
    expect(nodeFinding(MINIMUM_NODE_VERSION, { sqlite: true, fts5: true, version: "unknown" }, "zh-TW")).toMatchObject({
      severity: "warning",
      recommendation: expect.stringContaining("請升級到已修正 WAL-reset 的版本。"),
    });
  });

  it("warns about top-level SQLite files in the repository root without reading or removing them", async () => {
    const directory = temporaryDirectory();
    const repositoryRoot = join(directory, "repository");
    mkdirSync(repositoryRoot, { recursive: true });
    writeFileSync(join(repositoryRoot, "stray-synthetic.sqlite"), "not a database");
    writeFileSync(join(repositoryRoot, "stray-synthetic.sqlite-wal"), "");
    mkdirSync(join(repositoryRoot, "nested"));
    writeFileSync(join(repositoryRoot, "nested", "ignored.sqlite"), "");

    const findings = await collectDoctorFindings({
      repositoryRoot,
      homeDirectory: join(directory, "home"),
      environment: { HOME: join(directory, "home"), WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite") },
    });

    const finding = findings.find((item) => item.title === "repo 根目錄的資料庫檔");
    expect(finding).toMatchObject({ severity: "warning", recommendation: expect.stringContaining("自行搬移或刪除") });
    expect(finding?.detail).toContain("stray-synthetic.sqlite");
    expect(finding?.detail).toContain("stray-synthetic.sqlite-wal");
    expect(finding?.detail).not.toContain("ignored.sqlite");
    expect(readFileSync(join(repositoryRoot, "stray-synthetic.sqlite"), "utf8")).toBe("not a database");
  });

  it("stays quiet about the repository root when it holds no SQLite files", async () => {
    const directory = temporaryDirectory();
    const repositoryRoot = join(directory, "repository");
    mkdirSync(repositoryRoot, { recursive: true });
    const findings = await collectDoctorFindings({
      repositoryRoot,
      homeDirectory: join(directory, "home"),
      environment: { HOME: join(directory, "home"), WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite") },
    });
    expect(findings.some((item) => item.title === "repo 根目錄的資料庫檔")).toBe(false);
  });

  it("reports a relative database path as ok with the absolute path resolved from the repository root", async () => {
    const directory = temporaryDirectory();
    const repositoryRoot = join(directory, "repository");
    mkdirSync(repositoryRoot, { recursive: true });
    const findings = await collectDoctorFindings({
      repositoryRoot,
      homeDirectory: join(directory, "home"),
      environment: { HOME: join(directory, "home"), WORK_INTELLIGENCE_DB: "relative/synthetic.sqlite" },
    });
    expect(findings.find((item) => item.title === "資料庫路徑")).toMatchObject({
      severity: "ok",
      detail: expect.stringContaining(resolve(repositoryRoot, "relative", "synthetic.sqlite")),
    });
  });

  it.skipIf(process.platform !== "win32")(
    "reports a drive-relative database path as an error instead of aborting",
    async () => {
      const directory = temporaryDirectory();
      const repositoryRoot = join(directory, "repository");
      mkdirSync(repositoryRoot, { recursive: true });
      const findings = await collectDoctorFindings({
        repositoryRoot,
        homeDirectory: join(directory, "home"),
        environment: { HOME: join(directory, "home"), WORK_INTELLIGENCE_DB: "C:fixture\\synthetic.sqlite" },
      });
      expect(findings.find((item) => item.title === "資料庫路徑")).toMatchObject({
        severity: "error",
        recommendation: expect.stringContaining("正斜線"),
      });
    },
  );

  it("warns when the login service is running but disabled for future logins", async () => {
    const directory = temporaryDirectory();
    const status = isolatedUserServiceStatus(directory);
    status.state = "running";
    status.enabled = false;
    status.running = true;

    const findings = await collectDoctorFindings({
      homeDirectory: join(directory, "home"),
      repositoryRoot: join(directory, "repository"),
      environment: {
        HOME: join(directory, "home"),
        WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite"),
        WORK_INTELLIGENCE_PORT: "65533",
      },
      userServiceStatus: status,
    });

    expect(findings.find((finding) => finding.title === "登入自動啟動服務")).toMatchObject({
      severity: "warning",
      detail: expect.stringContaining("正在執行"),
      recommendation: expect.stringContaining("pnpm service:status"),
    });
  });

  it.each([
    [{ executable: "/opt/node-24.22.3/bin/node", version: "24.22.3", supported: false }, "是 24.22.3"],
    [{ executable: "/opt/removed/bin/node", version: null, supported: false }, "無法執行"],
  ])("reports a login service pinned to a Node.js it cannot run on (%o)", async (userServiceNode, found) => {
    const directory = temporaryDirectory();
    const status = isolatedUserServiceStatus(directory);
    status.state = "stopped";
    status.enabled = true;

    const findings = await collectDoctorFindings({
      homeDirectory: join(directory, "home"),
      repositoryRoot: join(directory, "repository"),
      environment: {
        HOME: join(directory, "home"),
        WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite"),
        WORK_INTELLIGENCE_PORT: "65533",
      },
      userServiceStatus: status,
      userServiceNode,
    });

    expect(findings.find((finding) => finding.title === "登入自動啟動服務")).toMatchObject({
      severity: "error",
      detail: expect.stringContaining(`Node.js：${userServiceNode.executable}`),
      recommendation: expect.stringMatching(new RegExp(`${found}.*pnpm service:install`)),
    });
  });

  it("does not recommend reconnecting a healthy registered MCP runtime", async () => {
    const directory = temporaryDirectory();
    const repositoryRoot = createMcpRuntimeFixture(join(directory, "repository"));
    const identity = readMcpBuildIdentity(repositoryRoot);
    if (!identity) throw new Error("Missing fixture identity");
    const stop = registerMcpProcess(repositoryRoot, identity);
    try {
      const findings = await collectDoctorFindings({
        repositoryRoot,
        homeDirectory: join(directory, "home"),
        environment: {
          HOME: join(directory, "home"),
          WORK_INTELLIGENCE_DB: join(directory, "fixture.sqlite"),
          WORK_INTELLIGENCE_PORT: "65533",
        },
      });
      expect(findings.find((item) => item.title === "MCP runtime")).toMatchObject({
        severity: "ok",
        recommendation: undefined,
      });
    } finally {
      stop();
    }
  });

  it("reports the shared stale MCP lease and an outdated skill from isolated fixtures", async () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const codexHome = join(homeDirectory, ".codex");
    const claudeDirectory = join(homeDirectory, ".claude");
    const repositoryRoot = createMcpRuntimeFixture(join(directory, "repository"));
    const canonicalSkill = join(repositoryRoot, ".agents/skills/work-intelligence/SKILL.md");
    const installedSkill = join(homeDirectory, ".agents/skills/work-intelligence/SKILL.md");
    mkdirSync(join(canonicalSkill, ".."), { recursive: true });
    mkdirSync(join(installedSkill, ".."), { recursive: true });
    writeFileSync(canonicalSkill, "canonical skill after A2\n");
    writeFileSync(installedSkill, "stale installed skill\n");

    const runningBuild = readMcpBuildIdentity(repositoryRoot);
    if (!runningBuild) throw new Error("The synthetic doctor runtime has no build identity.");
    const stopMcpProcess = registerMcpProcess(repositoryRoot, runningBuild);
    try {
      writeFileSync(
        join(repositoryRoot, "packages/shared/dist/index.js"),
        'export const runtime = "shared-after-start";\n',
      );
      const entryPath = join(repositoryRoot, "apps/mcp/dist/index.js");
      writeFileSync(
        entryPath,
        readFileSync(entryPath, "utf8").replace(
          /const MCP_BUILD_COMPATIBILITY_ID = "[a-f0-9]{64}";/,
          `const MCP_BUILD_COMPATIBILITY_ID = "${"b".repeat(64)}";`,
        ),
      );
      finalizeMcpRuntimeFixture(repositoryRoot);
      const sharedStatus = getMcpRuntimeStatus(repositoryRoot);
      const findings = await collectDoctorFindings({
        homeDirectory,
        repositoryRoot,
        environment: {
          HOME: homeDirectory,
          CODEX_HOME: codexHome,
          CLAUDE_CONFIG_DIR: claudeDirectory,
          WORK_INTELLIGENCE_DB: join(homeDirectory, "synthetic.sqlite"),
          WORK_INTELLIGENCE_PORT: "65533",
        },
      });
      const mcpFinding = findings.find((finding) => finding.title === "MCP runtime");
      const staleSkillFinding = findings.find((finding) => finding.title === "Codex canonical work-intelligence skill");

      expect(sharedStatus.restartRequired).toBe(true);
      expect(mcpFinding).toMatchObject({
        severity: "warning",
        detail: expect.stringContaining(sharedStatus.message ?? "請重新連線 MCP"),
        recommendation: expect.stringContaining("重新連線"),
      });
      expect(staleSkillFinding).toMatchObject({
        severity: "warning",
        detail: expect.stringContaining("不同"),
        recommendation: expect.stringContaining("pnpm setup:agents"),
      });

      const registryDirectory = getMcpRuntimeDirectory(repositoryRoot);
      // A file where the registry directory belongs makes the write probe fail on every platform, also for root,
      // which ignores permission bits.
      rmSync(registryDirectory, { recursive: true, force: true });
      writeFileSync(registryDirectory, "");
      try {
        const unavailableFindings = await collectDoctorFindings({
          homeDirectory,
          repositoryRoot,
          environment: {
            HOME: homeDirectory,
            CODEX_HOME: codexHome,
            CLAUDE_CONFIG_DIR: claudeDirectory,
            WORK_INTELLIGENCE_DB: join(homeDirectory, "synthetic.sqlite"),
            WORK_INTELLIGENCE_PORT: "65533",
          },
        });
        expect(unavailableFindings.find((finding) => finding.title === "MCP runtime")).toMatchObject({
          severity: "warning",
          detail: expect.stringContaining("無法確認"),
        });
      } finally {
        rmSync(registryDirectory, { force: true });
        mkdirSync(registryDirectory, { recursive: true, mode: 0o700 });
      }
    } finally {
      stopMcpProcess();
      rmSync(getMcpRuntimeDirectory(repositoryRoot), { recursive: true, force: true });
    }
  });
  it("checks database integrity and schema metadata without changing the database", async () => {
    const directory = temporaryDirectory();
    const databasePath = join(directory, "synthetic.sqlite");
    const database = new DatabaseSync(databasePath);
    database.exec(
      "CREATE TABLE schema_migrations (version INTEGER NOT NULL, name TEXT NOT NULL, applied_at TEXT NOT NULL);" +
        "INSERT INTO schema_migrations VALUES (12, 'synthetic', '2026-09-25T00:00:00.000Z');" +
        "CREATE TABLE database_maintenance_runs (id TEXT, started_at TEXT, completed_at TEXT, status TEXT, " +
        "backup_file_name TEXT, indexed_sessions INTEGER, indexed_knowledge INTEGER, indexed_chunks INTEGER, " +
        "indexed_paths INTEGER, failure_code TEXT);" +
        "INSERT INTO database_maintenance_runs VALUES ('synthetic', '2026-09-25T01:00:00.000Z', " +
        "'2026-09-25T01:01:00.000Z', 'completed', 'synthetic-backup.sqlite', 3, 1, 8, 2, NULL);",
    );
    database.close();
    const before = createHash("sha256").update(readFileSync(databasePath)).digest("hex");

    await expect(inspectDatabaseReadOnly(databasePath)).resolves.toMatchObject({
      state: "ok",
      integrity: "ok",
      schemaVersion: 12,
      maintenance: {
        status: "completed",
        backupFileName: "synthetic-backup.sqlite",
        indexedSessions: 3,
        indexedKnowledge: 1,
      },
    });

    const after = createHash("sha256").update(readFileSync(databasePath)).digest("hex");
    expect(after).toBe(before);
  });

  it.skipIf(process.platform === "win32")("reports a database file or folder that other users can access", () => {
    const directory = temporaryDirectory();
    const dataDirectory = join(directory, "data");
    mkdirSync(dataDirectory);
    const databasePath = join(dataDirectory, "synthetic.sqlite");
    writeFileSync(databasePath, "");
    chmodSync(dataDirectory, 0o755);
    chmodSync(databasePath, 0o644);
    expect(wideDatabasePermissions(databasePath)).toEqual([
      { path: databasePath, mode: "644" },
      { path: dataDirectory, mode: "755" },
    ]);
    chmodSync(dataDirectory, 0o700);
    chmodSync(databasePath, 0o600);
    expect(wideDatabasePermissions(databasePath)).toEqual([]);
    expect(wideDatabasePermissions(join(dataDirectory, "missing.sqlite"))).toEqual([]);
  });

  it("shares metadata inspection without running the full integrity check", async () => {
    const directory = temporaryDirectory();
    const databasePath = join(directory, "metadata-only.sqlite");
    const database = new DatabaseSync(databasePath);
    database.exec(
      "CREATE TABLE schema_migrations (version INTEGER NOT NULL, name TEXT NOT NULL, applied_at TEXT NOT NULL);" +
        "INSERT INTO schema_migrations VALUES (12, 'synthetic', '2026-09-25T00:00:00.000Z');" +
        "CREATE TABLE database_maintenance_runs (id TEXT, started_at TEXT, completed_at TEXT, status TEXT, " +
        "backup_file_name TEXT, indexed_sessions INTEGER, indexed_knowledge INTEGER, indexed_chunks INTEGER, " +
        "indexed_paths INTEGER, failure_code TEXT);",
    );
    database.close();
    const before = createHash("sha256").update(readFileSync(databasePath)).digest("hex");

    const inspection = await inspectDatabaseReadOnlyMetadata(databasePath);
    expect(inspection).toMatchObject({ state: "ok", bytes: expect.any(Number), schemaVersion: 12, maintenance: null });
    expect(inspection.integrity).toBeUndefined();
    expect(resolveBackupDirectory(join(directory, "db.sqlite"), "custom/backups")).toBe(
      join(directory, "custom/backups"),
    );

    const after = createHash("sha256").update(readFileSync(databasePath)).digest("hex");
    expect(after).toBe(before);
  });

  it("reports free pages as reclaimable space without changing the database", async () => {
    const directory = temporaryDirectory();
    const databasePath = join(directory, "reclaimable.sqlite");
    const database = new DatabaseSync(databasePath);
    // One transaction per step and no fsync: 40 autocommit inserts cost about 180 disk syncs, each of which can take seconds on a CI runner.
    database.exec("PRAGMA synchronous = OFF");
    database.exec(
      "CREATE TABLE schema_migrations (version INTEGER NOT NULL, name TEXT NOT NULL, applied_at TEXT NOT NULL);" +
        "INSERT INTO schema_migrations VALUES (30, 'synthetic', '2026-10-16T00:00:00.000Z');" +
        "CREATE TABLE filler (body BLOB);",
    );
    database.exec("BEGIN");
    const insert = database.prepare("INSERT INTO filler VALUES (zeroblob(65536))");
    for (let index = 0; index < 40; index += 1) insert.run();
    database.exec("COMMIT");
    database.exec("DROP TABLE filler;");
    database.close();
    const before = createHash("sha256").update(readFileSync(databasePath)).digest("hex");

    const inspection = await inspectDatabaseReadOnlyMetadata(databasePath);
    expect(inspection.state).toBe("ok");
    expect(inspection.reclaimableBytes).toBeGreaterThanOrEqual(40 * 65536);
    expect(shouldSuggestReclaim(inspection.reclaimableBytes ?? 0, inspection.bytes ?? 0)).toBe(true);

    const after = createHash("sha256").update(readFileSync(databasePath)).digest("hex");
    expect(after).toBe(before);
  });

  it("suggests db:maintain only above the reclaimable-space thresholds", () => {
    const mebibyte = 1024 * 1024;
    expect(shouldSuggestReclaim(0, 20 * mebibyte)).toBe(false);
    // Under 1 MiB is never worth it, whatever the share.
    expect(shouldSuggestReclaim(mebibyte - 1, 2 * mebibyte)).toBe(false);
    // 5 MiB is enough on its own.
    expect(shouldSuggestReclaim(5 * mebibyte, 500 * mebibyte)).toBe(true);
    expect(shouldSuggestReclaim(4 * mebibyte, 100 * mebibyte)).toBe(false);
    // 20% of the file is enough once past 1 MiB.
    expect(shouldSuggestReclaim(2 * mebibyte, 10 * mebibyte)).toBe(true);
    expect(shouldSuggestReclaim(2 * mebibyte, 11 * mebibyte)).toBe(false);
  });

  it("checks only global hook configuration and requires both Codex events", () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const repositoryRoot = join(directory, "repository");
    const claudeHook = resolve(repositoryRoot, "apps/mcp/dist/finalize-reminder.js");
    const codexHook = resolve(repositoryRoot, "apps/mcp/dist/codex-finalize-reminder.js");
    mkdirSync(join(repositoryRoot, "apps/mcp/dist"), { recursive: true });
    writeFileSync(claudeHook, "// fixture\n");
    writeFileSync(codexHook, "// fixture\n");
    mkdirSync(join(homeDirectory, ".claude"), { recursive: true });
    mkdirSync(join(homeDirectory, ".codex"), { recursive: true });
    const claudeSettingsPath = join(homeDirectory, ".claude", "settings.json");
    const codexHooksPath = join(homeDirectory, ".codex", "hooks.json");
    const claudeSettings = JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "node " + JSON.stringify(claudeHook) }] }],
      },
    });
    const codexHooks = JSON.stringify({
      hooks: {
        PostToolUse: [
          {
            matcher: LEGACY_CODEX_POST_TOOL_USE_MATCHER,
            hooks: [{ type: "command", command: "node " + JSON.stringify(codexHook) }],
          },
        ],
        Stop: [{ hooks: [{ type: "command", command: "node " + JSON.stringify(codexHook) }] }],
      },
    });
    writeFileSync(claudeSettingsPath, claudeSettings);
    writeFileSync(codexHooksPath, codexHooks);

    expect(inspectGlobalHooks(homeDirectory, repositoryRoot)).toEqual({
      claudeConfigured: true,
      codexConfigured: false,
      codexLegacyMatcher: true,
      codexSegmentStartConfigured: false,
      claudeCompactionConfigured: false,
      codexCompactionConfigured: false,
      claudeStartGuardConfigured: false,
      codexStartGuardConfigured: false,
      codexHooksFeature: "enabled",
    });

    const dispatcherMatcherHooks = JSON.parse(codexHooks) as { hooks: Record<string, unknown> };
    const dispatcherPostToolUse = dispatcherMatcherHooks.hooks.PostToolUse as Array<Record<string, unknown>>;
    if (!dispatcherPostToolUse[0]) throw new Error("The PostToolUse hook fixture is missing.");
    dispatcherPostToolUse[0].matcher = CODEX_POST_TOOL_USE_MATCHER;
    writeFileSync(codexHooksPath, JSON.stringify(dispatcherMatcherHooks));
    expect(inspectGlobalHooks(homeDirectory, repositoryRoot).codexConfigured).toBe(true);

    const withPromptHook = JSON.parse(codexHooks) as { hooks: Record<string, unknown> };
    withPromptHook.hooks.UserPromptSubmit = [
      { hooks: [{ type: "command", command: "node " + JSON.stringify(codexHook) }] },
    ];
    (withPromptHook.hooks.PostToolUse as Array<Record<string, unknown>>)[0]!.matcher = CODEX_POST_TOOL_USE_MATCHER;
    writeFileSync(codexHooksPath, JSON.stringify(withPromptHook));
    expect(inspectGlobalHooks(homeDirectory, repositoryRoot)).toMatchObject({
      codexConfigured: true,
      codexSegmentStartConfigured: true,
    });

    const withCompactionHooks = JSON.parse(JSON.stringify(withPromptHook)) as { hooks: Record<string, unknown> };
    withCompactionHooks.hooks.SessionStart = [
      { matcher: "startup", hooks: [{ type: "command", command: "node " + JSON.stringify(codexHook) }] },
    ];
    writeFileSync(codexHooksPath, JSON.stringify(withCompactionHooks));
    expect(inspectGlobalHooks(homeDirectory, repositoryRoot).codexCompactionConfigured).toBe(false);
    for (const matcher of ["compact", "startup|compact", "^(resume|compact)$", undefined]) {
      withCompactionHooks.hooks.SessionStart = [
        {
          ...(matcher === undefined ? {} : { matcher }),
          hooks: [{ type: "command", command: "node " + JSON.stringify(codexHook) }],
        },
      ];
      writeFileSync(codexHooksPath, JSON.stringify(withCompactionHooks));
      expect(inspectGlobalHooks(homeDirectory, repositoryRoot).codexCompactionConfigured).toBe(true);
    }

    // Claude needs both: PreCompact feeds the summary, SessionStart (compact) restores the reminder afterwards.
    const claudeHandler = [{ type: "command", command: "node " + JSON.stringify(claudeHook) }];
    const claudeWithPreCompact = JSON.parse(claudeSettings) as { hooks: Record<string, unknown> };
    claudeWithPreCompact.hooks.PreCompact = [{ hooks: claudeHandler }];
    writeFileSync(claudeSettingsPath, JSON.stringify(claudeWithPreCompact));
    expect(inspectGlobalHooks(homeDirectory, repositoryRoot).claudeCompactionConfigured).toBe(false);
    claudeWithPreCompact.hooks.SessionStart = [{ matcher: "compact", hooks: claudeHandler }];
    writeFileSync(claudeSettingsPath, JSON.stringify(claudeWithPreCompact));
    expect(inspectGlobalHooks(homeDirectory, repositoryRoot).claudeCompactionConfigured).toBe(true);
    claudeWithPreCompact.hooks.PreToolUse = [{ matcher: "^Bash$", hooks: claudeHandler }];
    writeFileSync(claudeSettingsPath, JSON.stringify(claudeWithPreCompact));
    expect(inspectGlobalHooks(homeDirectory, repositoryRoot).claudeStartGuardConfigured).toBe(false);
    claudeWithPreCompact.hooks.PreToolUse = [
      { matcher: "^mcp__.*(work_finalize_session|work_write_idempotent)$", hooks: claudeHandler },
    ];
    writeFileSync(claudeSettingsPath, JSON.stringify(claudeWithPreCompact));
    expect(inspectGlobalHooks(homeDirectory, repositoryRoot).claudeStartGuardConfigured).toBe(true);
    writeFileSync(claudeSettingsPath, claudeSettings);

    writeFileSync(
      codexHooksPath,
      JSON.stringify({
        hooks: {
          PostToolUse: [
            {
              matcher: CODEX_POST_TOOL_USE_MATCHER,
              hooks: [{ type: "command", command: "node " + JSON.stringify(codexHook) }],
            },
          ],
        },
      }),
    );
    expect(inspectGlobalHooks(homeDirectory, repositoryRoot).codexConfigured).toBe(false);
    expect(readFileSync(claudeSettingsPath, "utf8")).toBe(claudeSettings);
  });

  it("recognizes a Claude Stop hook written in exec form with the script in args", () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const repositoryRoot = join(directory, "repository");
    const claudeHook = resolve(repositoryRoot, "apps/mcp/dist/finalize-reminder.js");
    mkdirSync(join(repositoryRoot, "apps/mcp/dist"), { recursive: true });
    writeFileSync(claudeHook, "// fixture\n");
    mkdirSync(join(homeDirectory, ".claude"), { recursive: true });
    const claudeSettingsPath = join(homeDirectory, ".claude", "settings.json");
    const settingsWith = (args: string[]) =>
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "/usr/local/bin/node", args }] }] } });

    writeFileSync(claudeSettingsPath, settingsWith([claudeHook]));
    expect(inspectGlobalHooks(homeDirectory, repositoryRoot).claudeConfigured).toBe(true);

    writeFileSync(claudeSettingsPath, settingsWith([resolve(directory, "other/finalize-reminder.js")]));
    expect(inspectGlobalHooks(homeDirectory, repositoryRoot).claudeConfigured).toBe(false);
  });

  it("recognizes platform-quoted hook commands under apostrophe paths and respects Codex config roots", () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const repositoryRoot = join(directory, "repository O'Brien");
    const codexHomeDirectory = join(directory, "codex-home");
    const claudeConfigDirectory = join(directory, "claude-config");
    const claudeHook = resolve(repositoryRoot, "apps/mcp/dist/finalize-reminder.js");
    const codexHook = resolve(repositoryRoot, "apps/mcp/dist/codex-finalize-reminder.js");
    mkdirSync(join(claudeConfigDirectory), { recursive: true });
    mkdirSync(codexHomeDirectory, { recursive: true });
    mkdirSync(join(repositoryRoot, "apps/mcp/dist"), { recursive: true });
    writeFileSync(claudeHook, "// fixture\n");
    writeFileSync(codexHook, "// fixture\n");
    writeFileSync(
      join(claudeConfigDirectory, "settings.json"),
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: commandForAgentHook(claudeHook, process.platform) }] }],
        },
      }),
    );
    writeFileSync(
      join(codexHomeDirectory, "hooks.json"),
      JSON.stringify({
        hooks: {
          PostToolUse: [
            {
              matcher: CODEX_POST_TOOL_USE_MATCHER,
              hooks: [{ type: "command", command: commandForAgentHook(codexHook, process.platform) }],
            },
          ],
          Stop: [{ hooks: [{ type: "command", command: commandForAgentHook(codexHook, process.platform) }] }],
        },
      }),
    );
    writeFileSync(join(codexHomeDirectory, "config.toml"), "[features]\ncodex_hooks = false\n");

    expect(inspectGlobalHooks(homeDirectory, repositoryRoot, codexHomeDirectory, claudeConfigDirectory)).toEqual({
      claudeConfigured: true,
      codexConfigured: true,
      codexLegacyMatcher: false,
      codexSegmentStartConfigured: false,
      claudeCompactionConfigured: false,
      codexCompactionConfigured: false,
      claudeStartGuardConfigured: false,
      codexStartGuardConfigured: false,
      codexHooksFeature: "disabled",
    });
  });

  it("detects missing, current, and stale user-scope skill copies by raw content hash", () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const repositoryRoot = join(directory, "repository");
    const codexHomeDirectory = join(directory, "custom-codex");
    const claudeConfigDirectory = join(directory, "custom-claude");
    const sourcePath = join(repositoryRoot, ".agents", "skills", "work-intelligence", "SKILL.md");
    const source = Buffer.from("<!-- Work Intelligence skill version: 0.1.0 -->\nCanonical bytes\n", "utf8");
    mkdirSync(join(repositoryRoot, ".agents", "skills", "work-intelligence"), { recursive: true });
    writeFileSync(sourcePath, source);

    expect(
      inspectAgentSkillCopies(homeDirectory, repositoryRoot, codexHomeDirectory, claudeConfigDirectory),
    ).toMatchObject([
      { componentId: "codexSkill", state: "missing" },
      { componentId: "codexLegacySkill", state: "missing" },
      { componentId: "claudeSkill", state: "missing" },
    ]);
    const codexSkill = join(homeDirectory, ".agents", "skills", "work-intelligence", "SKILL.md");
    const codexLegacySkill = join(codexHomeDirectory, "skills", "work-intelligence", "SKILL.md");
    const claudeSkill = join(claudeConfigDirectory, "skills", "work-intelligence", "SKILL.md");
    mkdirSync(join(homeDirectory, ".agents", "skills", "work-intelligence"), { recursive: true });
    mkdirSync(join(codexHomeDirectory, "skills", "work-intelligence"), { recursive: true });
    mkdirSync(join(claudeConfigDirectory, "skills", "work-intelligence"), { recursive: true });
    writeFileSync(codexSkill, source);
    writeFileSync(codexLegacySkill, source);
    writeFileSync(claudeSkill, Buffer.from(source.toString("utf8").replace("Canonical", "Modified"), "utf8"));

    expect(
      inspectAgentSkillCopies(homeDirectory, repositoryRoot, codexHomeDirectory, claudeConfigDirectory),
    ).toMatchObject([
      { componentId: "codexSkill", state: "current" },
      { componentId: "codexLegacySkill", state: "current" },
      { componentId: "claudeSkill", state: "stale" },
    ]);
  });

  it("shares read-only Agent diagnostics without changing isolated settings", () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const repositoryRoot = join(directory, "repository");
    const codexHomeDirectory = join(homeDirectory, ".codex");
    const claudeConfigDirectory = join(homeDirectory, ".claude");
    const skill = Buffer.from("<!-- Work Intelligence skill version: 0.1.0 -->\nCanonical skill\n", "utf8");
    const skillPaths = [
      join(homeDirectory, ".agents", "skills", "work-intelligence", "SKILL.md"),
      join(codexHomeDirectory, "skills", "work-intelligence", "SKILL.md"),
      join(claudeConfigDirectory, "skills", "work-intelligence", "SKILL.md"),
    ];
    const claudeHook = resolve(repositoryRoot, "apps/mcp/dist/finalize-reminder.js");
    const codexHook = resolve(repositoryRoot, "apps/mcp/dist/codex-finalize-reminder.js");
    const configPaths = [
      join(claudeConfigDirectory, ".claude.json"),
      join(codexHomeDirectory, "config.toml"),
      join(codexHomeDirectory, "hooks.json"),
      join(claudeConfigDirectory, "settings.json"),
    ];
    mkdirSync(join(repositoryRoot, ".agents", "skills", "work-intelligence"), { recursive: true });
    mkdirSync(join(repositoryRoot, "apps/mcp/dist"), { recursive: true });
    mkdirSync(join(homeDirectory, ".agents", "skills", "work-intelligence"), { recursive: true });
    mkdirSync(join(codexHomeDirectory, "skills", "work-intelligence"), { recursive: true });
    mkdirSync(join(claudeConfigDirectory, "skills", "work-intelligence"), { recursive: true });
    writeFileSync(join(repositoryRoot, ".agents", "skills", "work-intelligence", "SKILL.md"), skill);
    for (const path of skillPaths) writeFileSync(path, skill);
    writeFileSync(claudeHook, "// fixture\n");
    writeFileSync(codexHook, "// fixture\n");
    mkdirSync(codexHomeDirectory, { recursive: true });
    mkdirSync(claudeConfigDirectory, { recursive: true });
    const launcherPath = join(repositoryRoot, "apps/mcp/dist/launcher.js");
    writeFileSync(launcherPath, "// fixture\n");
    writeFileSync(
      join(claudeConfigDirectory, ".claude.json"),
      JSON.stringify({ mcpServers: { "work-intelligence": { command: "node", args: [launcherPath] } } }),
    );
    writeFileSync(
      join(codexHomeDirectory, "config.toml"),
      `[mcp_servers.work-intelligence]\ncommand = "node"\nargs = [${JSON.stringify(launcherPath)}]\n`,
    );
    writeFileSync(
      join(codexHomeDirectory, "hooks.json"),
      JSON.stringify({
        hooks: {
          PostToolUse: [
            {
              matcher: CODEX_POST_TOOL_USE_MATCHER,
              hooks: [{ type: "command", command: commandForAgentHook(codexHook, process.platform) }],
            },
          ],
          Stop: [{ hooks: [{ type: "command", command: commandForAgentHook(codexHook, process.platform) }] }],
        },
      }),
    );
    writeFileSync(
      join(claudeConfigDirectory, "settings.json"),
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: commandForAgentHook(claudeHook, process.platform) }] }],
        },
      }),
    );
    const before = [...configPaths, ...skillPaths].map((path) => readFileSync(path));

    expect(
      inspectAgentConnections({
        homeDirectory,
        repositoryRoot,
        environment: { HOME: homeDirectory, CODEX_HOME: codexHomeDirectory, CLAUDE_CONFIG_DIR: claudeConfigDirectory },
      }),
    ).toEqual({
      codex: {
        mcpRegistered: "registered",
        mcpSource: "checkout",
        canonicalSkill: "current",
        legacySkill: "current",
        hook: "installed",
        hookSource: "checkout",
        hookEvents: [
          { event: "Stop", matcher: null, required: true, state: "installed", source: "checkout" },
          {
            event: "PostToolUse",
            matcher: CODEX_POST_TOOL_USE_MATCHER,
            required: true,
            state: "installed",
            source: "checkout",
          },
          { event: "UserPromptSubmit", matcher: null, required: false, state: "missing", source: null },
          { event: "SessionStart", matcher: "compact", required: false, state: "missing", source: null },
          {
            event: "PreToolUse",
            matcher: CODEX_PRE_TOOL_USE_MATCHER,
            required: false,
            state: "missing",
            source: null,
          },
        ],
      },
      claudeCode: {
        mcpRegistered: "registered",
        mcpSource: "checkout",
        skill: "current",
        hook: "installed",
        hookSource: "checkout",
        hookEvents: [
          { event: "Stop", matcher: null, required: true, state: "installed", source: "checkout" },
          { event: "PreCompact", matcher: null, required: false, state: "missing", source: null },
          { event: "SessionStart", matcher: "compact", required: false, state: "missing", source: null },
          {
            event: "PreToolUse",
            matcher: CLAUDE_PRE_TOOL_USE_MATCHER,
            required: false,
            state: "missing",
            source: null,
          },
        ],
      },
    });
    expect([...configPaths, ...skillPaths].map((path) => readFileSync(path))).toEqual(before);

    const legacyHooks = JSON.parse(readFileSync(join(codexHomeDirectory, "hooks.json"), "utf8")) as {
      hooks: { PostToolUse: Array<Record<string, unknown>> };
    };
    legacyHooks.hooks.PostToolUse[0]!.matcher = LEGACY_CODEX_POST_TOOL_USE_MATCHER;
    writeFileSync(join(codexHomeDirectory, "hooks.json"), JSON.stringify(legacyHooks));
    expect(
      inspectAgentConnections({
        homeDirectory,
        repositoryRoot,
        environment: { HOME: homeDirectory, CODEX_HOME: codexHomeDirectory, CLAUDE_CONFIG_DIR: claudeConfigDirectory },
      }).codex.hook,
    ).toBe("stale");

    legacyHooks.hooks.PostToolUse[0]!.matcher = "^apply_patch$";
    writeFileSync(join(codexHomeDirectory, "hooks.json"), JSON.stringify(legacyHooks));
    expect(
      inspectAgentConnections({
        homeDirectory,
        repositoryRoot,
        environment: { HOME: homeDirectory, CODEX_HOME: codexHomeDirectory, CLAUDE_CONFIG_DIR: claudeConfigDirectory },
      }).codex.hook,
    ).toBe("missing");
  });

  it("reads the Claude MCP entry from the file Claude Code reads with CLAUDE_CONFIG_DIR set", () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const custom = join(directory, "claude-config");
    mkdirSync(homeDirectory, { recursive: true });
    mkdirSync(custom, { recursive: true });
    const entry = JSON.stringify({ mcpServers: { "work-intelligence": { command: "foo" } } });
    const registered = () =>
      inspectAgentConnections({
        homeDirectory,
        repositoryRoot: directory,
        environment: { HOME: homeDirectory, CLAUDE_CONFIG_DIR: custom },
      }).claudeCode.mcpRegistered;

    writeFileSync(join(homeDirectory, ".claude.json"), entry);
    expect(registered()).toBe("missing");
    writeFileSync(join(custom, ".claude.json"), entry);
    expect(registered()).toBe("other");
  });

  it("reports a registration that runs the server entry point directly, which needs a reconnect after builds", async () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const repositoryRoot = join(directory, "repository");
    const codexHomeDirectory = join(homeDirectory, ".codex");
    const claudeConfigDirectory = join(homeDirectory, ".claude");
    mkdirSync(join(repositoryRoot, "apps/mcp/dist"), { recursive: true });
    mkdirSync(codexHomeDirectory, { recursive: true });
    mkdirSync(claudeConfigDirectory, { recursive: true });
    const serverPath = join(repositoryRoot, "apps/mcp/dist/index.js");
    const launcherPath = join(repositoryRoot, "apps/mcp/dist/launcher.js");
    writeFileSync(
      join(claudeConfigDirectory, ".claude.json"),
      JSON.stringify({ mcpServers: { "work-intelligence": { command: "node", args: [serverPath] } } }),
    );
    writeFileSync(launcherPath, "// fixture\n");
    writeFileSync(serverPath, "// fixture\n");
    writeFileSync(
      join(codexHomeDirectory, "config.toml"),
      `[mcp_servers.work-intelligence]\ncommand = "node"\nargs = [${JSON.stringify(launcherPath)}]\n`,
    );
    const environment = {
      HOME: homeDirectory,
      CODEX_HOME: codexHomeDirectory,
      CLAUDE_CONFIG_DIR: claudeConfigDirectory,
      WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite"),
      WORK_INTELLIGENCE_PORT: "65533",
    };
    const connections = inspectAgentConnections({ homeDirectory, repositoryRoot, environment });
    expect(connections.claudeCode.mcpRegistered).toBe("direct");
    expect(connections.codex.mcpRegistered).toBe("registered");

    const findings = await collectDoctorFindings({ homeDirectory, repositoryRoot, environment });
    expect(findings.find((finding) => finding.title === "Claude MCP")).toMatchObject({
      severity: "warning",
      detail: expect.stringContaining("每次 pnpm build 後都要重新連線"),
      recommendation: expect.stringContaining("pnpm setup:agents"),
    });
    expect(findings.find((finding) => finding.title === "Codex MCP")).toMatchObject({ severity: "ok" });
  });

  it("reports missing compaction hooks next to an installed save reminder without downgrading it", async () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const repositoryRoot = join(directory, "repository");
    const codexHomeDirectory = join(homeDirectory, ".codex");
    const claudeConfigDirectory = join(homeDirectory, ".claude");
    const claudeHook = resolve(repositoryRoot, "apps/mcp/dist/finalize-reminder.js");
    const codexHook = resolve(repositoryRoot, "apps/mcp/dist/codex-finalize-reminder.js");
    mkdirSync(join(repositoryRoot, "apps/mcp/dist"), { recursive: true });
    mkdirSync(codexHomeDirectory, { recursive: true });
    mkdirSync(claudeConfigDirectory, { recursive: true });
    writeFileSync(claudeHook, "// fixture\n");
    writeFileSync(codexHook, "// fixture\n");
    const claudeHandler = [{ type: "command", command: commandForAgentHook(claudeHook, process.platform) }];
    const codexHandler = [{ type: "command", command: commandForAgentHook(codexHook, process.platform) }];
    const claudeHooks: Record<string, unknown> = { Stop: [{ hooks: claudeHandler }] };
    const codexHooks: Record<string, unknown> = {
      PostToolUse: [{ matcher: CODEX_POST_TOOL_USE_MATCHER, hooks: codexHandler }],
      Stop: [{ hooks: codexHandler }],
      UserPromptSubmit: [{ hooks: codexHandler }],
    };
    const write = () => {
      writeFileSync(join(claudeConfigDirectory, "settings.json"), JSON.stringify({ hooks: claudeHooks }));
      writeFileSync(join(codexHomeDirectory, "hooks.json"), JSON.stringify({ hooks: codexHooks }));
    };
    const doctorOptions = {
      homeDirectory,
      repositoryRoot,
      environment: {
        HOME: homeDirectory,
        CODEX_HOME: codexHomeDirectory,
        CLAUDE_CONFIG_DIR: claudeConfigDirectory,
        WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite"),
        WORK_INTELLIGENCE_PORT: "65533",
      },
    };
    write();

    let findings = await collectDoctorFindings(doctorOptions);
    expect(findings.find((finding) => finding.title === "Claude 全域 hook")).toMatchObject({
      severity: "ok",
      detail: expect.stringContaining("未設定 PreCompact 與 SessionStart（compact）hook"),
      recommendation: expect.stringContaining("setup:agents"),
    });
    expect(findings.find((finding) => finding.title === "Codex 全域 hook")).toMatchObject({
      severity: "ok",
      detail: expect.stringContaining("未設定壓縮後提醒的 SessionStart（compact）hook"),
      recommendation: expect.stringContaining("setup:agents"),
    });

    expect(findings.find((finding) => finding.title === "Codex 全域 hook")?.detail).toContain("未設定 PreToolUse hook");
    claudeHooks.PreCompact = [{ hooks: claudeHandler }];
    claudeHooks.SessionStart = [{ matcher: "compact", hooks: claudeHandler }];
    codexHooks.SessionStart = [{ matcher: "compact", hooks: codexHandler }];
    write();

    findings = await collectDoctorFindings(doctorOptions);
    expect(findings.find((finding) => finding.title === "Claude 全域 hook")).toMatchObject({
      severity: "ok",
      detail: expect.stringContaining("未設定 PreToolUse hook（保存前提示開始時間）"),
      recommendation:
        "執行 pnpm setup:agents，預覽後確認即可補上 PreToolUse hook（保存前提示開始時間），或更新 plugin。",
    });
    expect(findings.find((finding) => finding.title === "Codex 全域 hook")).toMatchObject({
      severity: "ok",
      detail: expect.stringContaining("未設定 PreToolUse hook（保存前提示開始時間）"),
      recommendation:
        "執行 pnpm setup:agents 補上缺少的選用 hook；之後在 Codex 執行 /hooks，檢視並信任 Work Intelligence hooks。",
    });

    claudeHooks.PreToolUse = [
      { matcher: "^mcp__.*(work_finalize_session|work_write_idempotent)$", hooks: claudeHandler },
    ];
    codexHooks.PreToolUse = [{ matcher: "^.*(work_finalize_session|work_write_idempotent)$", hooks: codexHandler }];
    write();
    findings = await collectDoctorFindings(doctorOptions);
    expect(findings.find((finding) => finding.title === "Claude 全域 hook")).toMatchObject({
      detail: expect.stringContaining("Stop、PreCompact 與 SessionStart（compact）hook 已設定"),
      recommendation: "在 Claude Code 工作階段確認 Stop hook 執行與提醒結果。",
    });
    expect(findings.find((finding) => finding.title === "Codex 全域 hook")).toMatchObject({
      severity: "ok",
      detail:
        "PostToolUse、Stop 與 UserPromptSubmit hook 已設定；Codex 仍需在 /hooks 審查並信任，doctor 沒有執行 hook。",
      recommendation: expect.stringContaining("/hooks"),
    });
  });

  describe("hook statuses of the Web view", () => {
    function agentHome() {
      const directory = temporaryDirectory();
      const homeDirectory = join(directory, "home");
      const repositoryRoot = join(directory, "repository");
      const codexHomeDirectory = join(homeDirectory, ".codex");
      const claudeConfigDirectory = join(homeDirectory, ".claude");
      mkdirSync(join(repositoryRoot, "apps/mcp/dist"), { recursive: true });
      mkdirSync(codexHomeDirectory, { recursive: true });
      mkdirSync(claudeConfigDirectory, { recursive: true });
      const environment = {
        HOME: homeDirectory,
        CODEX_HOME: codexHomeDirectory,
        CLAUDE_CONFIG_DIR: claudeConfigDirectory,
        WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite"),
        WORK_INTELLIGENCE_PORT: "65533",
      };
      return { directory, homeDirectory, repositoryRoot, codexHomeDirectory, claudeConfigDirectory, environment };
    }

    function onWindows<T>(body: () => T): T {
      const original = Object.getOwnPropertyDescriptor(process, "platform");
      Object.defineProperty(process, "platform", { value: "win32" });
      try {
        return body();
      } finally {
        if (original) Object.defineProperty(process, "platform", original);
      }
    }

    it("tells the user to apply again for a Windows Claude Code hook in the old form", async () => {
      const home = agentHome();
      writeFileSync(
        join(home.claudeConfigDirectory, "settings.json"),
        JSON.stringify({
          hooks: {
            Stop: [
              {
                hooks: [
                  {
                    type: "command",
                    command: String.raw`"C:\bin\work-intelligence-launcher.cmd" claude-finalize-reminder`,
                  },
                ],
              },
            ],
          },
        }),
      );

      const original = Object.getOwnPropertyDescriptor(process, "platform")!;
      Object.defineProperty(process, "platform", { ...original, value: "win32" });
      try {
        const findings = await collectDoctorFindings(home);
        const claude = findings.find((finding) => finding.title === "Claude 全域 hook");
        expect(claude?.detail).toContain("指令格式已過期");
        // One way out, in the App: neither alternative the other reasons offer rewrites this form.
        expect(claude?.recommendation).toContain("預覽並套用");
        expect(claude?.recommendation).not.toContain("setup:agents");
        expect(claude?.recommendation).not.toContain("改由桌面 App 管理");
      } finally {
        Object.defineProperty(process, "platform", original);
      }
    });

    it("reads unquoted Windows hook commands on win32 instead of dropping their backslashes", () => {
      const home = agentHome();
      const claudeCommands = [
        String.raw`node C:\repo\apps\mcp\dist\finalize-reminder.js`,
        String.raw`C:\nodejs\node.exe "C:\repo\apps\mcp\dist\finalize-reminder.js"`,
        "${PPID+true}\n${PPID+exit}\n& " +
          String.raw`C:\Users\me\bin\work-intelligence-launcher.cmd claude-finalize-reminder` +
          "; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }",
      ];
      for (const command of claudeCommands) {
        writeFileSync(
          join(home.claudeConfigDirectory, "settings.json"),
          JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", shell: "powershell", command }] }] } }),
        );
        const stop = onWindows(() => inspectAgentConnections(home).claudeCode.hookEvents?.[0]);
        expect(stop, command).toMatchObject({ event: "Stop", state: "stale" });
        expect(stop?.reason === "script-missing" || stop?.reason === "shim-differs").toBe(true);
      }
    });

    it("reports every Codex hook event unknown when the hooks switch cannot be read", () => {
      const home = agentHome();
      const codexHook = resolve(home.repositoryRoot, "apps/mcp/dist/codex-finalize-reminder.js");
      writeFileSync(codexHook, "// fixture\n");
      const handler = [{ type: "command", command: commandForAgentHook(codexHook, process.platform) }];
      writeFileSync(
        join(home.codexHomeDirectory, "hooks.json"),
        JSON.stringify({
          hooks: {
            Stop: [{ hooks: handler }],
            PostToolUse: [{ matcher: CODEX_POST_TOOL_USE_MATCHER, hooks: handler }],
          },
        }),
      );
      expect(inspectAgentConnections(home).codex.hook).toBe("installed");
      writeFileSync(join(home.codexHomeDirectory, "config.toml"), '[features]\nhooks = "maybe"\n');
      const { codex } = inspectAgentConnections(home);
      expect(codex.hook).toBe("unknown");
      expect(codex.hookSource).toBeNull();
      expect(codex.hookEvents?.length).toBeGreaterThan(0);
      expect(codex.hookEvents?.every((event) => event.state === "unknown" && event.source === null)).toBe(true);
    });

    it("does not count a stale entry as a configured optional hook", () => {
      const home = agentHome();
      const claudeHook = resolve(home.repositoryRoot, "apps/mcp/dist/finalize-reminder.js");
      const handler = [{ type: "command", command: commandForAgentHook(claudeHook, process.platform) }];
      writeFileSync(
        join(home.claudeConfigDirectory, "settings.json"),
        JSON.stringify({
          hooks: {
            Stop: [{ hooks: handler }],
            PreCompact: [{ hooks: handler }],
            SessionStart: [{ matcher: "compact", hooks: handler }],
            PreToolUse: [{ matcher: CLAUDE_PRE_TOOL_USE_MATCHER, hooks: handler }],
          },
        }),
      );
      expect(inspectGlobalHooks(home.homeDirectory, home.repositoryRoot)).toMatchObject({
        claudeConfigured: false,
        claudeCompactionConfigured: false,
        claudeStartGuardConfigured: false,
      });
      writeFileSync(claudeHook, "// fixture\n");
      expect(inspectGlobalHooks(home.homeDirectory, home.repositoryRoot)).toMatchObject({
        claudeConfigured: true,
        claudeCompactionConfigured: true,
        claudeStartGuardConfigured: true,
      });
    });

    it("asks to remove the plugin and set up again, never to edit the global hooks", async () => {
      const home = agentHome();
      const shim = join(home.directory, "app", "bin", "work-intelligence-launcher");
      const script = resolve(home.repositoryRoot, "apps/mcp/dist/codex-finalize-reminder.js");
      mkdirSync(join(shim, ".."), { recursive: true });
      writeFileSync(shim, "#!/bin/sh\n");
      writeFileSync(script, "// fixture\n");
      writeFileSync(
        join(home.codexHomeDirectory, "config.toml"),
        '[plugins."work-intelligence@fixture"]\nenabled = true\n',
      );
      const recommendationFor = async (command: string): Promise<string | undefined> => {
        const handler = [{ type: "command", command }];
        writeFileSync(
          join(home.codexHomeDirectory, "hooks.json"),
          JSON.stringify({
            hooks: {
              Stop: [{ hooks: handler }],
              PostToolUse: [{ matcher: CODEX_POST_TOOL_USE_MATCHER, hooks: handler }],
            },
          }),
        );
        const findings = await collectDoctorFindings(home);
        return findings.find((finding) => finding.title === "Codex plugin")?.recommendation;
      };
      for (const command of [
        commandForLauncherHook(shim, "codex-finalize-reminder", "codex", process.platform).command,
        commandForAgentHook(script, process.platform),
      ]) {
        const recommendation = await recommendationFor(command);
        expect(recommendation).toContain("codex plugin remove work-intelligence@fixture");
        expect(recommendation).not.toContain("codex-finalize-reminder.js");
        // What the plugin was the only one to provide still has to be set up, so the fix says so here too.
        expect(recommendation).toContain("setup:agents");
      }
    });
  });

  it("distinguishes absent and unreadable Agent configs in Doctor findings without rewriting them", async () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const repositoryRoot = join(directory, "repository");
    const codexHomeDirectory = join(homeDirectory, ".codex");
    const claudeConfigDirectory = join(homeDirectory, ".claude");
    const codexConfigPath = join(codexHomeDirectory, "config.toml");
    const claudeMcpPath = join(claudeConfigDirectory, ".claude.json");
    const codexHooksPath = join(codexHomeDirectory, "hooks.json");
    const claudeSettingsPath = join(claudeConfigDirectory, "settings.json");
    mkdirSync(join(repositoryRoot, "apps/mcp/dist"), { recursive: true });
    mkdirSync(codexHomeDirectory, { recursive: true });
    mkdirSync(claudeConfigDirectory, { recursive: true });
    writeFileSync(join(repositoryRoot, "apps/mcp/dist/codex-finalize-reminder.js"), "// fixture\n");
    writeFileSync(join(repositoryRoot, "apps/mcp/dist/finalize-reminder.js"), "// fixture\n");
    const options = {
      homeDirectory,
      repositoryRoot,
      environment: { HOME: homeDirectory, CODEX_HOME: codexHomeDirectory, CLAUDE_CONFIG_DIR: claudeConfigDirectory },
    };
    const doctorOptions = {
      ...options,
      environment: {
        ...options.environment,
        WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite"),
        WORK_INTELLIGENCE_PORT: "65533",
      },
    };

    expect(inspectAgentConnections(options)).toMatchObject({
      codex: { mcpRegistered: "missing", hook: "missing" },
      claudeCode: { mcpRegistered: "missing", hook: "missing" },
    });
    const missingFindings = await collectDoctorFindings(doctorOptions);
    expect(missingFindings.find((finding) => finding.title === "Claude MCP")?.detail).toContain("未找到");
    expect(missingFindings.find((finding) => finding.title === "Codex MCP")?.detail).toContain("未找到");
    expect(missingFindings.find((finding) => finding.title === "Claude 全域 hook")?.detail).toContain("沒有指向");
    expect(missingFindings.find((finding) => finding.title === "Codex 全域 hook")?.detail).toContain("未同時設定");

    writeFileSync(claudeMcpPath, "{ malformed json");
    mkdirSync(codexConfigPath);
    mkdirSync(codexHooksPath);
    mkdirSync(claudeSettingsPath);
    const before = readFileSync(claudeMcpPath);

    expect(inspectAgentConnections(options)).toMatchObject({
      codex: { mcpRegistered: "unknown", hook: "unknown" },
      claudeCode: { mcpRegistered: "unknown", hook: "unknown" },
    });
    const unknownFindings = await collectDoctorFindings(doctorOptions);
    expect(unknownFindings.find((finding) => finding.title === "Claude MCP")).toMatchObject({
      severity: "warning",
      detail: expect.stringContaining("無法判定"),
      recommendation: expect.stringContaining("可讀"),
    });
    expect(unknownFindings.find((finding) => finding.title === "Codex MCP")).toMatchObject({
      severity: "warning",
      detail: expect.stringContaining("無法判定"),
      recommendation: expect.stringContaining("可讀"),
    });
    expect(unknownFindings.find((finding) => finding.title === "Claude 全域 hook")).toMatchObject({
      severity: "warning",
      detail: expect.stringContaining("無法判定"),
      recommendation: expect.stringContaining("可讀"),
    });
    expect(unknownFindings.find((finding) => finding.title === "Codex 全域 hook")).toMatchObject({
      severity: "warning",
      detail: expect.stringContaining("無法判定"),
      recommendation: expect.stringContaining("可讀"),
    });

    rmSync(codexConfigPath, { recursive: true });
    writeFileSync(codexConfigPath, "[features]\nhooks = true\n");
    expect(inspectAgentConnections(options)).toMatchObject({
      codex: { mcpRegistered: "missing", hook: "unknown" },
      claudeCode: { mcpRegistered: "unknown", hook: "unknown" },
    });
    const mixedFindings = await collectDoctorFindings(doctorOptions);
    expect(mixedFindings.find((finding) => finding.title === "Codex MCP")?.detail).toContain("未找到");
    expect(mixedFindings.find((finding) => finding.title === "Codex 全域 hook")?.detail).toContain("無法判定");
    expect(readFileSync(claudeMcpPath)).toEqual(before);
    expect(readFileSync(codexConfigPath, "utf8")).toBe("[features]\nhooks = true\n");
  });

  it("reports malformed Codex TOML as unknown without changing config bytes", async () => {
    const directory = temporaryDirectory();
    const homeDirectory = join(directory, "home");
    const repositoryRoot = join(directory, "repository");
    const codexHomeDirectory = join(homeDirectory, ".codex");
    const claudeConfigDirectory = join(homeDirectory, ".claude");
    const codexConfigPath = join(codexHomeDirectory, "config.toml");
    const codexHooksPath = join(codexHomeDirectory, "hooks.json");
    const codexHookPath = join(repositoryRoot, "apps/mcp/dist/codex-finalize-reminder.js");
    mkdirSync(codexHomeDirectory, { recursive: true });
    mkdirSync(claudeConfigDirectory, { recursive: true });
    mkdirSync(join(repositoryRoot, "apps/mcp/dist"), { recursive: true });
    writeFileSync(codexHookPath, "// fixture\n");
    writeFileSync(
      codexHooksPath,
      JSON.stringify({
        hooks: {
          PostToolUse: [
            {
              matcher: CODEX_POST_TOOL_USE_MATCHER,
              hooks: [{ type: "command", command: commandForAgentHook(codexHookPath, process.platform) }],
            },
          ],
          Stop: [{ hooks: [{ type: "command", command: commandForAgentHook(codexHookPath, process.platform) }] }],
        },
      }),
    );
    const hooksBefore = readFileSync(codexHooksPath);
    const options = {
      homeDirectory,
      repositoryRoot,
      environment: { HOME: homeDirectory, CODEX_HOME: codexHomeDirectory, CLAUDE_CONFIG_DIR: claudeConfigDirectory },
    };
    const doctorOptions = {
      ...options,
      environment: {
        ...options.environment,
        WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite"),
        WORK_INTELLIGENCE_PORT: "65533",
      },
    };
    const malformedConfigs = [
      '[mcp_servers.work-intelligence]\ncommand = "unterminated',
      'setting = "unterminated\n[mcp_servers.work-intelligence]\ncommand = "node"\n',
      '[mcp_servers.work-intelligence]\ncommand = "node"\n[features]\nhooks = "unterminated',
      '[mcp_servers.work-intelligence]\nargs = ["node" # EOF comment',
    ];

    for (const configText of malformedConfigs) {
      writeFileSync(codexConfigPath, configText);
      const before = readFileSync(codexConfigPath);

      expect(inspectAgentConnections(options)).toMatchObject({
        codex: { mcpRegistered: "unknown", hook: "unknown" },
      });
      const findings = await collectDoctorFindings(doctorOptions);
      expect(findings.find((finding) => finding.title === "Codex MCP")).toMatchObject({
        severity: "warning",
        detail: expect.stringContaining("無法判定"),
        recommendation: expect.stringContaining("格式有效"),
      });
      expect(findings.find((finding) => finding.title === "Codex 全域 hook")).toMatchObject({
        severity: "warning",
        detail: expect.stringContaining("無法判定"),
      });
      expect(readFileSync(codexConfigPath)).toEqual(before);
      expect(readFileSync(codexHooksPath)).toEqual(hooksBefore);
    }
  });

  describe("hooks and MCP entries written by the desktop App or by a checkout", () => {
    function agentHome() {
      const directory = temporaryDirectory();
      const homeDirectory = join(directory, "home");
      const repositoryRoot = join(directory, "app resources");
      const codexHomeDirectory = join(homeDirectory, ".codex");
      const claudeConfigDirectory = join(homeDirectory, ".claude");
      mkdirSync(join(repositoryRoot, "apps/mcp/dist"), { recursive: true });
      mkdirSync(codexHomeDirectory, { recursive: true });
      mkdirSync(claudeConfigDirectory, { recursive: true });
      const shim = join(directory, "App Data", "runtime", "bin", "work-intelligence-launcher");
      mkdirSync(join(shim, ".."), { recursive: true });
      writeFileSync(shim, "#!/bin/sh\n");
      const environment = {
        HOME: homeDirectory,
        CODEX_HOME: codexHomeDirectory,
        CLAUDE_CONFIG_DIR: claudeConfigDirectory,
        WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite"),
        WORK_INTELLIGENCE_PORT: "65533",
      };
      const writeClaude = (settings: unknown) =>
        writeFileSync(join(claudeConfigDirectory, "settings.json"), JSON.stringify(settings));
      const writeCodexHooks = (hooks: unknown) =>
        writeFileSync(join(codexHomeDirectory, "hooks.json"), JSON.stringify(hooks));
      return {
        directory,
        homeDirectory,
        repositoryRoot,
        codexHomeDirectory,
        shim,
        environment,
        writeClaude,
        writeCodexHooks,
        options: { homeDirectory, repositoryRoot, environment },
      };
    }

    function launcherHooks(shim: string, action: string, codex: boolean) {
      const handler = [commandForLauncherHook(shim, action, codex ? "codex" : "claude-code", process.platform)];
      return codex
        ? {
            hooks: {
              PostToolUse: [{ matcher: CODEX_POST_TOOL_USE_MATCHER, hooks: handler }],
              Stop: [{ hooks: handler }],
              UserPromptSubmit: [{ hooks: handler }],
              SessionStart: [{ matcher: "compact", hooks: handler }],
              PreToolUse: [{ matcher: CODEX_PRE_TOOL_USE_MATCHER, hooks: handler }],
            },
          }
        : {
            hooks: {
              Stop: [{ hooks: handler }],
              PreCompact: [{ hooks: handler }],
              SessionStart: [{ matcher: "compact", hooks: handler }],
              PreToolUse: [{ matcher: CLAUDE_PRE_TOOL_USE_MATCHER, hooks: handler }],
            },
          };
    }

    it("reads hooks installed in launcher form as installed by the App, for both Agents", async () => {
      const home = agentHome();
      home.writeClaude(launcherHooks(home.shim, "claude-finalize-reminder", false));
      home.writeCodexHooks(launcherHooks(home.shim, "codex-finalize-reminder", true));

      const connections = inspectAgentConnections(home.options);
      expect(connections.claudeCode).toMatchObject({ hook: "installed", hookSource: "app" });
      expect(connections.codex).toMatchObject({ hook: "installed", hookSource: "app" });
      expect(connections.claudeCode.hookEvents?.every((event) => event.state === "installed")).toBe(true);
      expect(connections.codex.hookEvents?.map((event) => [event.event, event.state, event.source])).toEqual([
        ["Stop", "installed", "app"],
        ["PostToolUse", "installed", "app"],
        ["UserPromptSubmit", "installed", "app"],
        ["SessionStart", "installed", "app"],
        ["PreToolUse", "installed", "app"],
      ]);

      const findings = await collectDoctorFindings(home.options);
      expect(findings.find((finding) => finding.title === "Claude 全域 hook")).toMatchObject({
        severity: "ok",
        detail: expect.stringContaining("桌面 App 的啟動器"),
      });
      expect(findings.find((finding) => finding.title === "Codex 全域 hook")).toMatchObject({ severity: "ok" });
    });

    it.each(["codex", "claudeCode"] as const)(
      "never shows %s's hooks as the App's while the discontinued plugin is still enabled",
      (agent) => {
        const home = agentHome();
        const claudeHooks = launcherHooks(home.shim, "claude-finalize-reminder", false);
        home.writeClaude(claudeHooks);
        home.writeCodexHooks(launcherHooks(home.shim, "codex-finalize-reminder", true));
        const before = inspectAgentConnections(home.options)[agent];
        expect([before.hook, before.hookSource]).toEqual(["installed", "app"]);

        if (agent === "codex") {
          writeFileSync(join(home.codexHomeDirectory, "config.toml"), '[plugins."work-intelligence@fixture"]\n');
        } else {
          home.writeClaude({ ...claudeHooks, enabledPlugins: { "work-intelligence@fixture": true } });
        }
        expect(inspectAgentConnections(home.options)[agent].hookSource).toBe("plugin");
      },
    );

    it("keeps a checkout hook that works installed when the App's resources are another checkout", async () => {
      const home = agentHome();
      const otherCheckout = join(home.directory, "my checkout", "apps/mcp/dist");
      mkdirSync(otherCheckout, { recursive: true });
      const claudeScript = join(otherCheckout, "finalize-reminder.js");
      const codexScript = join(otherCheckout, "codex-finalize-reminder.js");
      writeFileSync(claudeScript, "// fixture\n");
      writeFileSync(codexScript, "// fixture\n");
      const claudeHandler = [{ type: "command", command: commandForAgentHook(claudeScript, process.platform) }];
      const codexHandler = [{ type: "command", command: commandForAgentHook(codexScript, process.platform) }];
      home.writeClaude({ hooks: { Stop: [{ hooks: claudeHandler }] } });
      home.writeCodexHooks({
        hooks: {
          PostToolUse: [{ matcher: CODEX_POST_TOOL_USE_MATCHER, hooks: codexHandler }],
          Stop: [{ hooks: codexHandler }],
        },
      });

      const connections = inspectAgentConnections(home.options);
      expect(connections.claudeCode).toMatchObject({ hook: "installed", hookSource: "checkout" });
      expect(connections.codex).toMatchObject({ hook: "installed", hookSource: "checkout" });
      const findings = await collectDoctorFindings(home.options);
      expect(findings.find((finding) => finding.title === "Claude 全域 hook")?.severity).toBe("ok");
    });

    it("reports a checkout hook whose script is gone, and a launcher hook on another shim, as stale", async () => {
      const home = agentHome();
      const gone = join(home.directory, "moved checkout", "apps/mcp/dist/finalize-reminder.js");
      home.writeClaude({ hooks: { Stop: [{ hooks: [{ type: "command", command: commandForAgentHook(gone) }] }] } });
      const otherShim = join(home.directory, "uninstalled app", "bin", "work-intelligence-launcher");
      home.writeCodexHooks(launcherHooks(otherShim, "codex-finalize-reminder", true));

      const connections = inspectAgentConnections(home.options);
      expect(connections.claudeCode.hook).toBe("stale");
      expect(connections.claudeCode.hookEvents?.[0]).toMatchObject({ state: "stale", reason: "script-missing" });
      expect(connections.codex.hook).toBe("stale");
      expect(connections.codex.hookEvents?.[0]).toMatchObject({ state: "stale", reason: "shim-differs" });

      const findings = await collectDoctorFindings(home.options);
      expect(findings.find((finding) => finding.title === "Claude 全域 hook")).toMatchObject({
        severity: "warning",
        detail: expect.stringContaining("dist 腳本已不存在"),
        recommendation: expect.stringContaining("改由桌面 App 管理"),
      });
      expect(findings.find((finding) => finding.title === "Codex 全域 hook")).toMatchObject({
        severity: "warning",
        detail: expect.stringContaining("App 啟動器已不存在"),
      });
    });

    it("keeps other tools' hooks out of the way and reports Claude's disableAllHooks", async () => {
      const home = agentHome();
      const settings = launcherHooks(home.shim, "claude-finalize-reminder", false);
      (settings.hooks.Stop as unknown[]).unshift({ hooks: [{ type: "command", command: "notify-send done" }] });
      home.writeClaude(settings);
      expect(inspectAgentConnections(home.options).claudeCode.hook).toBe("installed");

      home.writeClaude({ ...settings, disableAllHooks: true });
      expect(inspectAgentConnections(home.options).claudeCode.hook).toBe("disabled");
      const findings = await collectDoctorFindings(home.options);
      expect(findings.find((finding) => finding.title === "Claude 全域 hook")).toMatchObject({
        severity: "warning",
        detail: expect.stringContaining("disableAllHooks"),
      });
    });

    it("counts the enabled Claude plugin as installed by the plugin", () => {
      const home = agentHome();
      home.writeClaude({ enabledPlugins: { "work-intelligence@fixture": true } });
      expect(inspectAgentConnections(home.options).claudeCode).toMatchObject({
        hook: "installed",
        hookSource: "plugin",
      });
    });

    it("tells the App's launcher and a working checkout from any other work-intelligence entry", async () => {
      const home = agentHome();
      const launcherPath = join(home.repositoryRoot, "apps/mcp/dist/launcher.js");
      writeFileSync(launcherPath, "// fixture\n");
      writeFileSync(
        join(home.homeDirectory, ".claude", ".claude.json"),
        JSON.stringify({ mcpServers: { "work-intelligence": { type: "stdio", command: home.shim, args: ["mcp"] } } }),
      );
      writeFileSync(
        join(home.codexHomeDirectory, "config.toml"),
        `[mcp_servers.work-intelligence]\ncommand = "pnpm"\nargs = ["--dir", ${JSON.stringify(home.repositoryRoot)}, "start:mcp"]\n`,
      );
      let connections = inspectAgentConnections(home.options);
      expect(connections.claudeCode).toMatchObject({ mcpRegistered: "registered", mcpSource: "app" });
      expect(connections.codex).toMatchObject({ mcpRegistered: "registered", mcpSource: "checkout" });

      writeFileSync(
        join(home.homeDirectory, ".claude", ".claude.json"),
        JSON.stringify({ mcpServers: { "work-intelligence": { command: "foo" } } }),
      );
      writeFileSync(join(home.codexHomeDirectory, "config.toml"), "[mcp_servers.work-intelligence]\ncommand = 'foo'\n");
      connections = inspectAgentConnections(home.options);
      expect(connections.claudeCode).toMatchObject({ mcpRegistered: "other", mcpSource: null });
      expect(connections.codex.mcpRegistered).toBe("other");

      const findings = await collectDoctorFindings(home.options);
      for (const title of ["Claude MCP", "Codex MCP"]) {
        expect(findings.find((finding) => finding.title === title)).toMatchObject({
          severity: "warning",
          detail: expect.stringContaining("已登錄，但指令不是 Work Intelligence"),
          recommendation: expect.stringContaining("改由桌面 App 管理"),
        });
      }
    });
  });
});

describe("pnpm requirement", () => {
  it("accepts the engines.pnpm minimum this repository declares as well as an exact packageManager pin", () => {
    expect(versionRequirementSatisfied("11.16.0", ">=11.16.0")).toBe(true);
    expect(versionRequirementSatisfied("11.28.3", ">=11.16.0")).toBe(true);
    expect(versionRequirementSatisfied("12.0.0", ">= 11.16.0")).toBe(true);
    expect(versionRequirementSatisfied("11.15.9", ">=11.16.0")).toBe(false);
    expect(versionRequirementSatisfied("10.30.0", ">=11.16.0")).toBe(false);
    expect(versionRequirementSatisfied("11.16.0", "11.16.0")).toBe(true);
    expect(versionRequirementSatisfied("11.17.0", "11.16.0")).toBe(false);
    expect(versionRequirementSatisfied(undefined, ">=11.16.0")).toBe(false);
    expect(versionRequirementSatisfied("11.16.0", "未知")).toBe(false);
    expect(versionRequirementSatisfied("11.16.0", ">=未知")).toBe(false);
  });
});

describe("the build files Doctor requires", () => {
  const sourceRoot = resolve(import.meta.dirname, "../..");

  it("list the library of every thin entry they list (RT6-L1)", () => {
    const required = new Set<string>(REQUIRED_DIST_FILES);
    for (const file of required) {
      const core = file.replace(/\.js$/, "-core.js");
      const coreSource = core.replace("/dist/", "/src/").replace(/\.js$/, ".ts");
      if (!file.endsWith("-core.js") && existsSync(resolve(sourceRoot, coreSource)))
        expect(required.has(core)).toBe(true);
    }
    expect(required.has("apps/server/dist/doctor-core.js")).toBe(true);
  });

  it("are all checked: a checkout with every one but a library reports that library", async () => {
    const directory = temporaryDirectory();
    const repositoryRoot = join(directory, "repository");
    const homeDirectory = join(directory, "home");
    mkdirSync(homeDirectory, { recursive: true });
    for (const file of [...REQUIRED_DIST_FILES, "apps/web/dist/assets/index.js", "apps/web/dist/assets/index.css"]) {
      mkdirSync(dirname(join(repositoryRoot, file)), { recursive: true });
      writeFileSync(join(repositoryRoot, file), "// fixture\n");
    }
    const options = {
      homeDirectory,
      repositoryRoot,
      environment: {
        HOME: homeDirectory,
        WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite"),
        WORK_INTELLIGENCE_PORT: "65533",
      },
    };
    const complete = (await collectDoctorFindings(options)).find((finding) => finding.title === "Build 檔案");
    expect(complete?.severity).toBe("ok");
    rmSync(join(repositoryRoot, "apps/server/dist/doctor-core.js"));
    const missing = (await collectDoctorFindings(options)).find((finding) => finding.title === "Build 檔案");
    expect(missing).toMatchObject({ severity: "warning", detail: expect.stringContaining("doctor-core.js") });
  });
});
