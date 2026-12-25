import { resolve } from "node:path";
import { databaseSelectorsIn, isAppDatabaseFile } from "./adopt.js";
import { JSON_OBJECT } from "./files.js";
import {
  commandForAgentHook,
  commandForLauncherHook,
  invokesLauncherAction,
  invokesNodeScript,
  isLauncherMcpRegistration,
  isNodeExecutable,
  launcherHookWords,
  commandWords,
  mcpRegistrationKind,
  normalizeConfigPath,
  referencesScriptPath,
  upgradeDirectMcpRegistration,
  type LauncherHook,
} from "./commands.js";
import {
  CLAUDE_HOOK_ACTION,
  CLAUDE_PRE_TOOL_USE_MATCHER,
  CODEX_HOOK_ACTION,
  CODEX_POST_TOOL_USE_MATCHER,
  CODEX_PRE_TOOL_USE_MATCHER,
  COMPACT_SESSION_START_MATCHER,
  LAUNCHER_SHIM_BASENAMES,
  LAUNCHER_MCP_ARGUMENT,
  LEGACY_CODEX_POST_TOOL_USE_MATCHER,
  MCP_LAUNCHER_RELATIVE_PATH,
} from "./constants.js";
import { hookMatcherFires, type HookAgent } from "./hook-command.js";
import { SETUP_TEXT } from "./setup-text.js";
import type { AgentSetupPlanOptions, JsonMutationSpec, ReminderPlace } from "./types.js";

const DATABASE_ENV = "WORK_INTELLIGENCE_DB";

/** A spec is the same in every language; only its label is read in one. */
type AgentSetupLocation = Omit<AgentSetupPlanOptions, "language">;

interface HookInvocation {
  hook: LauncherHook;
  place: (value: unknown) => ReminderPlace | undefined;
  callsTarget: (hook: Record<string, unknown>) => boolean;
  invokes: (value: unknown) => boolean;
}

interface ReminderTarget {
  action: string;
  script: string;
  /** The path this run points reminders at. */
  path: string;
  platform: NodeJS.Platform;
  /** Written in a form that already counts as this run's target. */
  here: (hook: Record<string, unknown>) => boolean;
}

/** The launcher or script a command names, when it runs this Agent's reminder in any wrapping or quoting. */
function reminderProgram(hook: Record<string, unknown>, target: ReminderTarget): string | undefined {
  if (typeof hook.command !== "string") return undefined;
  const args = Array.isArray(hook.args) ? hook.args.filter((part): part is string => typeof part === "string") : [];
  const text = [hook.command, ...args]
    .join(" ")
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/");
  const scriptMarker = `/apps/mcp/dist/${target.script}`;
  const launcher = [...LAUNCHER_SHIM_BASENAMES].find((name) => text.includes(name));
  const runsAction = new RegExp(`(?<![\\w-])${target.action}(?![\\w-])`).test(text);
  const marker =
    launcher !== undefined && runsAction ? launcher : text.includes(scriptMarker) ? target.script : undefined;
  if (marker === undefined) return undefined;
  const words = launcherHookWords(hook.command, target.platform)?.words ?? [];
  return [...words, ...args].find((word) => word.includes(marker)) ?? hook.command;
}

/**
 * The one judgement of whose a reminder is: at this run's target, ours at another place, or undefined for anything
 * else. A group counts as here when any hook in it is.
 */
function reminderPlace(value: unknown, target: ReminderTarget): ReminderPlace | undefined {
  if (!JSON_OBJECT(value) && !Array.isArray(value)) return undefined;
  let elsewhere: ReminderPlace | undefined;
  if (JSON_OBJECT(value)) {
    const program = reminderProgram(value, target);
    if (target.here(value) || (program && normalizeConfigPath(program) === normalizeConfigPath(target.path))) {
      return { here: true, location: program ?? target.path };
    }
    if (program) elsewhere = { here: false, location: program };
  }
  for (const item of Object.values(value)) {
    const found = reminderPlace(item, target);
    if (found?.here) return found;
    elsewhere ??= found;
  }
  return elsewhere;
}

/**
 * A single call of this run's target with nothing around it, in any quoting: the only form the record may take over,
 * since a later move overwrites the whole command.
 */
function isTargetCall(hook: Record<string, unknown>, target: ReminderTarget): boolean {
  if (typeof hook.command !== "string" || hook.args !== undefined) return false;
  const path = normalizeConfigPath(target.path);
  const parsed = launcherHookWords(hook.command, target.platform)?.words ?? [];
  const words = parsed[0] === "&" ? parsed.slice(1) : parsed;
  if (words.length === 2 && words[1] === target.action && normalizeConfigPath(words[0] ?? "") === path) return true;
  const node = commandWords(hook.command, target.platform);
  return node?.length === 2 && isNodeExecutable(node[0] ?? "") && normalizeConfigPath(node[1] ?? "") === path;
}

function hookInvocation(
  options: AgentSetupLocation,
  platform: NodeJS.Platform,
  checkoutScript: string,
  launcherAction: string,
  agent: HookAgent,
): HookInvocation {
  const scriptPath = resolve(options.repositoryRoot, "apps/mcp/dist", checkoutScript);
  const toTarget = (path: string, here: ReminderTarget["here"]) => {
    const target: ReminderTarget = { action: launcherAction, script: checkoutScript, path, platform, here };
    return {
      place: (value: unknown) => reminderPlace(value, target),
      callsTarget: (hook: Record<string, unknown>) => isTargetCall(hook, target),
    };
  };
  if (options.target?.kind !== "launcher") {
    return {
      hook: { type: "command", command: commandForAgentHook(scriptPath, platform) },
      // A desktop-managed shim hook is the same job: a second hook beside it would run twice.
      ...toTarget(
        scriptPath,
        (value) => referencesScriptPath(value, scriptPath) || invokesLauncherAction(value, launcherAction),
      ),
      invokes: (value) => invokesNodeScript(value, scriptPath),
    };
  }
  const shimPath = options.target.shimPath;
  return {
    hook: commandForLauncherHook(shimPath, launcherAction, agent, platform),
    // A hand-written checkout hook counts too: adding the shim beside it would run the hook twice.
    ...toTarget(
      shimPath,
      (value) =>
        referencesScriptPath(value, shimPath) ||
        referencesScriptPath(value, scriptPath) ||
        invokesLauncherAction(value, launcherAction, shimPath),
    ),
    invokes: (value) => invokesLauncherAction(value, launcherAction, shimPath, { agent, platform }),
  };
}

/** As for Codex: only the App's own database file may be named beside a server that follows the App. */
function appDatabaseRule(appDatabase: string | undefined): Pick<JsonMutationSpec, "database"> {
  if (appDatabase === undefined) return {};
  return {
    database: (server) => {
      const env = JSON_OBJECT(server.env) ? server.env : {};
      const names = databaseSelectorsIn(server);
      const own = names.find((name) => name === DATABASE_ENV && isAppDatabaseFile(env[name], appDatabase));
      const others = names.filter((name) => name !== own);
      return { others, ...(own ? { own } : {}) };
    },
  };
}

export function getClaudeMcpSpec(options: AgentSetupLocation): JsonMutationSpec {
  const repositoryRoot = options.repositoryRoot;
  if (options.target?.kind === "launcher") {
    const shimPath = options.target.shimPath;
    return {
      id: "claudeMcp",
      kind: "property",
      path: ["mcpServers", "work-intelligence"],
      expected: { type: "stdio", command: shimPath, args: [LAUNCHER_MCP_ARGUMENT] },
      label: (language) => SETUP_TEXT.claudeMcpLabel[language](),
      equivalent: (value) => isLauncherMcpRegistration(value, shimPath),
      ...appDatabaseRule(options.appDatabasePath),
    };
  }
  const launcherPath = resolve(repositoryRoot, MCP_LAUNCHER_RELATIVE_PATH);
  return {
    id: "claudeMcp",
    kind: "property",
    path: ["mcpServers", "work-intelligence"],
    expected: { type: "stdio", command: "node", args: [launcherPath] },
    label: (language) => SETUP_TEXT.claudeMcpLabel[language](),
    equivalent: (value) => mcpRegistrationKind(value, repositoryRoot) === "launcher",
    upgrade: (value) => upgradeDirectMcpRegistration(value, repositoryRoot),
  };
}

export function compactSessionStartSpec(
  id: "claudeSessionStartHook" | "codexSessionStartHook",
  label: JsonMutationSpec["label"],
  invocation: HookInvocation,
): JsonMutationSpec {
  const matcher = COMPACT_SESSION_START_MATCHER;
  return {
    id,
    kind: "array-item",
    path: ["hooks", "SessionStart"],
    expected: { matcher, hooks: [invocation.hook] },
    label,
    place: invocation.place,
    callsTarget: invocation.callsTarget,
    equivalent: (value) => JSON_OBJECT(value) && value.matcher === matcher && invocation.invokes(value),
  };
}

export function preToolUseSpec(
  id: "claudePreToolUseHook" | "codexPreToolUseHook",
  label: JsonMutationSpec["label"],
  matcher: string,
  invocation: HookInvocation,
): JsonMutationSpec {
  return {
    id,
    kind: "array-item",
    path: ["hooks", "PreToolUse"],
    expected: { matcher, hooks: [invocation.hook] },
    label,
    place: invocation.place,
    callsTarget: invocation.callsTarget,
    equivalent: (value) => JSON_OBJECT(value) && value.matcher === matcher && invocation.invokes(value),
  };
}

function withMatcherRule(spec: JsonMutationSpec, agent: HookAgent): JsonMutationSpec {
  const event = spec.path[spec.path.length - 1]!;
  return { ...spec, fires: (matcher) => hookMatcherFires(agent, event, matcher) };
}

export function getClaudeHookSpecs(options: AgentSetupLocation, platform: NodeJS.Platform): JsonMutationSpec[] {
  const invocation = hookInvocation(options, platform, "finalize-reminder.js", CLAUDE_HOOK_ACTION, "claude-code");
  const simpleHook = { hooks: [invocation.hook] };
  const specs: JsonMutationSpec[] = [
    {
      id: "claudeStopHook",
      kind: "array-item",
      path: ["hooks", "Stop"],
      expected: simpleHook,
      label: () => "Claude Stop hook",
      place: invocation.place,
      callsTarget: invocation.callsTarget,
      equivalent: invocation.invokes,
    },
    {
      // No matcher: manual and automatic compactions both get the summary instructions.
      id: "claudePreCompactHook",
      kind: "array-item",
      path: ["hooks", "PreCompact"],
      expected: simpleHook,
      label: () => "Claude PreCompact hook",
      place: invocation.place,
      callsTarget: invocation.callsTarget,
      equivalent: invocation.invokes,
    },
    preToolUseSpec("claudePreToolUseHook", () => "Claude PreToolUse hook", CLAUDE_PRE_TOOL_USE_MATCHER, invocation),
    compactSessionStartSpec(
      "claudeSessionStartHook",
      (language) => SETUP_TEXT.claudeCompactHookLabel[language](),
      invocation,
    ),
  ];
  return specs.map((spec) => withMatcherRule(spec, "claude-code"));
}

export function getCodexHookSpecs(options: AgentSetupLocation, platform: NodeJS.Platform): JsonMutationSpec[] {
  const invocation = hookInvocation(options, platform, "codex-finalize-reminder.js", CODEX_HOOK_ACTION, "codex");
  const simpleHook = { hooks: [invocation.hook] };
  const matcher = CODEX_POST_TOOL_USE_MATCHER;
  const compatibleMatchers = new Set([matcher, LEGACY_CODEX_POST_TOOL_USE_MATCHER]);
  const specs: JsonMutationSpec[] = [
    {
      id: "codexPostToolUseHook",
      kind: "array-item",
      path: ["hooks", "PostToolUse"],
      expected: { matcher, hooks: [invocation.hook] },
      label: () => "Codex PostToolUse hook",
      place: invocation.place,
      callsTarget: invocation.callsTarget,
      similarMatcher: (value) => typeof value === "string" && compatibleMatchers.has(value),
      equivalent: (value) => JSON_OBJECT(value) && value.matcher === matcher && invocation.invokes(value),
      upgrade: (value) =>
        JSON_OBJECT(value) && value.matcher === LEGACY_CODEX_POST_TOOL_USE_MATCHER && invocation.invokes(value)
          ? { ...value, matcher }
          : undefined,
    },
    {
      id: "codexStopHook",
      kind: "array-item",
      path: ["hooks", "Stop"],
      expected: simpleHook,
      label: () => "Codex Stop hook",
      place: invocation.place,
      callsTarget: invocation.callsTarget,
      equivalent: invocation.invokes,
    },
    {
      id: "codexUserPromptSubmitHook",
      kind: "array-item",
      path: ["hooks", "UserPromptSubmit"],
      expected: simpleHook,
      label: () => "Codex UserPromptSubmit hook",
      place: invocation.place,
      callsTarget: invocation.callsTarget,
      equivalent: invocation.invokes,
    },
    preToolUseSpec("codexPreToolUseHook", () => "Codex PreToolUse hook", CODEX_PRE_TOOL_USE_MATCHER, invocation),
    compactSessionStartSpec(
      "codexSessionStartHook",
      (language) => SETUP_TEXT.codexCompactHookLabel[language](),
      invocation,
    ),
  ];
  return specs.map((spec) => withMatcherRule(spec, "codex"));
}
