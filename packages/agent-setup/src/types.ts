import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import type { AgentRegistrationDuplicate } from "./inspect.js";

export type AgentSetupComponentId =
  | "codexSkill"
  | "codexLegacySkill"
  | "claudeSkill"
  | "codexMcp"
  | "claudeMcp"
  | "claudeStopHook"
  | "claudePreCompactHook"
  | "claudePreToolUseHook"
  | "claudeSessionStartHook"
  | "codexPostToolUseHook"
  | "codexStopHook"
  | "codexUserPromptSubmitHook"
  | "codexPreToolUseHook"
  | "codexSessionStartHook";

export type CodexHooksFeature = "enabled" | "disabled" | "unknown";

export type AgentSkillReason =
  | "no-source"
  | "unreadable"
  | "missing-legacy"
  | "missing-canonical"
  | "missing-claude"
  | "current-legacy"
  | "current"
  | "stale-legacy"
  | "stale";

export interface AgentSetupFinding {
  componentId: AgentSetupComponentId;
  state: "current" | "missing" | "stale" | "unreadable";
  /** Turned into text where it is shown, by `agentSkillFindingText`. */
  reason: AgentSkillReason;
}

/** The shim path is taken as input, never derived, so this package does not depend on desktop-core. */
export type AgentSetupTarget =
  | { kind: "checkout" }
  | {
      kind: "launcher";
      shimPath: string;
      skillSourcePath: string;
    };

export interface AgentSetupAdoptOptions {
  // Compared case-insensitively on Windows, `\` and `/` alike.
  repositoryRoots: string[];
}

export interface AgentSetupPlanOptions {
  homeDirectory: string;
  repositoryRoot: string;
  /** The language of every message the plan and its application produce. */
  language: DisplayLanguage;
  target?: AgentSetupTarget;
  adopt?: AgentSetupAdoptOptions;
  /**
   * The App's own database, compared by file identity. Adoption takes over only entries on it (another database would
   * split one Agent across two), and a `WORK_INTELLIGENCE_DB` naming it is the App's value, not the user's.
   */
  appDatabasePath?: string;
  codexHomeDirectory?: string;
  claudeConfigDirectory?: string;
  /** Where the Claude MCP entry is: derived from the folder above, or read from the install record. */
  claudeMcpPath?: string;
  agents?: readonly ("codex" | "claude-code")[];
  now?: Date;
  platform?: NodeJS.Platform;
}

export interface AgentSetupFileMutation {
  path: string;
  label: string;
  before: Buffer | null;
  after: Buffer | null;
  mode: number;
  backupPath?: string;
  // Apply re-verifies this before writing.
  beforeFingerprint: string;
  afterFingerprint: string;
}

export interface AgentSetupAdoptedRegistration {
  agent: "codex" | "claude-code";
  kind: "mcp" | "hook";
  componentId: AgentSetupComponentId;
  location: string;
  repositoryRoot: string;
  effectiveDatabase?: string;
}

export const AGENT_NAMES = { "claude-code": "Claude Code", codex: "Codex" } as const;

/** What is written or left as one: a skill file each, and an Agent's MCP registration together with its hooks. */
export type AgentSetupUnitId = "codexSkill" | "codexLegacySkill" | "claudeSkill" | "codex" | "claude-code";

export interface AgentSetupUnit {
  id: AgentSetupUnitId;
  /** The unit's name in the plan's language. */
  label: string;
  /** The install record held an entry of this unit before the plan: setup has written it on this computer. */
  recorded: boolean;
  /** The plan writes this unit's files. Never true for a unit with conflicts. */
  changed: boolean;
  /** Why the unit is left exactly as it is, its install record included. Empty when nothing stops it. */
  conflicts: string[];
  /** Every one of those reasons is an entry the user wrote where setup has never recorded one of its own. */
  keptForHandWritten: boolean;
}

export interface AgentSetupPlan {
  mode: "install" | "uninstall";
  language: DisplayLanguage;
  actions: string[];
  /** The actions the user still has to act on although nothing is wrong enough to stop the write. */
  notes: string[];
  /** Conflicts of the whole batch: with any of them nothing is written. A unit's own conflicts are in `units`. */
  conflicts: string[];
  units: AgentSetupUnit[];
  mutations: AgentSetupFileMutation[];
  // Informational: they never change `actions` or `conflicts`.
  findings: AgentRegistrationDuplicate[];
  adopted?: AgentSetupAdoptedRegistration[];
}

/** What setup last wrote to `mcp_servers.work-intelligence` in Codex's config.toml; no other key there is setup's. */
export interface CodexOwnedValues {
  command: string;
  args: string[];
}

/**
 * The Codex MCP record. `env` holds a `WORK_INTELLIGENCE_DB` that an App 1.6.54–1.6.60 adoption wrote into the
 * server: the record is the proof the App wrote it, so setup may take it out even after the App's database moved.
 */
export interface CodexMcpRecord extends CodexOwnedValues {
  env?: { WORK_INTELLIGENCE_DB: string };
}

export type HookComponentId = Extract<AgentSetupComponentId, `${string}Hook`>;

export type ManagedEntry = (
  | { id: "codexSkill" | "codexLegacySkill" | "claudeSkill"; kind: "file"; expected: string }
  | { id: "codexMcp"; kind: "toml-keys"; expected: CodexMcpRecord }
  | { id: "claudeMcp"; kind: "json-property"; expected: unknown }
  | {
      id: HookComponentId;
      kind: "json-array-item";
      expected: unknown;
    }
) & {
  // `expected` holds what was written, extra keys included, so later plans keep it and uninstall still matches it.
  adopted?: true;
};

export interface SetupManifest {
  version: 2 | 3;
  codexHomeDirectory?: string;
  claudeConfigDirectory?: string;
  /** Where the Claude MCP entry is: derived from the folder above, or read from the install record. */
  claudeMcpPath?: string;
  components: ManagedEntry[];
}

export interface ReminderPlace {
  /** At this run's target; otherwise our reminder somewhere else. */
  here: boolean;
  /** The launcher or script the reminder runs from, for messages. */
  location: string;
}

export interface JsonMutationSpec {
  id: ManagedEntry["id"];
  kind: "property" | "array-item";
  path: string[];
  expected: unknown;
  label: (language: DisplayLanguage) => string;
  /** Hooks only: whether a hook or group runs this Agent's reminder, and from where; `at` replaces this run's target. */
  place?: (value: unknown, at?: string) => ReminderPlace | undefined;
  /** Hooks only: whether a group with this matcher fires when the reminder is needed. */
  fires?: (matcher: unknown) => boolean;
  /** Whether the server or hook is what this run writes, so the record of a taken-over entry may follow it. */
  recordable?: (entry: Record<string, unknown>) => boolean;
  /** The server's database selectors: `own` names one that is the App's database, `others` every other one. */
  database?: (server: Record<string, unknown>) => { own?: string; others: string[] };
  // Kept as is and not recorded as setup-owned.
  equivalent?: (value: unknown) => boolean;
  upgrade?: (value: unknown) => unknown;
}

export interface ReadFileResult {
  bytes: Buffer | null;
  mode: number;
  /** Turned into text where it is shown. */
  conflict?: (language: DisplayLanguage) => string;
}
