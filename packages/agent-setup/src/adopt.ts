import { existsSync } from "node:fs";
import { isAbsolute, posix, win32 } from "node:path";
import { pathsReferToSameFile } from "@work-intelligence/shared/file-identity";
import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import {
  commandForLauncherHook,
  commandWords,
  isLauncherMcpRegistration,
  isLauncherShimCommand,
  isNodeExecutable,
  isPnpmExecutable,
  launcherHookWords,
  unwrapCmd,
} from "./commands.js";
import {
  CLAUDE_HOOK_ACTION,
  CODEX_HOOK_ACTION,
  LAUNCHER_MCP_ARGUMENT,
  MCP_LAUNCHER_RELATIVE_PATH,
  MCP_SERVER_RELATIVE_PATH,
} from "./constants.js";
import { JSON_OBJECT, displayPath, readRegularFile } from "./files.js";
import { equalValue, stableJson } from "./json-config.js";
import { entryIndex, manifestPath, parseManifest, setEntry } from "./manifest.js";
import { normalizePlanOptions, targetPath } from "./paths.js";
import { SETUP_TEXT, type DatabaseNote } from "./setup-text.js";
import {
  applyTomlEdits,
  codexOwnedValuesOf,
  codexServer,
  parseTomlDocument,
  samePath,
  scanTomlStatements,
  startsWithPath,
  withMarkerRemoval,
  type TomlEdit,
  type TomlStatement,
} from "./toml.js";
import type { AgentInspectOptions, RegistrationKind } from "./inspect.js";
import type {
  AgentSetupAdoptedRegistration,
  AgentSetupComponentId,
  AgentSetupPlan,
  AgentSetupPlanOptions,
  HookComponentId,
  ManagedEntry,
} from "./types.js";

type CheckoutAgent = "codex" | "claude-code";

export interface CheckoutRegistration {
  agent: CheckoutAgent;
  kind: RegistrationKind;
  componentId?: AgentSetupComponentId;
  location: string;
  repositoryRoot?: string;
  rootExists: boolean;
  owned: boolean;
  recognised: boolean;
  reason?: string;
  /** Hooks never get the MCP entry's env, so a checkout hook uses the checkout default unless the Agent's own environment overrides it. */
  effectiveDatabase?: string;
  databaseFromCheckoutDefault?: true;
  duplicateOfLauncher?: true;
  sameAsAppDatabase?: boolean;
}

export interface AdoptContext {
  plan: AgentSetupPlan;
  components: ManagedEntry[];
  homeDirectory: string;
  shimPath: string;
  platform: NodeJS.Platform;
  language: DisplayLanguage;
  roots: ReadonlySet<string>;
  labelOf: (id: AgentSetupComponentId) => string;
  appDatabase?: string;
  /**
   * None of their entries is adopted, so one Agent never ends with its MCP server on the App's database and its hook
   * on another.
   */
  refusedAgents?: ReadonlySet<CheckoutAgent>;
}

interface ScanContext {
  components: readonly ManagedEntry[];
  platform: NodeJS.Platform;
  language: DisplayLanguage;
}

function checkoutDefaultDatabase(root: string, platform: NodeJS.Platform): string {
  return flavorOf(platform).join(root, "data", "work-intelligence.sqlite");
}

interface McpAnalysis {
  recognised: boolean;
  reason?: string;
  root?: string;
  effectiveDatabase?: string;
  relativeDatabase?: string;
  missingDatabase?: true;
  pnpm?: true;
  cwdIsRoot?: true;
}

interface JsonMcpHit {
  info: CheckoutRegistration;
  analysis: McpAnalysis;
  entry: Record<string, unknown>;
}

interface HookHit {
  info: CheckoutRegistration;
  event: string;
  item: Record<string, unknown>;
  hook: Record<string, unknown>;
}

interface TomlServerLayout {
  header: TomlStatement;
  body: TomlStatement[];
  envPairs: TomlStatement[];
  envHeader?: TomlStatement;
}

interface TomlHit {
  info: CheckoutRegistration;
  analysis: McpAnalysis;
  layout?: TomlServerLayout;
  text: string;
  parsed: Record<string, unknown>;
}

const SERVER_NAME = "work-intelligence";
const DATABASE_ENV = "WORK_INTELLIGENCE_DB";
const DATABASE_SELECTORS = [DATABASE_ENV, "WORK_INTELLIGENCE_HOME", "WORK_INTELLIGENCE_CONFIG_DIR"] as const;
const FINALIZE_REMINDER_MARKER = "finalize-reminder";
const MAIN_TABLE = ["mcp_servers", SERVER_NAME];

const HOOK_COMPONENTS: Record<CheckoutAgent, Record<string, HookComponentId>> = {
  "claude-code": {
    Stop: "claudeStopHook",
    PreCompact: "claudePreCompactHook",
    PreToolUse: "claudePreToolUseHook",
    SessionStart: "claudeSessionStartHook",
  },
  codex: {
    PostToolUse: "codexPostToolUseHook",
    Stop: "codexStopHook",
    UserPromptSubmit: "codexUserPromptSubmitHook",
    PreToolUse: "codexPreToolUseHook",
    SessionStart: "codexSessionStartHook",
  },
};
const HOOK_SCRIPTS: Record<CheckoutAgent, string> = {
  "claude-code": "finalize-reminder.js",
  codex: "codex-finalize-reminder.js",
};
const HOOK_ACTIONS: Record<CheckoutAgent, string> = {
  "claude-code": CLAUDE_HOOK_ACTION,
  codex: CODEX_HOOK_ACTION,
};

/** A trailing separator on a file path makes realpath fail with ENOTDIR; the root keeps its own. */
function withoutTrailingSeparators(path: string): string {
  return path.replace(process.platform === "win32" ? /(?<=[^\\/])[\\/]+$/ : /(?<=[^/])\/+$/, "");
}

/** Exact file identity, never a string compare; a relative path names no file until something resolves it. */
export function isAppDatabaseFile(path: unknown, appDatabase: string): boolean {
  return (
    typeof path === "string" &&
    isAbsolute(path) &&
    pathsReferToSameFile(withoutTrailingSeparators(path), withoutTrailingSeparators(appDatabase))
  );
}

/**
 * The env names under an MCP server that choose its database. The App's launcher uses the App's database only while
 * none of them is set (desktop-core launcher-main.ts), and hooks never see the server's env.
 */
export function databaseSelectorsIn(server: unknown): string[] {
  const env = JSON_OBJECT(server) ? server.env : undefined;
  if (!JSON_OBJECT(env)) return [];
  return DATABASE_SELECTORS.filter((name) => {
    const value = env[name];
    return typeof value === "string" ? value.trim() !== "" : value !== undefined;
  });
}

function compareWithApp(info: CheckoutRegistration, appDatabase: string | undefined): CheckoutRegistration {
  if (appDatabase === undefined) return info;
  info.sameAsAppDatabase = isAppDatabaseFile(info.effectiveDatabase, appDatabase);
  return info;
}

function flavorOf(platform: NodeJS.Platform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

/** Roots are compared with one separator and, for Windows, without case, so `C:\Repo` equals `c:/repo/`. */
function comparableRoot(root: string, platform: NodeJS.Platform): string {
  const normalized = root
    .replaceAll("\\", "/")
    .replace(/(?<=.)\/+/g, "/")
    .replace(/(?<=.)\/$/, "");
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function rootOfScript(
  scriptPath: string,
  relativePaths: readonly string[],
  platform: NodeJS.Platform,
  language: DisplayLanguage,
): { root: string } | { reason: string } {
  const normalized = scriptPath.replaceAll("\\", "/");
  const haystack = platform === "win32" ? normalized.toLowerCase() : normalized;
  for (const relativePath of relativePaths) {
    const suffix = `/${relativePath}`;
    if (haystack === relativePath) return { reason: SETUP_TEXT.scriptNotAbsolute[language]() };
    if (!haystack.endsWith(suffix)) continue;
    const root = scriptPath.slice(0, scriptPath.length - suffix.length);
    return root !== "" && flavorOf(platform).isAbsolute(root)
      ? { root }
      : { reason: SETUP_TEXT.scriptNotAbsolute[language]() };
  }
  const candidates = relativePaths.map((path) => `<checkout>/${path}`);
  return { reason: SETUP_TEXT.scriptMismatch[language]({ candidates }) };
}

// Any argument beyond the documented form is refused: a flag such as `--filter` changes what runs.
function rootOfPnpm(
  args: readonly unknown[],
  cwd: unknown,
  platform: NodeJS.Platform,
  language: DisplayLanguage,
): { root: string; cwdIsRoot: boolean } | { reason: string } {
  const flavor = flavorOf(platform);
  let directory: string | undefined;
  let script = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (typeof argument !== "string") return { reason: SETUP_TEXT.pnpmArgumentNotText[language]() };
    // pnpm hands everything after the script name to the script: a later `--dir` is not pnpm's.
    if (!script && (argument === "--dir" || argument === "-C")) {
      const value = args[index + 1];
      if (directory !== undefined || typeof value !== "string" || value === "")
        return { reason: SETUP_TEXT.pnpmDirectoryIncomplete[language]() };
      directory = value;
      index += 1;
    } else if (
      !script &&
      argument.startsWith("--dir=") &&
      argument.length > "--dir=".length &&
      directory === undefined
    ) {
      directory = argument.slice("--dir=".length);
    } else if (argument === "start:mcp" && !script) script = true;
    else if (argument === "run" && index === args.length - 2 && args[index + 1] === "start:mcp") continue;
    else return { reason: SETUP_TEXT.pnpmNotPlainStart[language]() };
  }
  if (!script) return { reason: SETUP_TEXT.pnpmNoStartScript[language]() };
  const base = typeof cwd === "string" && cwd !== "" ? cwd : undefined;
  if (cwd !== undefined && base === undefined) return { reason: SETUP_TEXT.cwdNotText[language]() };
  const resolved =
    directory === undefined
      ? base
      : flavor.isAbsolute(directory)
        ? directory
        : base && flavor.isAbsolute(base)
          ? flavor.resolve(base, directory)
          : undefined;
  if (resolved === undefined || !flavor.isAbsolute(resolved)) {
    return { reason: SETUP_TEXT.pnpmDirectoryNotAbsolute[language]() };
  }
  const stripped = resolved.replace(/[\\/]+$/, "");
  // A bare drive or filesystem root keeps its separator (`C:\`, `/`).
  const root = stripped === "" || /^[A-Za-z]:$/.test(stripped) ? resolved : stripped;
  const cwdIsRoot =
    base !== undefined &&
    flavor.isAbsolute(base) &&
    comparableRoot(flavor.resolve(base), platform) === comparableRoot(root, platform);
  return { root, cwdIsRoot };
}

function analyseMcpServer(
  server: unknown,
  platform: NodeJS.Platform,
  language: DisplayLanguage,
): McpAnalysis | undefined {
  if (isLauncherMcpRegistration(server)) return undefined;
  if (!JSON_OBJECT(server) || typeof server.command !== "string") {
    return { recognised: false, reason: SETUP_TEXT.notCommandForm[language]() };
  }
  // `cmd /c pnpm.cmd …` is how Windows starts a `.cmd` shim; the program after `/c` is what the entry runs.
  const wrapped =
    Array.isArray(server.args) && server.args.every((argument) => typeof argument === "string")
      ? unwrapCmd(server.command, server.args as string[])
      : { command: server.command, args: Array.isArray(server.args) ? server.args : undefined };
  const args: unknown[] | undefined = wrapped.args;
  const scripts = [MCP_LAUNCHER_RELATIVE_PATH, MCP_SERVER_RELATIVE_PATH];
  const pnpm = isPnpmExecutable(wrapped.command);
  const pnpmRoot = pnpm ? rootOfPnpm(args ?? [], server.cwd, platform, language) : undefined;
  let root: string | undefined = pnpmRoot && "root" in pnpmRoot ? pnpmRoot.root : undefined;
  if (!pnpm) {
    for (const argument of args ?? []) {
      if (typeof argument !== "string") continue;
      const located = rootOfScript(argument, scripts, platform, language);
      if ("root" in located) {
        root = located.root;
        break;
      }
    }
  }
  const fail = (reason: string): McpAnalysis => ({ recognised: false, reason, ...(root ? { root } : {}) });
  let found: { root: string };
  if (pnpmRoot) {
    if (!("root" in pnpmRoot)) return fail(pnpmRoot.reason);
    found = pnpmRoot;
  } else {
    if (!isNodeExecutable(wrapped.command)) return fail(SETUP_TEXT.commandNotNodeOrPnpm[language]());
    if (!args || args.length !== 1 || typeof args[0] !== "string")
      return fail(SETUP_TEXT.argsNotSingleScript[language]());
    const located = rootOfScript(args[0], scripts, platform, language);
    if (!("root" in located)) return fail(located.reason);
    found = located;
  }
  const flavor = flavorOf(platform);
  const env = server.env;
  if (env !== undefined && !JSON_OBJECT(env)) return fail(SETUP_TEXT.envUnsupported[language]());
  // Adopted, these would keep the launcher off the App's database, so the next setup would refuse what adoption wrote.
  const location = databaseSelectorsIn(server).filter((name) => name !== DATABASE_ENV);
  if (location.length) return fail(SETUP_TEXT.envSelectsLocation[language]({ names: location }));
  const traits = {
    ...(pnpm ? { pnpm: true as const } : {}),
    ...(pnpmRoot && "cwdIsRoot" in pnpmRoot && pnpmRoot.cwdIsRoot ? { cwdIsRoot: true as const } : {}),
  };
  const database = JSON_OBJECT(env) ? env[DATABASE_ENV] : undefined;
  if (database === undefined) {
    return {
      recognised: true,
      root: found.root,
      effectiveDatabase: flavor.join(found.root, "data", "work-intelligence.sqlite"),
      missingDatabase: true,
      ...traits,
    };
  }
  if (typeof database !== "string" || database === "" || database === ":memory:" || database.startsWith("file:")) {
    const reason = SETUP_TEXT.databaseNotRegularPath[language]({ variable: DATABASE_ENV });
    return { recognised: false, reason, root: found.root };
  }
  return flavor.isAbsolute(database)
    ? { recognised: true, root: found.root, effectiveDatabase: database, ...traits }
    : {
        recognised: true,
        root: found.root,
        effectiveDatabase: flavor.resolve(found.root, database),
        relativeDatabase: database,
        ...traits,
      };
}

// Only flags that take no separate value; one that loads or evals code could change what runs.
function isPlainNodeFlag(word: string): boolean {
  return /^--?[A-Za-z][\w-]*(=\S*)?$/.test(word) && !/^--?(?:r|require|import|loader|eval|e|p|print)(?:=|$)/.test(word);
}

function hookRunner(
  words: readonly string[],
  platform: NodeJS.Platform,
  language: DisplayLanguage,
): { script: string } | { reason: string } {
  const flavor = flavorOf(platform);
  let rest = [...words];
  let directory: string | undefined;
  if (rest[0] !== undefined && isPnpmExecutable(rest[0])) {
    rest = rest.slice(1);
    if (rest[0] === "--dir" || rest[0] === "-C") {
      directory = rest[1];
      rest = rest.slice(2);
    } else if (rest[0]?.startsWith("--dir=")) {
      directory = rest[0].slice("--dir=".length);
      rest = rest.slice(1);
    }
    if (rest[0] === "exec") rest = rest.slice(1);
    if (directory === undefined || !flavor.isAbsolute(directory)) {
      return { reason: SETUP_TEXT.pnpmDirectoryNotAbsolute[language]() };
    }
  }
  const [executable, ...tail] = rest;
  const script = tail.at(-1);
  if (executable === undefined || !isNodeExecutable(executable) || script === undefined) {
    return { reason: SETUP_TEXT.hookNotNodeRun[language]() };
  }
  if (!tail.slice(0, -1).every(isPlainNodeFlag)) return { reason: SETUP_TEXT.hookNotPlainNode[language]() };
  return { script: directory === undefined || flavor.isAbsolute(script) ? script : flavor.resolve(directory, script) };
}

function analyseHookCommand(
  command: string,
  agent: CheckoutAgent,
  platform: NodeJS.Platform,
  language: DisplayLanguage,
): { recognised: boolean; reason?: string; root?: string } | undefined {
  const shim = launcherHookWords(command, platform)?.words;
  if (shim?.[0] && isLauncherShimCommand(shim[0]) && shim[1] === HOOK_ACTIONS[agent] && shim.length === 2) {
    return undefined;
  }
  const words = commandWords(command, platform);
  const runner = words ? hookRunner(words, platform, language) : { reason: SETUP_TEXT.hookUnparsable[language]() };
  const located =
    "script" in runner
      ? rootOfScript(runner.script, [`apps/mcp/dist/${HOOK_SCRIPTS[agent]}`], platform, language)
      : undefined;
  const root = located && "root" in located ? located.root : undefined;
  if (!("script" in runner)) return { recognised: false, reason: runner.reason };
  if (!located || !("root" in located)) {
    return { recognised: false, reason: located?.reason ?? SETUP_TEXT.hookNotNodeScriptForm[language]() };
  }
  return { recognised: true, root };
}

function isOwned(components: readonly ManagedEntry[], id: AgentSetupComponentId, value: unknown): boolean {
  const entry = components[entryIndex(components as ManagedEntry[], id)];
  return (entry?.kind === "json-property" || entry?.kind === "json-array-item") && equalValue(entry.expected, value);
}

function scanClaudeMcp(root: Record<string, unknown>, context: ScanContext, location: string): JsonMcpHit | undefined {
  const servers = root.mcpServers;
  const entry = JSON_OBJECT(servers) ? servers[SERVER_NAME] : undefined;
  if (entry === undefined) return undefined;
  const analysis = analyseMcpServer(entry, context.platform, context.language);
  if (!analysis || !JSON_OBJECT(entry)) return undefined;
  return {
    analysis,
    entry,
    info: {
      agent: "claude-code",
      kind: "mcp",
      componentId: "claudeMcp",
      location,
      ...(analysis.root ? { repositoryRoot: analysis.root } : {}),
      rootExists: analysis.root ? existsSync(analysis.root) : false,
      owned: isOwned(context.components, "claudeMcp", entry),
      recognised: analysis.recognised,
      ...(analysis.reason ? { reason: analysis.reason } : {}),
      ...(analysis.effectiveDatabase ? { effectiveDatabase: analysis.effectiveDatabase } : {}),
    },
  };
}

function scanHooks(
  root: Record<string, unknown>,
  agent: CheckoutAgent,
  context: ScanContext,
  location: string,
): HookHit[] {
  const hits: HookHit[] = [];
  const launcherEvents = new Set<string>();
  const hooks = root.hooks;
  if (!JSON_OBJECT(hooks)) return hits;
  for (const [event, items] of Object.entries(hooks)) {
    if (!Array.isArray(items)) continue;
    const componentId = HOOK_COMPONENTS[agent][event];
    for (const item of items) {
      if (!JSON_OBJECT(item)) continue;
      const candidates = Array.isArray(item.hooks) ? item.hooks : [item];
      for (const hook of candidates) {
        if (!JSON_OBJECT(hook) || typeof hook.command !== "string") continue;
        if (!hook.command.includes(FINALIZE_REMINDER_MARKER)) continue;
        const analysis = analyseHookCommand(hook.command, agent, context.platform, context.language);
        if (!analysis) {
          launcherEvents.add(event);
          continue;
        }
        const reason = componentId ? analysis.reason : SETUP_TEXT.eventNotManaged[context.language]({ event });
        hits.push({
          item,
          hook,
          event,
          info: {
            agent,
            kind: "hook",
            ...(componentId ? { componentId } : {}),
            location,
            ...(analysis.root ? { repositoryRoot: analysis.root } : {}),
            rootExists: analysis.root ? existsSync(analysis.root) : false,
            owned: componentId ? isOwned(context.components, componentId, item) : false,
            recognised: analysis.recognised && componentId !== undefined,
            ...(reason ? { reason } : {}),
            ...(analysis.root
              ? {
                  effectiveDatabase: checkoutDefaultDatabase(analysis.root, context.platform),
                  databaseFromCheckoutDefault: true as const,
                }
              : {}),
          },
        });
      }
    }
  }
  for (const { info, event } of hits) {
    if (!launcherEvents.has(event) || !info.recognised || !info.componentId) continue;
    info.duplicateOfLauncher = true;
    delete info.effectiveDatabase;
    delete info.databaseFromCheckoutDefault;
  }
  // Two hooks for one component: rewriting either would leave the other, so neither is safe to pick.
  const counts = new Map<string, number>();
  for (const { info } of hits)
    if (info.componentId && !info.duplicateOfLauncher) {
      counts.set(info.componentId, (counts.get(info.componentId) ?? 0) + 1);
    }
  for (const { info } of hits) {
    if (info.componentId && !info.duplicateOfLauncher && (counts.get(info.componentId) ?? 0) > 1 && info.recognised) {
      info.recognised = false;
      info.reason = SETUP_TEXT.multipleFinalizeHooks[context.language]();
    }
  }
  return hits;
}

function layoutTomlServer(statements: readonly TomlStatement[]): TomlServerLayout | undefined {
  let header: TomlStatement | undefined;
  let envHeader: TomlStatement | undefined;
  const body: TomlStatement[] = [];
  const envPairs: TomlStatement[] = [];
  let current: string[] = [];
  for (const statement of statements) {
    if (statement.kind === "header") {
      const path = statement.path ?? [];
      current = path;
      if (statement.array && startsWithPath(path, MAIN_TABLE)) return undefined;
      if (samePath(path, MAIN_TABLE)) {
        if (header) return undefined;
        header = statement;
      } else if (samePath(path, [...MAIN_TABLE, "env"])) {
        if (envHeader) return undefined;
        envHeader = statement;
      }
      continue;
    }
    const full = [...current, ...(statement.keyPath ?? [])];
    if (!startsWithPath(full, MAIN_TABLE)) continue;
    if (samePath(current, MAIN_TABLE)) body.push(statement);
    else if (samePath(current, [...MAIN_TABLE, "env"])) envPairs.push(statement);
    else if (!startsWithPath(current, MAIN_TABLE)) return undefined;
  }
  return header ? { header, body, envPairs, envHeader } : undefined;
}

function pairValue(text: string, statement: TomlStatement): string {
  return text.slice(statement.valueStart, statement.valueEnd);
}

function findBodyPair(layout: TomlServerLayout, key: string): TomlStatement | undefined {
  const matches = layout.body.filter((statement) => samePath(statement.keyPath ?? [], [key]));
  return matches.length === 1 ? matches[0] : undefined;
}

function findDatabaseToken(text: string, layout: TomlServerLayout): { start: number; end: number } | undefined {
  const quoted = (statement: TomlStatement) =>
    statement.valueStart !== undefined &&
    statement.valueEnd !== undefined &&
    (text[statement.valueStart] === '"' || text[statement.valueStart] === "'") &&
    !text.startsWith(text[statement.valueStart]!.repeat(3), statement.valueStart)
      ? { start: statement.valueStart, end: statement.valueEnd }
      : undefined;
  const own = layout.envPairs.find((statement) => samePath(statement.keyPath ?? [], [DATABASE_ENV]));
  if (own) return quoted(own);
  const dotted = layout.body.find((statement) => samePath(statement.keyPath ?? [], ["env", DATABASE_ENV]));
  if (dotted) return quoted(dotted);
  const inline = findBodyPair(layout, "env");
  if (!inline || inline.valueStart === undefined) return undefined;
  const value = pairValue(text, inline);
  const pattern = new RegExp(
    `(?:^|[{,]\\s*)(?:"${DATABASE_ENV}"|'${DATABASE_ENV}'|${DATABASE_ENV})\\s*=\\s*("(?:[^"\\\\\\r\\n]|\\\\.)*"|'[^'\\r\\n]*')`,
  );
  const match = pattern.exec(value);
  if (!match?.[1]) return undefined;
  const start = inline.valueStart + match.index + match[0].length - match[1].length;
  return { start, end: start + match[1].length };
}

function databaseRemoval(text: string, layout: TomlServerLayout): TomlEdit | undefined {
  const own = layout.envPairs.find((statement) => samePath(statement.keyPath ?? [], [DATABASE_ENV]));
  if (own) {
    if (layout.envPairs.length === 1 && layout.envHeader && layout.envHeader.eolEnd <= own.start) {
      return { start: layout.envHeader.start, end: own.eolEnd, text: "" };
    }
    return { start: own.start, end: own.eolEnd, text: "" };
  }
  const dotted = layout.body.find((statement) => samePath(statement.keyPath ?? [], ["env", DATABASE_ENV]));
  if (dotted) return { start: dotted.start, end: dotted.eolEnd, text: "" };
  const inline = findBodyPair(layout, "env");
  if (!inline || inline.valueStart === undefined || inline.valueEnd === undefined) return undefined;
  const value = pairValue(text, inline);
  const string = `(?:"(?:[^"\\\\\\r\\n]|\\\\.)*"|'[^'\\r\\n]*')`;
  const key = `(?:"${DATABASE_ENV}"|'${DATABASE_ENV}'|${DATABASE_ENV})`;
  const entry = `${key}\\s*=\\s*${string}`;
  const only = new RegExp(`^\\{\\s*${entry}\\s*\\}$`);
  if (only.test(value)) return { start: inline.start, end: inline.eolEnd, text: "" };
  const trailing = new RegExp(`(?<=[{,]\\s*)${entry}\\s*,\\s*`);
  const leading = new RegExp(`\\s*,\\s*${entry}(?=\\s*\\})`);
  const match = trailing.exec(value) ?? leading.exec(value);
  if (!match) return undefined;
  const start = inline.valueStart + match.index;
  return { start, end: start + match[0].length, text: "" };
}

/**
 * Takes only `env.WORK_INTELLIGENCE_DB` (and an `env` it leaves empty) out of the Codex server, with the same removal
 * adoption uses, then proves by re-parsing that nothing else changed. Undefined when that cannot be proven.
 */
export function removeCodexDatabaseEnv(text: string, config: Record<string, unknown>): string | undefined {
  const statements = scanTomlStatements(text);
  const layout = statements ? layoutTomlServer(statements) : undefined;
  const removal = layout ? databaseRemoval(text, layout) : undefined;
  if (!removal) return undefined;
  const next = applyTomlEdits(text, withMarkerRemoval(text, [removal]));
  const expected = structuredClone(config);
  const server = JSON_OBJECT(expected.mcp_servers) ? expected.mcp_servers[SERVER_NAME] : undefined;
  if (!JSON_OBJECT(server) || !JSON_OBJECT(server.env)) return undefined;
  delete server.env[DATABASE_ENV];
  if (Object.keys(server.env).length === 0) delete server.env;
  const reparsed = parseTomlDocument(next);
  return reparsed && stableJson(reparsed) === stableJson(expected) ? next : undefined;
}

function databaseInsertion(text: string, layout: TomlServerLayout, database: string): TomlEdit | undefined {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const line = (key: string) => `${key} = ${JSON.stringify(database)}`;
  const onNewLine = (position: number, content: string): TomlEdit => ({
    start: position,
    end: position,
    text: text.slice(0, position).endsWith("\n") || position === 0 ? content + newline : newline + content,
  });
  const dotted = layout.body.filter((statement) => statement.keyPath?.[0] === "env" && statement.keyPath.length > 1);
  const inline = findBodyPair(layout, "env");
  if (layout.envHeader) {
    const last = layout.envPairs.at(-1) ?? layout.envHeader;
    return onNewLine(last.eolEnd, line(DATABASE_ENV));
  }
  if (dotted.length) return onNewLine(dotted.at(-1)!.eolEnd, line(`env.${DATABASE_ENV}`));
  if (inline) {
    if (inline.valueStart === undefined || text[inline.valueStart] !== "{") return undefined;
    const empty = /^\{\s*\}/.test(text.slice(inline.valueStart));
    return {
      start: inline.valueStart + 1,
      end: inline.valueStart + 1,
      text: ` ${DATABASE_ENV} = ${JSON.stringify(database)}${empty ? "" : ","}`,
    };
  }
  if (layout.body.some((statement) => statement.keyPath?.[0] === "env")) return undefined;
  const last = layout.body.at(-1) ?? layout.header;
  return onNewLine(last.eolEnd, `env = { ${DATABASE_ENV} = ${JSON.stringify(database)} }`);
}

function scanCodexToml(text: string, context: ScanContext, location: string): TomlHit | undefined {
  const parsed = parseTomlDocument(text);
  const server = parsed ? codexServer(parsed) : undefined;
  if (!parsed || server === undefined) return undefined;
  const analysis = analyseMcpServer(server, context.platform, context.language);
  if (!analysis) return undefined;

  const statements = scanTomlStatements(text);
  const layout = statements ? layoutTomlServer(statements) : undefined;
  let reason = analysis.reason;
  if (analysis.recognised) {
    if (!layout) {
      reason = SETUP_TEXT.tomlNotPlainTable[context.language]();
    } else {
      const command = findBodyPair(layout, "command");
      const args = findBodyPair(layout, "args");
      const commandValue = command ? pairValue(text, command) : "";
      if (
        !command ||
        !args ||
        !/^(?:"[^"\n]*"|'[^'\n]*')$/.test(commandValue) ||
        !pairValue(text, args).startsWith("[")
      ) {
        reason = SETUP_TEXT.tomlCommandArgsUnsafe[context.language]();
      } else if (analysis.cwdIsRoot && !findBodyPair(layout, "cwd")) {
        reason = SETUP_TEXT.tomlCwdUnsafe[context.language]();
      } else if (analysis.relativeDatabase !== undefined && !findDatabaseToken(text, layout)) {
        reason = SETUP_TEXT.tomlDatabaseUnsafe[context.language]({ variable: DATABASE_ENV });
      } else if (analysis.missingDatabase && !databaseInsertion(text, layout, analysis.effectiveDatabase ?? "")) {
        reason = SETUP_TEXT.tomlEnvUnsafe[context.language]({ variable: DATABASE_ENV });
      }
    }
  }
  const record = context.components[entryIndex(context.components as ManagedEntry[], "codexMcp")];
  const owned =
    record?.kind === "toml-keys" && equalValue(codexOwnedValuesOf(server), codexOwnedValuesOf(record.expected));
  return {
    analysis,
    layout,
    text,
    parsed,
    info: {
      agent: "codex",
      kind: "mcp",
      componentId: "codexMcp",
      location,
      ...(analysis.root ? { repositoryRoot: analysis.root } : {}),
      rootExists: analysis.root ? existsSync(analysis.root) : false,
      owned,
      recognised: analysis.recognised && reason === undefined,
      ...(reason ? { reason } : {}),
      ...(analysis.effectiveDatabase ? { effectiveDatabase: analysis.effectiveDatabase } : {}),
    },
  };
}

function readJsonObject(path: string): Record<string, unknown> | undefined {
  const file = readRegularFile(path);
  if (!file.bytes) return undefined;
  try {
    const value: unknown = JSON.parse(file.bytes.toString("utf8"));
    return JSON_OBJECT(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function conflictOnce(plan: AgentSetupPlan, message: string): void {
  if (!plan.conflicts.includes(message)) plan.conflicts.push(message);
}

function shouldAdopt(info: CheckoutRegistration, context: AdoptContext): boolean {
  // Setup's own checkout entries are migrated by the ordinary launcher plan.
  if (info.owned) return false;
  const { language } = context;
  const label = SETUP_TEXT.adoptLabel[language]({
    label: info.componentId ? context.labelOf(info.componentId) : "hook",
    location: displayPath(info.location, context.homeDirectory),
  });
  if (!info.recognised || !info.repositoryRoot) {
    const reason = info.reason ? { reason: info.reason } : {};
    conflictOnce(context.plan, SETUP_TEXT.adoptUnsafeRewrite[language]({ label, ...reason }));
    return false;
  }
  if (!context.roots.has(comparableRoot(info.repositoryRoot, context.platform))) {
    conflictOnce(context.plan, SETUP_TEXT.adoptOutsideList[language]({ label, root: info.repositoryRoot }));
    return false;
  }
  if (info.duplicateOfLauncher) return true;
  if (context.appDatabase !== undefined && !compareWithApp(info, context.appDatabase).sameAsAppDatabase) {
    // MCP keeps its own database after adoption while hooks follow the App's: one Agent would write to two databases.
    const database = info.effectiveDatabase
      ? { database: displayPath(info.effectiveDatabase, context.homeDirectory) }
      : {};
    conflictOnce(context.plan, SETUP_TEXT.adoptOtherDatabase[language]({ label, ...database }));
    return false;
  }
  if (context.refusedAgents?.has(info.agent)) {
    conflictOnce(context.plan, SETUP_TEXT.adoptAgentOtherDatabase[language]({ label }));
    return false;
  }
  return true;
}

function recordAdoption(context: AdoptContext, info: CheckoutRegistration, root: string): void {
  const adopted: AgentSetupAdoptedRegistration = {
    agent: info.agent,
    kind: info.kind,
    componentId: info.componentId!,
    location: info.location,
    repositoryRoot: root,
    ...(info.effectiveDatabase ? { effectiveDatabase: info.effectiveDatabase } : {}),
  };
  (context.plan.adopted ??= []).push(adopted);
  const database = info.effectiveDatabase ? displayPath(info.effectiveDatabase, context.homeDirectory) : undefined;
  const note: DatabaseNote | undefined =
    database === undefined
      ? undefined
      : {
          kind: context.appDatabase !== undefined ? "same-as-app" : info.kind === "mcp" ? "kept" : "app-later",
          database,
        };
  context.plan.actions.push(
    SETUP_TEXT.adoptedRegistration[context.language]({
      label: context.labelOf(adopted.componentId),
      location: displayPath(info.location, context.homeDirectory),
      root,
      ...(note ? { note } : {}),
    }),
  );
}

// An adopted entry drops its WORK_INTELLIGENCE_DB: an explicit one would win over the App's and split MCP from the hooks
// once the App changes its database. Without an App database to compare with, the variable stays.
function followsApp(context: AdoptContext): boolean {
  return context.appDatabase !== undefined;
}

function announceDatabase(context: AdoptContext, analysis: McpAnalysis, label: string): void {
  const { language } = context;
  const variable = DATABASE_ENV;
  if (followsApp(context)) {
    const key = analysis.missingDatabase ? "databaseUnsetFollowsApp" : "databaseRemovedFollowsApp";
    context.plan.actions.push(SETUP_TEXT[key][language]({ label, variable }));
    return;
  }
  if (analysis.missingDatabase) {
    const path = String(analysis.effectiveDatabase);
    context.plan.actions.push(SETUP_TEXT.databaseUnsetWritten[language]({ label, variable, path }));
    return;
  }
  if (analysis.relativeDatabase === undefined) return;
  context.plan.actions.push(
    SETUP_TEXT.databaseRelativeRewritten[language]({
      label,
      variable,
      from: analysis.relativeDatabase,
      to: String(analysis.effectiveDatabase),
    }),
  );
}

export function createAdoptContext(input: {
  plan: AgentSetupPlan;
  options: AgentSetupPlanOptions;
  components: ManagedEntry[];
  shimPath: string;
  platform: NodeJS.Platform;
  labels: ReadonlyMap<AgentSetupComponentId, string>;
}): AdoptContext {
  const roots = (input.options.adopt?.repositoryRoots ?? []).filter((root): root is string => typeof root === "string");
  const comparableRoots = new Set(roots.map((root) => comparableRoot(root, input.platform)));
  const appDatabase = input.options.appDatabasePath;
  return {
    plan: input.plan,
    components: input.components,
    homeDirectory: input.options.homeDirectory,
    shimPath: input.shimPath,
    platform: input.platform,
    language: input.options.language,
    roots: comparableRoots,
    labelOf: (id) => input.labels.get(id) ?? id,
    ...(appDatabase
      ? {
          appDatabase,
          refusedAgents: refusedAgentsOf(
            findCheckoutRegistrations({ ...input.options, platform: input.platform }, { appDatabase }),
            comparableRoots,
            input.platform,
          ),
        }
      : {}),
  };
}

function refusedAgentsOf(
  registrations: readonly CheckoutRegistration[],
  roots: ReadonlySet<string>,
  platform: NodeJS.Platform,
): Set<CheckoutAgent> {
  return new Set(
    registrations
      .filter(
        (info) =>
          !info.owned &&
          info.recognised &&
          !info.duplicateOfLauncher &&
          info.repositoryRoot !== undefined &&
          roots.has(comparableRoot(info.repositoryRoot, platform)) &&
          info.sameAsAppDatabase === false,
      )
      .map((info) => info.agent),
  );
}

export function findCheckoutRegistrations(
  options: AgentInspectOptions & { language: DisplayLanguage },
  compare: { appDatabase?: string } = {},
): CheckoutRegistration[] {
  const normalized = normalizePlanOptions(options);
  const platform = options.platform ?? process.platform;
  const record = readRegularFile(manifestPath(normalized.homeDirectory)).bytes;
  const { components } = parseManifest(record, normalized.homeDirectory).manifest;
  const context: ScanContext = { components, platform, language: options.language };
  const found: CheckoutRegistration[] = [];

  const codexConfigPath = targetPath("codexMcp", normalized);
  const codexConfig = readRegularFile(codexConfigPath);
  if (codexConfig.bytes) {
    const hit = scanCodexToml(codexConfig.bytes.toString("utf8"), context, codexConfigPath);
    if (hit) found.push(hit.info);
  }
  const codexHooksPath = targetPath("codexStopHook", normalized);
  const codexHooks = readJsonObject(codexHooksPath);
  if (codexHooks) found.push(...scanHooks(codexHooks, "codex", context, codexHooksPath).map((hit) => hit.info));

  const claudeJsonPath = targetPath("claudeMcp", normalized);
  const claudeJson = readJsonObject(claudeJsonPath);
  const claudeMcp = claudeJson ? scanClaudeMcp(claudeJson, context, claudeJsonPath) : undefined;
  if (claudeMcp) found.push(claudeMcp.info);
  const claudeSettingsPath = targetPath("claudeStopHook", normalized);
  const claudeSettings = readJsonObject(claudeSettingsPath);
  if (claudeSettings) {
    found.push(...scanHooks(claudeSettings, "claude-code", context, claudeSettingsPath).map((hit) => hit.info));
  }
  return found.map((info) => compareWithApp(info, compare.appDatabase));
}

export function adoptClaudeMcp(root: Record<string, unknown>, context: AdoptContext, location: string): boolean {
  const hit = scanClaudeMcp(root, context, location);
  if (!hit || !shouldAdopt(hit.info, context)) return false;
  const { entry, analysis, info } = hit;
  entry.command = context.shimPath;
  entry.args = [LAUNCHER_MCP_ARGUMENT];
  // A `cwd` that only named the checkout would make the launcher fail once that folder is gone.
  if (analysis.cwdIsRoot) delete entry.cwd;
  if (followsApp(context)) {
    if (JSON_OBJECT(entry.env)) {
      delete entry.env[DATABASE_ENV];
      if (Object.keys(entry.env).length === 0) delete entry.env;
    }
  } else if (analysis.relativeDatabase !== undefined && JSON_OBJECT(entry.env)) {
    entry.env[DATABASE_ENV] = analysis.effectiveDatabase;
  } else if (analysis.missingDatabase) {
    entry.env = { ...(JSON_OBJECT(entry.env) ? entry.env : {}), [DATABASE_ENV]: analysis.effectiveDatabase };
  }
  setEntry(context.components, {
    id: "claudeMcp",
    kind: "json-property",
    expected: structuredClone(entry),
    adopted: true,
  });
  recordAdoption(context, info, analysis.root!);
  announceDatabase(context, analysis, context.labelOf("claudeMcp"));
  return true;
}

function removeHook(
  root: Record<string, unknown>,
  event: string,
  item: Record<string, unknown>,
  hook: Record<string, unknown>,
): void {
  const items = JSON_OBJECT(root.hooks) ? root.hooks[event] : undefined;
  if (!Array.isArray(items)) return;
  if (Array.isArray(item.hooks)) {
    const remaining: unknown[] = item.hooks.filter((candidate: unknown) => candidate !== hook);
    item.hooks = remaining;
    if (remaining.length > 0) return;
  }
  items.splice(items.indexOf(item), 1);
}

export function adoptHooks(
  root: Record<string, unknown>,
  agent: CheckoutAgent,
  context: AdoptContext,
  location: string,
): boolean {
  let changed = false;
  for (const { info, event, item, hook } of scanHooks(root, agent, context, location)) {
    if (!shouldAdopt(info, context) || !info.componentId) continue;
    if (info.duplicateOfLauncher) {
      removeHook(root, event, item, hook);
      context.plan.actions.push(
        SETUP_TEXT.removedDuplicateHook[context.language]({
          label: context.labelOf(info.componentId),
          location: displayPath(location, context.homeDirectory),
          root: String(info.repositoryRoot),
        }),
      );
      changed = true;
      continue;
    }
    Object.assign(hook, commandForLauncherHook(context.shimPath, HOOK_ACTIONS[agent], agent, context.platform));
    setEntry(context.components, {
      id: info.componentId as HookComponentId,
      kind: "json-array-item",
      // Only this hook is ours: a group's sibling hooks belong to the user and must survive uninstall and undo.
      expected: Array.isArray(item.hooks)
        ? { ...structuredClone(item), hooks: [structuredClone(hook)] }
        : structuredClone(item),
      adopted: true,
    });
    recordAdoption(context, info, info.repositoryRoot!);
    changed = true;
  }
  return changed;
}

// Only `command`, `args` and a relative WORK_INTELLIGENCE_DB change, and retired setup marker lines go; every other byte stays.
export function adoptCodexToml(text: string, context: AdoptContext, location: string): string | undefined {
  const hit = scanCodexToml(text, context, location);
  if (!hit || !shouldAdopt(hit.info, context) || !hit.layout) return undefined;
  const { layout, analysis, info } = hit;
  const command = findBodyPair(layout, "command");
  const args = findBodyPair(layout, "args");
  if (!command || !args || command.valueStart === undefined || args.valueStart === undefined) return undefined;
  const edits: TomlEdit[] = [
    { start: command.valueStart, end: command.valueEnd!, text: JSON.stringify(context.shimPath) },
    { start: args.valueStart, end: args.valueEnd!, text: `[${JSON.stringify(LAUNCHER_MCP_ARGUMENT)}]` },
  ];
  const cwd = analysis.cwdIsRoot ? findBodyPair(layout, "cwd") : undefined;
  if (cwd) edits.push({ start: cwd.start, end: cwd.eolEnd, text: "" });
  const follows = followsApp(context);
  if (follows) {
    if (!analysis.missingDatabase) {
      const removal = databaseRemoval(text, layout);
      if (!removal) {
        conflictOnce(
          context.plan,
          SETUP_TEXT.tomlDatabaseRemoveUnsafe[context.language]({
            label: context.labelOf("codexMcp"),
            location: displayPath(location, context.homeDirectory),
            variable: DATABASE_ENV,
          }),
        );
        return undefined;
      }
      edits.push(removal);
    }
  } else if (analysis.relativeDatabase !== undefined) {
    const token = findDatabaseToken(text, layout);
    if (!token) return undefined;
    edits.push({ ...token, text: JSON.stringify(analysis.effectiveDatabase) });
  }
  if (analysis.missingDatabase && !follows) {
    const insertion = databaseInsertion(text, layout, analysis.effectiveDatabase ?? "");
    if (!insertion) return undefined;
    edits.push(insertion);
  }
  const next = applyTomlEdits(text, withMarkerRemoval(text, edits));

  const expected = structuredClone(hit.parsed);
  const expectedServer = JSON_OBJECT(expected.mcp_servers) ? expected.mcp_servers[SERVER_NAME] : undefined;
  if (!JSON_OBJECT(expectedServer)) return undefined;
  expectedServer.command = context.shimPath;
  expectedServer.args = [LAUNCHER_MCP_ARGUMENT];
  if (analysis.cwdIsRoot) delete expectedServer.cwd;
  if (follows) {
    if (JSON_OBJECT(expectedServer.env)) {
      delete expectedServer.env[DATABASE_ENV];
      if (Object.keys(expectedServer.env).length === 0) delete expectedServer.env;
    }
  } else if (analysis.relativeDatabase !== undefined && JSON_OBJECT(expectedServer.env)) {
    expectedServer.env[DATABASE_ENV] = analysis.effectiveDatabase;
  } else if (analysis.missingDatabase) {
    expectedServer.env = {
      ...(JSON_OBJECT(expectedServer.env) ? expectedServer.env : {}),
      [DATABASE_ENV]: analysis.effectiveDatabase,
    };
  }
  const reparsed = parseTomlDocument(next);
  if (!reparsed || stableJson(reparsed) !== stableJson(expected)) {
    conflictOnce(
      context.plan,
      SETUP_TEXT.tomlRewriteMismatch[context.language]({
        label: context.labelOf("codexMcp"),
        location: displayPath(location, context.homeDirectory),
      }),
    );
    return undefined;
  }
  setEntry(context.components, {
    id: "codexMcp",
    kind: "toml-keys",
    expected: { command: context.shimPath, args: [LAUNCHER_MCP_ARGUMENT] },
    adopted: true,
  });
  recordAdoption(context, info, analysis.root!);
  announceDatabase(context, analysis, context.labelOf("codexMcp"));
  return next;
}
