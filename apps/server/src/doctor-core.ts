import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { commandName, SUPPORTED_NODE_RANGE } from "@work-intelligence/shared";
import type { ProjectionDefinition, ProjectionStatus } from "@work-intelligence/storage";
import { APP_VERSION } from "@work-intelligence/shared/app-version";
import { configDirectory, databasePathFor, STANDALONE } from "@work-intelligence/shared/database-location";
import { isDriveRelativePath } from "@work-intelligence/shared/database-path";
import { getMcpRuntimeStatus } from "@work-intelligence/shared/mcp-runtime";
import type {
  AgentHookEventStatus,
  AgentMcpRegistrationState,
  AgentRegistrationSource,
  SystemAgentConnections,
  UserServiceStatus,
} from "@work-intelligence/core";
import { satisfiesNodeRange, unsupportedNodeMessage } from "../../../plugins/work-intelligence/scripts/node-range.mjs";
import { DEFAULT_SERVER_PORT } from "./server-port.js";
import { getSqliteRuntimeStatus } from "./sqlite-runtime.js";
import { claudePluginEnabled, codexPluginEnabled } from "./agent-plugins.js";
import {
  getUserServiceStatus,
  readUserServiceNode,
  userServiceNodeProblem,
  type UserServiceNode,
} from "./user-service.js";

export { claudePluginEnabled, codexPluginEnabled };
import {
  findLatestAutomaticBackup,
  inspectDatabaseReadOnlyMetadata,
  shouldSuggestReclaim,
  resolveBackupDirectory,
  type ReadOnlyDatabaseInspection,
} from "./database-inspection.js";
import {
  classifyMcpRegistration,
  inspectAgentSkillCopies,
  inspectHookInstallation,
  type AgentSetupFinding,
  type CodexHooksFeature,
  type HookEventInspection,
  type HookInstallation,
  unknownHookInstallation,
} from "@work-intelligence/agent-setup";

const ROOT_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const PACKAGE_MANAGER_SCHEMA = z.string().regex(/^pnpm@\d+\.\d+\.\d+(?:\+.*)?$/);
const ROOT_PACKAGE_SCHEMA = z.object({
  packageManager: PACKAGE_MANAGER_SCHEMA.optional(),
  engines: z.object({ pnpm: z.string().trim().min(1).optional() }).optional(),
});
const ENVIRONMENT_SCHEMA = z.object({
  WORK_INTELLIGENCE_DB: z.string().trim().min(1).optional(),
  WORK_INTELLIGENCE_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  WORK_INTELLIGENCE_BACKUP_DIR: z.string().trim().min(1).optional(),
});
const JSON_OBJECT_SCHEMA = z.record(z.string(), z.unknown());
const HEALTH_SCHEMA = z
  .object({
    ok: z.boolean(),
    app: z.literal("Work Intelligence"),
    version: z.string().optional(),
    schemaVersion: z.number().int().nonnegative().optional(),
    database: z.enum(["connected", "unavailable"]).optional(),
  })
  .passthrough();
/**
 * What a built checkout cannot do without, whether or not the sources next to it can be listed. A thin entry
 * (`doctor.js`) imports its library (`doctor-core.js`) the moment it runs, so a listed entry lists its core too:
 * tests/server/doctor.test.ts checks that for every entry whose `-core` source exists.
 * @internal test-only
 */
export const REQUIRED_DIST_FILES = [
  "apps/server/dist/index.js",
  "apps/server/dist/cli.js",
  "apps/server/dist/cli-core.js",
  "apps/server/dist/doctor.js",
  "apps/server/dist/doctor-core.js",
  "apps/server/dist/server-port.js",
  "apps/mcp/dist/index.js",
  "apps/mcp/dist/launcher.js",
  "apps/mcp/dist/finalize-reminder.js",
  "apps/mcp/dist/finalize-reminder-core.js",
  "apps/mcp/dist/codex-finalize-reminder.js",
  "apps/mcp/dist/codex-finalize-reminder-core.js",
  "apps/web/dist/index.html",
  "packages/core/dist/index.js",
  "packages/project-policy/dist/index.js",
  "packages/schema/dist/index.js",
  "packages/shared/dist/index.js",
  "packages/storage/dist/index.js",
] as const;
const BUILD_SOURCE_DIRECTORIES = [
  "apps/server/src",
  "apps/mcp/src",
  "packages/core/src",
  "packages/project-policy/src",
  "packages/schema/src",
  "packages/shared/src",
  "packages/storage/src",
] as const;

export interface DoctorFinding {
  severity: "ok" | "warning" | "error";
  title: string;
  detail: string;
  recommendation?: string;
}

export type { ReadOnlyDatabaseInspection } from "./database-inspection.js";

export interface GlobalHookInspection {
  claudeConfigured: boolean;
  codexConfigured: boolean;
  codexLegacyMatcher: boolean;
  codexSegmentStartConfigured: boolean;
  claudeCompactionConfigured: boolean;
  codexCompactionConfigured: boolean;
  claudeStartGuardConfigured: boolean;
  codexStartGuardConfigured: boolean;
  codexHooksFeature: CodexHooksFeature;
}

type AgentConfigReadState = "readable" | "missing" | "unreadable";

interface AgentJsonConfigInspection {
  state: AgentConfigReadState;
  config?: Record<string, unknown>;
}

interface CodexTomlConfigInspection {
  state: AgentConfigReadState;
  config?: ReturnType<typeof parseToml>;
}

interface McpRegistrationInspection {
  state: AgentMcpRegistrationState;
  source: AgentRegistrationSource | null;
}

interface AgentConnectionInspection {
  connections: SystemAgentConnections;
  claudeMcp: AgentMcpRegistrationState;
  codexMcp: AgentMcpRegistrationState;
  claudeHooks: HookInstallation;
  codexHooks: HookInstallation;
  claudeOwnHooks: HookInstallation;
  codexOwnHooks: HookInstallation;
  skillFindings: AgentSetupFinding[];
  globalHooks: GlobalHookInspection;
  claudeHookExists: boolean;
  codexHookExists: boolean;
  claudePluginEnabled: boolean;
  codexPluginEnabled: boolean;
}

interface AgentConnectionInspectionOptions {
  homeDirectory?: string;
  repositoryRoot?: string;
  environment?: NodeJS.ProcessEnv;
  shimPath?: string;
}

function addFinding(
  findings: DoctorFinding[],
  severity: DoctorFinding["severity"],
  title: string,
  detail: string,
  recommendation?: string,
): void {
  findings.push({ severity, title, detail, recommendation });
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function inspectJsonConfigFile(path: string): AgentJsonConfigInspection {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const result = JSON_OBJECT_SCHEMA.safeParse(parsed);
    return result.success ? { state: "readable", config: result.data } : { state: "unreadable" };
  } catch (error) {
    return errorCode(error) === "ENOENT" ? { state: "missing" } : { state: "unreadable" };
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  const result = JSON_OBJECT_SCHEMA.safeParse(value);
  return result.success ? result.data : undefined;
}

function inspectCodexTomlConfig(codexHomeDirectory: string): CodexTomlConfigInspection {
  try {
    const configText = readFileSync(join(codexHomeDirectory, "config.toml"), "utf8");
    const config = parseToml(configText, { maxDepth: 128, unsafeKeyBehaviour: "throw" });
    return { state: "readable", config };
  } catch (error) {
    return errorCode(error) === "ENOENT" ? { state: "missing" } : { state: "unreadable" };
  }
}

function codexHooksFeatureFromConfig(inspection: CodexTomlConfigInspection): CodexHooksFeature {
  if (inspection.state === "unreadable") return "unknown";
  if (inspection.state === "missing") return "enabled";
  const featuresValue = inspection.config?.features;
  if (featuresValue === undefined) return "enabled";
  const features = record(featuresValue);
  if (!features) return "unknown";
  const configuredValues = [features.hooks, features.codex_hooks].filter((value) => value !== undefined);
  if (configuredValues.some((value) => typeof value !== "boolean")) return "unknown";
  return configuredValues.includes(false) ? "disabled" : "enabled";
}

function mcpRegistrationOf(server: unknown): McpRegistrationInspection {
  const classified = classifyMcpRegistration(server);
  if (classified.kind === "direct") return { state: "direct", source: null };
  if (classified.kind === "other") return { state: "other", source: null };
  return { state: "registered", source: classified.source };
}

function inspectCodexMcpState(inspection: CodexTomlConfigInspection): McpRegistrationInspection {
  const none = (state: AgentMcpRegistrationState): McpRegistrationInspection => ({ state, source: null });
  if (inspection.state === "unreadable") return none("unknown");
  if (inspection.state === "missing") return none("missing");
  const mcpServersValue = inspection.config?.mcp_servers;
  if (mcpServersValue === undefined) return none("missing");
  const mcpServers = record(mcpServersValue);
  if (!mcpServers) return none("unknown");
  const workIntelligenceServer = mcpServers["work-intelligence"];
  if (workIntelligenceServer === undefined) return none("missing");
  if (!record(workIntelligenceServer)) return none("unknown");
  return mcpRegistrationOf(workIntelligenceServer);
}

function hookEvent(installation: HookInstallation, event: string): HookEventInspection | undefined {
  return installation.events.find((entry) => entry.event === event);
}

function hookConfigured(event: HookEventInspection | undefined): boolean {
  return event?.state === "installed";
}

function hookStatusEvents(installation: HookInstallation): AgentHookEventStatus[] {
  return installation.events.map((event) => ({
    event: event.event,
    matcher: event.matcher,
    required: event.required,
    state: event.state,
    source: event.source,
    ...(event.reason ? { reason: event.reason } : {}),
  }));
}

function inspectGlobalHookConfigs(
  codexHomeDirectory: string,
  claudeConfigDirectory: string,
  codexHooksFeature: CodexHooksFeature,
  codexPlugin: boolean,
  shimPath?: string,
): {
  inspection: GlobalHookInspection;
  claudeHooks: HookInstallation;
  codexHooks: HookInstallation;
  claudeOwn: HookInstallation;
  codexOwn: HookInstallation;
  claudePlugin: boolean;
} {
  const claudeSettingsFile = inspectJsonConfigFile(join(claudeConfigDirectory, "settings.json"));
  const codexSettingsFile = inspectJsonConfigFile(join(codexHomeDirectory, "hooks.json"));
  // `null` is a file that could not be read, `undefined` one that is not there.
  const configOf = (file: AgentJsonConfigInspection): Record<string, unknown> | null | undefined =>
    file.state === "unreadable" ? null : file.config;
  const claudePlugin = claudePluginEnabled(claudeSettingsFile.config);
  const shim = shimPath === undefined ? {} : { shimPath };
  const own = { pluginEnabled: false, hooksDisabled: false, ...shim };
  const claudeOwn = inspectHookInstallation(configOf(claudeSettingsFile), "claude-code", own);
  const codexOwn = inspectHookInstallation(configOf(codexSettingsFile), "codex", own);
  const configured = (installation: HookInstallation, event: string): boolean =>
    hookConfigured(hookEvent(installation, event));
  const codexStopConfigured = configured(codexOwn, "Stop");
  const postToolUse = hookEvent(codexOwn, "PostToolUse");
  return {
    inspection: {
      claudeConfigured: configured(claudeOwn, "Stop"),
      codexConfigured: codexStopConfigured && hookConfigured(postToolUse),
      codexLegacyMatcher: codexStopConfigured && postToolUse?.reason === "matcher-outdated",
      codexSegmentStartConfigured: configured(codexOwn, "UserPromptSubmit"),
      claudeCompactionConfigured: configured(claudeOwn, "PreCompact") && configured(claudeOwn, "SessionStart"),
      codexCompactionConfigured: configured(codexOwn, "SessionStart"),
      claudeStartGuardConfigured: configured(claudeOwn, "PreToolUse"),
      codexStartGuardConfigured: configured(codexOwn, "PreToolUse"),
      codexHooksFeature,
    },
    claudeHooks: inspectHookInstallation(configOf(claudeSettingsFile), "claude-code", {
      pluginEnabled: claudePlugin,
      ...shim,
    }),
    codexHooks:
      codexHooksFeature === "unknown"
        ? unknownHookInstallation("codex")
        : inspectHookInstallation(configOf(codexSettingsFile), "codex", {
            pluginEnabled: codexPlugin,
            hooksDisabled: codexHooksFeature === "disabled",
            ...shim,
          }),
    claudeOwn,
    codexOwn,
    claudePlugin,
  };
}

export function inspectGlobalHooks(
  homeDirectory: string,
  /** Kept for callers: hook commands carry their own script or shim path, so the checkout is not consulted. */
  repositoryRoot: string,
  codexHomeDirectory = join(homeDirectory, ".codex"),
  claudeConfigDirectory = join(homeDirectory, ".claude"),
): GlobalHookInspection {
  const codexConfig = inspectCodexTomlConfig(codexHomeDirectory);
  return inspectGlobalHookConfigs(
    codexHomeDirectory,
    claudeConfigDirectory,
    codexHooksFeatureFromConfig(codexConfig),
    codexPluginEnabled(codexConfig.config),
  ).inspection;
}

function inspectClaudeMcpState(homeDirectory: string): McpRegistrationInspection {
  const none = (state: AgentMcpRegistrationState): McpRegistrationInspection => ({ state, source: null });
  const file = inspectJsonConfigFile(join(homeDirectory, ".claude.json"));
  if (file.state === "unreadable") return none("unknown");
  if (file.state === "missing") return none("missing");
  const server = record(record(file.config?.mcpServers)?.["work-intelligence"]);
  if (!server) return none("missing");
  return mcpRegistrationOf(server);
}

function hookEntryTarget(installation: HookInstallation, script: string): string {
  const sources = new Set(installation.events.map((event) => (event.state === "installed" ? event.source : null)));
  const launcher = sources.has("app");
  const checkout = sources.has("checkout");
  if (launcher && checkout) return `指向桌面 App 啟動器或 ${script}`;
  if (launcher) return "指向桌面 App 啟動器";
  if (checkout) return `指向 ${script}`;
  return "屬於 Work Intelligence";
}

function hookTargetLabel(source: AgentRegistrationSource | null): string {
  return source === "app" ? "桌面 App 的啟動器" : "checkout 的 dist 腳本";
}

function staleHookDetail(installation: HookInstallation): string {
  const reason = installation.events.find((event) => event.required && event.state === "stale")?.reason;
  if (reason === "shim-differs") return "hook 指向的 App 啟動器已不存在，或不是目前這份 App 的啟動器。";
  if (reason === "script-missing") {
    return "hook 指向的 dist 腳本已不存在；checkout 可能被移動或刪除，或尚未執行 pnpm build。";
  }
  return "hook 的設定已過期，沒有符合目前的事件與 matcher。";
}

function addMcpRegistrationFinding(
  findings: DoctorFinding[],
  label: string,
  state: AgentMcpRegistrationState,
  missingFix: string,
  unknownDetail: string,
  unknownFix: string,
): void {
  if (state === "registered") {
    addFinding(findings, "ok", label, "全域設定已註冊 work-intelligence。");
  } else if (state === "direct") {
    addFinding(
      findings,
      "warning",
      label,
      "work-intelligence 直接執行 apps/mcp/dist/index.js；每次 pnpm build 後都要重新連線 MCP。",
      "執行 pnpm setup:agents 改用 apps/mcp/dist/launcher.js，之後的建置更新會自動切換，不必重新連線。",
    );
  } else if (state === "other") {
    addFinding(
      findings,
      "warning",
      label,
      "work-intelligence 已登錄，但指令不是 Work Intelligence；它可能是舊設定、自訂指令，或指向已不存在的 checkout。",
      `確認這個項目是否還需要。要改用 Work Intelligence：在桌面 App 的 Agent 頁選擇「改由桌面 App 管理…」，或執行 ${commandName("setup:agents")} 預覽後確認。`,
    );
  } else if (state === "missing") {
    addFinding(findings, "warning", label, "未找到全域 work-intelligence MCP 註冊。", missingFix);
  } else {
    addFinding(findings, "warning", label, unknownDetail, unknownFix);
  }
}

function inspectAgentConnectionDetails(options: AgentConnectionInspectionOptions = {}): AgentConnectionInspection {
  const environment = options.environment ?? process.env;
  const homeDirectory = options.homeDirectory ?? environment.HOME ?? environment.USERPROFILE ?? "";
  const repositoryRoot = options.repositoryRoot ?? ROOT_DIRECTORY;
  const codexHomeDirectory = resolve(environment.CODEX_HOME?.trim() || join(homeDirectory, ".codex"));
  const claudeConfigDirectory = resolve(environment.CLAUDE_CONFIG_DIR?.trim() || join(homeDirectory, ".claude"));
  const claudeMcp = inspectClaudeMcpState(homeDirectory);
  const codexConfig = inspectCodexTomlConfig(codexHomeDirectory);
  const codexHooksFeature = codexHooksFeatureFromConfig(codexConfig);
  const codexPlugin = codexPluginEnabled(codexConfig.config);
  const globalHookConfigs = inspectGlobalHookConfigs(
    codexHomeDirectory,
    claudeConfigDirectory,
    codexHooksFeature,
    codexPlugin,
    options.shimPath,
  );
  const globalHooks = globalHookConfigs.inspection;
  const { claudeHooks, codexHooks } = globalHookConfigs;
  const codexMcp = inspectCodexMcpState(codexConfig);
  const skillFindings = inspectAgentSkillCopies(
    homeDirectory,
    repositoryRoot,
    codexHomeDirectory,
    claudeConfigDirectory,
  );
  const claudeHookExists = existsSync(resolve(repositoryRoot, "apps/mcp/dist/finalize-reminder.js"));
  const codexHookExists = existsSync(resolve(repositoryRoot, "apps/mcp/dist/codex-finalize-reminder.js"));
  const skillState = (
    componentId: AgentSetupFinding["componentId"],
  ): SystemAgentConnections["codex"]["canonicalSkill"] =>
    skillFindings.find((finding) => finding.componentId === componentId)?.state ?? "unreadable";
  return {
    connections: {
      codex: {
        mcpRegistered: codexMcp.state,
        mcpSource: codexMcp.source,
        canonicalSkill: skillState("codexSkill"),
        legacySkill: skillState("codexLegacySkill"),
        hook: codexHooks.state,
        hookSource: codexHooks.state === "installed" ? codexHooks.source : null,
        hookEvents: hookStatusEvents(codexHooks),
      },
      claudeCode: {
        mcpRegistered: claudeMcp.state,
        mcpSource: claudeMcp.source,
        skill: skillState("claudeSkill"),
        hook: claudeHooks.state,
        hookSource: claudeHooks.source,
        hookEvents: hookStatusEvents(claudeHooks),
      },
    },
    claudeMcp: claudeMcp.state,
    codexMcp: codexMcp.state,
    claudeHooks,
    codexHooks,
    claudeOwnHooks: globalHookConfigs.claudeOwn,
    codexOwnHooks: globalHookConfigs.codexOwn,
    skillFindings,
    globalHooks,
    claudeHookExists,
    codexHookExists,
    claudePluginEnabled: globalHookConfigs.claudePlugin,
    codexPluginEnabled: codexPlugin,
  };
}

export function inspectAgentConnections(options: AgentConnectionInspectionOptions = {}): SystemAgentConnections {
  return inspectAgentConnectionDetails(options).connections;
}

export async function inspectDatabaseReadOnly(databasePath: string): Promise<ReadOnlyDatabaseInspection> {
  return inspectDatabaseReadOnlyMetadata(databasePath, { checkIntegrity: true });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return bytes + " B";
  }
  if (bytes < 1024 * 1024) {
    return (bytes / 1024).toFixed(1) + " KiB";
  }
  return (bytes / (1024 * 1024)).toFixed(1) + " MiB";
}

function expectedDistFiles(repositoryRoot: string): string[] {
  const expected = new Set<string>(REQUIRED_DIST_FILES);
  for (const sourceDirectory of BUILD_SOURCE_DIRECTORIES) {
    const sourcePath = resolve(repositoryRoot, sourceDirectory);
    const visit = (currentDirectory: string): void => {
      let children;
      try {
        children = readdirSync(currentDirectory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const child of children) {
        const childPath = join(currentDirectory, child.name);
        if (child.isDirectory()) {
          visit(childPath);
        } else if (child.isFile() && child.name.endsWith(".ts") && !child.name.endsWith(".test.ts")) {
          expected.add(
            join(sourceDirectory.replace(/\/src$/, "/dist"), relative(sourcePath, childPath).replace(/\.ts$/, ".js")),
          );
        }
      }
    };
    visit(sourcePath);
  }

  try {
    const webAssets = readdirSync(resolve(repositoryRoot, "apps/web/dist/assets"));
    if (!webAssets.some((fileName) => fileName.endsWith(".js"))) {
      expected.add("apps/web/dist/assets/*.js");
    }
    if (!webAssets.some((fileName) => fileName.endsWith(".css"))) {
      expected.add("apps/web/dist/assets/*.css");
    }
  } catch {
    expected.add("apps/web/dist/assets");
  }
  return [...expected];
}

function portIsAvailable(port: number): Promise<boolean> {
  return new Promise((resolveResult) => {
    const server = createServer();
    server.once("error", () => resolveResult(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolveResult(true));
    });
  });
}

async function checkApi(port: number): Promise<"healthy" | "occupied" | "offline"> {
  try {
    const response = await fetch("http://127.0.0.1:" + port + "/api/health", {
      signal: AbortSignal.timeout(2500),
    });
    const parsed = HEALTH_SCHEMA.safeParse(await response.json());
    if (response.ok && parsed.success && parsed.data.ok && parsed.data.database !== "unavailable") {
      return "healthy";
    }
  } catch {
    // A stopped server and an unexpected response are reported with the same safe guidance.
  }
  return (await portIsAvailable(port)) ? "offline" : "occupied";
}

function readPackageManagerVersion(): { required: string; installed?: string } {
  let required = "未知";
  try {
    const rootPackage: unknown = JSON.parse(readFileSync(join(ROOT_DIRECTORY, "package.json"), "utf8"));
    const parsed = ROOT_PACKAGE_SCHEMA.safeParse(rootPackage);
    if (parsed.success) {
      required = parsed.data.packageManager?.slice("pnpm@".length).split("+")[0] ?? parsed.data.engines?.pnpm ?? "未知";
    }
  } catch {
    // Report an unknown requirement without exposing the file contents.
  }

  const userAgent = process.env.npm_config_user_agent ?? "";
  const detected = /^pnpm\/(\d+\.\d+\.\d+)/.exec(userAgent)?.[1];
  if (detected) {
    return { required, installed: detected };
  }
  try {
    const output = execFileSync("pnpm", ["--version"], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
      shell: process.platform === "win32",
    }).trim();
    const parsed = z
      .string()
      .regex(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/)
      .safeParse(output);
    return { required, installed: parsed.success ? parsed.data : undefined };
  } catch {
    return { required, installed: undefined };
  }
}

/** `>=` bounds use the same comparison as `engines.node` and the store's Node.js check; any other form must match exactly. */
export function versionRequirementSatisfied(installed: string | undefined, required: string): boolean {
  if (!installed) return false;
  if (!required.trim().startsWith(">=")) return installed === required;
  try {
    // A space after `>=` is valid in package.json engines; the Node.js comparator reads each bound as one token.
    return satisfiesNodeRange(required.trim().replace(/^>=\s+/, ">="), installed);
  } catch {
    return false;
  }
}

interface SqliteProbe {
  sqlite: boolean;
  fts5: boolean;
  version?: string;
}

/** node:sqlite is imported dynamically so a Node without it is reported, not a crash. */
async function probeSqlite(): Promise<SqliteProbe> {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(":memory:");
    try {
      const version = String((db.prepare("SELECT sqlite_version() AS version").get() as { version: unknown }).version);
      try {
        db.exec("CREATE VIRTUAL TABLE fts5_probe USING fts5(tokens, content = '', contentless_delete = 1)");
        return { sqlite: true, fts5: true, version };
      } catch {
        return { sqlite: true, fts5: false, version };
      }
    } finally {
      db.close();
    }
  } catch {
    return { sqlite: false, fts5: false };
  }
}

/**
 * An error when Node.js cannot run the store (no node:sqlite, no FTS5, outside the supported range: the store refuses to open
 * on the same comparison). Otherwise a warning when its SQLite has the WAL-reset bug, judged by the same status
 * `/api/health` and `/api/system/status` report; a Node.js linked against an older system SQLite gets here.
 */
export function nodeFinding(nodeVersion: string, sqlite: SqliteProbe): DoctorFinding {
  const missing = !sqlite.sqlite
    ? "缺少內建的 node:sqlite"
    : !sqlite.fts5
      ? "SQLite 缺少搜尋索引需要的 FTS5"
      : unsupportedNodeMessage(SUPPORTED_NODE_RANGE, nodeVersion) !== undefined
        ? `目前版本不在支援範圍 ${SUPPORTED_NODE_RANGE}`
        : undefined;
  const walReset = sqlite.version ? getSqliteRuntimeStatus(sqlite.version) : undefined;
  const walResetAffected = walReset !== undefined && !walReset.walResetFixed;
  return {
    severity: missing ? "error" : walResetAffected ? "warning" : "ok",
    title: "Node.js",
    detail:
      `目前版本 ${nodeVersion}，node:sqlite ${sqlite.sqlite ? "可用" : "無法使用"}，FTS5 ${sqlite.fts5 ? "可用" : "無法使用"}` +
      `${walReset ? `，SQLite ${walReset.version}${walResetAffected ? "（可能受 WAL-reset 資料庫損毀問題影響）" : ""}` : ""}` +
      `；需要 Node.js ${SUPPORTED_NODE_RANGE}。`,
    recommendation: missing
      ? `請改用符合 ${SUPPORTED_NODE_RANGE} 的 Node.js（原因：${missing}）。`
      : walResetAffected
        ? `請改用符合 ${SUPPORTED_NODE_RANGE} 的官方 Node.js，它內建已修正的 SQLite；若 Node.js 使用系統的 SQLite，${walReset.fixedIn ? `請讓它達到 ${walReset.fixedIn} 以上。` : "請升級到已修正 WAL-reset 的版本。"}`
        : undefined,
  };
}

export function wideDatabasePermissions(databasePath: string): { path: string; mode: string }[] {
  if (process.platform === "win32" || databasePath === ":memory:") return [];
  const wide: { path: string; mode: string }[] = [];
  for (const path of [databasePath, dirname(databasePath)]) {
    try {
      const mode = statSync(path).mode & 0o777;
      if ((mode & 0o077) !== 0) wide.push({ path, mode: mode.toString(8).padStart(3, "0") });
    } catch {
      // A missing or unreadable path is reported by the database check, not here.
    }
  }
  return wide;
}

function envFailure(): DoctorFinding {
  return {
    severity: "error",
    title: "環境設定",
    detail: "WORK_INTELLIGENCE_DB、WORK_INTELLIGENCE_PORT 或 WORK_INTELLIGENCE_BACKUP_DIR 格式無效。",
    recommendation: "請確認資料庫路徑非空，並讓 port 為 1 到 65535 的整數。",
  };
}

function addRootSqliteFinding(findings: DoctorFinding[], repositoryRoot: string): void {
  let names: string[];
  try {
    names = readdirSync(repositoryRoot, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.sqlite(?:-(?:wal|shm|journal))?$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return;
  }
  if (names.length === 0) return;
  addFinding(
    findings,
    "warning",
    "repo 根目錄的資料庫檔",
    `repo 根目錄有 ${names.length} 個 SQLite 檔案：${names.join("、")}。`,
    "這可能是路徑設定錯誤產生的資料庫；確認內容後自行搬移或刪除（診斷程序不會讀取或刪除它們）。",
  );
}

export const STANDALONE_LIBEXEC_FILES: readonly string[] = [
  "package.json",
  "apps/server/dist/standalone-cli.js",
  "apps/mcp/dist/index.js",
  "apps/mcp/dist/finalize-reminder.js",
  "apps/mcp/dist/codex-finalize-reminder.js",
  ".agents/skills/work-intelligence/SKILL.md",
  ".agents/skills/work-intelligence/references/reading-records.md",
  ".agents/skills/work-intelligence/references/diagrams.md",
  ".agents/skills/work-intelligence/references/private-content.md",
  ".agents/skills/work-intelligence/references/repair-and-backfill.md",
  ".agents/skills/work-intelligence/references/outstanding-cleanup.md",
  ".agents/skills/work-intelligence/references/synthesis.md",
  ".agents/skills/work-intelligence/references/knowledge.md",
  ".agents/skills/work-intelligence/references/agent-review.md",
  ".agents/skills/worklog-report-writing/SKILL.md",
  ".agents/skills/worklog-report-writing/references/en.md",
  ".agents/skills/worklog-report-writing/references/zh-TW.md",
  "docs/work-record-and-report-format.md",
];

export const STANDALONE_PACKAGE_FILES: readonly string[] = [
  "package.json",
  "bin/work-intelligence.mjs",
  "web/index.html",
];

function readJsonVersion(path: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const version = record(parsed)?.version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

export function inspectStandalonePackage(options: { packageRoot: string; libexecRoot: string; appVersion: string }): {
  missingFiles: string[];
  versions: { running: string; package: string | undefined; libexec: string | undefined };
  versionsAgree: boolean;
} {
  const missingFiles = [
    ...STANDALONE_PACKAGE_FILES.filter((file) => !existsSync(resolve(options.packageRoot, file))),
    ...STANDALONE_LIBEXEC_FILES.filter((file) => !existsSync(resolve(options.libexecRoot, file))).map(
      (file) => "libexec/" + file,
    ),
  ];
  const versions = {
    running: options.appVersion,
    package: readJsonVersion(resolve(options.packageRoot, "package.json")),
    libexec: readJsonVersion(resolve(options.libexecRoot, "package.json")),
  };
  return {
    missingFiles,
    versions,
    versionsAgree: versions.package === versions.running && versions.libexec === versions.running,
  };
}

function addStandalonePackageFindings(
  findings: DoctorFinding[],
  options: { packageRoot: string; libexecRoot: string; appVersion: string },
): void {
  const inspection = inspectStandalonePackage(options);
  const missingSummary =
    inspection.missingFiles.slice(0, 8).join("、") +
    (inspection.missingFiles.length > 8 ? " 等，共 " + inspection.missingFiles.length + " 項" : "");
  const reinstall = "重新下載對應版本的 Work Intelligence 套件並覆蓋安裝。";
  addFinding(
    findings,
    inspection.missingFiles.length === 0 ? "ok" : "warning",
    "套件檔案",
    inspection.missingFiles.length === 0
      ? "server、MCP、Web 與 Agent 資源的必要檔案都完整。"
      : "缺少必要檔案：" + missingSummary + "。",
    inspection.missingFiles.length === 0 ? undefined : reinstall,
  );
  const { versions } = inspection;
  addFinding(
    findings,
    inspection.versionsAgree ? "ok" : "warning",
    "套件版本",
    inspection.versionsAgree
      ? "執行中的程式、套件與 libexec 都是 " + versions.running + "。"
      : "執行中的程式 " +
          versions.running +
          "，套件 package.json " +
          (versions.package ?? "無法讀取") +
          "，libexec " +
          (versions.libexec ?? "無法讀取") +
          "；版本不一致。",
    inspection.versionsAgree ? undefined : reinstall,
  );
}

/**
 * One finding per projection, only for what the stored state proves; nothing at all with no projection and no state row.
 * A distance in revisions is printed as that: neither a number of records nor a time, and compared with nothing.
 */
async function projectionFindings(
  databasePath: string,
  cmd: (script: string) => string,
  given: readonly ProjectionDefinition[] | undefined,
): Promise<DoctorFinding[]> {
  const findings: DoctorFinding[] = [];
  let statuses: ProjectionStatus[];
  try {
    const { inspectProjections, PROJECTIONS } = await import("@work-intelligence/storage");
    statuses = inspectProjections(databasePath, given ?? PROJECTIONS);
  } catch {
    addFinding(findings, "warning", "投影", "無法讀取投影狀態。");
    return findings;
  }
  for (const status of statuses) {
    const title = `投影 ${status.name}`;
    const holds = status.holdsReclaim ? "回收界線由它決定。" : "";
    const rest = `未完成的群組走訪 ${status.groupWalks} 個；略過 ${status.skipped} 筆。${holds}`;
    if (status.codeVersion === undefined) {
      addFinding(
        findings,
        "warning",
        title,
        `本版沒有這個投影（存的版本 ${status.state?.version ?? "無"}）；它的狀態列擋住佇列回收。${rest}`,
        "使用建立它的版本，或等移除它的資料庫升級。",
      );
    } else if (!status.state) {
      addFinding(findings, "ok", title, `尚未建立，之後的第一片會全量建立。${rest}`);
    } else if (status.state.version > status.codeVersion) {
      addFinding(
        findings,
        "warning",
        title,
        `由較新版本建立（版本 ${status.state.version}，本版 ${status.codeVersion}）；本版不執行它。${rest}`,
        "改用較新的版本。",
      );
    } else {
      const state =
        status.state.version < status.codeVersion
          ? `待重建（版本 ${status.state.version}，本版 ${status.codeVersion}）`
          : status.current
            ? "目前"
            : status.pendingRevision === undefined
              ? "待處理"
              : `待處理（最低待處理修訂號 ${status.pendingRevision}）`;
      // The position is the projection's own key and may quote stored text, so it is not printed.
      const build = status.build ? "全量建立中（剩餘量未知）；" : "";
      addFinding(
        findings,
        status.skipped > 0 ? "warning" : "ok",
        title,
        `${state}；${build}落後修訂號距離 ${status.state.revisionGap}（不是筆數或時間；等了多久未知）。${rest}`,
        status.skipped > 0
          ? `修正資料後會自動重算；也可以執行 ${cmd("db:projections")} rebuild ${status.name}。`
          : undefined,
      );
    }
  }
  return findings;
}

export async function collectDoctorFindings(
  options: {
    homeDirectory?: string;
    repositoryRoot?: string;
    environment?: NodeJS.ProcessEnv;
    userServiceStatus?: UserServiceStatus;
    /** The Node.js the installed service runs on; null when none is installed. */
    userServiceNode?: UserServiceNode | null;
    standalone?: boolean;
    packageRoot?: string;
    appVersion?: string;
    /** The projections reported; those of this build when absent. */
    projections?: readonly ProjectionDefinition[];
  } = {},
): Promise<DoctorFinding[]> {
  const environment = options.environment ?? process.env;
  const homeDirectory = options.homeDirectory ?? environment.HOME ?? environment.USERPROFILE ?? "";
  const repositoryRoot = options.repositoryRoot ?? ROOT_DIRECTORY;
  const standalone = options.standalone ?? STANDALONE;
  const cmd = (script: string): string => commandName(script, standalone);
  const parsedEnvironment = ENVIRONMENT_SCHEMA.safeParse(environment);
  const findings: DoctorFinding[] = [];

  const sqlite = await probeSqlite();
  findings.push(nodeFinding(process.versions.node, sqlite));

  if (standalone) {
    addStandalonePackageFindings(findings, {
      packageRoot: options.packageRoot ?? resolve(repositoryRoot, ".."),
      libexecRoot: repositoryRoot,
      appVersion: options.appVersion ?? APP_VERSION,
    });
  } else {
    const packageManager = readPackageManagerVersion();
    const pnpmMatches = versionRequirementSatisfied(packageManager.installed, packageManager.required);
    addFinding(
      findings,
      pnpmMatches ? "ok" : "warning",
      "pnpm",
      packageManager.installed
        ? "目前版本 " + packageManager.installed + "；專案要求 " + packageManager.required + "。"
        : "無法取得 pnpm 版本；專案要求 " + packageManager.required + "。",
      pnpmMatches ? undefined : `使用符合 package.json 要求的 pnpm 版本執行 pnpm install 與 ${cmd("check")}。`,
    );

    const missingDist = expectedDistFiles(repositoryRoot).filter(
      (path) => path.includes("*") || !existsSync(resolve(repositoryRoot, path)),
    );
    const missingDistSummary =
      missingDist.slice(0, 8).join("、") + (missingDist.length > 8 ? " 等，共 " + missingDist.length + " 項" : "");
    addFinding(
      findings,
      missingDist.length === 0 ? "ok" : "warning",
      "Build 檔案",
      missingDist.length === 0
        ? "server、MCP、Web 與 workspace 的必要 dist 檔案都完整。"
        : "缺少必要 dist 檔案：" + missingDistSummary + "。",
      missingDist.length === 0 ? undefined : "在專案根目錄執行 pnpm build。",
    );
  }

  const databaseSetting = parsedEnvironment.success ? parsedEnvironment.data.WORK_INTELLIGENCE_DB : undefined;
  const databaseDriveRelative = databaseSetting !== undefined && isDriveRelativePath(databaseSetting);

  if (standalone) {
    addFinding(
      findings,
      "ok",
      "登入自動啟動服務",
      "獨立套件目前不管理登入自動啟動服務，診斷也不會查詢系統服務管理器。",
    );
  } else {
    const mcpRuntime = getMcpRuntimeStatus(repositoryRoot);
    const mcpRuntimeHealthy =
      mcpRuntime.monitoringAvailable &&
      mcpRuntime.activeProcesses > 0 &&
      !mcpRuntime.restartRequired &&
      !mcpRuntime.updateAvailable;
    const mcpRuntimeDetail =
      mcpRuntime.updateAvailable && !mcpRuntime.restartRequired
        ? `${mcpRuntime.updateAvailableProcesses} 個 MCP 連線有新版可用，仍可照常讀寫。`
        : mcpRuntime.restartRequired
          ? `${mcpRuntime.activeProcesses} 個可監測 MCP 連線中，${mcpRuntime.outdatedProcesses} 個需要重新連線。 ${mcpRuntime.message ?? ""}`.trim()
          : mcpRuntime.activeProcesses > 0 && mcpRuntime.monitoringAvailable
            ? `${mcpRuntime.activeProcesses} 個可監測 MCP 連線均使用目前建置。`
            : (mcpRuntime.message ?? "無法確認 MCP runtime 狀態。");
    addFinding(
      findings,
      mcpRuntimeHealthy ? "ok" : "warning",
      "MCP runtime",
      mcpRuntimeDetail,
      mcpRuntimeHealthy
        ? undefined
        : mcpRuntime.restartRequired
          ? "請在 Agent 用戶端重新連線 Work Intelligence MCP。"
          : mcpRuntime.updateAvailable
            ? "目前契約相容，可照常讀寫；收尾後重新連線即可載入新版。"
            : mcpRuntime.monitoringAvailable
              ? "尚無可監測的 MCP heartbeat；重新連線後可確認 Agent 使用的建置。"
              : "請確認建置完成後重新執行 doctor。",
    );

    // A drive-relative database path is reported as its own error below; keep the service probe from throwing on it.
    const serviceOptions = {
      homeDirectory,
      repositoryRoot,
      environment: databaseDriveRelative ? { ...environment, WORK_INTELLIGENCE_DB: undefined } : environment,
    };
    const userService = options.userServiceStatus ?? getUserServiceStatus(serviceOptions);
    // The service runs on the Node.js it was installed with, which can be out of range after an upgrade.
    const userServiceNode =
      options.userServiceNode === undefined
        ? readUserServiceNode(serviceOptions)
        : (options.userServiceNode ?? undefined);
    const userServiceNodeIssue = userServiceNodeProblem(userServiceNode, cmd("service:install"));
    const userServiceLabel = {
      running: "正在執行",
      stopped: "已安裝但目前未執行",
      invalid: "已安裝，但服務管理器無法載入服務設定",
      not_installed: "尚未安裝",
      unavailable: "無法判定服務管理器狀態",
      unsupported: "此作業系統不支援自動啟動服務",
    }[userService.state];
    const userServiceHealthy =
      (userService.state === "running" && userService.enabled !== false) ||
      userService.state === "not_installed" ||
      userService.state === "unsupported";
    addFinding(
      findings,
      userServiceNodeIssue ? "error" : userServiceHealthy ? "ok" : "warning",
      "登入自動啟動服務",
      `${userService.manager ?? "服務管理器未提供"}；${userServiceLabel}。資料庫：${userService.databasePath}；備份：${userService.backupDirectory}；日誌：${userService.logPath}` +
        `${userServiceNode ? `；Node.js：${userServiceNode.executable}（${userServiceNode.version ?? "無法執行"}）` : ""}。`,
      userServiceNodeIssue
        ? userServiceNodeIssue
        : userService.state === "not_installed"
          ? `如需在登入時自動啟動，請先執行 pnpm build，再執行 ${cmd("service:install")}。`
          : userService.state === "invalid"
            ? `執行 ${cmd("service:install")} 重新寫入服務設定；${cmd("service:restart")} 不會改寫設定，修不好這個狀態。`
            : userServiceHealthy
              ? undefined
              : `執行 ${cmd("service:status")} 查看狀態；若服務已停止，可重新執行 ${cmd("service:install")}。`,
    );
  }

  if (!parsedEnvironment.success) {
    findings.push(envFailure());
    return findings;
  }

  if (databaseDriveRelative) {
    addFinding(
      findings,
      "error",
      "資料庫路徑",
      `WORK_INTELLIGENCE_DB 的值「${databaseSetting}」是磁碟相對路徑，反斜線可能被 shell 吃掉了。`,
      "請改用正斜線，或以引號包住完整絕對路徑（PowerShell 中用單引號）。",
    );
    if (!standalone) addRootSqliteFinding(findings, repositoryRoot);
    return findings;
  }
  const dbPath = databasePathFor(repositoryRoot, { environment, home: homeDirectory || undefined, standalone });
  if (databaseSetting && !isAbsolute(databaseSetting) && databaseSetting !== ":memory:") {
    const base = standalone
      ? `設定目錄 ${configDirectory({ environment, home: homeDirectory || undefined })}`
      : "repo 根目錄";
    addFinding(findings, "ok", "資料庫路徑", `WORK_INTELLIGENCE_DB 是相對路徑，已以${base}解析為 ${dbPath}。`);
  }
  if (!standalone) addRootSqliteFinding(findings, repositoryRoot);
  const database = await inspectDatabaseReadOnly(dbPath);
  const backupDirectory = resolveBackupDirectory(dbPath, parsedEnvironment.data.WORK_INTELLIGENCE_BACKUP_DIR);
  const latestBackup = findLatestAutomaticBackup(dbPath, backupDirectory);
  const backupDetail = latestBackup ? latestBackup.toISOString() : "尚無自動備份";

  if (database.state === "missing") {
    addFinding(
      findings,
      "warning",
      "資料庫",
      dbPath + " 尚未建立；最近自動備份：" + backupDetail + "。",
      `第一次啟動 ${cmd("start")} 後會建立資料庫。`,
    );
  } else if (database.state === "unreadable") {
    addFinding(
      findings,
      "error",
      "資料庫",
      dbPath + " 無法以唯讀模式檢查；大小與 schema 版本無法取得。",
      `確認檔案權限與 SQLite 狀態，再用備份還原或執行 ${cmd("db:backup")}。`,
    );
  } else if (database.state === "unhealthy") {
    addFinding(
      findings,
      "error",
      "資料庫",
      dbPath +
        "，大小 " +
        formatBytes(database.bytes ?? 0) +
        "，integrity_check 失敗，schema v" +
        (database.schemaVersion ?? 0) +
        "；最近自動備份：" +
        backupDetail +
        "。",
      "停止寫入並檢查備份；診斷程序沒有修改資料庫。",
    );
  } else {
    addFinding(
      findings,
      "ok",
      "資料庫",
      dbPath +
        "，大小 " +
        formatBytes(database.bytes ?? 0) +
        "，integrity_check 正常，schema v" +
        (database.schemaVersion ?? 0) +
        "；最近自動備份：" +
        backupDetail +
        "。",
    );
  }

  if (database.state !== "missing") {
    const wide = wideDatabasePermissions(dbPath);
    if (wide.length > 0) {
      addFinding(
        findings,
        "warning",
        "資料庫檔案權限",
        `${wide.map((entry) => `${entry.path}（${entry.mode}）`).join("、")} 允許同一台電腦上的其他使用者存取；資料庫內有工作紀錄。`,
        `執行 chmod 700 與 chmod 600 收緊：資料庫目錄設為 700，資料庫與 -wal、-shm 檔設為 600；診斷程序不會自動修改。若目錄是共用資料夾，請改把資料庫放到專用目錄。`,
      );
    }
  }

  if (
    database.state === "ok" &&
    database.reclaimableBytes !== undefined &&
    shouldSuggestReclaim(database.reclaimableBytes, database.bytes ?? 0)
  ) {
    const share = Math.round((database.reclaimableBytes / Math.max(database.bytes ?? 0, 1)) * 100);
    addFinding(
      findings,
      "warning",
      "可回收空間",
      `資料庫檔案內有 ${formatBytes(database.reclaimableBytes)} 未使用空間（約占 ${share}%）；SQLite 會留給之後的資料重複使用，不影響運作。`,
      `如要縮小檔案，先停止 server 與 Agent，再執行 ${cmd("db:maintain")}（會先備份）；診斷程序不會自動執行。`,
    );
  }

  if (database.maintenance === null) {
    addFinding(
      findings,
      "warning",
      "資料庫維護",
      "尚無維護紀錄。",
      `執行 ${cmd("db:maintain")} 建立備份、整理資料庫並重建搜尋索引。`,
    );
  } else if (database.maintenance) {
    const maintenance = database.maintenance;
    if (maintenance.status === "completed") {
      addFinding(
        findings,
        "ok",
        "資料庫維護",
        `完成於 ${maintenance.completedAt ?? maintenance.startedAt}；備份 ${maintenance.backupFileName}；重新索引 ${maintenance.indexedSessions} 筆 Session、${maintenance.indexedKnowledge} 筆 Knowledge，共 ${maintenance.indexedChunks} 個搜尋段落與 ${maintenance.indexedPaths} 個路徑。`,
      );
    } else {
      addFinding(
        findings,
        "warning",
        "資料庫維護",
        maintenance.status === "running"
          ? `最近一次維護於 ${maintenance.startedAt} 開始但未完成；備份 ${maintenance.backupFileName}。`
          : `最近一次維護於 ${maintenance.completedAt ?? maintenance.startedAt} 未完成；備份 ${maintenance.backupFileName}；分類 ${maintenance.failureCode ?? "DATABASE_MAINTENANCE_FAILED"}。`,
        `確認 server 與 Agent 已停止，再次執行 ${cmd("db:maintain")}；如仍失敗，請依疑難排解從維護前備份還原。`,
      );
    }
  }

  if (database.state === "ok") findings.push(...(await projectionFindings(dbPath, cmd, options.projections)));

  const port = parsedEnvironment.data.WORK_INTELLIGENCE_PORT ?? DEFAULT_SERVER_PORT;
  const apiState = await checkApi(port);
  if (apiState === "healthy") {
    addFinding(findings, "ok", "API", "127.0.0.1:" + port + " 的 /api/health 正常。");
  } else if (apiState === "occupied") {
    addFinding(
      findings,
      "warning",
      "API",
      "port " + port + " 已被占用，但回應不是可識別的 Work Intelligence API。",
      "停止占用該 port 的程式，或設定 WORK_INTELLIGENCE_PORT 後重新啟動。",
    );
  } else {
    addFinding(
      findings,
      "warning",
      "API",
      "port " + port + " 可用，但 /api/health 無法連線。",
      `${standalone ? "" : "在專案根目錄"}執行 ${cmd("start")}。`,
    );
  }

  const agentInspection = inspectAgentConnectionDetails({ homeDirectory, repositoryRoot, environment });
  const { skillFindings, globalHooks, claudeHookExists, codexHookExists } = agentInspection;
  const claudeMcp = agentInspection.claudeMcp;
  const codexMcp = agentInspection.codexMcp;
  const claudePlugin = agentInspection.claudePluginEnabled;
  if (claudePlugin) {
    const duplicated = claudeMcp === "registered" || claudeMcp === "direct" || globalHooks.claudeConfigured;
    addFinding(
      findings,
      duplicated ? "warning" : "ok",
      "Claude Code plugin",
      duplicated
        ? "work-intelligence plugin 已啟用，但全域設定也註冊了 work-intelligence MCP 或 Stop hook；Agent 會看到兩份相同工具與提醒。"
        : "work-intelligence plugin 已啟用，提供 MCP、skill 與 Stop hook。",
      duplicated
        ? `保留一種接法即可：停用 plugin，或移除手動註冊。由 ${cmd("setup:agents")} 安裝的用 ${cmd("setup:agents")} --uninstall 移除（也會移除 Codex 的設定）；手動加入的請執行 claude mcp remove work-intelligence --scope user，並刪除 Claude settings.json 中${hookEntryTarget(agentInspection.claudeOwnHooks, "apps/mcp/dist/finalize-reminder.js")}的 Stop hook。plugin 不會自動移除任何設定。`
        : undefined,
    );
  }
  if (!(claudePlugin && claudeMcp === "missing")) {
    addMcpRegistrationFinding(
      findings,
      "Claude MCP",
      claudeMcp,
      "依 docs/agent-setup.md 以 user scope 註冊 work-intelligence。",
      "無法判定 Claude MCP 註冊狀態；.claude.json 無法讀取或不是有效 JSON。",
      `確認 .claude.json 存在且可讀、格式有效後重新執行 ${cmd("check")}。`,
    );
  }
  const codexPlugin = agentInspection.codexPluginEnabled;
  if (codexPlugin) {
    const duplicateMcp = codexMcp === "registered" || codexMcp === "direct";
    // The plugin brings the save-reminder hooks too; one still in hooks.json runs a second time.
    const duplicateHook = globalHooks.codexConfigured || globalHooks.codexLegacyMatcher;
    const duplicates = [
      duplicateMcp ? "config.toml 也註冊了 work-intelligence MCP" : "",
      duplicateHook ? "hooks.json 也設定了保存提醒 hook" : "",
    ].filter(Boolean);
    addFinding(
      findings,
      duplicates.length ? "warning" : "ok",
      "Codex plugin",
      duplicates.length
        ? `work-intelligence plugin 已啟用，但${duplicates.join("，")}；Agent 會看到兩份相同的工具或提醒。`
        : "work-intelligence plugin 已啟用，提供 MCP、skill 與保存提醒 hook；hook 需在 Codex 的 /hooks 審查並信任才會執行。",
      duplicates.length
        ? [
            "保留一種接法即可：停用 plugin，或移除手動設定。",
            duplicateMcp ? "執行 codex mcp remove work-intelligence。" : "",
            duplicateHook
              ? `刪除 Codex hooks.json 中${hookEntryTarget(agentInspection.codexOwnHooks, "apps/mcp/dist/codex-finalize-reminder.js")}的項目。`
              : "",
            "plugin 不會自動移除任何設定。",
          ].join("")
        : "在 Codex 執行 /hooks，檢視並信任 work-intelligence plugin 的 hooks。",
    );
  }
  if (!(codexPlugin && codexMcp === "missing")) {
    addMcpRegistrationFinding(
      findings,
      "Codex MCP",
      codexMcp,
      "依 docs/agent-setup.md 註冊 work-intelligence MCP。",
      "無法判定 Codex MCP 註冊狀態；config.toml 無法讀取或格式無法判定。",
      `確認 CODEX_HOME 下的 config.toml 存在且可讀、格式有效後重新執行 ${cmd("check")}。`,
    );
  }

  for (const finding of skillFindings) {
    if (claudePlugin && finding.componentId === "claudeSkill" && finding.state === "missing") continue;
    // The Codex plugin carries its own copy of the skill.
    if (codexPlugin && finding.componentId !== "claudeSkill" && finding.state === "missing") continue;
    const title =
      finding.componentId === "codexSkill"
        ? "Codex canonical work-intelligence skill"
        : finding.componentId === "codexLegacySkill"
          ? "Codex legacy compatibility skill"
          : "Claude Code work-intelligence skill";
    addFinding(
      findings,
      finding.state === "current" ? "ok" : "warning",
      title,
      finding.detail,
      finding.state === "current" ? undefined : `執行 ${cmd("setup:agents")} 預覽並依提示安裝或更新 skill。`,
    );
  }

  const claudeHooks = agentInspection.claudeHooks;
  const claudeHookState = agentInspection.connections.claudeCode.hook;
  const staleFix = `重新執行 ${cmd("setup:agents")} 預覽後確認，或在桌面 App 的 Agent 頁選擇「改由桌面 App 管理…」。`;
  if (!(claudePlugin && claudeHooks.source === "plugin"))
    addFinding(
      findings,
      claudeHookState === "installed" ? "ok" : "warning",
      "Claude 全域 hook",
      claudeHookState === "unknown"
        ? "無法判定 Claude Stop hook 狀態；settings.json 無法讀取或不是有效 JSON。"
        : claudeHookState === "disabled"
          ? "settings.json 設定了 disableAllHooks；Claude Code 不會執行任何 hook。"
          : claudeHookState === "stale"
            ? staleHookDetail(claudeHooks)
            : claudeHookState === "installed"
              ? globalHooks.claudeCompactionConfigured
                ? `全域 Stop、PreCompact 與 SessionStart（compact）hook 已設定指向${hookTargetLabel(claudeHooks.source)}${
                    globalHooks.claudeStartGuardConfigured ? "" : "，未設定 PreToolUse hook（保存前提示開始時間）"
                  }；doctor 只檢查設定檔，沒有執行 hook。`
                : "全域 Stop hook 已設定，但未設定 PreCompact 與 SessionStart（compact）hook，上下文壓縮後可能遺失未保存工作的開始時間與改過的檔案；doctor 沒有執行 hook。"
              : claudeHookExists
                ? "dist 腳本存在，但目前 Claude 設定目錄的 settings.json 沒有指向它的 Stop hook。"
                : "apps/mcp/dist/finalize-reminder.js 不存在。",
      claudeHookState === "installed"
        ? globalHooks.claudeCompactionConfigured
          ? globalHooks.claudeStartGuardConfigured
            ? "在 Claude Code 工作階段確認 Stop hook 執行與提醒結果。"
            : `執行 ${cmd("setup:agents")}，預覽後確認即可補上 PreToolUse hook（保存前提示開始時間），或更新 plugin。`
          : `執行 ${cmd("setup:agents")}，預覽後確認即可補上壓縮前後的提醒 hook。`
        : claudeHookState === "unknown"
          ? `確認 Claude 設定目錄中的 settings.json 存在且可讀、格式有效後重新執行 ${cmd("check")}。`
          : claudeHookState === "disabled"
            ? `如要使用保存提醒，請手動移除 settings.json 的 disableAllHooks，再重跑 ${cmd("check")}。`
            : claudeHookState === "stale"
              ? staleFix
              : standalone
                ? `執行 ${cmd("setup:agents")} 設定全域 Claude hook。`
                : "先執行 pnpm build，再依 docs/agent-setup.md 設定全域 Claude hook。",
    );
  const codexHooks = agentInspection.codexHooks;
  const codexHookState = agentInspection.connections.codex.hook;
  if (!(codexPlugin && (codexHookState === "missing" || codexHookState === "installed" || codexHookState === "stale")))
    addFinding(
      findings,
      codexHookState === "installed" ? "ok" : "warning",
      "Codex 全域 hook",
      codexHookState === "unknown"
        ? "無法判定 Codex hook 狀態；config.toml 或 hooks.json 無法讀取或格式無法判定。"
        : codexHookState === "disabled"
          ? "config.toml 明確停用了 Codex hooks；hooks.json 即使有設定也不代表會執行。"
          : codexHookState === "installed"
            ? `${
                globalHooks.codexSegmentStartConfigured
                  ? "PostToolUse、Stop 與 UserPromptSubmit hook 已設定"
                  : "PostToolUse 與 Stop hook 已設定，未設定 UserPromptSubmit"
              }${
                globalHooks.codexCompactionConfigured ? "" : "，未設定壓縮後提醒的 SessionStart（compact）hook"
              }${globalHooks.codexStartGuardConfigured ? "" : "，未設定 PreToolUse hook（保存前提示開始時間）"}；Codex 仍需在 /hooks 審查並信任，doctor 沒有執行 hook。`
            : codexHookState === "stale"
              ? globalHooks.codexLegacyMatcher
                ? "PostToolUse hook 仍使用 MCP dispatcher 之前的舊 matcher，漏掉 work_write_idempotent 的 finalize 呼叫。"
                : staleHookDetail(codexHooks)
              : codexHookExists
                ? "dist 腳本存在，但目前 Codex hooks 設定目錄未同時設定指定的 PostToolUse 與 Stop hook。"
                : "apps/mcp/dist/codex-finalize-reminder.js 不存在。",
      codexHookState === "unknown"
        ? `確認 CODEX_HOME 下的 config.toml 與 hooks.json 存在且可讀、格式有效後重新執行 ${cmd("check")}。`
        : codexHookState === "disabled"
          ? `如要使用此 hook，請先手動檢視並調整 Codex config.toml 的 [features].hooks 設定，再重跑 ${cmd("check")}。`
          : codexHookState === "installed"
            ? globalHooks.codexCompactionConfigured &&
              globalHooks.codexSegmentStartConfigured &&
              globalHooks.codexStartGuardConfigured
              ? "在 Codex 執行 /hooks，檢視並信任 Work Intelligence hooks；再於工作階段確認執行結果。"
              : `執行 ${cmd("setup:agents")} 補上缺少的選用 hook；之後在 Codex 執行 /hooks，檢視並信任 Work Intelligence hooks。`
            : codexHookState === "stale"
              ? globalHooks.codexLegacyMatcher
                ? `執行 ${cmd("setup:agents")}，預覽後確認即可更新 matcher；更新後在 Codex /hooks 重新信任。`
                : staleFix
              : standalone
                ? `執行 ${cmd("setup:agents")} 設定全域 Codex hook。`
                : "先執行 pnpm build，再依 docs/agent-setup.md 設定全域 Codex hook。",
    );
  return findings;
}

export function formatDoctorFindings(findings: DoctorFinding[]): string {
  const icon = { ok: "✓", warning: "⚠", error: "✗" } as const;
  const lines = ["Work Intelligence 唯讀診斷"];
  for (const finding of findings) {
    lines.push(icon[finding.severity] + " " + finding.title + "： " + finding.detail);
    if (finding.recommendation) {
      lines.push("  建議：" + finding.recommendation);
    }
  }
  const errors = findings.filter((finding) => finding.severity === "error").length;
  const warnings = findings.filter((finding) => finding.severity === "warning").length;
  lines.push("結果：" + errors + " 個錯誤，" + warnings + " 個提醒。");
  return lines.join("\n");
}

export async function runDoctorCli(): Promise<number> {
  const findings = await collectDoctorFindings();
  console.log(formatDoctorFindings(findings));
  return findings.some((finding) => finding.severity === "error") ? 1 : 0;
}

/** What `doctor.ts` runs: the diagnosis as a process, with its exit code. */
export async function runDoctorProcess(): Promise<void> {
  try {
    const exitCode = await runDoctorCli();
    if (exitCode !== 0) process.exitCode = exitCode;
  } catch {
    console.error("Work Intelligence 唯讀診斷無法完成；請確認 Node.js 環境後重試。");
    process.exitCode = 1;
  }
}
