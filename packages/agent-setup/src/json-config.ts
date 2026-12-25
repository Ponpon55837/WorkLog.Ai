import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { JSON_OBJECT, displayPath, readRegularFile } from "./files.js";
import type { JsonMutationSpec, ManagedEntry, ReminderPlace } from "./types.js";
import { entryIndex, removeEntry, setEntry } from "./manifest.js";
import { SETUP_TEXT } from "./setup-text.js";

/** The fields that point an entry at Work Intelligence; in an entry setup took over, every other field is the user's. */
const POINTER_FIELDS: Readonly<Record<JsonMutationSpec["kind"], readonly string[]>> = {
  property: ["command", "args"],
  "array-item": ["command", "shell"],
};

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

function samePointer(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
  kind: JsonMutationSpec["kind"],
): boolean {
  return POINTER_FIELDS[kind].every((field) => equalValue(left[field], right[field]));
}

function setPointer(
  entry: Record<string, unknown>,
  from: Record<string, unknown>,
  kind: JsonMutationSpec["kind"],
): void {
  for (const field of POINTER_FIELDS[kind]) {
    if (from[field] === undefined) delete entry[field];
    else entry[field] = structuredClone(from[field]);
  }
}

/** The entry itself for a property; for a hook group, the one hook the record holds. */
function pointerHolder(expected: unknown): Record<string, unknown> | undefined {
  const holder: unknown = JSON_OBJECT(expected) && Array.isArray(expected.hooks) ? expected.hooks[0] : expected;
  return JSON_OBJECT(holder) ? holder : undefined;
}

function hooksIn(array: readonly unknown[]): Record<string, unknown>[] {
  return array
    .flatMap((item): unknown[] => (JSON_OBJECT(item) && Array.isArray(item.hooks) ? item.hooks : [item]))
    .filter(JSON_OBJECT);
}

/**
 * An entry setup took over stays the user's; setup owns its pointer fields only. With E the record and `here` what
 * runs from this run's target: ours = those matching E, away = ours - here. Undefined leaves it to the ordinary rules.
 */
function planAdoptedEntry(
  candidates: readonly Record<string, unknown>[],
  entries: ManagedEntry[],
  previous: ManagedEntry,
  spec: JsonMutationSpec,
): { kind: "settled" | "changed" | "copies" } | { kind: "bothPlaces"; location: string } | undefined {
  const desired = pointerHolder(spec.expected);
  const recorded = pointerHolder(previous.expected);
  if (!desired || !recorded) return undefined;
  const here = candidates.filter((item) =>
    spec.kind === "property" ? spec.equivalent?.(item) : spec.place?.(item)?.here,
  );
  const ours = candidates.filter((item) => samePointer(item, recorded, spec.kind));
  const away = ours.filter((item) => !here.includes(item));
  const record = (from: Record<string, unknown>): void => {
    const expected = structuredClone(previous.expected);
    setPointer(pointerHolder(expected)!, from, spec.kind);
    if (!equalValue(expected, previous.expected)) setEntry(entries, { ...previous, expected } as ManagedEntry);
  };
  if (!ours.length) {
    const [only] = here;
    // Anything but a bare call is not recorded: the next move would overwrite what the user wrote around it.
    if (!only || here.length > 1 || (spec.callsTarget && !spec.callsTarget(only))) return undefined;
    record(only);
    return { kind: "settled" };
  }
  const [only] = away;
  if (!only) return { kind: "settled" };
  const location = here.length > 0 ? spec.place?.(only)?.location : undefined;
  if (location !== undefined) return { kind: "bothPlaces", location };
  if (away.length > 1) return { kind: "copies" };
  setPointer(only, desired, spec.kind);
  record(desired);
  return { kind: "changed" };
}

/**
 * A group of a taken-over entry keeps the user's matcher. The one product form that has been replaced is upgraded, and
 * a matcher that no longer fires is said, as the status check reports that event missing.
 */
function followMatcher(
  array: unknown[],
  entries: ManagedEntry[],
  spec: JsonMutationSpec,
  actions: string[],
  notes: string[],
  language: DisplayLanguage,
  file: string,
): boolean {
  const label = spec.label(language);
  const index = array.findIndex((item) => spec.upgrade?.(item) !== undefined);
  if (index >= 0) {
    array[index] = spec.upgrade?.(array[index]);
    const entry = entries[entryIndex(entries, spec.id)];
    if (entry?.kind === "json-array-item" && JSON_OBJECT(entry.expected)) {
      const { matcher } = spec.expected as Record<string, unknown>;
      setEntry(entries, { ...entry, expected: { ...entry.expected, matcher } });
    }
    actions.push(SETUP_TEXT.upgradedMatcher[language]({ label }));
    return true;
  }
  const groups = array.filter((item) => spec.place?.(item)?.here).filter(JSON_OBJECT);
  const { fires } = spec;
  if (!fires || !groups.length || groups.some((group) => fires(group.matcher))) return false;
  const { matcher } = spec.expected as { matcher: string };
  const note = SETUP_TEXT.matcherKept[language]({ label, path: file, matcher });
  actions.push(note);
  notes.push(note);
  return false;
}

/**
 * The App's database decides for an entry it took over: a `WORK_INTELLIGENCE_DB` naming that same file is dropped
 * from the entry and its record, and any other selector is a conflict.
 */
function followAppDatabase(
  current: Record<string, unknown>,
  entries: ManagedEntry[],
  spec: JsonMutationSpec,
  conflicts: string[],
  actions: string[],
  language: DisplayLanguage,
  file: string,
): boolean {
  const database = spec.database?.(current);
  if (!database) return false;
  const server = spec.path.join(".");
  if (database.others.length) {
    const keys = database.others.map((name) => `${server}.env.${name}`);
    conflicts.push(SETUP_TEXT.otherDatabase[language]({ path: file, keys }));
    return false;
  }
  const { own } = database;
  if (!own) return false;
  const entry = entries[entryIndex(entries, spec.id)];
  const recorded = structuredClone(entry?.kind === "json-property" ? entry.expected : undefined);
  for (const value of [current, recorded]) {
    if (!JSON_OBJECT(value) || !JSON_OBJECT(value.env)) continue;
    delete value.env[own];
    if (Object.keys(value.env).length === 0) delete value.env;
  }
  if (entry?.kind === "json-property") setEntry(entries, { ...entry, expected: recorded });
  actions.push(SETUP_TEXT.droppedAppDatabase[language]({ path: file, server, variable: own }));
  return true;
}

export function addJsonSpec(
  root: Record<string, unknown>,
  entries: ManagedEntry[],
  spec: JsonMutationSpec,
  conflicts: string[],
  actions: string[],
  notes: string[],
  language: DisplayLanguage,
  /** The settings file as messages name it. */
  file: string,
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
    if (previous?.adopted && JSON_OBJECT(current)) {
      const step = planAdoptedEntry([current], entries, previous, spec);
      if (step) {
        const dropped = followAppDatabase(current, entries, spec, conflicts, actions, language, file);
        return step.kind === "changed" || dropped;
      }
    }
    if (equalValue(current, spec.expected)) {
      if (previous?.kind === "json-property" && !equalValue(previous.expected, spec.expected)) {
        setEntry(entries, { ...previous, expected: spec.expected });
      }
      return false;
    }
    if (previous?.kind === "json-property" && equalValue(current, previous.expected)) {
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
  if (previous?.adopted) {
    const step = planAdoptedEntry(hooksIn(array), entries, previous, spec);
    if (step?.kind === "bothPlaces") {
      conflicts.push(SETUP_TEXT.bothPlaces[language]({ label, path: file, location: step.location }));
      return false;
    }
    if (step?.kind === "copies") {
      conflicts.push(SETUP_TEXT.hookModifiedNoDuplicate[language]({ label }));
      return false;
    }
    if (step) {
      const upgraded = followMatcher(array, entries, spec, actions, notes, language, file);
      return step.kind === "changed" || upgraded;
    }
  }
  const exact = array.findIndex((item) => equalValue(item, spec.expected));
  if (exact >= 0) {
    if (previous?.kind === "json-array-item" && !equalValue(previous.expected, spec.expected)) {
      setEntry(entries, { ...previous, expected: spec.expected });
    }
    return false;
  }
  if (previous?.kind === "json-array-item") {
    const ownedIndex = array.findIndex((item) => equalValue(item, previous.expected));
    if (ownedIndex >= 0) {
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
  const reminders = arrayKey ? array.flatMap((item) => reminderOf(spec, item) ?? []) : [];
  const [reminder] = reminders;
  if (reminder) {
    const elsewhere = !previous && !reminders.some((found) => found.here);
    const custom = elsewhere
      ? SETUP_TEXT.similarElsewhere[language]({ label, path: file, location: reminder.location })
      : SETUP_TEXT.similarCustom[language]({ label });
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
