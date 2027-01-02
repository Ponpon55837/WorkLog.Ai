import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SystemAgentConnections } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { databaseUsage, runDatabaseCli, type DatabaseCliDependencies } from "../../apps/server/src/cli-core.js";
import { diagnoseDatabaseInUse } from "../../apps/server/src/database-busy-diagnosis.js";
import { collectDoctorFindings, formatDoctorFindings, nodeFinding } from "../../apps/server/src/doctor-core.js";
import { describeListenError } from "../../apps/server/src/listen-error.js";
import { runStandaloneCli, type StandaloneRuntime } from "../../apps/server/src/standalone-cli.js";
import { collectStartupHints } from "../../apps/server/src/startup-check.js";
import { trackUsage } from "../../apps/server/src/track-cli.js";
import {
  createUserServicePlan,
  formatUserServicePreview,
  formatUserServiceStatus,
  installUserServiceWithConfirmation,
  userServiceNodeProblem,
} from "../../apps/server/src/user-service.js";
import type { UserServiceStatus } from "../../packages/core/src/index.js";
import type { DisplayLanguage } from "../../scripts/entry/display-language.mjs";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const temporaryRoots: string[] = [];

export function removeCliScenarioRoots(): void {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
}

function temporaryRoot(): string {
  const root = makeTemporaryDirectory("wi-cli-language-");
  temporaryRoots.push(root);
  return root;
}

/** Paths, ids, times, sizes and Node.js versions differ from run to run; the sentences around them must not. */
function normalize(text: string, root: string): string {
  return text
    .replaceAll(root, "<TMP>")
    .replaceAll(process.cwd(), "<REPO>")
    .replaceAll(tmpdir(), "<OSTMP>")
    .replace(/\S*wi-test-isolation-[\w-]+/g, "<ISOLATED>")
    .replace(/(?<![\d.])(?!127\.)\d+\.\d+\.\d+(?![\d.])/g, "<V>")
    .replaceAll(process.versions.sqlite ?? "<no-sqlite>", "<SQLITE>")
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.-]+Z?/g, "<TIME>")
    .replace(/\d{8}T\d{6,}Z/g, "<STAMP>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<UUID>")
    .replace(/work-intelligence-[\w-]+\.(sqlite|json)/g, "work-intelligence-<NAME>.$1")
    .replace(/(\d+(\.\d+)?) (B|KiB|MiB|MB)\b/g, "<SIZE>")
    .replace(/\bschema v\d+/g, "schema <VERSION>");
}

const connections = (): SystemAgentConnections => ({
  codex: { mcpRegistered: "registered", canonicalSkill: "stale", legacySkill: "current", hook: "stale" },
  claudeCode: { mcpRegistered: "registered", skill: "current", hook: "installed" },
});

/** Every command line, diagnostic and service message the scenarios reach, as one transcript of the given language. */
export async function cliTranscript(language: DisplayLanguage): Promise<string> {
  const root = temporaryRoot();
  const output: string[] = [];
  const say = (title: string, ...lines: unknown[]): void => {
    output.push(`## ${title}`, ...lines.map((line) => normalize(String(line), root)));
  };

  const projectRoot = join(root, "project-a");
  const nested = join(projectRoot, "nested");
  const otherRoot = join(root, "project-b");
  for (const directory of [projectRoot, nested, otherRoot]) mkdirSync(directory, { recursive: true });
  const store = new WorkIntelligenceStore(join(root, "cli.sqlite"), { backup: { directory: join(root, "backups") } });
  const base: DatabaseCliDependencies = {
    language,
    withStore: (task) => task(store),
    backupLocation: { databasePath: join(root, "cli.sqlite"), backup: { directory: join(root, "backups") } },
    invocationDirectory: root,
    standalone: false,
  };
  const run = async (argv: string[], overrides: Partial<DatabaseCliDependencies> = {}): Promise<void> => {
    const lines: string[] = [];
    const code = await runDatabaseCli(argv, {
      ...base,
      log: (message) => lines.push(message),
      error: (message) => lines.push(`[stderr] ${message}`),
      ...overrides,
    });
    say(`cli ${normalize(argv.join(" "), root)} -> ${code}`, ...lines);
  };

  await run([]);
  await run(["--help"]);
  for (const command of ["maintain", "repair-instants", "redact", "backup", "backups", "export", "import", "restore"]) {
    await run([command, "--help"]);
  }
  await run(["track", "-h"]);
  await run(["usage", "-h"]);
  say("standalone help", databaseUsage(true, undefined, language), trackUsage(true, language));
  await run(["nope"]);
  await run(["backup", "--nope"]);
  await run(["backup", ""]);
  await run(["backups", "--delete"]);
  await run(["export", "--out", "-x"]);
  await run(["maintain", "extra"]);
  await run(["maintain"], {
    runMaintenance: () =>
      ({
        outcome: "database_maintained",
        backupFileName: "backup.sqlite",
        indexedSessions: 1,
        indexedKnowledge: 2,
        indexedChunks: 3,
        indexedPaths: 4,
      }) as never,
  });
  await run(["maintain"], {
    runMaintenance: () => {
      throw Object.assign(new Error("in use"), { code: "DATABASE_IN_USE" });
    },
    busyDiagnosis: {
      language,
      port: 3999,
      probeServer: async () => false,
      getMcpStatus: () => ({ activeProcesses: 0, monitoringAvailable: true }),
    },
  });

  await run(["repair-instants", "extra"]);
  await run(["repair-instants", "--as=2026-01-01"]);
  await run(["repair-instants", "--read=a", "--read=b"]);
  await run(["repair-instants", "--read=a"]);
  await run(["repair-instants", "--read-hex=zz", "--as=2026-01-01"]);
  const repaired = (result: object) => ({ runStoredTimeRepair: () => result as never });
  await run(
    ["repair-instants"],
    repaired({
      upgraded: true,
      rewritten: { "sessions.started_at": 2 },
      warnings: [
        { kind: "started_after_completed", sessionId: "s1", startedAt: "A", completedAt: "B" },
        { kind: "completed_before_created", sessionId: "s2", completedAt: "C", createdAt: "D" },
      ],
      remaining: [],
    }),
  );
  await run(["repair-instants"], repaired({ upgraded: false, warnings: [], remaining: [] }));

  const redacted = (result: object) => ({ runRedaction: () => result as never });
  const empty = { affectedSessions: 0, redactions: { byKind: {} } };
  await run(["redact", "--apply", "--dry-run"]);
  await run(["redact", "--all"]);
  await run(["redact", "--private-blocks"]);
  await run(["redact", "--private-blocks", "--project=a", "--project=b"]);
  await run(["redact"], redacted(empty));
  const full = {
    affectedSessions: 2,
    redactions: { byKind: { token: 3, password: 1 } },
    privateBlocks: [
      { sessionId: "s1", field: "sessions.notes", blocks: 1, rows: 1 },
      { recordId: "k1", field: "knowledge.body", blocks: 2, rows: 1 },
    ],
    lists: { followedItems: 2, followedRows: 1, listedBlocksKept: 1, unpairedTags: 1 },
  };
  await run(["redact", "--private-blocks", "--field=sessions.work_summary_json"], redacted(full));
  await run(["redact", "--private-blocks", "--all", "--apply"], redacted({ ...full, backupFileName: "before.sqlite" }));
  await run(["redact", "--apply"], redacted({ ...empty, backupFileName: "before.sqlite", fileRewritten: true }));
  await run(["redact", "--apply"], redacted({ ...empty, backupFileName: "before.sqlite", fileRewritten: false }));

  await run(["backup", "extra"]);
  await run(["backups"]);
  await run(["backup"]);
  await run(["backups"]);
  const [backup] = (await import("../../packages/storage/src/index.js")).databaseBackupList(join(root, "cli.sqlite"), {
    directory: join(root, "backups"),
  }).backups;
  await run(["backups", "--delete", "missing.sqlite"]);
  await run(["backups", "stray"]);
  await run(["backups", "--delete", backup!.fileName], { confirmBackupDeletion: async () => false });
  await run(["backups", "--delete", backup!.fileName]);
  await run(["backups", "--delete", backup!.fileName], { confirmBackupDeletion: async () => true });

  store.addProject("Alpha", projectRoot);
  await run(["export"]);
  await run(["export", "a", "b"]);
  await run(["export", "--all", "stray"]);
  await run(["export", "--all", "--project=Alpha"]);
  await run(["export", "--out=a.json", "--out=b.json"]);
  await run(["export", "--project=Nope"]);
  await run(["export", "--out=all.json"]);
  await run(["export", "snapshot.sqlite"]);

  await run(["import"]);
  await run(["import", "a", "b"]);
  await run(["import", "all.json", "--project=a", "--project=b"]);
  await run(["import", "all.json", "--strategy=other"]);
  await run(["import", "all.json", "--remap-root=bad"]);
  writeFileSync(join(root, "broken.json"), "{");
  await run(["import", "broken.json"]);
  await run(["import", "all.json", "--dry-run"]);
  await run(["import", "all.json"]);
  await run(["import", "all.json"], { confirmPortableImport: async () => false });
  await run(["import", "all.json"], { confirmPortableImport: async () => true });

  const counts = { projects: 1, sessions: 2, knowledge: 3 };
  const project = {
    id: "p1",
    name: "Gone",
    sourceRootPath: "/gone",
    rootPath: "/gone",
    deletedHere: { sessions: 2, knowledge: 1 },
  };
  const richPreview = {
    selectedProjects: [project, { id: "p2", name: "Here", sourceRootPath: projectRoot, rootPath: projectRoot }],
    additions: counts,
    skipped: counts,
    conflicts: counts,
    updates: counts,
    keptLocal: counts,
    renumbered: counts,
    replacedLocal: counts,
    strategy: "newer-wins",
    deletedAlone: { sessions: 1, work_events: 3 },
    notCarried: { report_summaries: 2 },
    conventionsWithdrawn: 1,
    conventionsBrought: 1,
    conventionsKeptLocal: 1,
    knowledgeForks: 1,
    knowledgeSessionCleared: 1,
    unreadableCells: 1,
    unreadableReplaced: 1,
    autoRemaps: [{ from: "/a", to: "/b", snapshots: 1 }],
    conflictGroups: (["path", "newer_content", "content", "unique", "dependency", "missing_parent"] as const).map(
      (category) => ({ category, table: "sessions", count: 1, reason: "reason", sampleIds: ["x", "y"] }),
    ),
  };
  const imported = (changed: boolean) => ({
    additions: counts,
    updates: counts,
    keptLocal: counts,
    skipped: counts,
    conflicts: counts,
    replacedLocal: {},
    changed,
    ...(changed ? { backupFileName: "import.sqlite" } : {}),
  });
  const fake = (changed: boolean): DatabaseCliDependencies["withStore"] =>
    ((task: (value: unknown) => unknown) =>
      task({
        previewProjectDataImport: () => richPreview,
        importProjectData: () => imported(changed),
      })) as never;
  for (const changed of [true, false]) {
    await run(["import", "all.json"], {
      withStore: fake(changed),
      confirmPortableImport: async () => true,
      chooseImportProjectLocation: async () => join(root, "not-a-folder"),
    });
  }
  await run(["restore"]);
  await run(["restore", "a", "b"]);
  await run(["restore", "a", "--remap-root="]);

  await run(["track"]);
  await run(["track", "a", "b"]);
  await run(["track", "a", "--name=x", "--name=y"]);
  await run(["track", "a", "--name= "]);
  await run(["track", "missing"]);
  await run(["track", "project-a"]);
  const outer = store.addProject("Outer", projectRoot);
  await run(["track", "project-a/nested"], { track: { isInteractive: () => false } });
  await run(["track", "project-b"], { track: { isInteractive: () => true, confirm: async () => false } });
  await run(["track", "project-b", "--yes"], { track: { port: 3999 } });
  await run(["track", "project-b"]);
  store.updateProject(outer.id, { status: "paused" });
  await run(["track", "project-a", "--name=Renamed"], {
    track: { isInteractive: () => true, confirm: async (question) => (say("question", question), true), port: 3999 },
  });

  await run(["usage", "extra"]);
  await run(["usage", "--since=1", "--since=2"]);
  await run(["usage", "--since=nope"]);
  await run(["usage", "--json", "--for-agent"]);
  await run(["usage", "--project=Nope"]);
  await run(["usage"], {
    withStore: ((task: (value: unknown) => unknown) => task({ listProjects: () => [] })) as never,
  });
  await run(["usage"], {
    withStore: (() => {
      throw new Error("boom");
    }) as never,
  });

  for (const code of ["EADDRINUSE", "EACCES", "OTHER"]) {
    say(`listen ${code}`, describeListenError({ code }, 3999, false, language));
  }
  say("startup hints", ...collectStartupHints({ inspectConnections: connections, standalone: false, language }));
  for (const [serverRunning, serviceState, mcp, platform] of [
    [true, "running", 2, "linux"],
    [true, "running", 0, "win32"],
    [true, undefined, -1, "linux"],
    [true, "stopped", 0, "linux"],
    [false, "stopped", 0, "linux"],
  ] as const) {
    say(
      `busy ${serverRunning} ${serviceState} ${mcp} ${platform}`,
      ...(await diagnoseDatabaseInUse(root, {
        language,
        port: 3999,
        platform,
        standalone: false,
        probeServer: async () => serverRunning,
        getMcpStatus: () => ({ activeProcesses: Math.max(mcp, 0), monitoringAvailable: mcp >= 0 }),
        getServiceStatus: () => {
          if (!serviceState) throw new Error("unknown");
          return { state: serviceState };
        },
      })),
    );
  }

  const runtime = (lines: string[]): StandaloneRuntime => ({
    log: (message) => lines.push(message),
    error: (message) => lines.push(`[stderr] ${message}`),
    start: async () => {
      throw new Error("boom");
    },
    startDesktop: async () => 0,
    mcp: async () => {},
    check: async () => 0,
    database: async () => 0,
    trackUsage: async () => "track",
  });
  for (const argv of [["help"], ["--version", "x"], ["start", "x"], ["nope"], ["start"]]) {
    const lines: string[] = [];
    const code = await runStandaloneCli(argv, runtime(lines), language);
    say(`standalone ${argv.join(" ")} -> ${code}`, ...lines.map((line) => line.replace(/\d+\.\d+\.\d+$/, "<V>")));
  }

  // Login service: built for each platform by injection, so the macOS and Windows sentences are reached here too.
  const environment = { HOME: "/home/u", USERPROFILE: "C:\\Users\\u" };
  for (const platform of ["darwin", "linux", "win32"] as const) {
    const home = platform === "win32" ? "C:\\Users\\u" : "/home/u";
    const plan = createUserServicePlan({
      language,
      platform,
      environment,
      homeDirectory: home,
      repositoryRoot: platform === "win32" ? "C:\\repo" : "/repo",
      packageManagerExecutable: platform === "win32" ? "C:\\bin\\pnpm.cmd" : "/bin/pnpm",
      nodeExecutable: platform === "win32" ? "C:\\bin\\node.exe" : "/bin/node",
      userId: "S-1-5-21-1",
    });
    say(`service preview ${platform}`, formatUserServicePreview(plan, language));
  }
  const failing = (title: string, options: Record<string, unknown>): void => {
    try {
      createUserServicePlan({
        language,
        environment,
        homeDirectory: "/home/u",
        repositoryRoot: "/repo",
        packageManagerExecutable: "/bin/pnpm",
        nodeExecutable: "/bin/node",
        ...options,
      } as never);
      say(title, "no error");
    } catch (error) {
      say(title, (error as Error).message);
    }
  };
  failing("unsupported platform", { platform: "unsupported" });
  failing("memory database", { platform: "linux", environment: { ...environment, WORK_INTELLIGENCE_DB: ":memory:" } });
  failing("systemd directory", { platform: "linux", repositoryRoot: "/repo " });
  failing("systemd node", { platform: "linux", nodeExecutable: '/bin/"node' });
  failing("systemd argument", { platform: "linux", packageManagerExecutable: "/bin/pn\npm" });
  failing("no pnpm", { platform: "linux", packageManagerExecutable: undefined });
  const windows = {
    platform: "win32",
    homeDirectory: "C:\\Users\\u",
    repositoryRoot: "C:\\repo",
    packageManagerExecutable: "C:\\bin\\pnpm.cmd",
    nodeExecutable: "C:\\bin\\node.exe",
    userId: "S-1-5-21-1",
  };
  for (const repositoryRoot of ["C:\\a\u0001", "C:\\$(Arg0)", "C:\\$(x)", "C:\\%PATH%"]) {
    failing(`windows literal ${JSON.stringify(repositoryRoot)}`, { ...windows, repositoryRoot });
  }
  const status = (state: UserServiceStatus["state"], enabled: boolean | null): UserServiceStatus =>
    ({
      platform: "linux",
      manager: state === "unsupported" ? undefined : "systemd",
      state,
      enabled,
      databasePath: "/db",
      backupDirectory: "/backups",
      logPath: "/log",
      ...(state === "running" ? { configPath: "/config" } : {}),
    }) as unknown as UserServiceStatus;
  for (const state of ["running", "stopped", "invalid", "not_installed", "unavailable", "unsupported"] as const) {
    say(
      `service status ${state}`,
      formatUserServiceStatus(
        status(state, state === "running" ? true : state === "stopped" ? false : null),
        undefined,
        language,
      ),
    );
  }
  for (const version of [null, "1.0.0"]) {
    const node = { executable: "/bin/node", version, supported: false };
    say(`service node ${version}`, userServiceNodeProblem(node, "pnpm service:install", language));
    say(`service status node ${version}`, formatUserServiceStatus(status("running", true), node, language));
  }
  const preview = createUserServicePlan({
    language,
    platform: "linux",
    environment,
    homeDirectory: "/home/u",
    repositoryRoot: "/repo",
    packageManagerExecutable: "/bin/pnpm",
    nodeExecutable: "/bin/node",
  });
  await installUserServiceWithConfirmation(
    preview,
    () => {},
    async (question) => (say("service confirm", question), false),
    language,
  );

  // Doctor: an empty home, a broken configuration and a missing build give the warning and error sentences.
  const doctor = async (title: string, options: Parameters<typeof collectDoctorFindings>[0]): Promise<void> => {
    say(`doctor ${title}`, formatDoctorFindings(await collectDoctorFindings(options), language));
  };
  const doctorHome = join(root, "home");
  mkdirSync(doctorHome, { recursive: true });
  const doctorEnvironment = {
    HOME: doctorHome,
    // Its own port: the doctor binds the port it looks at, so two test files sharing one may each see the other.
    WORK_INTELLIGENCE_PORT: "65530",
    WORK_INTELLIGENCE_DB: join(root, "cli.sqlite"),
    PATH: "",
  };
  const common = {
    language,
    homeDirectory: doctorHome,
    environment: doctorEnvironment,
    userServiceNode: null,
    userServiceStatus: status("not_installed", null),
  };
  const emptyRepository = join(root, "empty-repository");
  mkdirSync(emptyRepository, { recursive: true });
  writeFileSync(join(emptyRepository, "stray.sqlite"), "");
  await doctor("empty checkout", { ...common, repositoryRoot: emptyRepository, standalone: false });
  await doctor("empty package", {
    ...common,
    repositoryRoot: emptyRepository,
    packageRoot: root,
    standalone: true,
    appVersion: "9.9.9",
    userServiceStatus: status("running", true),
    userServiceNode: { executable: "/bin/node", version: null, supported: false },
  });
  await doctor("bad environment", {
    ...common,
    repositoryRoot: emptyRepository,
    standalone: false,
    environment: { ...doctorEnvironment, WORK_INTELLIGENCE_PORT: "nope" },
  });
  for (const [title, probe] of [
    ["no sqlite", { sqlite: false, fts5: false }],
    ["no fts5", { sqlite: true, fts5: false, version: "3.40.0" }],
    ["wal reset", { sqlite: true, fts5: true, version: "3.40.0" }],
  ] as const) {
    const finding = nodeFinding("24.0.0", probe, language);
    say(`node ${title}`, finding.detail, finding.recommendation);
  }
  store.close();
  return `${output.join("\n")}\n`;
}
