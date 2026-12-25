import { isAbsolute, join, resolve } from "node:path";
import { manifestPath } from "./manifest.js";
import type { AgentSetupComponentId, AgentSetupPlanOptions } from "./types.js";

export type AgentSetupLocation = Pick<
  AgentSetupPlanOptions,
  "homeDirectory" | "codexHomeDirectory" | "claudeConfigDirectory" | "claudeMcpPath"
>;

const COMPONENT_IDS: readonly AgentSetupComponentId[] = [
  "codexSkill",
  "codexLegacySkill",
  "claudeSkill",
  "codexMcp",
  "claudeMcp",
  "claudeStopHook",
  "claudePreCompactHook",
  "claudePreToolUseHook",
  "claudeSessionStartHook",
  "codexPostToolUseHook",
  "codexStopHook",
  "codexUserPromptSubmitHook",
  "codexPreToolUseHook",
  "codexSessionStartHook",
];

/**
 * CLAUDE_CONFIG_DIR as setup, doctor and the App all read it. Empty means unset to Claude Code; a relative value names a
 * different folder for every folder Claude runs in, so there is no one place to write and the defaults stay.
 */
export function claudeLocation(environment: NodeJS.ProcessEnv): { claudeConfigDirectory?: string } {
  const directory = environment.CLAUDE_CONFIG_DIR?.trim();
  return directory && isAbsolute(directory) ? { claudeConfigDirectory: directory } : {};
}

/** Claude Code reads `<dir>/.claude.json` with the variable set, even to `~/.claude`, and `~/.claude.json` without. */
function claudeMcpPath(options: AgentSetupLocation): string {
  return options.claudeMcpPath ?? join(options.claudeConfigDirectory ?? options.homeDirectory, ".claude.json");
}

export function targetPath(id: AgentSetupComponentId, options: AgentSetupLocation): string {
  const codexHome = options.codexHomeDirectory ?? join(options.homeDirectory, ".codex");
  const claudeConfigDirectory = options.claudeConfigDirectory ?? join(options.homeDirectory, ".claude");
  switch (id) {
    case "codexSkill":
      return join(options.homeDirectory, ".agents", "skills", "work-intelligence", "SKILL.md");
    case "codexLegacySkill":
      return join(codexHome, "skills", "work-intelligence", "SKILL.md");
    case "claudeSkill":
      return join(claudeConfigDirectory, "skills", "work-intelligence", "SKILL.md");
    case "codexMcp":
      return join(codexHome, "config.toml");
    case "claudeMcp":
      return claudeMcpPath(options);
    case "claudeStopHook":
    case "claudePreCompactHook":
    case "claudePreToolUseHook":
    case "claudeSessionStartHook":
      return join(claudeConfigDirectory, "settings.json");
    case "codexPostToolUseHook":
    case "codexStopHook":
    case "codexUserPromptSubmitHook":
    case "codexPreToolUseHook":
    case "codexSessionStartHook":
      return join(codexHome, "hooks.json");
  }
}

export function normalizePlanOptions<T extends Omit<AgentSetupPlanOptions, "language">>(options: T): T {
  const homeDirectory = resolve(options.homeDirectory);
  return {
    ...options,
    homeDirectory,
    repositoryRoot: resolve(options.repositoryRoot),
    codexHomeDirectory: resolve(options.codexHomeDirectory ?? join(homeDirectory, ".codex")),
    claudeConfigDirectory: resolve(options.claudeConfigDirectory ?? join(homeDirectory, ".claude")),
    // Taken before the default folder is filled in above: only a folder that was given moves the file.
    claudeMcpPath: resolve(claudeMcpPath({ ...options, homeDirectory })),
  };
}

/** The three folders of normalised options, which always hold them. */
export function resolvedFolders(options: AgentSetupLocation): {
  codexHomeDirectory: string;
  claudeConfigDirectory: string;
  claudeMcpPath: string;
} {
  const { codexHomeDirectory, claudeConfigDirectory, claudeMcpPath } = normalizePlanOptions({
    repositoryRoot: options.homeDirectory,
    ...options,
  });
  return {
    codexHomeDirectory: codexHomeDirectory!,
    claudeConfigDirectory: claudeConfigDirectory!,
    claudeMcpPath: claudeMcpPath!,
  };
}

export function knownTargetPaths(location: AgentSetupLocation): Set<string> {
  const homeDirectory = resolve(location.homeDirectory);
  const normalized = { homeDirectory, ...resolvedFolders(location) };
  return new Set([manifestPath(homeDirectory), ...COMPONENT_IDS.map((id) => targetPath(id, normalized))]);
}
