import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { join } from "node:path";
import { JSON_OBJECT } from "./files.js";
import { MANIFEST_FILENAME } from "./constants.js";
import { codexOwnedValuesOf, codexServer, parseTomlDocument } from "./toml.js";
import type { AgentSetupComponentId, CodexMcpRecord, HookComponentId, ManagedEntry, SetupManifest } from "./types.js";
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

/** A record names the Claude MCP file only when it is not this one, which is also where every earlier release wrote. */
export function defaultClaudeMcpPath(homeDirectory: string): string {
  return join(homeDirectory, ".claude.json");
}

export function recordedClaudeMcpPath({ manifest }: { manifest: SetupManifest }, homeDirectory: string): string {
  return manifest.claudeMcpPath ?? defaultClaudeMcpPath(homeDirectory);
}

export function recordBytes(record: Omit<SetupManifest, "version">, homeDirectory: string): Buffer {
  const { codexHomeDirectory, claudeConfigDirectory, claudeMcpPath, components } = record;
  const moved = claudeMcpPath !== undefined && claudeMcpPath !== defaultClaudeMcpPath(homeDirectory);
  const manifest: SetupManifest = {
    version: 2,
    codexHomeDirectory,
    claudeConfigDirectory,
    ...(moved ? { claudeMcpPath } : {}),
    components,
  };
  return Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

/** `conflict` is turned into text where it is shown. */
export function parseManifest(bytes: Buffer | null): {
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
      (parsed.version !== 1 && parsed.version !== 2) ||
      !Array.isArray(parsed.components) ||
      (parsed.codexHomeDirectory !== undefined && typeof parsed.codexHomeDirectory !== "string") ||
      (parsed.claudeConfigDirectory !== undefined && typeof parsed.claudeConfigDirectory !== "string") ||
      (parsed.claudeMcpPath !== undefined && typeof parsed.claudeMcpPath !== "string")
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
