import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { JSON_OBJECT, displayPath, readRegularFile } from "./files.js";
import type { JsonMutationSpec, ManagedEntry, ReminderPlace } from "./types.js";
import { entryIndex, removeEntry, setEntry } from "./manifest.js";
import { SETUP_TEXT } from "./setup-text.js";

export function equalValue(left: unknown, right: unknown): boolean {
  return stableJson(left) === stableJson(right);
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (JSON_OBJECT(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  // A TOML integer above 2^53 parses as bigint, which JSON.stringify cannot write.
  if (typeof value === "bigint") return `${value}n`;
  return JSON.stringify(value);
}

export function getPathValue(root: Record<string, unknown>, path: readonly string[]): unknown {
  let value: unknown = root;
  for (const key of path) {
    if (!JSON_OBJECT(value)) return undefined;
    value = value[key];
  }
  return value;
}

export function setPathValue(root: Record<string, unknown>, path: readonly string[], value: unknown): boolean {
  let current = root;
  for (const key of path.slice(0, -1)) {
    if (current[key] === undefined) current[key] = {};
    if (!JSON_OBJECT(current[key])) return false;
    current = current[key];
  }
  const last = path.at(-1);
  if (!last) return false;
  current[last] = value;
  return true;
}

export function deletePathValue(root: Record<string, unknown>, path: readonly string[]): boolean {
  let current: unknown = root;
  for (const key of path.slice(0, -1)) {
    if (!JSON_OBJECT(current)) return false;
    current = current[key];
  }
  const last = path.at(-1);
  if (!last || !JSON_OBJECT(current)) return false;
  delete current[last];
  return true;
}

export function sameManagedHookShape(actual: unknown, expected: unknown, key?: string): boolean {
  if (key === "command" && typeof actual === "string" && typeof expected === "string") return true;
  if (Array.isArray(actual) || Array.isArray(expected)) {
    if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length < expected.length) return false;
    const unmatched = [...actual];
    for (const expectedItem of expected) {
      const match = unmatched.findIndex((actualItem) => sameManagedHookShape(actualItem, expectedItem));
      if (match < 0) return false;
      unmatched.splice(match, 1);
    }
    return true;
  }
  if (JSON_OBJECT(actual) || JSON_OBJECT(expected)) {
    if (!JSON_OBJECT(actual) || !JSON_OBJECT(expected)) return false;
    return Object.keys(expected).every(
      (childKey) => childKey in actual && sameManagedHookShape(actual[childKey], expected[childKey], childKey),
    );
  }
  return equalValue(actual, expected);
}

function singleHookParts(expected: unknown): { rest: Record<string, unknown>; hook: unknown } | undefined {
  if (!JSON_OBJECT(expected) || !Array.isArray(expected.hooks) || expected.hooks.length !== 1) return undefined;
  const { hooks, ...rest } = expected;
  return { rest, hook: hooks[0] };
}

export function findOwnedHook(
  array: readonly unknown[],
  expected: unknown,
): { groupIndex: number; hookIndex: number } | undefined {
  const parts = singleHookParts(expected);
  if (!parts) return undefined;
  for (const [groupIndex, group] of array.entries()) {
    if (!JSON_OBJECT(group) || !Array.isArray(group.hooks)) continue;
    const { hooks, ...rest } = group;
    if (!equalValue(rest, parts.rest)) continue;
    const hookIndex = hooks.findIndex((hook) => equalValue(hook, parts.hook));
    if (hookIndex >= 0) return { groupIndex, hookIndex };
  }
  return undefined;
}

function removeOwnedHook(array: unknown[], location: { groupIndex: number; hookIndex: number }): void {
  const group = array[location.groupIndex];
  if (!JSON_OBJECT(group) || !Array.isArray(group.hooks)) return;
  group.hooks.splice(location.hookIndex, 1);
  if (group.hooks.length === 0 && Object.keys(group).every((key) => key === "matcher" || key === "hooks")) {
    array.splice(location.groupIndex, 1);
  }
}

export function parseJsonFile(
  path: string,
  homeDirectory: string,
  conflicts: string[],
  language: DisplayLanguage,
): { root: Record<string, unknown>; before: Buffer | null; mode: number } {
  const read = readRegularFile(path);
  if (read.conflict) conflicts.push(read.conflict(language));
  if (!read.bytes) return { root: {}, before: null, mode: read.mode };
  try {
    const value: unknown = JSON.parse(read.bytes.toString("utf8"));
    if (!JSON_OBJECT(value)) throw new Error("expected object");
    return { root: value, before: read.bytes, mode: read.mode };
  } catch {
    conflicts.push(SETUP_TEXT.fileNotJsonObject[language]({ path: displayPath(path, homeDirectory) }));
    return { root: {}, before: read.bytes, mode: read.mode };
  }
}

function jsonIndent(source: Buffer | null): string {
  if (!source) return "  ";
  const match = /\n([ \t]+)"/.exec(source.toString("utf8"));
  return match?.[1] ?? "  ";
}

// Keeps the file's indentation, line endings and trailing newline; a new file ends with one.
export function serializeJson(root: Record<string, unknown>, source: Buffer | null): Buffer {
  const text = source?.toString("utf8");
  const newline = text?.includes("\r\n") ? "\r\n" : "\n";
  const ending = text === undefined || text.trim() === "" || /\n\s*$/.test(text) ? newline : "";
  return Buffer.from(JSON.stringify(root, null, jsonIndent(source)).replaceAll("\n", newline) + ending, "utf8");
}

function reminderOf(spec: JsonMutationSpec, item: unknown): ReminderPlace | undefined {
  if (spec.similarMatcher && !(JSON_OBJECT(item) && spec.similarMatcher(item.matcher))) return undefined;
  return spec.place?.(item);
}

/** Removal and undo are blocked only by a reminder at this run's target; one at another place is not setup's to judge. */
export function blocksRemoval(spec: JsonMutationSpec): ((value: unknown) => boolean) | undefined {
  return spec.place ? (value) => reminderOf(spec, value)?.here === true : undefined;
}

export function addJsonSpec(
  root: Record<string, unknown>,
  entries: ManagedEntry[],
  spec: JsonMutationSpec,
  conflicts: string[],
  actions: string[],
  language: DisplayLanguage,
  // Also receives each conflict that is only the user's own entry standing where setup never recorded one.
  byHand: string[] = [],
): boolean {
  const label = spec.label(language);
  const previousIndex = entryIndex(entries, spec.id);
  const previous = previousIndex >= 0 ? entries[previousIndex] : undefined;
  let changed = false;
  if (spec.kind === "property") {
    const current = getPathValue(root, spec.path);
    if (current === undefined) {
      if (!setPathValue(root, spec.path, spec.expected)) {
        conflicts.push(SETUP_TEXT.settingUnsupported[language]({ label }));
        return false;
      }
      setEntry(entries, { id: spec.id as "claudeMcp", kind: "json-property", expected: spec.expected });
      return true;
    }
    if (equalValue(current, spec.expected)) {
      if (previous?.kind === "json-property" && !equalValue(previous.expected, spec.expected)) {
        setEntry(entries, { ...previous, expected: spec.expected });
      }
      return false;
    }
    if (previous?.kind === "json-property" && equalValue(current, previous.expected)) {
      // An adopted hand-written entry already points at the target and keeps its own extra keys.
      if (previous.adopted && spec.equivalent?.(current)) return false;
      setPathValue(root, spec.path, spec.expected);
      setEntry(entries, { id: spec.id as "claudeMcp", kind: "json-property", expected: spec.expected });
      return true;
    }
    if (spec.equivalent?.(current)) {
      actions.push(SETUP_TEXT.keptExisting[language]({ label }));
      return false;
    }
    const upgraded = spec.upgrade?.(current);
    if (upgraded !== undefined) {
      setPathValue(root, spec.path, upgraded);
      actions.push(SETUP_TEXT.upgradedExisting[language]({ label }));
      return true;
    }
    const differs = SETUP_TEXT.settingDiffers[language]({ label });
    conflicts.push(differs);
    if (!previous) byHand.push(differs);
    return changed;
  }

  const arrayKey = spec.path.at(-1);
  if (getPathValue(root, spec.path) === undefined) {
    if (!setPathValue(root, spec.path, [])) {
      conflicts.push(SETUP_TEXT.settingUnsupported[language]({ label }));
      return false;
    }
  }
  const array = getPathValue(root, spec.path);
  if (!Array.isArray(array)) {
    conflicts.push(SETUP_TEXT.notArray[language]({ label }));
    return false;
  }
  const exact = array.findIndex((item) => equalValue(item, spec.expected));
  if (exact >= 0) {
    if (previous?.kind === "json-array-item" && !equalValue(previous.expected, spec.expected)) {
      setEntry(entries, { ...previous, expected: spec.expected });
    }
    return false;
  }
  if (previous?.kind === "json-array-item") {
    // An adopted hook that shares its group with the user's own hooks stays exactly as it is.
    if (previous.adopted && !array.some((item) => equalValue(item, previous.expected))) {
      if (findOwnedHook(array, previous.expected)) return false;
    }
    const ownedIndex = array.findIndex((item) => equalValue(item, previous.expected));
    if (ownedIndex >= 0) {
      if (previous.adopted && blocksRemoval(spec)?.(array[ownedIndex])) return false;
      array.splice(ownedIndex, 1, spec.expected);
      setEntry(entries, {
        id: spec.id as ManagedEntry["id"],
        kind: "json-array-item",
        expected: spec.expected,
      } as ManagedEntry);
      return true;
    }
    if (array.some((item) => sameManagedHookShape(item, previous.expected))) {
      conflicts.push(SETUP_TEXT.hookModifiedNoDuplicate[language]({ label }));
      return false;
    }
  }
  if (spec.equivalent && array.some(spec.equivalent)) {
    actions.push(SETUP_TEXT.keptExisting[language]({ label }));
    return false;
  }
  const upgradeIndex = spec.upgrade ? array.findIndex((item) => spec.upgrade?.(item) !== undefined) : -1;
  if (spec.upgrade && upgradeIndex >= 0) {
    array[upgradeIndex] = spec.upgrade(array[upgradeIndex]);
    actions.push(SETUP_TEXT.upgradedMatcher[language]({ label }));
    return true;
  }
  if (arrayKey && array.some((item) => reminderOf(spec, item))) {
    const custom = SETUP_TEXT.similarCustom[language]({ label });
    conflicts.push(custom);
    if (!previous) byHand.push(custom);
    return false;
  }
  array.push(spec.expected);
  actions.push(SETUP_TEXT.added[language]({ label }));
  setEntry(entries, {
    id: spec.id as ManagedEntry["id"],
    kind: "json-array-item",
    expected: spec.expected,
  } as ManagedEntry);
  changed = true;
  return changed;
}

/** Names the text to show. */
export type RemovalConflict = "removeChanged" | "removeArrayChanged" | "removeHookModified";

export function removeJsonSpec(
  root: Record<string, unknown>,
  entries: ManagedEntry[],
  entry: ManagedEntry,
  path: readonly string[],
  similar?: (value: unknown) => boolean,
  onConflict: (conflict: RemovalConflict) => void = () => {},
): boolean {
  if (entry.kind === "json-property") {
    const current = getPathValue(root, path);
    if (current === undefined) {
      removeEntry(entries, entry.id);
      return false;
    }
    if (equalValue(current, entry.expected)) {
      deletePathValue(root, path);
      removeEntry(entries, entry.id);
      return true;
    }
    onConflict("removeChanged");
    return false;
  }
  if (entry.kind !== "json-array-item") return false;
  const value = getPathValue(root, path);
  if (!Array.isArray(value)) {
    if (value === undefined) {
      removeEntry(entries, entry.id);
      return false;
    }
    onConflict("removeArrayChanged");
    return false;
  }
  const index = value.findIndex((item) => equalValue(item, entry.expected));
  if (index >= 0) {
    value.splice(index, 1);
    removeEntry(entries, entry.id);
    return true;
  }
  const owned = entry.adopted ? findOwnedHook(value, entry.expected) : undefined;
  if (owned) {
    removeOwnedHook(value, owned);
    removeEntry(entries, entry.id);
    return true;
  }
  if (value.some((item) => sameManagedHookShape(item, entry.expected))) {
    onConflict("removeHookModified");
    return false;
  }
  if (similar && value.some(similar)) {
    onConflict("removeHookModified");
    return false;
  }
  removeEntry(entries, entry.id);
  return false;
}
