import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { isAbsolute, join } from "node:path";
import { JSON_OBJECT, comparablePath, displayPath } from "./files.js";
import { MANIFEST_FILENAME } from "./constants.js";
import { codexOwnedValuesOf, codexServer, parseTomlDocument } from "./toml.js";
import {
  AGENT_NAMES,
  type AgentSetupComponentId,
  type CodexMcpRecord,
  type HookComponentId,
  type ManagedEntry,
  type SetupManifest,
} from "./types.js";
import { SETUP_TEXT } from "./setup-text.js";

const HOOK_COMPONENT_IDS: ReadonlySet<AgentSetupComponentId> = new Set<HookComponentId>([
  "claudeStopHook",
  "claudePreCompactHook",
  "claudePreToolUseHook",
  "claudeSessionStartHook",
  "codexPostToolUseHook",
  "codexStopHook",
  "codexUserPromptSubmitHook",
  "codexPreToolUseHook",
  "codexSessionStartHook",
]);

const DATABASE_ENV = "WORK_INTELLIGENCE_DB";

/** `command` and `args`, plus `env` only when it is exactly the one App-written database path. */
function codexRecordOf(value: unknown): CodexMcpRecord | undefined {
  const owned = codexOwnedValuesOf(value);
  const env = JSON_OBJECT(value) ? value.env : undefined;
  if (!owned || env === undefined) return owned;
  const keys = JSON_OBJECT(env) ? Object.keys(env) : [];
  const database = JSON_OBJECT(env) ? env[DATABASE_ENV] : undefined;
  return keys.length === 1 && typeof database === "string"
    ? { ...owned, env: { [DATABASE_ENV]: database } }
    : undefined;
}

/**
 * Records written before 1.7.30 held the whole marked block. Its `command` and `args` are setup's, and so is a
 * `WORK_INTELLIGENCE_DB` in it: an old adoption wrote that value into the block the record holds, so the record keeps
 * it as the App's rather than leaving the next setup to guess from the App's current database.
 */
function ownedValuesFromBlock(block: string): CodexMcpRecord | undefined {
  const config = parseTomlDocument(block);
  const server = config ? codexServer(config) : undefined;
  const owned = codexOwnedValuesOf(server);
  const env = JSON_OBJECT(server) ? server.env : undefined;
  const database = JSON_OBJECT(env) ? env[DATABASE_ENV] : undefined;
  return owned && typeof database === "string" ? { ...owned, env: { [DATABASE_ENV]: database } } : owned;
}

export function manifestPath(homeDirectory: string): string {
  return join(homeDirectory, MANIFEST_FILENAME);
}

/** Where one setup keeps each Agent's files. An Agent without a location has none, not the default one. */
export interface AgentLocations {
  codex?: { codexHomeDirectory: string };
  claude?: { claudeConfigDirectory: string; claudeMcpPath: string };
}

/** The environment's folders, or any normalised plan options. */
export type ResolvedFolders = { homeDirectory: string } & Required<AgentLocations>["codex"] &
  Required<AgentLocations>["claude"];

/** A record names the Claude MCP file only when it is not this one, which is also where every earlier release wrote. */
function defaultClaudeMcpPath(homeDirectory: string): string {
  return join(homeDirectory, ".claude.json");
}

function hasEntries(components: readonly ManagedEntry[], agent: "codex" | "claude"): boolean {
  return components.some((entry) => entry.id.startsWith(agent));
}

/**
 * R(record, a): defined only while the record holds an entry of the Agent. A field left out means the default place.
 * The one reader of the record's folder fields.
 */
export function recordLocation(record: SetupManifest, homeDirectory: string): AgentLocations {
  const { components, codexHomeDirectory, claudeConfigDirectory, claudeMcpPath } = record;
  return {
    ...(hasEntries(components, "codex")
      ? { codex: { codexHomeDirectory: codexHomeDirectory ?? join(homeDirectory, ".codex") } }
      : {}),
    ...(hasEntries(components, "claude")
      ? {
          claude: {
            claudeConfigDirectory: claudeConfigDirectory ?? join(homeDirectory, ".claude"),
            claudeMcpPath: claudeMcpPath ?? defaultClaudeMcpPath(homeDirectory),
          },
        }
      : {}),
  };
}

/** P(a) = R(record before, a) ?? R(record the operation leaves, a) ?? R(record now, a). */
export function operationLocations(
  homeDirectory: string,
  before: Buffer | null,
  left: Buffer | null,
  current: Buffer | null,
): AgentLocations {
  const of = (bytes: Buffer | null): AgentLocations =>
    recordLocation(parseManifest(bytes, homeDirectory).manifest, homeDirectory);
  return { ...of(current), ...of(left), ...of(before) };
}

/** The Agents whose recorded location is not `places`', with the two paths that differ. */
export function movedAgents(
  recorded: AgentLocations,
  places: AgentLocations,
): { agent: "codex" | "claude-code"; from: string; to: string }[] {
  const moved: { agent: "codex" | "claude-code"; from: string; to: string }[] = [];
  const compare = (agent: "codex" | "claude-code", from: string, to: string): boolean => {
    if (comparablePath(from) === comparablePath(to)) return false;
    moved.push({ agent, from, to });
    return true;
  };
  if (recorded.codex && places.codex) {
    compare("codex", recorded.codex.codexHomeDirectory, places.codex.codexHomeDirectory);
  }
  if (recorded.claude && places.claude) {
    // The folders say more; the MCP file differs alone when a release before this one wrote it elsewhere.
    if (!compare("claude-code", recorded.claude.claudeConfigDirectory, places.claude.claudeConfigDirectory)) {
      compare("claude-code", recorded.claude.claudeMcpPath, places.claude.claudeMcpPath);
    }
  }
  return moved;
}

export function locationsOf({
  codexHomeDirectory,
  claudeConfigDirectory,
  claudeMcpPath,
}: ResolvedFolders): Required<AgentLocations> {
  return { codex: { codexHomeDirectory }, claude: { claudeConfigDirectory, claudeMcpPath } };
}

/** E(a) != R(a): the sentence the preview, the App's card and `pnpm check` all say, per Agent. */
export function movedAgentNotices(
  record: SetupManifest,
  now: ResolvedFolders,
  language: DisplayLanguage,
): Partial<Record<"codex" | "claude-code", string>> {
  const { homeDirectory } = now;
  return Object.fromEntries(
    movedAgents(recordLocation(record, homeDirectory), locationsOf(now)).map(({ agent, from, to }) => [
      agent,
      SETUP_TEXT.locationMoved[language]({
        agent: AGENT_NAMES[agent],
        from: displayPath(from, homeDirectory),
        to: displayPath(to, homeDirectory),
      }),
    ]),
  );
}

/** Only Agents with entries get location fields; a record that names the Claude MCP file is version 3. */
export function recordBytes(
  { codex, claude }: AgentLocations,
  components: ManagedEntry[],
  homeDirectory: string,
): Buffer {
  const claudeKept = hasEntries(components, "claude") ? claude : undefined;
  const moved =
    claudeKept !== undefined &&
    comparablePath(claudeKept.claudeMcpPath) !== comparablePath(defaultClaudeMcpPath(homeDirectory));
  const manifest: SetupManifest = {
    // Releases before 1.8.0 refuse version 3 whole rather than rewrite a record whose MCP file they would not find.
    version: moved ? 3 : 2,
    ...(hasEntries(components, "codex") && codex ? { codexHomeDirectory: codex.codexHomeDirectory } : {}),
    ...(claudeKept ? { claudeConfigDirectory: claudeKept.claudeConfigDirectory } : {}),
    ...(moved ? { claudeMcpPath: claudeKept.claudeMcpPath } : {}),
    components,
  };
  return Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

/**
 * Removal and undo delete and rewrite files under these, and the record is a file anyone with the home folder can
 * write: folders are absolute, and the MCP file is one of the two names setup itself writes.
 */
function namesSetupPlaces(record: Record<string, unknown>, homeDirectory: string): boolean {
  const { codexHomeDirectory, claudeConfigDirectory, claudeMcpPath } = record;
  const folder = (value: unknown): boolean => value === undefined || (typeof value === "string" && isAbsolute(value));
  if (!folder(codexHomeDirectory) || !folder(claudeConfigDirectory) || !folder(claudeMcpPath)) return false;
  if (claudeMcpPath === undefined) return true;
  const configDirectory = (claudeConfigDirectory as string | undefined) ?? join(homeDirectory, ".claude");
  return [defaultClaudeMcpPath(homeDirectory), join(configDirectory, ".claude.json")]
    .map(comparablePath)
    .includes(comparablePath(claudeMcpPath as string));
}

/** `conflict` is turned into text where it is shown. */
export function parseManifest(
  bytes: Buffer | null,
  homeDirectory: string,
): {
  manifest: SetupManifest;
  conflict?: (language: DisplayLanguage) => string;
} {
  if (!bytes) {
    return { manifest: { version: 2, components: [] } };
  }
  try {
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    if (
      !JSON_OBJECT(parsed) ||
      (parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3) ||
      !Array.isArray(parsed.components) ||
      !namesSetupPlaces(parsed, homeDirectory)
    ) {
      return {
        manifest: { version: 2, components: [] },
        conflict: (language) => SETUP_TEXT.manifestFormat[language](),
      };
    }
    const components: ManagedEntry[] = [];
    for (const item of parsed.components) {
      if (!JSON_OBJECT(item) || typeof item.id !== "string" || typeof item.kind !== "string") {
        return {
          manifest: { version: 2, components: [] },
          conflict: (language) => SETUP_TEXT.manifestUnknownItem[language](),
        };
      }
      const storedId = item.id as AgentSetupComponentId;
      if (parsed.version === 1 && storedId === "codexLegacySkill") {
        return {
          manifest: { version: 2, components: [] },
          conflict: (language) => SETUP_TEXT.manifestUnknownItem[language](),
        };
      }
      const id = parsed.version === 1 && storedId === "codexSkill" ? "codexLegacySkill" : storedId;
      const valid =
        ((id === "codexSkill" || id === "codexLegacySkill" || id === "claudeSkill") &&
          item.kind === "file" &&
          typeof item.expected === "string") ||
        (id === "codexMcp" && item.kind === "toml-keys" && codexRecordOf(item.expected) !== undefined) ||
        (id === "codexMcp" && item.kind === "toml-block" && typeof item.expected === "string") ||
        (id === "claudeMcp" && item.kind === "json-property" && "expected" in item) ||
        (HOOK_COMPONENT_IDS.has(id) && item.kind === "json-array-item" && "expected" in item);
      if (!valid) {
        return {
          manifest: { version: 2, components: [] },
          conflict: (language) => SETUP_TEXT.manifestUnknownItem[language](),
        };
      }
      if (id === "codexMcp") {
        // Like any other entry that cannot be read: an old block with no readable values is refused, not dropped,
        // because dropping it would quietly leave setup's registration behind on uninstall.
        const expected =
          item.kind === "toml-block" ? ownedValuesFromBlock(item.expected as string) : codexRecordOf(item.expected);
        if (!expected) {
          return {
            manifest: { version: 2, components: [] },
            conflict: (language) => SETUP_TEXT.manifestCodexUnreadable[language](),
          };
        }
        components.push({ id, kind: "toml-keys", expected, ...(item.adopted === true ? { adopted: true } : {}) });
        continue;
      }
      components.push({ ...item, id } as ManagedEntry);
    }
    if (new Set(components.map((entry) => entry.id)).size !== components.length) {
      return {
        manifest: { version: 2, components: [] },
        conflict: (language) => SETUP_TEXT.manifestDuplicate[language](),
      };
    }
    return {
      manifest: {
        version: 2,
        ...(typeof parsed.codexHomeDirectory === "string" ? { codexHomeDirectory: parsed.codexHomeDirectory } : {}),
        ...(typeof parsed.claudeConfigDirectory === "string"
          ? { claudeConfigDirectory: parsed.claudeConfigDirectory }
          : {}),
        ...(typeof parsed.claudeMcpPath === "string" ? { claudeMcpPath: parsed.claudeMcpPath } : {}),
        components,
      },
    };
  } catch {
    return {
      manifest: { version: 2, components: [] },
      conflict: (language) => SETUP_TEXT.manifestNotJson[language](),
    };
  }
}

export function entryIndex(entries: ManagedEntry[], id: AgentSetupComponentId): number {
  return entries.findIndex((entry) => entry.id === id);
}

export function setEntry(entries: ManagedEntry[], entry: ManagedEntry): void {
  const index = entryIndex(entries, entry.id);
  if (index < 0) entries.push(entry);
  else entries[index] = entry;
}

export function removeEntry(entries: ManagedEntry[], id: AgentSetupComponentId): void {
  const index = entryIndex(entries, id);
  if (index >= 0) entries.splice(index, 1);
}
