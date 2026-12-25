import { basename, dirname, resolve } from "node:path";
import { codexMcpRemovalOf } from "./codex-mcp.js";
import { MANIFEST_FILENAME } from "./constants.js";
import { JSON_OBJECT, fingerprintOf, readCurrent, removeAtomically, sha256, writeAtomically } from "./files.js";
import { getClaudeHookSpecs, getClaudeMcpSpec, getCodexHookSpecs } from "./hook-specs.js";
import { blocksRemoval, equalValue, getPathValue, removeJsonSpec, serializeJson } from "./json-config.js";
import { lossyRewriteOf } from "./lossless.js";
import { parseManifest, recordedClaudeMcpPath } from "./manifest.js";
import { normalizePlanOptions, targetPath } from "./paths.js";
import {
  CODEX_SERVER_PATH,
  codexOwnedValuesOf,
  codexWorkIntelligenceServer,
  parseTomlDocument,
  tomlValueAt,
} from "./toml.js";
import type { AgentSetupPlanOptions, ManagedEntry } from "./types.js";

export interface EntryUndoItem {
  readonly path: string;
  readonly mode: number;
  readonly beforeFingerprint: string;
}

export interface EntryUndoManifestItem {
  readonly path: string;
  readonly loadBefore: () => Buffer | null;
}

export type EntryUndoOutcome = "restored" | "unsafe";

type AgentSetupLocation = Omit<AgentSetupPlanOptions, "language">;

function comparable(path: string): string {
  const absolute = resolve(path);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function ownedEntriesFor(
  item: EntryUndoItem,
  manifestItem: EntryUndoManifestItem,
): { entries: ManagedEntry[]; options: AgentSetupLocation } | undefined {
  const current = parseManifest(readCurrent(manifestItem.path));
  const before = parseManifest(manifestItem.loadBefore());
  if (current.conflict || before.conflict) return undefined;
  const homeDirectory = dirname(manifestItem.path);
  const options = normalizePlanOptions({
    homeDirectory,
    repositoryRoot: homeDirectory,
    codexHomeDirectory: current.manifest.codexHomeDirectory ?? before.manifest.codexHomeDirectory,
    claudeConfigDirectory: current.manifest.claudeConfigDirectory ?? before.manifest.claudeConfigDirectory,
    claudeMcpPath: recordedClaudeMcpPath(current.manifest.components.length ? current : before, homeDirectory),
  });
  const onThisFile = (entry: ManagedEntry): boolean =>
    comparable(targetPath(entry.id, options)) === comparable(item.path);
  // An owned entry gone from the manifest means this was an uninstall: nothing of ours to take out.
  if (
    before.manifest.components.some(
      (entry) => onThisFile(entry) && !current.manifest.components.some((c) => c.id === entry.id),
    )
  ) {
    return undefined;
  }
  const entries: ManagedEntry[] = [];
  for (const entry of current.manifest.components.filter(onThisFile)) {
    const prior = before.manifest.components.find((candidate) => candidate.id === entry.id);
    if (prior && equalValue(prior, entry)) continue;
    // The earlier form of a replaced or adopted entry is only in the backup.
    if (prior || entry.adopted) return undefined;
    entries.push(entry);
  }
  return entries.length > 0 ? { entries, options } : undefined;
}

function pruneEmpty(root: Record<string, unknown>, path: readonly string[]): void {
  for (let depth = path.length; depth > 0; depth -= 1) {
    const parentPath = path.slice(0, depth - 1);
    const key = path[depth - 1];
    const parent = parentPath.length === 0 ? root : getPathValue(root, parentPath);
    if (key === undefined || !JSON_OBJECT(parent)) return;
    const value = parent[key];
    const empty = Array.isArray(value) ? value.length === 0 : JSON_OBJECT(value) && Object.keys(value).length === 0;
    if (!empty) return;
    delete parent[key];
  }
}

function jsonSpecFor(entry: ManagedEntry, options: AgentSetupLocation) {
  if (entry.id === "claudeMcp") return getClaudeMcpSpec(options);
  const platform = options.platform ?? process.platform;
  return [...getClaudeHookSpecs(options, platform), ...getCodexHookSpecs(options, platform)].find(
    (spec) => spec.id === entry.id,
  );
}

function undoJson(item: EntryUndoItem, entries: ManagedEntry[], options: AgentSetupLocation): EntryUndoOutcome {
  const bytes = readCurrent(item.path);
  if (bytes === null) return "unsafe";
  let root: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    if (!JSON_OBJECT(parsed) || lossyRewriteOf(bytes, "json")) return "unsafe";
    root = parsed;
  } catch {
    return "unsafe";
  }
  const paths: (readonly string[])[] = [];
  let changed = false;
  for (const entry of entries) {
    const spec = jsonSpecFor(entry, options);
    if (!spec) return "unsafe";
    let conflicted = false;
    changed =
      removeJsonSpec(root, [...entries], entry, spec.path, blocksRemoval(spec, entry), () => {
        conflicted = true;
      }) || changed;
    if (conflicted) return "unsafe";
    paths.push(spec.path);
  }
  if (!changed) return "unsafe";
  if (item.beforeFingerprint === "absent") for (const path of paths) pruneEmpty(root, path);
  const createdByUs = item.beforeFingerprint === "absent" && Object.keys(root).length === 0;
  const next = createdByUs ? null : serializeJson(root, bytes);
  const expected = fingerprintOf(bytes);
  if (next === null) removeAtomically(item.path, expected);
  else writeAtomically(item.path, next, item.mode, expected);
  const after = readCurrent(item.path);
  if (after === null) return next === null ? "restored" : "unsafe";
  try {
    const reread: unknown = JSON.parse(after.toString("utf8"));
    if (!JSON_OBJECT(reread)) return "unsafe";
    for (const entry of entries) {
      const spec = jsonSpecFor(entry, options);
      if (!spec) return "unsafe";
      const value = getPathValue(reread, spec.path);
      const stillThere =
        entry.kind === "json-property"
          ? value !== undefined && equalValue(value, entry.expected)
          : Array.isArray(value) && value.some((candidate) => equalValue(candidate, entry.expected));
      if (stillThere) return "unsafe";
    }
  } catch {
    return "unsafe";
  }
  return "restored";
}

/**
 * Undo returns to the state before setup. Removing the server is that state only when the server did not exist before
 * setup; otherwise what the user had is only in the backup, and the edited file is left for a manual fix.
 */
function undoToml(
  item: EntryUndoItem,
  entry: Extract<ManagedEntry, { kind: "toml-keys" }>,
  loadBefore: () => Buffer | null,
): EntryUndoOutcome {
  const bytes = readCurrent(item.path);
  if (bytes === null || lossyRewriteOf(bytes, "toml")) return "unsafe";
  const before = loadBefore();
  if (before !== null) {
    const config = parseTomlDocument(before.toString("utf8"));
    if (!config || tomlValueAt(config, CODEX_SERVER_PATH) !== undefined) return "unsafe";
  }
  // The same rule as uninstall; anything but a proven removal is left for a manual fix.
  const step = codexMcpRemovalOf(bytes.toString("utf8"), entry.expected);
  if (step.kind !== "remove") return "unsafe";
  const next = step.next;
  const createdByUs = item.beforeFingerprint === "absent" && next.trim() === "";
  const expected = fingerprintOf(bytes);
  if (createdByUs) removeAtomically(item.path, expected);
  else writeAtomically(item.path, Buffer.from(next, "utf8"), item.mode, expected);
  const after = readCurrent(item.path);
  return after === null || codexOwnedValuesOf(codexWorkIntelligenceServer(after.toString("utf8"))) === undefined
    ? "restored"
    : "unsafe";
}

function undoFile(item: EntryUndoItem, entry: Extract<ManagedEntry, { kind: "file" }>): EntryUndoOutcome {
  const bytes = readCurrent(item.path);
  if (bytes === null) return "unsafe";
  if (sha256(bytes) !== entry.expected) return "unsafe";
  removeAtomically(item.path, fingerprintOf(bytes));
  return "restored";
}

// All or nothing per file: what cannot be removed without guessing is `unsafe` and nothing is written.
export function undoOwnedEntries(
  item: EntryUndoItem,
  loadBefore: () => Buffer | null,
  manifestItem: EntryUndoManifestItem | undefined,
): EntryUndoOutcome {
  if (!manifestItem || basename(item.path) === MANIFEST_FILENAME) return "unsafe";
  try {
    const owned = ownedEntriesFor(item, manifestItem);
    if (!owned) return "unsafe";
    const first = owned.entries[0];
    if (!first) return "unsafe";
    if (first.kind === "file") return owned.entries.length === 1 ? undoFile(item, first) : "unsafe";
    if (first.kind === "toml-keys") return owned.entries.length === 1 ? undoToml(item, first, loadBefore) : "unsafe";
    return undoJson(item, owned.entries, owned.options);
  } catch {
    return "unsafe";
  }
}
