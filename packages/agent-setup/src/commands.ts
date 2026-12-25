import { resolve } from "node:path";
import { JSON_OBJECT } from "./files.js";
import {
  LAUNCHER_MCP_ARGUMENT,
  LAUNCHER_SHIM_BASENAMES,
  MCP_LAUNCHER_RELATIVE_PATH,
  MCP_SERVER_RELATIVE_PATH,
} from "./constants.js";
import type { HookAgent } from "./hook-command.js";

export interface LauncherHook {
  type: "command";
  shell?: "powershell";
  command: string;
}

// The App's PowerShell hook is these two parts around the launcher call.
// Head: Claude Code 2.1.80 and earlier ignore `shell` and hand the string to a POSIX shell, where the two lines are
// `true` and `exit` and the third is never parsed, so the hook passes. Each expansion is one word, so neither IFS nor
// the code of an earlier command changes the answer. To PowerShell both are unset variables, no output.
// Tail: `powershell -Command` turns every native failure into exit 1, so the launcher's own code is passed on; a
// launcher that never started leaves no code and still fails.
const POWERSHELL_HEAD = "${PPID+true}\n${PPID+exit}\n& ";
const POWERSHELL_EXIT_TAIL = "; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }";

// PowerShell reads each of these as a single quote, and inside a single-quoted string a pair of them as one character.
const POWERSHELL_SINGLE_QUOTE = "['\\u2018\\u2019\\u201a\\u201b]";
const POWERSHELL_LITERAL = new RegExp(
  `^${POWERSHELL_SINGLE_QUOTE}((?:(?!${POWERSHELL_SINGLE_QUOTE}).|${POWERSHELL_SINGLE_QUOTE}{2})*)` +
    `${POWERSHELL_SINGLE_QUOTE}(?=\\s|$)`,
  "s",
);

/** A PowerShell string that expands nothing. */
function quotePowerShellArgument(value: string): string {
  return `'${value.replace(new RegExp(POWERSHELL_SINGLE_QUOTE, "g"), "$&$&")}'`;
}

export function quoteShellArgument(value: string, platform: NodeJS.Platform): string {
  if (platform === "win32") return `"${value.replaceAll('"', '\\"')}"`;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function commandForAgentHook(scriptPath: string, platform: NodeJS.Platform = process.platform): string {
  return `node ${quoteShellArgument(scriptPath, platform)}`;
}

export function referencesScriptPath(value: unknown, scriptPath: string): boolean {
  if (Array.isArray(value)) return value.some((item) => referencesScriptPath(item, scriptPath));
  if (!JSON_OBJECT(value)) return false;
  if (
    typeof value.command === "string" &&
    (value.command.includes(scriptPath) ||
      value.command.includes(quoteShellArgument(scriptPath, "linux")) ||
      value.command.includes(quoteShellArgument(scriptPath, "win32")))
  ) {
    return true;
  }
  if (
    Array.isArray(value.args) &&
    value.args.some(
      (argument) => typeof argument === "string" && normalizeConfigPath(argument) === normalizeConfigPath(scriptPath),
    )
  ) {
    return true;
  }
  return Object.values(value).some((item) => referencesScriptPath(item, scriptPath));
}

export function normalizeConfigPath(value: string): string {
  const normalized = value.replaceAll("\\", "/").replace(/\/+/g, "/").replace(/\/$/, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function isNodeExecutable(command: string): boolean {
  const executable = command.trim().replaceAll("\\", "/").split("/").at(-1)?.toLowerCase();
  return executable === "node" || executable === "node.exe" || executable === "nodejs" || executable === "nodejs.exe";
}

export function isPnpmExecutable(command: string): boolean {
  const executable = command.trim().replaceAll("\\", "/").split("/").at(-1)?.toLowerCase();
  return executable === "pnpm" || executable === "pnpm.cmd" || executable === "pnpm.exe";
}

/** On `win32` a backslash outside quotes is a path separator, not an escape. */
export function commandWords(command: string, platform?: NodeJS.Platform): string[] | undefined {
  const words: string[] = [];
  let word = "";
  let quote: "'" | '"' | undefined;
  let wordStarted = false;

  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    if (character === undefined) continue;
    const next = command[index + 1];

    if (quote === "'") {
      if (character === "'") quote = undefined;
      else word += character;
      continue;
    }
    if (quote === '"') {
      if (character === '"') quote = undefined;
      else if (character === "\\" && next === '"') {
        word += '"';
        index += 1;
      } else word += character;
      continue;
    }

    if (character === "'" || character === '"') {
      quote = character;
      wordStarted = true;
    } else if (character === "\\" && platform !== "win32") {
      if (next === undefined) word += character;
      else {
        word += next;
        index += 1;
      }
      wordStarted = true;
    } else if (/\s/.test(character)) {
      if (wordStarted) words.push(word);
      word = "";
      wordStarted = false;
    } else {
      word += character;
      wordStarted = true;
    }
  }

  if (quote) return undefined;
  if (wordStarted) words.push(word);
  return words;
}

export function nodeCommandRunsScript(command: string, args: readonly string[], scriptPath: string): boolean {
  const parsedCommand = commandWords(command);
  if (!parsedCommand || !parsedCommand[0] || !isNodeExecutable(parsedCommand[0])) return false;
  const scriptArgument = parsedCommand[1] ?? args[0];
  return scriptArgument !== undefined && normalizeConfigPath(scriptArgument) === normalizeConfigPath(scriptPath);
}

export function invokesNodeScript(value: unknown, scriptPath: string): boolean {
  if (Array.isArray(value)) return value.some((item) => invokesNodeScript(item, scriptPath));
  if (!JSON_OBJECT(value)) return false;

  const args = Array.isArray(value.args) ? value.args.filter((arg): arg is string => typeof arg === "string") : [];
  if (typeof value.command === "string" && nodeCommandRunsScript(value.command, args, scriptPath)) return true;
  return Object.values(value).some((item) => invokesNodeScript(item, scriptPath));
}

export function mcpRegistrationKind(value: unknown, repositoryRoot: string): "launcher" | "direct" | "other" {
  if (!JSON_OBJECT(value) || typeof value.command !== "string") return "other";
  const args = Array.isArray(value.args) ? value.args.filter((part): part is string => typeof part === "string") : [];
  if (isNodeExecutable(value.command) && args[0]) {
    const script = normalizeConfigPath(args[0]);
    if (script === normalizeConfigPath(resolve(repositoryRoot, MCP_LAUNCHER_RELATIVE_PATH))) return "launcher";
    if (script === normalizeConfigPath(resolve(repositoryRoot, MCP_SERVER_RELATIVE_PATH))) return "direct";
    return "other";
  }
  if (!isPnpmExecutable(value.command) || !args.includes("start:mcp")) return "other";

  const dirFlag = args.findIndex((part) => part === "--dir" || part === "-C");
  const directory = dirFlag >= 0 ? args[dirFlag + 1] : typeof value.cwd === "string" ? value.cwd : undefined;
  return directory !== undefined && normalizeConfigPath(directory) === normalizeConfigPath(resolve(repositoryRoot))
    ? "launcher"
    : "other";
}

export function upgradeDirectMcpRegistration(value: unknown, repositoryRoot: string): unknown {
  if (mcpRegistrationKind(value, repositoryRoot) !== "direct" || !JSON_OBJECT(value) || !Array.isArray(value.args)) {
    return undefined;
  }
  return { ...value, args: [resolve(repositoryRoot, MCP_LAUNCHER_RELATIVE_PATH), ...value.args.slice(1)] };
}

/** Claude Code picks the Windows shell per computer (Git Bash or PowerShell) unless the hook names one. */
function needsPowerShell(agent: HookAgent, platform: NodeJS.Platform): boolean {
  return agent === "claude-code" && platform === "win32";
}

export function commandForLauncherHook(
  shimPath: string,
  action: string,
  agent: HookAgent,
  platform: NodeJS.Platform = process.platform,
): LauncherHook {
  if (!needsPowerShell(agent, platform)) {
    return { type: "command", command: `${quoteShellArgument(shimPath, platform)} ${action}` };
  }
  const invocation = `${quotePowerShellArgument(shimPath)} ${action}`;
  return { type: "command", shell: "powershell", command: `${POWERSHELL_HEAD}${invocation}${POWERSHELL_EXIT_TAIL}` };
}

/**
 * The words of a launcher hook command; `called` when it is the App's PowerShell form, whole. The double-quoted path the
 * App wrote before is read too.
 */
export function launcherHookWords(
  command: string,
  platform?: NodeJS.Platform,
): { words: string[]; called: boolean } | undefined {
  const called = command.startsWith(POWERSHELL_HEAD) && command.endsWith(POWERSHELL_EXIT_TAIL);
  const body = called ? command.slice(POWERSHELL_HEAD.length, -POWERSHELL_EXIT_TAIL.length) : command;
  const literal = called ? POWERSHELL_LITERAL.exec(body) : null;
  const rest = commandWords(literal ? body.slice(literal[0].length) : body, platform);
  if (!rest) return undefined;
  const pair = new RegExp(`${POWERSHELL_SINGLE_QUOTE}(${POWERSHELL_SINGLE_QUOTE})`, "g");
  const words = literal ? [literal[1]!.replace(pair, "$1"), ...rest] : rest;
  return { words, called };
}

/** Whether the Agent's own way of running a hook can start a launcher command written like this. */
export function launcherHookStarts(
  hook: { called: boolean; shell: unknown },
  agent: HookAgent,
  platform: NodeJS.Platform,
): boolean {
  return needsPowerShell(agent, platform) ? hook.called && hook.shell === "powershell" : !hook.called;
}

/** recordable(x) <=> canon(x) = canon(desired): what the product writes here, up to quoting and path separators. */
export function sameCall(
  entry: Record<string, unknown>,
  desired: Record<string, unknown>,
  kind: "property" | "array-item",
  platform?: NodeJS.Platform,
): boolean {
  const canon = ({ command, args, shell }: Record<string, unknown>): string | undefined => {
    if (typeof command !== "string") return undefined;
    if (kind === "property") {
      if (!Array.isArray(args) || args.some((argument) => typeof argument !== "string")) return undefined;
      return JSON.stringify([normalizeConfigPath(command), (args as string[]).map(normalizeConfigPath)]);
    }
    const parsed = launcherHookWords(command, platform);
    return parsed && JSON.stringify([shell, args, parsed.called, parsed.words.map(normalizeConfigPath)]);
  };
  const form = canon(entry);
  return form !== undefined && form === canon(desired);
}

export function isLauncherShimCommand(command: string, shimPath?: string): boolean {
  if (shimPath !== undefined) return normalizeConfigPath(command) === normalizeConfigPath(shimPath);
  return LAUNCHER_SHIM_BASENAMES.has(command.trim().replaceAll("\\", "/").split("/").at(-1) ?? "");
}

export function isLauncherMcpRegistration(value: unknown, shimPath?: string): boolean {
  if (!JSON_OBJECT(value) || typeof value.command !== "string" || !isLauncherShimCommand(value.command, shimPath)) {
    return false;
  }
  return Array.isArray(value.args) && value.args.length === 1 && value.args[0] === LAUNCHER_MCP_ARGUMENT;
}

/** Without `host`, any form counts; with it, only one that the host can start. */
export function invokesLauncherAction(
  value: unknown,
  action: string,
  shimPath?: string,
  host?: { agent: HookAgent; platform: NodeJS.Platform },
): boolean {
  if (Array.isArray(value)) return value.some((item) => invokesLauncherAction(item, action, shimPath, host));
  if (!JSON_OBJECT(value)) return false;
  if (typeof value.command === "string") {
    const parsed = launcherHookWords(value.command);
    // Without a host the question is what would run the launcher, so a hand-written `& "…"` counts too.
    const words = !host && parsed?.words[0] === "&" ? parsed.words.slice(1) : parsed?.words;
    if (
      parsed &&
      words?.[0] &&
      isLauncherShimCommand(words[0], shimPath) &&
      words[1] === action &&
      words.length === 2 &&
      (!host || launcherHookStarts({ called: parsed.called, shell: value.shell }, host.agent, host.platform))
    ) {
      return true;
    }
  }
  return Object.values(value).some((item) => invokesLauncherAction(item, action, shimPath, host));
}

export function unwrapCmd(command: string, args: readonly string[]): { command: string; args: string[] } {
  const executable = command.trim().replaceAll("\\", "/").split("/").at(-1)?.toLowerCase();
  if (executable !== "cmd" && executable !== "cmd.exe") return { command, args: [...args] };
  const switchIndex = args.findIndex((argument) => argument.toLowerCase() === "/c");
  const wrapped = switchIndex >= 0 && args.slice(0, switchIndex).every((argument) => /^\/[a-z]$/i.test(argument));
  const [inner, ...rest] = wrapped ? args.slice(switchIndex + 1) : [];
  return inner === undefined ? { command, args: [...args] } : { command: inner, args: rest };
}
