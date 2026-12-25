import type { AgentDisplayState, AgentNextStep, AgentSelfTestOutcome } from "../agents/status.js";
import { formatMessage, type ShellLocale } from "./i18n.js";
import type { SetupMessages } from "./setup-i18n.js";

export const SETUP_AGENT_IDS = ["codex", "claude-code"] as const;
export type SetupAgentId = (typeof SETUP_AGENT_IDS)[number];

export type AgentRegistrationOwner = "desktop-managed" | "manual" | "plugin" | "mcpb" | "unknown" | "none";

export type AgentHookState = "installed" | "stale" | "missing" | "disabled" | "unknown";

export type AgentHookSource = "app" | "checkout" | "plugin";

export interface AgentCardView {
  readonly id: SetupAgentId;
  readonly state: AgentDisplayState;
  readonly nextStep: AgentNextStep;
  readonly mcp: AgentRegistrationOwner;
  readonly hooks: AgentRegistrationOwner;
  readonly hookState?: AgentHookState;
  readonly hookSource?: AgentHookSource | null;
  readonly duplicateOldHook?: true;
  readonly projectHooksNote?: true;
  /** The Agent now reads another folder than the one the last setup wrote; the preview says the same. */
  readonly movedNotice?: string;
  /** Present while a discontinued plugin is enabled; `configured` = the Agent also has the App's or setup's entries. */
  readonly plugin?: { readonly commands: string[]; readonly configured: boolean };
  readonly checkoutDisplay?: string;
  readonly checkoutMissing: boolean;
  readonly detected: boolean;
  /** The Claude Code card only: the folder the App reads and writes for it. */
  readonly claudeFolder?: { readonly display: string; readonly fromEnvironment: boolean };
  readonly adoptable: boolean;
  readonly notAdoptableReason?: string;
  /** The names of the units behind a conflict on this card. */
  readonly keptUnits?: readonly string[];
  readonly otherDatabase?: {
    readonly display: string;
    readonly fromCheckoutDefault: boolean;
  };
}

export type AgentsDiffLineType = "context" | "add" | "remove" | "note";

export interface AgentsFileChange {
  readonly display: string;
  readonly label: string;
  readonly change: "create" | "update" | "delete";
  readonly tooLarge: boolean;
  readonly hunks: readonly {
    readonly oldStart: number;
    readonly newStart: number;
    readonly lines: readonly { readonly type: AgentsDiffLineType; readonly text: string }[];
  }[];
}

/** A unit setup leaves exactly as it is, and why. */
export interface AgentsKeptUnit {
  readonly label: string;
  readonly reasons: readonly string[];
}

export interface AgentsPreview {
  readonly id: string;
  readonly mode: "install" | "uninstall";
  readonly adopt: boolean;
  readonly files: readonly AgentsFileChange[];
  readonly actions: readonly string[];
  /** What the user still has to do although the preview can be applied; shown even with nothing to write. */
  readonly notes?: readonly string[];
  /** Conflicts that stop the whole batch. */
  readonly conflicts: readonly string[];
  /** Units left alone while the others are written. */
  readonly kept: readonly AgentsKeptUnit[];
}

export type AgentsResult =
  /** `changed` counts units, not files. */
  | { readonly kind: "applied"; readonly changed: number; readonly kept: readonly AgentsKeptUnit[] }
  | { readonly kind: "removed"; readonly changed: number; readonly kept: readonly AgentsKeptUnit[] }
  | { readonly kind: "changed-since-preview" }
  | { readonly kind: "undone" }
  | { readonly kind: "nothing-to-undo" }
  | { readonly kind: "failed"; readonly code: string; readonly manualRepairDisplay?: string };

export interface AgentsState {
  readonly locale: ShellLocale;
  readonly launcherReady: boolean;
  readonly cards: readonly AgentCardView[];
  readonly selfTest: { readonly outcome: AgentSelfTestOutcome; readonly code?: string; readonly elapsedMs?: number };
  readonly preview: AgentsPreview | null;
  readonly undoAvailable: boolean;
  readonly result: AgentsResult | null;
  readonly busy: boolean;
}

export function maskHome(text: string, homeDirectory: string, platform: NodeJS.Platform): string {
  if (!homeDirectory) return text;
  const variants = new Set([homeDirectory]);
  if (platform === "win32") {
    variants.add(homeDirectory.replaceAll("\\", "/"));
    variants.add(homeDirectory.replaceAll("\\", "\\\\"));
  }
  let masked = text;
  for (const variant of [...variants].sort((a, b) => b.length - a.length)) {
    const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`${escaped}(?=$|[\\\\/"'\\s,;:)\\]}])`, platform === "win32" ? "gi" : "g");
    masked = masked.replace(pattern, "~");
  }
  return masked;
}

/** The lines a card shows about an enabled plugin. */
export function agentPluginNotice(card: Pick<AgentCardView, "id" | "plugin">, text: SetupMessages): string[] {
  if (!card.plugin) return [];
  const { commands, configured } = card.plugin;
  // The same layout as setup's preview: a command inside the sentence, several on lines of their own.
  const listed = commands.length === 1 ? commands[0]! : `\n${commands.join("\n")}\n`;
  const message = configured ? text.agentsPluginBoth : text.agentsPluginOnly;
  return [formatMessage(message, { commands: listed }), ...(card.id === "codex" ? [text.agentsPluginCodexTrust] : [])];
}

export function hasUndiffableFile(preview: Pick<AgentsPreview, "files">): boolean {
  return preview.files.some((file) => file.tooLarge);
}

export function canApplyPreview(preview: AgentsPreview, acknowledgedUndiffable: boolean): boolean {
  if (preview.conflicts.length > 0 || preview.files.length === 0) return false;
  return !hasUndiffableFile(preview) || acknowledgedUndiffable;
}

export function isFileOpen(chosen: ReadonlyMap<string, boolean>, display: string, index: number): boolean {
  return chosen.get(display) ?? index === 0;
}
