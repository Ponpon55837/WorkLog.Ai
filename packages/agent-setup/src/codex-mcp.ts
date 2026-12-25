import { resolve } from "node:path";
import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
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
import { SETUP_TEXT } from "./setup-text.js";
import type { AgentSetupPlanOptions, CodexMcpRecord, CodexOwnedValues } from "./types.js";

export type CodexMcpInstallStep =
  | { kind: "conflict"; message: string }
  /** `follow`: the record takes these values instead of the wanted ones. */
  | { kind: "keep"; owned: boolean; actions: string[]; follow?: CodexOwnedValues }
  | { kind: "write"; next: string; owned: boolean; actions: string[]; follow?: CodexOwnedValues };

export type CodexMcpRemovalStep =
  { kind: "gone" } | { kind: "remove"; next: string } | { kind: "keep"; message: string };

type OwnedKey = keyof CodexOwnedValues;

type KeyVerdict = "absent" | "desired" | "recorded" | "changed";

const OWNED_KEYS: readonly OwnedKey[] = ["command", "args"];
const DATABASE_ENV = "WORK_INTELLIGENCE_DB";
const SERVER_LABEL = CODEX_SERVER_PATH.join(".");
const CONFIG_NAME = "Codex config.toml";
function keyNames(keys: readonly OwnedKey[]): string[] {
  return keys.map((key) => `${SERVER_LABEL}.${key}`);
}

function readServer(
  text: string,
): { config: Record<string, unknown>; server: Record<string, unknown> } | "unparseable" | "not-table" {
  const config = parseTomlDocument(text);
  if (!config) return "unparseable";
  const server = tomlValueAt(config, CODEX_SERVER_PATH);
  if (server === undefined) return { config, server: {} };
  return JSON_OBJECT(server) ? { config, server } : "not-table";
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

function otherDatabaseConflict(names: readonly string[], language: DisplayLanguage): string {
  const keys = names.map((name) => `${SERVER_LABEL}.env.${name}`);
  return SETUP_TEXT.otherDatabase[language]({ path: CONFIG_NAME, keys });
}

/** Missing keys are named as missing, so a key is never said to differ when it is not there at all. */
function handWrittenConflict(
  server: Record<string, unknown>,
  keys: readonly OwnedKey[],
  language: DisplayLanguage,
): string {
  const missing = keys.filter((key) => server[key] === undefined);
  const differs = keys.filter((key) => server[key] !== undefined);
  return SETUP_TEXT.codexHandWritten[language]({ server: SERVER_LABEL, differs, missing });
}

function handWrittenStep(
  text: string,
  config: Record<string, unknown>,
  server: Record<string, unknown>,
  desired: CodexOwnedValues,
  registration: "launcher" | "direct" | "other",
  repositoryRoot: string,
  language: DisplayLanguage,
): CodexMcpInstallStep {
  const differs = OWNED_KEYS.filter((key) => !equalValue(server[key], desired[key]));
  if (!differs.length || registration === "launcher")
    return { kind: "keep", owned: false, actions: [SETUP_TEXT.codexKeepLauncher[language]()] };
  if (registration === "direct") {
    const upgraded = upgradeDirectMcpRegistration(server, repositoryRoot);
    const next = JSON_OBJECT(upgraded)
      ? setTomlValues(text, config, CODEX_SERVER_PATH, { args: upgraded.args })
      : undefined;
    return next === undefined
      ? { kind: "keep", owned: false, actions: [SETUP_TEXT.codexKeepDirect[language]()] }
      : { kind: "write", next, owned: false, actions: [SETUP_TEXT.codexUpgradedDirect[language]()] };
  }
  return { kind: "conflict", message: handWrittenConflict(server, differs, language) };
}

export function codexDesiredValues(options: Omit<AgentSetupPlanOptions, "language">): CodexOwnedValues {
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
  language: DisplayLanguage,
  adopted: boolean,
): CodexMcpInstallStep {
  if (!recorded && codexServer(config) !== undefined) {
    return handWrittenStep(text, config, server, desired, registrationOf(server), repositoryRoot, language);
  }
  // An entry setup took over that already starts this target, in whatever words, is left as it is and followed.
  const { command, args } = server;
  if (adopted && typeof command === "string" && Array.isArray(args) && registrationOf(server) === "launcher") {
    return { kind: "keep", owned: true, actions: [], follow: { command, args: args as string[] } };
  }
  const verdicts = OWNED_KEYS.map((key) => [key, verdictOf(server[key], desired[key], recorded, key)] as const);
  const changed = verdicts.filter(([, verdict]) => verdict === "changed").map(([key]) => key);
  if (changed.length) {
    return {
      kind: "conflict",
      message: recorded
        ? SETUP_TEXT.codexKeysChanged[language]({ keys: keyNames(changed) })
        : handWrittenConflict(server, changed, language),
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
    ? { kind: "conflict", message: SETUP_TEXT.codexUnsafeWrite[language]({ server: SERVER_LABEL }) }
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
  language: DisplayLanguage,
  adopted = false,
): CodexMcpInstallStep {
  const read = readServer(text);
  if (typeof read === "string") {
    const key = read === "unparseable" ? "codexUnparseable" : "codexNotTable";
    return { kind: "conflict", message: SETUP_TEXT[key][language]({ server: SERVER_LABEL }) };
  }
  const { config, server } = read;
  if (server.url !== undefined) {
    return { kind: "conflict", message: SETUP_TEXT.codexUrlTransport[language]({ server: SERVER_LABEL }) };
  }
  const step = ownedKeysStep(
    text,
    config,
    server,
    recorded,
    desired,
    registrationOf,
    repositoryRoot,
    language,
    adopted,
  );
  if (step.kind === "conflict" || !followsApp) return step;
  const appDatabase = followsApp.appDatabase;
  const database = JSON_OBJECT(server.env) ? server.env[DATABASE_ENV] : undefined;
  const written = database !== undefined && database === recorded?.env?.[DATABASE_ENV];
  const appsOwn = (name: string): boolean =>
    name === DATABASE_ENV && (written || (appDatabase !== undefined && isAppDatabaseFile(database, appDatabase)));
  const selectors = databaseSelectorsIn(server);
  const others = selectors.filter((name) => !appsOwn(name));
  if (others.length) return { kind: "conflict", message: otherDatabaseConflict(others, language) };
  if (!selectors.length) return step;
  const base = step.kind === "write" ? step.next : text;
  const reparsed = parseTomlDocument(base);
  const next = reparsed ? removeCodexDatabaseEnv(base, reparsed) : undefined;
  const names = { server: SERVER_LABEL, variable: DATABASE_ENV };
  if (next === undefined) {
    return { kind: "conflict", message: SETUP_TEXT.codexUnsafeDatabaseRemove[language](names) };
  }
  // Nothing setup keeps stays "unchanged" once the variable is gone, so only that removal is announced for a kept one.
  return {
    kind: "write",
    next,
    owned: step.owned,
    ...(step.follow ? { follow: step.follow } : {}),
    actions: [
      ...(step.kind === "write" ? step.actions : []),
      written
        ? SETUP_TEXT.codexDroppedRecordedDatabase[language](names)
        : SETUP_TEXT.droppedAppDatabase[language]({ ...names, path: CONFIG_NAME }),
    ],
  };
}

type CodexMcpRemovalReason =
  | { key: "codexUnparseableKept" | "codexNotTableKept" | "codexUnsafeRemove" }
  | { key: "codexKeysChangedKept"; keys: string[] };

/**
 * The one removal rule, for uninstall and undo alike: the whole server subtree goes, Codex's tool approvals and other
 * keys included, only while every owned value still there is what setup wrote. A missing owned key is not a change
 * (install would add it back), so it does not keep the server. Taking out only `command` and `args` would leave a
 * server table with no transport, which Codex may refuse to load.
 */
export function codexMcpRemovalOf(
  text: string,
  recorded: CodexOwnedValues,
): { kind: "gone" } | { kind: "remove"; next: string } | ({ kind: "keep" } & CodexMcpRemovalReason) {
  const read = readServer(text);
  if (typeof read === "string") {
    return { kind: "keep", key: read === "unparseable" ? "codexUnparseableKept" : "codexNotTableKept" };
  }
  const { config, server } = read;
  if (OWNED_KEYS.every((key) => server[key] === undefined)) return { kind: "gone" };
  const changed = OWNED_KEYS.filter((key) => server[key] !== undefined && !equalValue(server[key], recorded[key]));
  if (changed.length) return { kind: "keep", key: "codexKeysChangedKept", keys: keyNames(changed) };
  const next = removeTomlPaths(text, config, [CODEX_SERVER_PATH]);
  return next === undefined ? { kind: "keep", key: "codexUnsafeRemove" } : { kind: "remove", next };
}

export function planCodexMcpRemoval(
  text: string,
  recorded: CodexOwnedValues,
  language: DisplayLanguage,
): CodexMcpRemovalStep {
  const removal = codexMcpRemovalOf(text, recorded);
  if (removal.kind !== "keep") return removal;
  const message =
    removal.key === "codexKeysChangedKept"
      ? SETUP_TEXT.codexKeysChangedKept[language]({ keys: removal.keys })
      : SETUP_TEXT[removal.key][language]({ server: SERVER_LABEL });
  return { kind: "keep", message };
}
