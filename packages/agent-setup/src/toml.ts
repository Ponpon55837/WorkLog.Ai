import { parse as parseToml } from "smol-toml";
import { JSON_OBJECT } from "./files.js";
import { TOML_BLOCK_END, TOML_BLOCK_START } from "./constants.js";
import type { CodexHooksFeature, CodexOwnedValues } from "./types.js";

export interface TomlStatement {
  kind: "header" | "pair";
  start: number;
  eolEnd: number;
  path?: string[];
  array?: boolean;
  keyPath?: string[];
  // The section path joined with `keyPath`.
  fullPath?: string[];
  valueStart?: number;
  valueEnd?: number;
}

export interface TomlEdit {
  start: number;
  end: number;
  text: string;
}

export const CODEX_SERVER_PATH: readonly string[] = ["mcp_servers", "work-intelligence"];

function skipBlanks(text: string, position: number): number {
  let index = position;
  while (text[index] === " " || text[index] === "\t") index += 1;
  return index;
}

// A byte order mark is not part of the first line; leaving it out of every span keeps it in place.
function textStart(text: string): number {
  return text.startsWith("\uFEFF") ? 1 : 0;
}

function afterLine(text: string, position: number): number {
  const newline = text.indexOf("\n", position);
  return newline < 0 ? text.length : newline + 1;
}

function scanTomlValue(text: string, start: number): number {
  const first = text[start];
  if (first === '"' || first === "'") {
    const triple = text.startsWith(first.repeat(3), start);
    if (!triple) {
      let index = start + 1;
      while (index < text.length) {
        const char = text[index];
        if (char === "\n") return -1;
        if (first === '"' && char === "\\") index += 2;
        else if (char === first) return index + 1;
        else index += 1;
      }
      return -1;
    }
    let index = start + 3;
    while (index < text.length) {
      if (first === '"' && text[index] === "\\") index += 2;
      else if (text.startsWith(first.repeat(3), index)) {
        index += 3;
        while (text[index] === first) index += 1;
        return index;
      } else index += 1;
    }
    return -1;
  }
  if (first === "[" || first === "{") {
    let depth = 0;
    let index = start;
    while (index < text.length) {
      const char = text[index];
      if (char === '"' || char === "'") {
        const end = scanTomlValue(text, index);
        if (end < 0) return -1;
        index = end;
        continue;
      }
      if (char === "#") {
        index = afterLine(text, index);
        continue;
      }
      if (char === "[" || char === "{") depth += 1;
      if (char === "]" || char === "}") {
        depth -= 1;
        if (depth === 0) return index + 1;
      }
      index += 1;
    }
    return -1;
  }
  let index = start;
  while (index < text.length && text[index] !== "\n" && text[index] !== "#") index += 1;
  while (index > start && /\s/.test(text[index - 1] ?? "")) index -= 1;
  return index > start ? index : -1;
}

function findHeaderClose(text: string, open: number, array: boolean): number {
  let index = open;
  while (index < text.length) {
    const char = text[index];
    if (char === "\n") return -1;
    if (char === '"' || char === "'") {
      const end = scanTomlValue(text, index);
      if (end < 0) return -1;
      index = end;
      continue;
    }
    if (char === "]" && (!array || text[index + 1] === "]")) return index;
    index += 1;
  }
  return -1;
}

function canonicalToml(value: unknown): string {
  if (value instanceof Date) return `date:${String(value)}`;
  if (Array.isArray(value)) return `[${value.map(canonicalToml).join(",")}]`;
  if (JSON_OBJECT(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalToml(value[key])}`)
      .join(",")}}`;
  }
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "number") return `number:${String(value)}`;
  return JSON.stringify(value);
}

function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

function renderTomlValue(value: unknown): string {
  return Array.isArray(value) ? `[${value.map((item) => JSON.stringify(item)).join(", ")}]` : JSON.stringify(value);
}

export function applyTomlEdits(text: string, edits: readonly TomlEdit[]): string {
  let next = text;
  for (const edit of [...edits].sort((left, right) => right.start - left.start || right.end - left.end)) {
    next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
  }
  return next;
}

/** The retired setup markers go whenever the file is rewritten anyway; a marker inside another edit goes with it. */
export function withMarkerRemoval(text: string, edits: readonly TomlEdit[]): TomlEdit[] {
  const all = [...edits];
  let position = textStart(text);
  while (position < text.length) {
    const end = afterLine(text, position);
    const line = text.slice(position, end).trim();
    const covered = edits.some((edit) => edit.start <= position && end <= edit.end && edit.end > edit.start);
    if ((line === TOML_BLOCK_START || line === TOML_BLOCK_END) && !covered)
      all.push({ start: position, end, text: "" });
    position = end;
  }
  return all;
}

/** True at the start of the text or after a blank line; a retired marker line between does not count. */
function followsBlankLine(text: string, position: number): boolean {
  let end = position;
  while (end > textStart(text)) {
    const start = text.lastIndexOf("\n", end - 2) + 1;
    const line = text.slice(Math.max(start, textStart(text)), end).trim();
    if (line !== TOML_BLOCK_START && line !== TOML_BLOCK_END) return line === "";
    end = start;
  }
  return true;
}

export function startsWithPath(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((key, index) => path[index] === key);
}

export function samePath(path: readonly string[], other: readonly string[]): boolean {
  return path.length === other.length && startsWithPath(path, other);
}

function setValueAt(root: Record<string, unknown>, path: readonly string[], value: unknown): boolean {
  let current = root;
  for (const key of path.slice(0, -1)) {
    current[key] ??= {};
    const next = current[key];
    if (!JSON_OBJECT(next)) return false;
    current = next;
  }
  current[path.at(-1)!] = value;
  return true;
}

function removeValueAt(root: Record<string, unknown>, path: readonly string[]): void {
  const parents: Record<string, unknown>[] = [root];
  for (const key of path.slice(0, -1)) {
    const next = parents.at(-1)![key];
    if (!JSON_OBJECT(next)) return;
    parents.push(next);
  }
  delete parents.at(-1)![path.at(-1)!];
  // A table the removal emptied is gone either way, whether or not its header line survives.
  for (let depth = parents.length - 1; depth > 0; depth -= 1) {
    if (Object.keys(parents[depth]!).length > 0) return;
    delete parents[depth - 1]![path[depth - 1]!];
  }
}

function provesEqual(next: string, expected: Record<string, unknown>, prune?: readonly (readonly string[])[]): boolean {
  const reparsed = parseTomlDocument(next);
  if (!reparsed) return false;
  // A removed path must really be gone; pruning then drops only the parent tables it emptied.
  if ((prune ?? []).some((path) => tomlValueAt(reparsed, path) !== undefined)) return false;
  for (const path of prune ?? []) removeValueAt(reparsed, path);
  try {
    return canonicalToml(reparsed) === canonicalToml(expected);
  } catch {
    return false;
  }
}

export function parseTomlDocument(text: string): Record<string, unknown> | undefined {
  try {
    // i64 values above 2^53 are valid TOML that Codex accepts; they come back as bigint.
    return parseToml(text, { maxDepth: 128, unsafeKeyBehaviour: "throw", integersAsBigInt: "asNeeded" }) as Record<
      string,
      unknown
    >;
  } catch {
    return undefined;
  }
}

export function tomlValueAt(root: Record<string, unknown>, path: readonly string[]): unknown {
  let value: unknown = root;
  for (const key of path) {
    if (!JSON_OBJECT(value)) return undefined;
    value = value[key];
  }
  return value;
}

/** A table that holds only Codex's per-tool approvals is not a registration. */
export function codexServer(config: Record<string, unknown>): unknown {
  const server = tomlValueAt(config, CODEX_SERVER_PATH);
  return JSON_OBJECT(server) && Object.keys(server).every((key) => key === "tools") ? undefined : server;
}

export function codexWorkIntelligenceServer(tomlText: string): unknown {
  const config = parseTomlDocument(tomlText);
  return config ? codexServer(config) : undefined;
}

export function codexOwnedValuesOf(server: unknown): CodexOwnedValues | undefined {
  if (!JSON_OBJECT(server) || typeof server.command !== "string" || !Array.isArray(server.args)) return undefined;
  const args = server.args;
  return args.every((item): item is string => typeof item === "string")
    ? { command: server.command, args: [...args] }
    : undefined;
}

// A real TOML parse: Codex writes array tables and quoted headers (`hooks[0]`) a line scanner misreads.
export function codexHooksFeatureFromToml(text: string | undefined): CodexHooksFeature {
  if (text === undefined) return "enabled";
  const config = parseTomlDocument(text);
  if (!config) return "unknown";
  const features = config.features;
  if (features === undefined) return "enabled";
  if (!JSON_OBJECT(features)) return "unknown";
  const values = [features.hooks, features.codex_hooks].filter((value) => value !== undefined);
  if (values.some((value) => typeof value !== "boolean")) return "unknown";
  return values.includes(false) ? "disabled" : "enabled";
}

function parseTomlKeyPath(source: string): string[] | undefined {
  const keys: string[] = [];
  let index = 0;
  while (index < source.length) {
    while (/\s/.test(source[index] ?? "")) index += 1;
    const quote = source[index];
    if (quote === '"' || quote === "'") {
      const start = index;
      index += 1;
      let escaped = false;
      while (index < source.length) {
        const char = source[index];
        if (quote === '"' && !escaped && char === "\\") {
          escaped = true;
          index += 1;
          continue;
        }
        if (!escaped && char === quote) break;
        escaped = false;
        index += 1;
      }
      if (index >= source.length) return undefined;
      const token = source.slice(start, index + 1);
      let value: string;
      if (quote === '"') {
        try {
          value = JSON.parse(token) as string;
        } catch {
          return undefined;
        }
      } else {
        value = token.slice(1, -1);
      }
      keys.push(value);
      index += 1;
    } else {
      const match = /^[A-Za-z0-9_-]+/.exec(source.slice(index));
      if (!match) return undefined;
      keys.push(match[0]);
      index += match[0].length;
    }
    while (/\s/.test(source[index] ?? "")) index += 1;
    if (index === source.length) break;
    if (source[index] !== ".") return undefined;
    index += 1;
    while (/\s/.test(source[index] ?? "")) index += 1;
    if (index === source.length) return undefined;
  }
  return keys.length ? keys : undefined;
}

/** Undefined when any line is not a plain header, key/value pair, comment or blank line. */
export function scanTomlStatements(text: string): TomlStatement[] | undefined {
  const statements: TomlStatement[] = [];
  let section: string[] = [];
  let position = textStart(text);
  while (position < text.length) {
    const lineStart = position;
    position = skipBlanks(text, position);
    const char = text[position];
    if (char === undefined) break;
    if (char === "\r" || char === "\n" || char === "#") {
      position = afterLine(text, position);
      continue;
    }
    if (char === "[") {
      const array = text[position + 1] === "[";
      const open = position + (array ? 2 : 1);
      const close = findHeaderClose(text, open, array);
      const path = close < 0 ? undefined : parseTomlKeyPath(text.slice(open, close));
      if (close < 0 || !path) return undefined;
      const contentEnd = close + (array ? 2 : 1);
      const lineEnd = afterLine(text, contentEnd);
      const rest = text.slice(contentEnd, lineEnd).trim();
      if (rest !== "" && !rest.startsWith("#")) return undefined;
      statements.push({ kind: "header", start: lineStart, eolEnd: lineEnd, path, array });
      section = path;
      position = lineEnd;
      continue;
    }
    let index = position;
    while (index < text.length && text[index] !== "=") {
      const current = text[index];
      if (current === "\n") return undefined;
      if (current === '"' || current === "'") {
        const end = scanTomlValue(text, index);
        if (end < 0) return undefined;
        index = end;
      } else index += 1;
    }
    const keyPath = index < text.length ? parseTomlKeyPath(text.slice(position, index)) : undefined;
    if (!keyPath) return undefined;
    const valueStart = skipBlanks(text, index + 1);
    const valueEnd = scanTomlValue(text, valueStart);
    if (valueEnd < 0) return undefined;
    const lineEnd = afterLine(text, valueEnd);
    const rest = text.slice(valueEnd, lineEnd).trim();
    if (rest !== "" && !rest.startsWith("#")) return undefined;
    statements.push({
      kind: "pair",
      start: lineStart,
      eolEnd: lineEnd,
      keyPath,
      fullPath: [...section, ...keyPath],
      valueStart,
      valueEnd,
    });
    position = lineEnd;
  }
  return statements;
}

/**
 * Sets `table.<key>` for each value by replacing only that value's span, or adds the missing keys, then proves by
 * re-parsing that nothing but those keys changed. Undefined when that cannot be proven.
 */
export function setTomlValues(
  text: string,
  config: Record<string, unknown>,
  table: readonly string[],
  values: Record<string, unknown>,
): string | undefined {
  const statements = scanTomlStatements(text);
  if (!statements) return undefined;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const edits: TomlEdit[] = [];
  const missing: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    const hits = statements.filter((item) => item.kind === "pair" && samePath(item.fullPath ?? [], [...table, key]));
    const hit = hits[0];
    if (hits.length > 1) return undefined;
    if (hit) edits.push({ start: hit.valueStart!, end: hit.valueEnd!, text: renderTomlValue(value) });
    else missing.push(key);
  }
  if (missing.length) {
    const lines = missing.map((key) => `${tomlKey(key)} = ${renderTomlValue(values[key])}${newline}`).join("");
    const header = statements.find((item) => item.kind === "header" && !item.array && samePath(item.path ?? [], table));
    if (header) {
      const lead = text.slice(0, header.eolEnd).endsWith("\n") ? "" : newline;
      edits.push({ start: header.eolEnd, end: header.eolEnd, text: lead + lines });
    } else {
      const first = statements.find((item) => startsWithPath(item.path ?? item.fullPath ?? [], table));
      if (first?.kind === "pair") return undefined;
      const at = first ? first.start : text.length;
      const lead = at > 0 && !text.slice(0, at).endsWith("\n") ? newline : "";
      const heading = `[${table.map(tomlKey).join(".")}]`;
      edits.push({ start: at, end: at, text: `${lead}${heading}${newline}${lines}${first ? newline : ""}` });
    }
  }
  const next = applyTomlEdits(text, withMarkerRemoval(text, edits));
  const expected = structuredClone(config);
  for (const [key, value] of Object.entries(values)) {
    if (!setValueAt(expected, [...table, key], value)) return undefined;
  }
  return provesEqual(next, expected) ? next : undefined;
}

/**
 * Removes every statement at or under each path (a whole section when its header is under one), and a header whose
 * pairs were all removed, then proves by re-parsing that nothing else changed. Undefined when that cannot be proven.
 */
export function removeTomlPaths(
  text: string,
  config: Record<string, unknown>,
  paths: readonly (readonly string[])[],
): string | undefined {
  const statements = scanTomlStatements(text);
  if (!statements) return undefined;
  const under = (path: readonly string[]): boolean => paths.some((prefix) => startsWithPath(path, prefix));
  const parentOfRemoved = (path: readonly string[]): boolean =>
    paths.some((prefix) => samePath(path, prefix.slice(0, -1)));
  const edits: TomlEdit[] = [];
  // For a run of removed sections, whether a blank line stays before the run.
  let runAfterBlank: boolean | undefined;
  let index = 0;
  while (index < statements.length) {
    const header = statements[index]?.kind === "header" ? statements[index] : undefined;
    let end = header ? index + 1 : index;
    while (end < statements.length && statements[end]!.kind !== "header") end += 1;
    const pairs = statements.slice(header ? index + 1 : index, end);
    if (header && under(header.path ?? [])) {
      let stop = (pairs.at(-1) ?? header).eolEnd;
      // Blank lines after the section separate what was around it. They go when the next section goes too, or when a
      // blank line already stays before the run, so a section added straight after other content comes out exactly.
      runAfterBlank ??= followsBlankLine(text, header.start);
      const next = statements[end];
      const absorbs = (next?.kind === "header" && under(next.path ?? [])) || runAfterBlank;
      const limit = absorbs ? (next?.start ?? text.length) : stop;
      for (let blank = /^[ \t]*\r?\n/.exec(text.slice(stop)); blank; blank = /^[ \t]*\r?\n/.exec(text.slice(stop))) {
        if (stop + blank[0].length > limit) break;
        stop += blank[0].length;
      }
      edits.push({ start: header.start, end: stop, text: "" });
    } else {
      runAfterBlank = undefined;
      const removed = pairs.filter((pair) => under(pair.fullPath ?? []));
      for (const pair of removed) edits.push({ start: pair.start, end: pair.eolEnd, text: "" });
      if (
        header &&
        !header.array &&
        pairs.length &&
        removed.length === pairs.length &&
        parentOfRemoved(header.path ?? [])
      ) {
        edits.push({ start: header.start, end: header.eolEnd, text: "" });
      }
    }
    index = end;
  }
  const next = applyTomlEdits(text, withMarkerRemoval(text, edits));
  const expected = structuredClone(config);
  for (const path of paths) removeValueAt(expected, path);
  return provesEqual(next, expected, paths) ? next : undefined;
}
