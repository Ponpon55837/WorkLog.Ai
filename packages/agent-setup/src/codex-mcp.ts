import { resolve } from "node:path";
import { upgradeDirectMcpRegistration } from "./commands.js";
import { LAUNCHER_MCP_ARGUMENT, MCP_LAUNCHER_RELATIVE_PATH } from "./constants.js";
import { JSON_OBJECT } from "./files.js";
import { equalValue } from "./json-config.js";
import {
  CODEX_SERVER_PATH,
  codexOwnedValuesOf,
  parseTomlDocument,
  removeTomlPaths,
  setTomlValues,
  tomlValueAt,
} from "./toml.js";
import type { AgentSetupPlanOptions, CodexOwnedValues } from "./types.js";

export type CodexMcpInstallStep =
  | { kind: "conflict"; message: string }
  | { kind: "keep"; owned: boolean; action?: string }
  | { kind: "write"; next: string; owned: boolean; action?: string };

export type CodexMcpRemovalStep =
  { kind: "gone" } | { kind: "remove"; next: string } | { kind: "keep"; message: string };

type OwnedKey = keyof CodexOwnedValues;

type KeyVerdict = "absent" | "desired" | "recorded" | "changed";

const OWNED_KEYS: readonly OwnedKey[] = ["command", "args"];
const SERVER_LABEL = CODEX_SERVER_PATH.join(".");
const UNPARSEABLE = `Codex config.toml 無法解析，無法確認 ${SERVER_LABEL}；保留且拒絕修改。`;
const NOT_A_TABLE = `Codex config.toml 的 ${SERVER_LABEL} 不是表格；保留且拒絕修改。`;
const UNSAFE_WRITE = `Codex config.toml 的 ${SERVER_LABEL} 寫法無法安全改寫；保留且拒絕修改。`;
const UNSAFE_REMOVE = `Codex config.toml 的 ${SERVER_LABEL} 寫法無法安全移除；保留且不解除安裝。`;
const KEEP_LAUNCHER = "保留既有 Codex MCP 註冊：已指向這個 Work Intelligence，不修改。";
const UPGRADED_DIRECT = "更新既有 Codex MCP 註冊：改用 MCP launcher，建置更新後不必重新連線；其餘自訂設定保留。";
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

function handWrittenStep(
  text: string,
  config: Record<string, unknown>,
  server: Record<string, unknown>,
  desired: CodexOwnedValues,
  registration: "launcher" | "direct" | "other",
  repositoryRoot: string,
): CodexMcpInstallStep {
  const differs = OWNED_KEYS.filter((key) => !equalValue(server[key], desired[key]));
  if (!differs.length || registration === "launcher") return { kind: "keep", owned: false, action: KEEP_LAUNCHER };
  if (registration === "direct") {
    const upgraded = upgradeDirectMcpRegistration(server, repositoryRoot);
    const next = JSON_OBJECT(upgraded)
      ? setTomlValues(text, config, CODEX_SERVER_PATH, { args: upgraded.args })
      : undefined;
    return next === undefined
      ? { kind: "keep", owned: false, action: KEEP_DIRECT }
      : { kind: "write", next, owned: false, action: UPGRADED_DIRECT };
  }
  return {
    kind: "conflict",
    message: `Codex config.toml 已有手動寫的 ${SERVER_LABEL}，其中 ${differs.join("、")} 與 App 的設定不同；保留且拒絕覆寫。`,
  };
}

export function codexDesiredValues(options: AgentSetupPlanOptions): CodexOwnedValues {
  return options.target?.kind === "launcher"
    ? { command: options.target.shimPath, args: [LAUNCHER_MCP_ARGUMENT] }
    : { command: "node", args: [resolve(options.repositoryRoot, MCP_LAUNCHER_RELATIVE_PATH)] };
}

/**
 * Setup owns only the values of `command` and `args`. Each one is added when absent, kept when it already matches,
 * updated when it still holds what setup last wrote, and otherwise a conflict; every other key stays as written.
 */
export function planCodexMcpInstall(
  text: string,
  recorded: CodexOwnedValues | undefined,
  desired: CodexOwnedValues,
  registrationOf: (server: unknown) => "launcher" | "direct" | "other",
  repositoryRoot: string,
): CodexMcpInstallStep {
  const read = readServer(text);
  if (typeof read === "string") return { kind: "conflict", message: read };
  const { config, server } = read;
  const registered = Object.keys(server).some((key) => key !== "tools");
  if (!recorded && registered) {
    return handWrittenStep(text, config, server, desired, registrationOf(server), repositoryRoot);
  }
  const verdicts = OWNED_KEYS.map((key) => [key, verdictOf(server[key], desired[key], recorded, key)] as const);
  const changed = verdicts.filter(([, verdict]) => verdict === "changed").map(([key]) => key);
  if (changed.length) {
    return {
      kind: "conflict",
      message: `Codex config.toml 的 ${keyNames(changed)} 已在設定後被修改；保留且拒絕覆寫。`,
    };
  }
  const pending = verdicts.filter(([, verdict]) => verdict !== "desired").map(([key]) => key);
  if (!pending.length) return { kind: "keep", owned: recorded !== undefined };
  const next = setTomlValues(
    text,
    config,
    CODEX_SERVER_PATH,
    Object.fromEntries(pending.map((key) => [key, desired[key]])),
  );
  return next === undefined ? { kind: "conflict", message: UNSAFE_WRITE } : { kind: "write", next, owned: true };
}

/** Removes the whole server table, tool approvals included, only while both owned values are what setup wrote. */
export function planCodexMcpRemoval(text: string, recorded: CodexOwnedValues): CodexMcpRemovalStep {
  const read = readServer(text);
  if (typeof read === "string") return { kind: "keep", message: read.replace("拒絕修改", "不解除安裝") };
  const { config, server } = read;
  if (OWNED_KEYS.every((key) => server[key] === undefined)) return { kind: "gone" };
  const changed = OWNED_KEYS.filter((key) => !equalValue(server[key], recorded[key]));
  if (changed.length) {
    return { kind: "keep", message: `Codex config.toml 的 ${keyNames(changed)} 已在設定後被修改；保留且不解除安裝。` };
  }
  const next = removeTomlPaths(text, config, [CODEX_SERVER_PATH]);
  return next === undefined ? { kind: "keep", message: UNSAFE_REMOVE } : { kind: "remove", next };
}

/** The inverse of adding the owned keys: keys Codex added since then stay, and the table goes only when nothing else is in it. */
export function undoCodexMcpValues(text: string, recorded: CodexOwnedValues): string | undefined {
  const read = readServer(text);
  if (typeof read === "string") return undefined;
  const { config, server } = read;
  if (!equalValue(codexOwnedValuesOf(server), recorded)) return undefined;
  const onlyOwned = Object.keys(server).every((key) => (OWNED_KEYS as readonly string[]).includes(key));
  return removeTomlPaths(
    text,
    config,
    onlyOwned ? [CODEX_SERVER_PATH] : OWNED_KEYS.map((key) => [...CODEX_SERVER_PATH, key]),
  );
}
