import { resolve } from "node:path";
import { databaseSelectorsIn, isAppDatabaseFile } from "./adopt.js";
import { JSON_OBJECT } from "./files.js";
import {
  commandForAgentHook,
  commandForLauncherHook,
  invokesLauncherAction,
  invokesNodeScript,
  isLauncherMcpRegistration,
  isLauncherShimCommand,
  launcherHookWords,
  mcpRegistrationKind,
  normalizeConfigPath,
  referencesScriptPath,
  sameCall,
  type LauncherHook,
  upgradeDirectMcpRegistration,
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
// One path and nothing else: it starts as a path does, and no other path starts after a space in it.
const ONE_PATH = /^(?:[\\/~$%]|[A-Za-z]:)(?!.*\s(?:[\\/~$%]|[A-Za-z]:))/;

/** A spec is the same in every language; only its label is read in one. */
type AgentSetupLocation = Omit<AgentSetupPlanOptions, "language">;

interface HookInvocation {
  hook: LauncherHook;
  place: (value: unknown, at?: string) => ReminderPlace | undefined;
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

/**
 * The launchers and scripts this Agent's reminder runs from: the launcher's file name beside the action, or a path that
 * ends at the checkout's script. A name counts where no other file-name character touches it, so no shell's quoting or
 * operators have to be known.
 */
function reminderPrograms(hook: Record<string, unknown>, target: ReminderTarget): string[] {
  if (typeof hook.command !== "string") return [];
  // The App's PowerShell form says its program exactly; its quoting is not one the scan below can undo.
  const call = hook.args === undefined ? launcherHookWords(hook.command) : undefined;
  const [shim, action] = call?.words ?? [];
  if (call?.called && call.words.length === 2 && action === target.action && isLauncherShimCommand(shim!)) {
    return [shim!];
  }
  // With `args` each part is one word, whatever it holds.
  const text = Array.isArray(hook.args)
    ? [hook.command, ...hook.args].map((part) => `"${part}"`).join(" ")
    : hook.command;
  const slash = "[\"'`]?[\\\\/](?:\\.?[\\\\/])*[\"'`]?";
  const script = ["apps", "mcp", "dist", `${target.script.replace(".js", "")}(?:\\.js)?`].join(slash);
  const launchers = [...LAUNCHER_SHIM_BASENAMES].map((name) => name.replaceAll(".", "\\."));
  const runsAction = new RegExp(`(?<![\\w-])${target.action}(?![\\w-])`).test(text);
  const names = new RegExp(
    `(?<![\\w.-])(?:${[script, ...(runsAction ? launchers : [])].join("|")})(?![\\w.-])`,
    target.platform === "win32" ? "gi" : "g",
  );
  // A POSIX shell keeps an escaped space inside the word.
  const posix = target.platform !== "win32";
  const wordEnd = posix ? /(?<!\\)\s|["'`;&|()<>=]/ : /[\s"'`;&|()<>=]/;
  return [...text.matchAll(names)].map((match) => {
    const before = text.slice(0, match.index);
    // Between the quotes when that is one path, which may hold spaces; else the unbroken text before the name.
    const run = before.split(wordEnd).at(-1)!;
    const quoted = before.split(/["'`]/).at(-1)!;
    const closed = /^[\\^]*["'`]/.test(text.slice(match.index + match[0].length));
    const head = closed && ONE_PATH.test(quoted) ? quoted : posix ? run.replaceAll("\\ ", " ") : run;
    return (head + match[0]).replaceAll(/["'`]/g, "");
  });
}

/**
 * The one judgement of whose a reminder is: here, ours at another place, or undefined for anything else. "Here" is this
 * run's target, or with `at` only that program. A group counts as here when any hook in it is.
 */
function reminderPlace(value: unknown, target: ReminderTarget, at?: string): ReminderPlace | undefined {
  if (!JSON_OBJECT(value) && !Array.isArray(value)) return undefined;
  let elsewhere: ReminderPlace | undefined;
  if (JSON_OBJECT(value)) {
    const programs = reminderPrograms(value, target);
    const place = at ?? target.path;
    const there = programs.find((program) => normalizeConfigPath(program) === normalizeConfigPath(place));
    if (there !== undefined || (at === undefined && target.here(value))) {
      return { here: true, location: there ?? programs[0] ?? place };
    }
    if (programs[0] !== undefined) elsewhere = { here: false, location: programs[0] };
  }
  for (const item of Object.values(value)) {
    const found = reminderPlace(item, target, at);
    if (found?.here) return found;
    elsewhere ??= found;
  }
  return elsewhere;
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
    return { place: (value: unknown, at?: string) => reminderPlace(value, target, at) };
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
      recordable: (server) => sameCall(server, { command: shimPath, args: [LAUNCHER_MCP_ARGUMENT] }, "property"),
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
    recordable: (server) => sameCall(server, { command: "node", args: [launcherPath] }, "property"),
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
  };
}

function withRules(
  spec: JsonMutationSpec,
  agent: HookAgent,
  platform: NodeJS.Platform,
  invocation: HookInvocation,
): JsonMutationSpec {
  const event = spec.path[spec.path.length - 1]!;
  const fires = (matcher: unknown): boolean => hookMatcherFires(agent, event, matcher);
  return {
    ...spec,
    fires,
    // Our reminder under a matcher that runs it is the user's own way of writing it: kept, not doubled.
    equivalent: (value) => JSON_OBJECT(value) && fires(value.matcher) && invocation.invokes(value),
    recordable: (hook) => sameCall(hook, { ...invocation.hook }, "array-item", platform),
  };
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
    },
    {
      // No matcher: manual and automatic compactions both get the summary instructions.
      id: "claudePreCompactHook",
      kind: "array-item",
      path: ["hooks", "PreCompact"],
      expected: simpleHook,
      label: () => "Claude PreCompact hook",
      place: invocation.place,
    },
    preToolUseSpec("claudePreToolUseHook", () => "Claude PreToolUse hook", CLAUDE_PRE_TOOL_USE_MATCHER, invocation),
    compactSessionStartSpec(
      "claudeSessionStartHook",
      (language) => SETUP_TEXT.claudeCompactHookLabel[language](),
      invocation,
    ),
  ];
  return specs.map((spec) => withRules(spec, "claude-code", platform, invocation));
}

export function getCodexHookSpecs(options: AgentSetupLocation, platform: NodeJS.Platform): JsonMutationSpec[] {
  const invocation = hookInvocation(options, platform, "codex-finalize-reminder.js", CODEX_HOOK_ACTION, "codex");
  const simpleHook = { hooks: [invocation.hook] };
  const matcher = CODEX_POST_TOOL_USE_MATCHER;
  const specs: JsonMutationSpec[] = [
    {
      id: "codexPostToolUseHook",
      kind: "array-item",
      path: ["hooks", "PostToolUse"],
      expected: { matcher, hooks: [invocation.hook] },
      label: () => "Codex PostToolUse hook",
      place: invocation.place,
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
    },
    {
      id: "codexUserPromptSubmitHook",
      kind: "array-item",
      path: ["hooks", "UserPromptSubmit"],
      expected: simpleHook,
      label: () => "Codex UserPromptSubmit hook",
      place: invocation.place,
    },
    preToolUseSpec("codexPreToolUseHook", () => "Codex PreToolUse hook", CODEX_PRE_TOOL_USE_MATCHER, invocation),
    compactSessionStartSpec(
      "codexSessionStartHook",
      (language) => SETUP_TEXT.codexCompactHookLabel[language](),
      invocation,
    ),
  ];
  return specs.map((spec) => withRules(spec, "codex", platform, invocation));
}
