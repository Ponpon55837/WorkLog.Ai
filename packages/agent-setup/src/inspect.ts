import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSON_OBJECT, displayPath, readRegularFile } from "./files.js";
import {
  classifyHookCommand,
  classifyMcpRegistration,
  inspectHookInstallation,
  unknownHookInstallation,
  type HookInstallation,
} from "./hook-command.js";
import { manifestPath, movedAgentNotices, parseManifest } from "./manifest.js";
import { normalizePlanOptions, resolvedFolders, targetPath } from "./paths.js";
import { inspectCodexHooksFeature } from "./plan.js";
import {
  claudePluginCommands,
  claudePluginEnabled,
  codexPluginCommands,
  codexPluginEnabled,
  sentenceWithCommands,
  type PluginCommands,
} from "./plugins.js";
import { SETUP_TEXT } from "./setup-text.js";
import { codexServer, parseTomlDocument } from "./toml.js";
import { AGENT_NAMES, type AgentSetupPlanOptions } from "./types.js";

export type AgentId = "codex" | "claude-code" | "claude-desktop";

export type RegistrationSource = "desktop-managed" | "manual" | "plugin" | "mcpb" | "unknown";

export type RegistrationKind = "mcp" | "hook";

export interface AgentRegistration {
  agent: AgentId;
  kind: RegistrationKind;
  source: RegistrationSource;
  location: string;
}

export interface AgentRegistrationDuplicate {
  code: "duplicate-registration";
  agent: AgentId;
  kind: RegistrationKind;
  sources: RegistrationSource[];
}

export interface AgentRegistrationInspection {
  registrations: AgentRegistration[];
  duplicates: AgentRegistrationDuplicate[];
  unreadable: string[];
}

export interface AgentInspectOptions extends Omit<AgentSetupPlanOptions, "language"> {
  claudeDesktopConfigDirectory?: string;
  isFile?: (path: string) => boolean;
}

export interface AgentHookInspectOptions extends AgentInspectOptions {
  shimPath?: string;
}

const SERVER_NAME = "work-intelligence";
const FINALIZE_REMINDER_MARKER = "finalize-reminder";

function claudeDesktopDirectory(options: AgentInspectOptions): string {
  if (options.claudeDesktopConfigDirectory) return options.claudeDesktopConfigDirectory;
  const platform = options.platform ?? process.platform;
  if (platform === "win32") return join(options.homeDirectory, "AppData", "Roaming", "Claude");
  if (platform === "darwin") return join(options.homeDirectory, "Library", "Application Support", "Claude");
  return join(options.homeDirectory, ".config", "Claude");
}

function classifyMcpEntry(value: unknown, options: AgentInspectOptions): RegistrationSource {
  const context = {
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.isFile ? { isFile: options.isFile } : {}),
  };
  if (classifyMcpRegistration(value, context).kind === "launcher") return "desktop-managed";
  return JSON_OBJECT(value) && typeof value.command === "string" ? "manual" : "unknown";
}

function hookSources(
  root: Record<string, unknown> | undefined,
  platform: NodeJS.Platform | undefined,
): Set<RegistrationSource> {
  const sources = new Set<RegistrationSource>();
  const hooks = root?.hooks;
  if (!JSON_OBJECT(hooks)) return sources;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!JSON_OBJECT(value)) return;
    if (typeof value.command === "string" && value.command.includes(FINALIZE_REMINDER_MARKER)) {
      sources.add(
        classifyHookCommand(value.command, platform ? { platform } : {}).kind === "launcher"
          ? "desktop-managed"
          : "manual",
      );
    }
    Object.values(value).forEach(visit);
  };
  Object.values(hooks).forEach(visit);
  return sources;
}

function findDuplicates(registrations: AgentRegistration[]): AgentRegistrationDuplicate[] {
  const grouped = new Map<string, { agent: AgentId; kind: RegistrationKind; sources: Set<RegistrationSource> }>();
  for (const { agent, kind, source } of registrations) {
    const key = `${agent}:${kind}`;
    const group = grouped.get(key) ?? { agent, kind, sources: new Set<RegistrationSource>() };
    group.sources.add(source);
    grouped.set(key, group);
  }
  return [...grouped.values()]
    .filter((group) => group.sources.size > 1)
    .map((group) => ({
      code: "duplicate-registration",
      agent: group.agent,
      kind: group.kind,
      sources: [...group.sources].sort(),
    }));
}

export function inspectAgentRegistrations(options: AgentInspectOptions): AgentRegistrationInspection {
  const normalized = normalizePlanOptions(options);
  const registrations: AgentRegistration[] = [];
  const unreadable: string[] = [];
  const add = (agent: AgentId, kind: RegistrationKind, source: RegistrationSource, location: string): void => {
    registrations.push({ agent, kind, source, location });
  };
  const readJsonObject = (path: string): Record<string, unknown> | undefined => {
    const file = readRegularFile(path);
    if (file.conflict) unreadable.push(path);
    if (!file.bytes) return undefined;
    try {
      const value: unknown = JSON.parse(file.bytes.toString("utf8"));
      if (JSON_OBJECT(value)) return value;
    } catch {
      // Reported below with the other unparseable files.
    }
    unreadable.push(path);
    return undefined;
  };
  const addHooks = (agent: AgentId, path: string, root: Record<string, unknown> | undefined): void => {
    try {
      for (const source of hookSources(root, options.platform)) add(agent, "hook", source, path);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      unreadable.push(path);
    }
  };

  const codexConfigPath = targetPath("codexMcp", normalized);
  const codexConfig = readRegularFile(codexConfigPath);
  if (codexConfig.conflict) unreadable.push(codexConfigPath);
  const codexToml = codexConfig.bytes ? parseTomlDocument(codexConfig.bytes.toString("utf8")) : undefined;
  if (codexConfig.bytes && !codexToml) unreadable.push(codexConfigPath);
  if (codexToml) {
    const server = codexServer(codexToml);
    if (server !== undefined) add("codex", "mcp", classifyMcpEntry(server, options), codexConfigPath);
    // After the Agent's own entry, as for Claude Code, so both name the same owner when there are two.
    if (codexPluginEnabled(codexToml)) {
      add("codex", "mcp", "plugin", codexConfigPath);
      add("codex", "hook", "plugin", codexConfigPath);
    }
  }
  const codexHooksPath = targetPath("codexStopHook", normalized);
  addHooks("codex", codexHooksPath, readJsonObject(codexHooksPath));

  const claudeJsonPath = targetPath("claudeMcp", normalized);
  const claudeServers = readJsonObject(claudeJsonPath)?.mcpServers;
  if (JSON_OBJECT(claudeServers) && claudeServers[SERVER_NAME] !== undefined) {
    add("claude-code", "mcp", classifyMcpEntry(claudeServers[SERVER_NAME], options), claudeJsonPath);
  }
  const claudeSettingsPath = targetPath("claudeStopHook", normalized);
  const claudeSettings = readJsonObject(claudeSettingsPath);
  if (claudePluginEnabled(claudeSettings)) {
    add("claude-code", "mcp", "plugin", claudeSettingsPath);
    add("claude-code", "hook", "plugin", claudeSettingsPath);
  }
  addHooks("claude-code", claudeSettingsPath, claudeSettings);

  const desktopDirectory = claudeDesktopDirectory(options);
  const desktopConfigPath = join(desktopDirectory, "claude_desktop_config.json");
  const desktopServers = readJsonObject(desktopConfigPath)?.mcpServers;
  if (JSON_OBJECT(desktopServers) && desktopServers[SERVER_NAME] !== undefined) {
    add("claude-desktop", "mcp", classifyMcpEntry(desktopServers[SERVER_NAME], options), desktopConfigPath);
  }
  const extensionsPath = join(desktopDirectory, "extensions-installations.json");
  const extensions = readJsonObject(extensionsPath)?.extensions;
  if (JSON_OBJECT(extensions) && Object.keys(extensions).some((id) => id.includes(SERVER_NAME))) {
    add("claude-desktop", "mcp", "mcpb", extensionsPath);
  }

  return { registrations, duplicates: findDuplicates(registrations), unreadable };
}

export interface AgentPlugin {
  enabled: boolean;
  /** The commands that remove it; none when no enabled key can be typed. */
  remove: string[];
  /** The Agent's own files also register Work Intelligence, as the App or setup does. */
  configured: boolean;
  /** The sentences that go after how to remove it. */
  followUps: string[];
  /** What the card and the setup preview say; empty without an enabled plugin. */
  notice: string[];
}

/** What the card, the setup preview and doctor word their plugin notice from. */
export function inspectAgentPlugins(options: AgentSetupPlanOptions): Record<"claude-code" | "codex", AgentPlugin> {
  const normalized = normalizePlanOptions(options);
  const { homeDirectory } = normalized;
  const language = options.language ?? "zh-TW";
  const { registrations } = inspectAgentRegistrations(options);
  const plugin = (agent: "claude-code" | "codex", commands: PluginCommands): AgentPlugin => {
    const configured = registrations.some((entry) => entry.agent === agent && entry.source !== "plugin");
    const enabled = commands.remove.length > 0 || commands.turnOffIn !== undefined;
    const followUps: string[] = [];
    if (commands.remove.length && commands.disable.length) {
      followUps.push(
        sentenceWithCommands(commands.disable, (listed) => SETUP_TEXT.pluginNotFound[language]({ commands: listed })),
      );
    }
    if (commands.turnOffIn !== undefined) {
      const path = displayPath(commands.turnOffIn, homeDirectory);
      followUps.push(SETUP_TEXT.pluginTurnOff[language]({ agent: AGENT_NAMES[agent], path }));
    }
    if (enabled && agent === "codex") followUps.push(SETUP_TEXT.codexTrustAfterSwitch[language]());
    const stopped = commands.remove.length
      ? [
          sentenceWithCommands(commands.remove, (listed) =>
            SETUP_TEXT.pluginStopped[language]({ commands: listed, both: configured }),
          ),
        ]
      : [];
    return {
      enabled,
      remove: commands.remove,
      configured,
      followUps,
      notice: [...stopped, ...followUps],
    };
  };
  return {
    "claude-code": plugin("claude-code", claudePluginCommands(normalized.claudeConfigDirectory!)),
    codex: plugin("codex", codexPluginCommands(normalized.codexHomeDirectory!)),
  };
}

/** Per Agent whose recorded settings are not where it reads now, the sentence that says so. */
export function inspectMovedAgents(options: AgentSetupPlanOptions): Partial<Record<"claude-code" | "codex", string>> {
  const normalized = normalizePlanOptions(options);
  const { homeDirectory } = normalized;
  const record = parseManifest(readRegularFile(manifestPath(homeDirectory)).bytes, homeDirectory);
  return movedAgentNotices(record.manifest, { homeDirectory, ...resolvedFolders(normalized) }, options.language);
}

export function inspectAgentHooks(options: AgentHookInspectOptions): Record<"claude-code" | "codex", HookInstallation> {
  const normalized = normalizePlanOptions(options);
  const readHooksConfig = (path: string): Record<string, unknown> | null | undefined => {
    const file = readRegularFile(path);
    if (file.conflict) return null;
    if (!file.bytes) return undefined;
    try {
      const value: unknown = JSON.parse(file.bytes.toString("utf8"));
      return JSON_OBJECT(value) ? value : null;
    } catch {
      return null;
    }
  };
  const context = {
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.shimPath ? { shimPath: options.shimPath } : {}),
    ...(options.isFile ? { isFile: options.isFile } : {}),
  };
  const codexConfig = readRegularFile(targetPath("codexMcp", normalized));
  let codexPlugin = false;
  if (codexConfig.bytes) {
    try {
      codexPlugin = codexPluginEnabled(parseTomlDocument(codexConfig.bytes.toString("utf8")));
    } catch {
      // An unreadable config.toml says nothing about the plugin; the hooks file is judged on its own.
    }
  }
  const codexHooksFeature = inspectCodexHooksFeature(normalized.homeDirectory, normalized.codexHomeDirectory);
  return {
    "claude-code": inspectHookInstallation(
      readHooksConfig(targetPath("claudeStopHook", normalized)),
      "claude-code",
      context,
    ),
    codex:
      codexHooksFeature === "unknown"
        ? unknownHookInstallation("codex")
        : inspectHookInstallation(readHooksConfig(targetPath("codexStopHook", normalized)), "codex", {
            ...context,
            pluginEnabled: codexPlugin,
            hooksDisabled: codexHooksFeature === "disabled",
          }),
  };
}

export function projectCodexHooksRunFinalize(repositoryRoots: readonly string[]): boolean {
  return repositoryRoots.some((root) => {
    try {
      return readFileSync(join(root, ".codex", "hooks.json"), "utf8").includes(FINALIZE_REMINDER_MARKER);
    } catch {
      return false;
    }
  });
}
