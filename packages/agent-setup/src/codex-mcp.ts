import { resolve } from "node:path";
import { databaseSelectorsIn, isAppDatabaseFile, removeCodexDatabaseEnv } from "./adopt.js";
import { upgradeDirectMcpRegistration } from "./commands.js";
import { LAUNCHER_MCP_ARGUMENT, MCP_LAUNCHER_RELATIVE_PATH } from "./constants.js";
import { JSON_OBJECT } from "./files.js";
import { equalValue } from "./json-config.js";
import {
  CODEX_SERVER_PATH,
  codexServer,
  parseTomlDocument,
  removeTomlPaths,
  setTomlValues,
  tomlValueAt,
} from "./toml.js";
import type { AgentSetupPlanOptions, CodexMcpRecord, CodexOwnedValues } from "./types.js";

export type CodexMcpInstallStep =
  | { kind: "conflict"; message: string }
  | { kind: "keep"; owned: boolean; actions: string[] }
  | { kind: "write"; next: string; owned: boolean; actions: string[] };

export type CodexMcpRemovalStep =
  { kind: "gone" } | { kind: "remove"; next: string } | { kind: "keep"; message: string };

type OwnedKey = keyof CodexOwnedValues;

type KeyVerdict = "absent" | "desired" | "recorded" | "changed";

const OWNED_KEYS: readonly OwnedKey[] = ["command", "args"];
const DATABASE_ENV = "WORK_INTELLIGENCE_DB";
const SERVER_LABEL = CODEX_SERVER_PATH.join(".");
const UNPARSEABLE = `Codex config.toml 無法解析，無法確認 ${SERVER_LABEL}；保留且拒絕修改。`;
const NOT_A_TABLE = `Codex config.toml 的 ${SERVER_LABEL} 不是表格；保留且拒絕修改。`;
const UNSAFE_WRITE = `Codex config.toml 的 ${SERVER_LABEL} 寫法無法安全改寫；保留且拒絕修改。`;
const UNSAFE_REMOVE = `Codex config.toml 的 ${SERVER_LABEL} 寫法無法安全移除；保留且不解除安裝。`;
const URL_TRANSPORT = `Codex config.toml 的 ${SERVER_LABEL} 用 url 連線，不是 App 設定的 command 與 args；保留且拒絕覆寫。`;
const KEEP_LAUNCHER = "保留既有 Codex MCP 註冊：已指向這個 Work Intelligence，不修改。";
const UPGRADED_DIRECT = "更新既有 Codex MCP 註冊：改用 MCP launcher，建置更新後不必重新連線；其餘自訂設定保留。";
const DROPPED_RECORDED_DATABASE = `移除 Codex config.toml 的 ${SERVER_LABEL}.env.${DATABASE_ENV}：安裝紀錄顯示這個值是 App 先前寫入的，之後跟隨 App 目前的資料庫。`;
const DROPPED_APP_DATABASE = `移除 Codex config.toml 的 ${SERVER_LABEL}.env.${DATABASE_ENV}：值就是 App 目前的資料庫，之後跟隨 App 的資料庫。`;
const UNSAFE_DATABASE_REMOVE = `Codex config.toml 的 ${SERVER_LABEL}.env.${DATABASE_ENV} 是 App 的資料庫，但寫法無法安全移除；保留且拒絕修改。`;
const KEEP_DIRECT =
  "保留既有 Codex MCP 註冊：直接執行 server，無法安全改寫；建置更新後需重新連線，可手動把 args 改成 apps/mcp/dist/launcher.js。";

function keyNames(keys: readonly OwnedKey[]): string {
  return keys.map((key) => `${SERVER_LABEL}.${key}`).join("、");
}

function readServer(text: string): { config: Record<string, unknown>; server: Record<string, unknown> } | string {
  const config = parseTomlDocument(text);
  if (!config) return UNPARSEABLE;
  const server = tomlValueAt(config, CODEX_SERVER_PATH);
  if (server === undefined) return { config, server: {} };
  return JSON_OBJECT(server) ? { config, server } : NOT_A_TABLE;
}

function verdictOf(
  current: unknown,
  desired: unknown,
  recorded: CodexOwnedValues | undefined,
  key: OwnedKey,
): KeyVerdict {
  if (current === undefined) return "absent";
  if (equalValue(current, desired)) return "desired";
  return recorded && equalValue(current, recorded[key]) ? "recorded" : "changed";
}

function otherDatabaseConflict(names: readonly string[]): string {
  const keys = names.map((name) => `${SERVER_LABEL}.env.${name}`).join("、");
  return `Codex config.toml 的 ${keys} 讓 MCP 不使用 App 的資料庫，hooks 仍用 App 的資料庫；保留且拒絕覆寫。`;
}

/** Missing keys are named as missing, so a key is never said to differ when it is not there at all. */
function handWrittenConflict(server: Record<string, unknown>, keys: readonly OwnedKey[]): string {
  const missing = keys.filter((key) => server[key] === undefined);
  const differs = keys.filter((key) => server[key] !== undefined);
  const parts = [
    ...(differs.length ? [`${differs.join("、")} 與 App 的設定不同`] : []),
    ...(missing.length ? [`缺少 ${missing.join("、")}`] : []),
  ];
  return `Codex config.toml 已有手動寫的 ${SERVER_LABEL}，其中 ${parts.join("，")}；保留且拒絕覆寫。`;
}

function handWrittenStep(
  text: string,
  config: Record<string, unknown>,
  server: Record<string, unknown>,
  desired: CodexOwnedValues,
  registration: "launcher" | "direct" | "other",
  repositoryRoot: string,
): CodexMcpInstallStep {
  const differs = OWNED_KEYS.filter((key) => !equalValue(server[key], desired[key]));
  if (!differs.length || registration === "launcher") return { kind: "keep", owned: false, actions: [KEEP_LAUNCHER] };
  if (registration === "direct") {
    const upgraded = upgradeDirectMcpRegistration(server, repositoryRoot);
    const next = JSON_OBJECT(upgraded)
      ? setTomlValues(text, config, CODEX_SERVER_PATH, { args: upgraded.args })
      : undefined;
    return next === undefined
      ? { kind: "keep", owned: false, actions: [KEEP_DIRECT] }
      : { kind: "write", next, owned: false, actions: [UPGRADED_DIRECT] };
  }
  return { kind: "conflict", message: handWrittenConflict(server, differs) };
}

export function codexDesiredValues(options: AgentSetupPlanOptions): CodexOwnedValues {
  return options.target?.kind === "launcher"
    ? { command: options.target.shimPath, args: [LAUNCHER_MCP_ARGUMENT] }
    : { command: "node", args: [resolve(options.repositoryRoot, MCP_LAUNCHER_RELATIVE_PATH)] };
}

function ownedKeysStep(
  text: string,
  config: Record<string, unknown>,
  server: Record<string, unknown>,
  recorded: CodexOwnedValues | undefined,
  desired: CodexOwnedValues,
  registrationOf: (server: unknown) => "launcher" | "direct" | "other",
  repositoryRoot: string,
): CodexMcpInstallStep {
  if (!recorded && codexServer(config) !== undefined) {
    return handWrittenStep(text, config, server, desired, registrationOf(server), repositoryRoot);
  }
  const verdicts = OWNED_KEYS.map((key) => [key, verdictOf(server[key], desired[key], recorded, key)] as const);
  const changed = verdicts.filter(([, verdict]) => verdict === "changed").map(([key]) => key);
  if (changed.length) {
    return {
      kind: "conflict",
      message: recorded
        ? `Codex config.toml 的 ${keyNames(changed)} 已在設定後被修改；保留且拒絕覆寫。`
        : handWrittenConflict(server, changed),
    };
  }
  const pending = verdicts.filter(([, verdict]) => verdict !== "desired").map(([key]) => key);
  if (!pending.length) return { kind: "keep", owned: recorded !== undefined, actions: [] };
  const next = setTomlValues(
    text,
    config,
    CODEX_SERVER_PATH,
    Object.fromEntries(pending.map((key) => [key, desired[key]])),
  );
  return next === undefined
    ? { kind: "conflict", message: UNSAFE_WRITE }
    : { kind: "write", next, owned: true, actions: [] };
}

/**
 * Setup owns only the values of `command` and `args`. Each one is added when absent, kept when it already matches,
 * updated when it still holds what setup last wrote, and otherwise a conflict; every other key stays as written.
 * Without a record, only a missing server or one holding nothing but Codex's `tools` approvals may be filled: any
 * other key is something the user wrote, and a table without `command` is reported as missing it, never claimed.
 * When setup follows the App's database, a server it would keep or write as the App's must not select another
 * database through env. A `WORK_INTELLIGENCE_DB` is the App's value, and only that key is taken out rather than
 * reported, when it is what the record says the App wrote (old adoptions, whatever the App's database is now) or is
 * the App's current database file; any other selector is a conflict.
 */
export function planCodexMcpInstall(
  text: string,
  recorded: CodexMcpRecord | undefined,
  desired: CodexOwnedValues,
  registrationOf: (server: unknown) => "launcher" | "direct" | "other",
  repositoryRoot: string,
  followsApp: { appDatabase?: string } | undefined,
): CodexMcpInstallStep {
  const read = readServer(text);
  if (typeof read === "string") return { kind: "conflict", message: read };
  const { config, server } = read;
  if (server.url !== undefined) return { kind: "conflict", message: URL_TRANSPORT };
  const step = ownedKeysStep(text, config, server, recorded, desired, registrationOf, repositoryRoot);
  if (step.kind === "conflict" || !followsApp) return step;
  const appDatabase = followsApp.appDatabase;
  const database = JSON_OBJECT(server.env) ? server.env[DATABASE_ENV] : undefined;
  const written = database !== undefined && database === recorded?.env?.[DATABASE_ENV];
  const appsOwn = (name: string): boolean =>
    name === DATABASE_ENV && (written || (appDatabase !== undefined && isAppDatabaseFile(database, appDatabase)));
  const selectors = databaseSelectorsIn(server);
  const others = selectors.filter((name) => !appsOwn(name));
  if (others.length) return { kind: "conflict", message: otherDatabaseConflict(others) };
  if (!selectors.length) return step;
  const base = step.kind === "write" ? step.next : text;
  const reparsed = parseTomlDocument(base);
  const next = reparsed ? removeCodexDatabaseEnv(base, reparsed) : undefined;
  if (next === undefined) return { kind: "conflict", message: UNSAFE_DATABASE_REMOVE };
  // Nothing setup keeps stays "unchanged" once the variable is gone, so only that removal is announced for a kept one.
  return {
    kind: "write",
    next,
    owned: step.owned,
    actions: [
      ...(step.kind === "write" ? step.actions : []),
      written ? DROPPED_RECORDED_DATABASE : DROPPED_APP_DATABASE,
    ],
  };
}

/**
 * The one removal rule, for uninstall and undo alike: the whole server subtree goes, Codex's tool approvals and other
 * keys included, only while every owned value still there is what setup wrote. A missing owned key is not a change
 * (install would add it back), so it does not keep the server. Taking out only `command` and `args` would leave a
 * server table with no transport, which Codex may refuse to load.
 */
export function planCodexMcpRemoval(text: string, recorded: CodexOwnedValues): CodexMcpRemovalStep {
  const read = readServer(text);
  if (typeof read === "string") return { kind: "keep", message: read.replace("拒絕修改", "不解除安裝") };
  const { config, server } = read;
  if (OWNED_KEYS.every((key) => server[key] === undefined)) return { kind: "gone" };
  const changed = OWNED_KEYS.filter((key) => server[key] !== undefined && !equalValue(server[key], recorded[key]));
  if (changed.length) {
    return { kind: "keep", message: `Codex config.toml 的 ${keyNames(changed)} 已在設定後被修改；保留且不解除安裝。` };
  }
  const next = removeTomlPaths(text, config, [CODEX_SERVER_PATH]);
  return next === undefined ? { kind: "keep", message: UNSAFE_REMOVE } : { kind: "remove", next };
}
