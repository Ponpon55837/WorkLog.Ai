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
  agentSkillFindingText,
  inspectAgentSkillCopies,
  inspectHookInstallation,
  type AgentSetupFinding,
  type CodexHooksFeature,
  type HookEventInspection,
  type HookInstallation,
  unknownHookInstallation,
  claudeLocation,
  targetPath,
  inspectMovedAgents,
} from "@work-intelligence/agent-setup";
import { processLanguage, type DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { DOCTOR_TEXT } from "./doctor-text.js";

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

function inspectClaudeMcpState(path: string): McpRegistrationInspection {
  const none = (state: AgentMcpRegistrationState): McpRegistrationInspection => ({ state, source: null });
  const file = inspectJsonConfigFile(path);
  if (file.state === "unreadable") return none("unknown");
  if (file.state === "missing") return none("missing");
  const server = record(record(file.config?.mcpServers)?.["work-intelligence"]);
  if (!server) return none("missing");
  return mcpRegistrationOf(server);
}

function hookEntryTarget(installation: HookInstallation, script: string, language: DisplayLanguage): string {
  const sources = new Set(installation.events.map((event) => (event.state === "installed" ? event.source : null)));
  const launcher = sources.has("app");
  const checkout = sources.has("checkout");
  if (launcher && checkout) return DOCTOR_TEXT.hookTargetBoth[language](script);
  if (launcher) return DOCTOR_TEXT.hookTargetLauncher[language]();
  if (checkout) return DOCTOR_TEXT.hookTargetScript[language](script);
  return DOCTOR_TEXT.hookTargetOwn[language]();
}

function hookTargetLabel(source: AgentRegistrationSource | null, language: DisplayLanguage): string {
  return source === "app" ? DOCTOR_TEXT.targetLauncher[language]() : DOCTOR_TEXT.targetCheckout[language]();
}

function staleHookReason(installation: HookInstallation) {
  return installation.events.find((event) => event.required && event.state === "stale")?.reason;
}

function staleHookDetail(installation: HookInstallation, language: DisplayLanguage): string {
  const reason = staleHookReason(installation);
  if (reason === "shim-differs") return DOCTOR_TEXT.staleShim[language]();
  if (reason === "script-missing") return DOCTOR_TEXT.staleScript[language]();
  if (reason === "shell-outdated") return DOCTOR_TEXT.staleShell[language]();
  return DOCTOR_TEXT.staleConfig[language]();
}

function addMcpRegistrationFinding(
  findings: DoctorFinding[],
  label: string,
  state: AgentMcpRegistrationState,
  missingFix: string,
  unknownDetail: string,
  unknownFix: string,
  language: DisplayLanguage,
): void {
  if (state === "registered") {
    addFinding(findings, "ok", label, DOCTOR_TEXT.mcpRegistered[language]());
  } else if (state === "direct") {
    addFinding(findings, "warning", label, DOCTOR_TEXT.mcpDirect[language](), DOCTOR_TEXT.mcpDirectFix[language]());
  } else if (state === "other") {
    addFinding(
      findings,
      "warning",
      label,
      DOCTOR_TEXT.mcpOther[language](),
      DOCTOR_TEXT.mcpOtherFix[language](commandName("setup:agents")),
    );
  } else if (state === "missing") {
    addFinding(findings, "warning", label, DOCTOR_TEXT.mcpMissing[language](), missingFix);
  } else {
    addFinding(findings, "warning", label, unknownDetail, unknownFix);
  }
}

function inspectAgentConnectionDetails(options: AgentConnectionInspectionOptions = {}): AgentConnectionInspection {
  const environment = options.environment ?? process.env;
  const homeDirectory = options.homeDirectory ?? environment.HOME ?? environment.USERPROFILE ?? "";
  const repositoryRoot = options.repositoryRoot ?? ROOT_DIRECTORY;
  const codexHomeDirectory = resolve(environment.CODEX_HOME?.trim() || join(homeDirectory, ".codex"));
  const claude = claudeLocation(environment);
  const claudeConfigDirectory = resolve(claude.claudeConfigDirectory ?? join(homeDirectory, ".claude"));
  const claudeMcp = inspectClaudeMcpState(targetPath("claudeMcp", { homeDirectory, ...claude }));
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

/** What the finding of a sound database adds when some rows break a foreign key. */
function violationsNote(count: number | undefined, language: DisplayLanguage): string {
  return count ? DOCTOR_TEXT.foreignKeyViolations[language](count) : "";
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

function readPackageManagerVersion(language: DisplayLanguage): { required: string; installed?: string } {
  let required = DOCTOR_TEXT.unknown[language]();
  try {
    const rootPackage: unknown = JSON.parse(readFileSync(join(ROOT_DIRECTORY, "package.json"), "utf8"));
    const parsed = ROOT_PACKAGE_SCHEMA.safeParse(rootPackage);
    if (parsed.success) {
      required =
        parsed.data.packageManager?.slice("pnpm@".length).split("+")[0] ??
        parsed.data.engines?.pnpm ??
        DOCTOR_TEXT.unknown[language]();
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
export function nodeFinding(nodeVersion: string, sqlite: SqliteProbe, language: DisplayLanguage): DoctorFinding {
  const missing = !sqlite.sqlite
    ? DOCTOR_TEXT.nodeNoSqlite[language]()
    : !sqlite.fts5
      ? DOCTOR_TEXT.nodeNoFts5[language]()
      : unsupportedNodeMessage(SUPPORTED_NODE_RANGE, nodeVersion, language) !== undefined
        ? DOCTOR_TEXT.nodeOutOfRange[language](SUPPORTED_NODE_RANGE)
        : undefined;
  const walReset = sqlite.version ? getSqliteRuntimeStatus(sqlite.version) : undefined;
  const walResetAffected = walReset !== undefined && !walReset.walResetFixed;
  const wal = walReset ? { version: walReset.version, affected: walResetAffected } : undefined;
  return {
    severity: missing ? "error" : walResetAffected ? "warning" : "ok",
    title: "Node.js",
    detail: DOCTOR_TEXT.nodeDetail[language](nodeVersion, sqlite.sqlite, sqlite.fts5, wal, SUPPORTED_NODE_RANGE),
    recommendation: missing
      ? DOCTOR_TEXT.nodeMissingFix[language](SUPPORTED_NODE_RANGE, missing)
      : walResetAffected
        ? DOCTOR_TEXT.nodeWalFix[language](SUPPORTED_NODE_RANGE, walReset.fixedIn ?? undefined)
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

function envFailure(language: DisplayLanguage): DoctorFinding {
  return {
    severity: "error",
    title: DOCTOR_TEXT.envTitle[language](),
    detail: DOCTOR_TEXT.envDetail[language](),
    recommendation: DOCTOR_TEXT.envFix[language](),
  };
}

function addRootSqliteFinding(findings: DoctorFinding[], repositoryRoot: string, language: DisplayLanguage): void {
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
    DOCTOR_TEXT.rootDbTitle[language](),
    DOCTOR_TEXT.rootDbDetail[language](names),
    DOCTOR_TEXT.rootDbFix[language](),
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
  language: DisplayLanguage,
): void {
  const inspection = inspectStandalonePackage(options);
  const missingSummary = DOCTOR_TEXT.missingSummary[language](
    inspection.missingFiles.slice(0, 8),
    inspection.missingFiles.length,
  );
  const reinstall = DOCTOR_TEXT.reinstall[language]();
  addFinding(
    findings,
    inspection.missingFiles.length === 0 ? "ok" : "warning",
    DOCTOR_TEXT.packageFilesTitle[language](),
    inspection.missingFiles.length === 0
      ? DOCTOR_TEXT.packageFilesOk[language]()
      : DOCTOR_TEXT.packageFilesMissing[language](missingSummary),
    inspection.missingFiles.length === 0 ? undefined : reinstall,
  );
  const { versions } = inspection;
  const unreadable = DOCTOR_TEXT.unreadableVersion[language]();
  addFinding(
    findings,
    inspection.versionsAgree ? "ok" : "warning",
    DOCTOR_TEXT.packageVersionTitle[language](),
    inspection.versionsAgree
      ? DOCTOR_TEXT.packageVersionOk[language](versions.running)
      : DOCTOR_TEXT.packageVersionMismatch[language](
          versions.running,
          versions.package ?? unreadable,
          versions.libexec ?? unreadable,
        ),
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
  language: DisplayLanguage,
): Promise<DoctorFinding[]> {
  const findings: DoctorFinding[] = [];
  let statuses: ProjectionStatus[];
  try {
    const { inspectProjections, PROJECTIONS } = await import("@work-intelligence/storage");
    statuses = inspectProjections(databasePath, given ?? PROJECTIONS);
  } catch {
    addFinding(
      findings,
      "warning",
      DOCTOR_TEXT.projectionsTitle[language](),
      DOCTOR_TEXT.projectionsUnreadable[language](),
    );
    return findings;
  }
  for (const status of statuses) {
    const title = DOCTOR_TEXT.projectionTitle[language](status.name);
    const rest = DOCTOR_TEXT.projectionRest[language](status.groupWalks, status.skipped, status.holdsReclaim);
    if (status.codeVersion === undefined) {
      addFinding(
        findings,
        "warning",
        title,
        DOCTOR_TEXT.projectionUnknown[language](status.state?.version) + rest,
        DOCTOR_TEXT.projectionUnknownFix[language](),
      );
    } else if (!status.state) {
      addFinding(findings, "ok", title, DOCTOR_TEXT.projectionNotBuilt[language]() + rest);
    } else if (status.state.version > status.codeVersion) {
      addFinding(
        findings,
        "warning",
        title,
        DOCTOR_TEXT.projectionNewer[language](status.state.version, status.codeVersion) + rest,
        DOCTOR_TEXT.projectionNewerFix[language](),
      );
    } else {
      const state =
        status.state.version < status.codeVersion
          ? DOCTOR_TEXT.projectionOutdated[language](status.state.version, status.codeVersion)
          : status.current
            ? DOCTOR_TEXT.projectionCurrent[language]()
            : DOCTOR_TEXT.projectionPending[language](status.pendingRevision);
      // The position is the projection's own key and may quote stored text, so it is not printed.
      const build = status.build ? DOCTOR_TEXT.projectionBuilding[language]() : "";
      addFinding(
        findings,
        status.skipped > 0 ? "warning" : "ok",
        title,
        state + build + DOCTOR_TEXT.projectionGap[language](status.state.revisionGap) + rest,
        status.skipped > 0
          ? DOCTOR_TEXT.projectionSkippedFix[language](`${cmd("db:projections")} rebuild ${status.name}`)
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
    /** Defaults to the language the process decided. */
    language?: DisplayLanguage;
    /** The projections reported; those of this build when absent. */
    projections?: readonly ProjectionDefinition[];
  } = {},
): Promise<DoctorFinding[]> {
  const language = options.language ?? processLanguage();
  const environment = options.environment ?? process.env;
  const homeDirectory = options.homeDirectory ?? environment.HOME ?? environment.USERPROFILE ?? "";
  const repositoryRoot = options.repositoryRoot ?? ROOT_DIRECTORY;
  const standalone = options.standalone ?? STANDALONE;
  const cmd = (script: string): string => commandName(script, standalone);
  const parsedEnvironment = ENVIRONMENT_SCHEMA.safeParse(environment);
  const findings: DoctorFinding[] = [];

  const sqlite = await probeSqlite();
  findings.push(nodeFinding(process.versions.node, sqlite, language));

  if (standalone) {
    addStandalonePackageFindings(
      findings,
      {
        packageRoot: options.packageRoot ?? resolve(repositoryRoot, ".."),
        libexecRoot: repositoryRoot,
        appVersion: options.appVersion ?? APP_VERSION,
      },
      language,
    );
  } else {
    const packageManager = readPackageManagerVersion(language);
    const pnpmMatches = versionRequirementSatisfied(packageManager.installed, packageManager.required);
    addFinding(
      findings,
      pnpmMatches ? "ok" : "warning",
      "pnpm",
      packageManager.installed
        ? DOCTOR_TEXT.pnpmVersion[language](packageManager.installed, packageManager.required)
        : DOCTOR_TEXT.pnpmUnknown[language](packageManager.required),
      pnpmMatches ? undefined : DOCTOR_TEXT.pnpmFix[language](cmd("check")),
    );

    const missingDist = expectedDistFiles(repositoryRoot).filter(
      (path) => path.includes("*") || !existsSync(resolve(repositoryRoot, path)),
    );
    const missingDistSummary = DOCTOR_TEXT.missingSummary[language](missingDist.slice(0, 8), missingDist.length);
    addFinding(
      findings,
      missingDist.length === 0 ? "ok" : "warning",
      DOCTOR_TEXT.buildTitle[language](),
      missingDist.length === 0
        ? DOCTOR_TEXT.buildOk[language]()
        : DOCTOR_TEXT.buildMissing[language](missingDistSummary),
      missingDist.length === 0 ? undefined : DOCTOR_TEXT.buildFix[language](),
    );
  }

  const databaseSetting = parsedEnvironment.success ? parsedEnvironment.data.WORK_INTELLIGENCE_DB : undefined;
  const databaseDriveRelative = databaseSetting !== undefined && isDriveRelativePath(databaseSetting);

  if (standalone) {
    addFinding(findings, "ok", DOCTOR_TEXT.serviceTitle[language](), DOCTOR_TEXT.serviceStandalone[language]());
  } else {
    const mcpRuntime = getMcpRuntimeStatus(repositoryRoot);
    const mcpRuntimeHealthy =
      mcpRuntime.monitoringAvailable &&
      mcpRuntime.activeProcesses > 0 &&
      !mcpRuntime.restartRequired &&
      !mcpRuntime.updateAvailable;
    // Worded from the state, not from mcpRuntime.message: that sentence is the zh-TW one MCP and the Web show.
    const mcpRuntimeDetail =
      mcpRuntime.updateAvailable && !mcpRuntime.restartRequired
        ? DOCTOR_TEXT.mcpUpdatable[language](mcpRuntime.updateAvailableProcesses)
        : mcpRuntime.restartRequired
          ? DOCTOR_TEXT.mcpRestart[language](
              mcpRuntime.activeProcesses,
              mcpRuntime.outdatedProcesses,
              mcpRuntime.monitoringAvailable
                ? DOCTOR_TEXT.mcpBuildChanged[language]()
                : DOCTOR_TEXT.mcpBuildUnverified[language](),
            )
          : mcpRuntime.activeProcesses > 0 && mcpRuntime.monitoringAvailable
            ? DOCTOR_TEXT.mcpCurrent[language](mcpRuntime.activeProcesses)
            : DOCTOR_TEXT.mcpNoConnections[language]();
    addFinding(
      findings,
      mcpRuntimeHealthy ? "ok" : "warning",
      "MCP runtime",
      mcpRuntimeDetail,
      mcpRuntimeHealthy
        ? undefined
        : mcpRuntime.restartRequired
          ? DOCTOR_TEXT.mcpReconnect[language]()
          : mcpRuntime.updateAvailable
            ? DOCTOR_TEXT.mcpCompatible[language]()
            : mcpRuntime.monitoringAvailable
              ? DOCTOR_TEXT.mcpNoHeartbeat[language]()
              : DOCTOR_TEXT.mcpRebuild[language](),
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
    const userServiceNodeIssue = userServiceNodeProblem(userServiceNode, cmd("service:install"), language);
    const userServiceHealthy =
      (userService.state === "running" && userService.enabled !== false) ||
      userService.state === "not_installed" ||
      userService.state === "unsupported";
    addFinding(
      findings,
      userServiceNodeIssue ? "error" : userServiceHealthy ? "ok" : "warning",
      DOCTOR_TEXT.serviceTitle[language](),
      DOCTOR_TEXT.serviceDetail[language](
        userService.manager ?? DOCTOR_TEXT.noManager[language](),
        DOCTOR_TEXT.serviceState[language](userService.state),
        userService.databasePath,
        userService.backupDirectory,
        userService.logPath,
        userServiceNode && {
          executable: userServiceNode.executable,
          version: userServiceNode.version ?? DOCTOR_TEXT.cannotRun[language](),
        },
      ),
      userServiceNodeIssue
        ? userServiceNodeIssue
        : userService.state === "not_installed"
          ? DOCTOR_TEXT.serviceInstallFix[language](cmd("service:install"))
          : userService.state === "invalid"
            ? DOCTOR_TEXT.serviceInvalidFix[language](cmd("service:install"), cmd("service:restart"))
            : userServiceHealthy
              ? undefined
              : DOCTOR_TEXT.serviceStatusFix[language](cmd("service:status"), cmd("service:install")),
    );
  }

  if (!parsedEnvironment.success) {
    findings.push(envFailure(language));
    return findings;
  }

  if (databaseDriveRelative) {
    addFinding(
      findings,
      "error",
      DOCTOR_TEXT.dbPathTitle[language](),
      DOCTOR_TEXT.driveRelative[language](databaseSetting),
      DOCTOR_TEXT.driveRelativeFix[language](),
    );
    if (!standalone) addRootSqliteFinding(findings, repositoryRoot, language);
    return findings;
  }
  const dbPath = databasePathFor(repositoryRoot, { environment, home: homeDirectory || undefined, standalone });
  if (databaseSetting && !isAbsolute(databaseSetting) && databaseSetting !== ":memory:") {
    const base = standalone
      ? DOCTOR_TEXT.configBase[language](configDirectory({ environment, home: homeDirectory || undefined }))
      : DOCTOR_TEXT.repoRootBase[language]();
    addFinding(findings, "ok", DOCTOR_TEXT.dbPathTitle[language](), DOCTOR_TEXT.relativePath[language](base, dbPath));
  }
  if (!standalone) addRootSqliteFinding(findings, repositoryRoot, language);
  const database = await inspectDatabaseReadOnly(dbPath);
  const backupDirectory = resolveBackupDirectory(dbPath, parsedEnvironment.data.WORK_INTELLIGENCE_BACKUP_DIR);
  const latestBackup = findLatestAutomaticBackup(dbPath, backupDirectory);
  const backupDetail = latestBackup ? latestBackup.toISOString() : DOCTOR_TEXT.noBackup[language]();

  if (database.state === "missing") {
    addFinding(
      findings,
      "warning",
      DOCTOR_TEXT.databaseTitle[language](),
      DOCTOR_TEXT.dbMissing[language](dbPath, backupDetail),
      DOCTOR_TEXT.dbMissingFix[language](cmd("start")),
    );
  } else if (database.state === "unreadable") {
    addFinding(
      findings,
      "error",
      DOCTOR_TEXT.databaseTitle[language](),
      DOCTOR_TEXT.dbUnreadable[language](dbPath),
      DOCTOR_TEXT.dbUnreadableFix[language](cmd("db:backup")),
    );
  } else if (database.state === "unhealthy") {
    addFinding(
      findings,
      "error",
      DOCTOR_TEXT.databaseTitle[language](),
      DOCTOR_TEXT.dbUnhealthy[language](
        dbPath,
        formatBytes(database.bytes ?? 0),
        database.schemaVersion ?? 0,
        backupDetail,
      ),
      DOCTOR_TEXT.dbUnhealthyFix[language](),
    );
  } else {
    addFinding(
      findings,
      "ok",
      DOCTOR_TEXT.databaseTitle[language](),
      DOCTOR_TEXT.dbOk[language](dbPath, formatBytes(database.bytes ?? 0), database.schemaVersion ?? 0, backupDetail) +
        violationsNote(database.foreignKeyViolations, language),
    );
  }

  if (database.state !== "missing") {
    const wide = wideDatabasePermissions(dbPath);
    if (wide.length > 0) {
      addFinding(
        findings,
        "warning",
        DOCTOR_TEXT.permissionsTitle[language](),
        DOCTOR_TEXT.permissions[language](wide),
        DOCTOR_TEXT.permissionsFix[language](),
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
      DOCTOR_TEXT.reclaimTitle[language](),
      DOCTOR_TEXT.reclaim[language](formatBytes(database.reclaimableBytes), share),
      DOCTOR_TEXT.reclaimFix[language](cmd("db:maintain")),
    );
  }

  if (database.maintenance === null) {
    addFinding(
      findings,
      "warning",
      DOCTOR_TEXT.maintenanceTitle[language](),
      DOCTOR_TEXT.neverMaintained[language](),
      DOCTOR_TEXT.neverMaintainedFix[language](cmd("db:maintain")),
    );
  } else if (database.maintenance) {
    const maintenance = database.maintenance;
    if (maintenance.status === "completed") {
      addFinding(
        findings,
        "ok",
        DOCTOR_TEXT.maintenanceTitle[language](),
        DOCTOR_TEXT.maintained[language](
          maintenance.completedAt ?? maintenance.startedAt,
          maintenance.backupFileName,
          maintenance.indexedSessions,
          maintenance.indexedKnowledge,
          maintenance.indexedChunks,
          maintenance.indexedPaths,
        ),
      );
    } else {
      addFinding(
        findings,
        "warning",
        DOCTOR_TEXT.maintenanceTitle[language](),
        maintenance.status === "running"
          ? DOCTOR_TEXT.maintenanceUnfinished[language](maintenance.startedAt, maintenance.backupFileName)
          : DOCTOR_TEXT.maintenanceFailed[language](
              maintenance.completedAt ?? maintenance.startedAt,
              maintenance.backupFileName,
              maintenance.failureCode ?? "DATABASE_MAINTENANCE_FAILED",
            ),
        DOCTOR_TEXT.maintenanceFix[language](cmd("db:maintain")),
      );
    }
  }

  if (database.state === "ok") findings.push(...(await projectionFindings(dbPath, cmd, options.projections, language)));

  const port = parsedEnvironment.data.WORK_INTELLIGENCE_PORT ?? DEFAULT_SERVER_PORT;
  const apiState = await checkApi(port);
  if (apiState === "healthy") {
    addFinding(findings, "ok", "API", DOCTOR_TEXT.apiHealthy[language](port));
  } else if (apiState === "occupied") {
    addFinding(
      findings,
      "warning",
      "API",
      DOCTOR_TEXT.apiOccupied[language](port),
      DOCTOR_TEXT.apiOccupiedFix[language](),
    );
  } else {
    addFinding(
      findings,
      "warning",
      "API",
      DOCTOR_TEXT.apiOffline[language](port),
      DOCTOR_TEXT.apiOfflineFix[language](standalone, cmd("start")),
    );
  }

  const agentInspection = inspectAgentConnectionDetails({ homeDirectory, repositoryRoot, environment });
  const { skillFindings, globalHooks, claudeHookExists, codexHookExists } = agentInspection;
  const claudeMcp = agentInspection.claudeMcp;
  const codexMcp = agentInspection.codexMcp;
  const claude = claudeLocation(environment);
  const codexHome = environment.CODEX_HOME?.trim();
  const moved = inspectMovedAgents({
    homeDirectory,
    repositoryRoot,
    language,
    ...claude,
    ...(codexHome ? { codexHomeDirectory: codexHome } : {}),
  });
  for (const [agent, name] of [
    ["claude-code", "Claude Code"],
    ["codex", "Codex"],
  ] as const) {
    const notice = moved[agent];
    if (!notice) continue;
    const fix = DOCTOR_TEXT.movedFix[language](`${cmd("setup:agents")} --uninstall`);
    addFinding(findings, "warning", DOCTOR_TEXT.movedTitle[language](name), notice, fix);
  }
  const claudePlugin = agentInspection.claudePluginEnabled;
  if (claudePlugin) {
    const duplicated = claudeMcp === "registered" || claudeMcp === "direct" || globalHooks.claudeConfigured;
    addFinding(
      findings,
      duplicated ? "warning" : "ok",
      "Claude Code plugin",
      duplicated ? DOCTOR_TEXT.claudePluginDuplicated[language]() : DOCTOR_TEXT.claudePluginOk[language](),
      duplicated
        ? DOCTOR_TEXT.claudePluginFix[language](
            cmd("setup:agents"),
            hookEntryTarget(agentInspection.claudeOwnHooks, "apps/mcp/dist/finalize-reminder.js", language),
          )
        : undefined,
    );
  }
  if (!(claudePlugin && claudeMcp === "missing")) {
    addMcpRegistrationFinding(
      findings,
      "Claude MCP",
      claudeMcp,
      DOCTOR_TEXT.claudeMcpFix[language](),
      DOCTOR_TEXT.claudeMcpUnknown[language](),
      DOCTOR_TEXT.claudeMcpUnknownFix[language](cmd("check")),
      language,
    );
  }
  const codexPlugin = agentInspection.codexPluginEnabled;
  if (codexPlugin) {
    const duplicateMcp = codexMcp === "registered" || codexMcp === "direct";
    // The plugin brings the save-reminder hooks too; one still in hooks.json runs a second time.
    const duplicateHook = globalHooks.codexConfigured || globalHooks.codexLegacyMatcher;
    const duplicates = [
      duplicateMcp ? DOCTOR_TEXT.codexDuplicateMcp[language]() : "",
      duplicateHook ? DOCTOR_TEXT.codexDuplicateHook[language]() : "",
    ].filter(Boolean);
    addFinding(
      findings,
      duplicates.length ? "warning" : "ok",
      "Codex plugin",
      duplicates.length
        ? DOCTOR_TEXT.codexPluginDuplicated[language](duplicates)
        : DOCTOR_TEXT.codexPluginOk[language](),
      duplicates.length
        ? DOCTOR_TEXT.sentences[language](
            [
              DOCTOR_TEXT.codexKeepOne[language](),
              duplicateMcp ? DOCTOR_TEXT.codexRemoveMcp[language]() : "",
              duplicateHook
                ? DOCTOR_TEXT.codexRemoveHook[language](
                    hookEntryTarget(
                      agentInspection.codexOwnHooks,
                      "apps/mcp/dist/codex-finalize-reminder.js",
                      language,
                    ),
                  )
                : "",
              DOCTOR_TEXT.pluginKeeps[language](),
            ].filter(Boolean),
          )
        : DOCTOR_TEXT.codexTrustPlugin[language](),
    );
  }
  if (!(codexPlugin && codexMcp === "missing")) {
    addMcpRegistrationFinding(
      findings,
      "Codex MCP",
      codexMcp,
      DOCTOR_TEXT.codexMcpFix[language](),
      DOCTOR_TEXT.codexMcpUnknown[language](),
      DOCTOR_TEXT.codexMcpUnknownFix[language](cmd("check")),
      language,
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
      agentSkillFindingText(finding.reason, language),
      finding.state === "current" ? undefined : DOCTOR_TEXT.skillFix[language](cmd("setup:agents")),
    );
  }

  const claudeHooks = agentInspection.claudeHooks;
  const claudeHookState = agentInspection.connections.claudeCode.hook;
  const staleFix = DOCTOR_TEXT.staleFix[language](cmd("setup:agents"));
  if (!(claudePlugin && claudeHooks.source === "plugin"))
    addFinding(
      findings,
      claudeHookState === "installed" ? "ok" : "warning",
      DOCTOR_TEXT.claudeHookTitle[language](),
      claudeHookState === "unknown"
        ? DOCTOR_TEXT.claudeHookUnknown[language]()
        : claudeHookState === "disabled"
          ? DOCTOR_TEXT.claudeHookDisabled[language]()
          : claudeHookState === "stale"
            ? staleHookDetail(claudeHooks, language)
            : claudeHookState === "installed"
              ? globalHooks.claudeCompactionConfigured
                ? DOCTOR_TEXT.claudeHookInstalled[language](
                    hookTargetLabel(claudeHooks.source, language),
                    globalHooks.claudeStartGuardConfigured,
                  )
                : DOCTOR_TEXT.claudeHookNoCompaction[language]()
              : claudeHookExists
                ? DOCTOR_TEXT.claudeHookAbsent[language]()
                : DOCTOR_TEXT.scriptMissing[language]("apps/mcp/dist/finalize-reminder.js"),
      claudeHookState === "installed"
        ? globalHooks.claudeCompactionConfigured
          ? globalHooks.claudeStartGuardConfigured
            ? DOCTOR_TEXT.claudeHookConfirm[language]()
            : DOCTOR_TEXT.claudeHookAddGuard[language](cmd("setup:agents"))
          : DOCTOR_TEXT.claudeHookAddCompaction[language](cmd("setup:agents"))
        : claudeHookState === "unknown"
          ? DOCTOR_TEXT.claudeHookUnknownFix[language](cmd("check"))
          : claudeHookState === "disabled"
            ? DOCTOR_TEXT.claudeHookDisabledFix[language](cmd("check"))
            : claudeHookState === "stale"
              ? staleHookReason(claudeHooks) === "shell-outdated"
                ? DOCTOR_TEXT.staleShellFix[language]()
                : staleFix
              : standalone
                ? DOCTOR_TEXT.claudeHookSetup[language](cmd("setup:agents"))
                : DOCTOR_TEXT.claudeHookBuild[language](),
    );
  const codexHooks = agentInspection.codexHooks;
  const codexHookState = agentInspection.connections.codex.hook;
  if (!(codexPlugin && (codexHookState === "missing" || codexHookState === "installed" || codexHookState === "stale")))
    addFinding(
      findings,
      codexHookState === "installed" ? "ok" : "warning",
      DOCTOR_TEXT.codexHookTitle[language](),
      codexHookState === "unknown"
        ? DOCTOR_TEXT.codexHookUnknown[language]()
        : codexHookState === "disabled"
          ? DOCTOR_TEXT.codexHookDisabled[language]()
          : codexHookState === "installed"
            ? DOCTOR_TEXT.codexHookInstalled[language](
                globalHooks.codexSegmentStartConfigured,
                globalHooks.codexCompactionConfigured,
                globalHooks.codexStartGuardConfigured,
              )
            : codexHookState === "stale"
              ? globalHooks.codexLegacyMatcher
                ? DOCTOR_TEXT.codexLegacyMatcher[language]()
                : staleHookDetail(codexHooks, language)
              : codexHookExists
                ? DOCTOR_TEXT.codexHookAbsent[language]()
                : DOCTOR_TEXT.scriptMissing[language]("apps/mcp/dist/codex-finalize-reminder.js"),
      codexHookState === "unknown"
        ? DOCTOR_TEXT.codexHookUnknownFix[language](cmd("check"))
        : codexHookState === "disabled"
          ? DOCTOR_TEXT.codexHookDisabledFix[language](cmd("check"))
          : codexHookState === "installed"
            ? globalHooks.codexCompactionConfigured &&
              globalHooks.codexSegmentStartConfigured &&
              globalHooks.codexStartGuardConfigured
              ? DOCTOR_TEXT.codexHookTrust[language]()
              : DOCTOR_TEXT.codexHookAddOptional[language](cmd("setup:agents"))
            : codexHookState === "stale"
              ? globalHooks.codexLegacyMatcher
                ? DOCTOR_TEXT.codexHookUpdateMatcher[language](cmd("setup:agents"))
                : staleHookReason(codexHooks) === "shell-outdated"
                  ? DOCTOR_TEXT.staleShellFix[language]()
                  : staleFix
              : standalone
                ? DOCTOR_TEXT.codexHookSetup[language](cmd("setup:agents"))
                : DOCTOR_TEXT.codexHookBuild[language](),
    );
  return findings;
}

export function formatDoctorFindings(findings: DoctorFinding[], language: DisplayLanguage): string {
  const icon = { ok: "✓", warning: "⚠", error: "✗" } as const;
  const lines = [DOCTOR_TEXT.reportTitle[language]()];
  for (const finding of findings) {
    lines.push(DOCTOR_TEXT.finding[language](icon[finding.severity], finding.title, finding.detail));
    if (finding.recommendation) {
      lines.push(DOCTOR_TEXT.recommendation[language](finding.recommendation));
    }
  }
  const errors = findings.filter((finding) => finding.severity === "error").length;
  const warnings = findings.filter((finding) => finding.severity === "warning").length;
  lines.push(DOCTOR_TEXT.result[language](errors, warnings));
  return lines.join("\n");
}

export async function runDoctorCli(language: DisplayLanguage = processLanguage()): Promise<number> {
  const findings = await collectDoctorFindings({ language });
  console.log(formatDoctorFindings(findings, language));
  return findings.some((finding) => finding.severity === "error") ? 1 : 0;
}

/** What `doctor.ts` runs: the diagnosis as a process, with its exit code. */
export async function runDoctorProcess(): Promise<void> {
  const language = processLanguage();
  try {
    const exitCode = await runDoctorCli(language);
    if (exitCode !== 0) process.exitCode = exitCode;
  } catch {
    console.error(DOCTOR_TEXT.incomplete[language]());
    process.exitCode = 1;
  }
}
