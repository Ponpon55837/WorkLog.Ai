import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { open, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { allocateSessions } from "./allocation.js";
import { buildActiveBlocks } from "./blocks.js";
import {
  codexFileId,
  codexParentProbe,
  endCodexFile,
  handleCodexLine,
  linkCodexCompactions,
  linkCodexForks,
  noteThreadRead,
} from "./codex.js";
import { reduceClaudeRecords } from "./claude.js";
import { CACHE_VERSION, type UsageCacheEntry } from "./cache.js";
import { checkScanLimits } from "./errors.js";
import { extractFile, type ExtractResult } from "./extract.js";
import { isRecord, mergeMetrics, publicMetrics } from "./metrics.js";
import { isCompressedRollout, openRolloutStream } from "./rollout-stream.js";
import { createState, type ScanState } from "./state.js";
import type { ShapeReport, UsageCacheCounts, UsageReport, UsageScanOptions } from "./types.js";

const PREFIX_BYTES = 4096;
const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;
const SAFE_DISCRIMINATOR = /^[A-Za-z0-9_.:-]{1,128}$/;
const SHAPE_PATH_CAP = 200;
const SHAPE_MAX_DEPTH = 4;

async function expandPaths(paths: string[], options: UsageScanOptions): Promise<string[]> {
  const files: string[] = [];
  async function visit(path: string): Promise<void> {
    checkScanLimits(options.signal, options.deadlineMs);
    const info = await stat(path);
    if (info.isDirectory()) {
      const entries = await readdir(path, { withFileTypes: true });
      entries.sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const entry of entries) await visit(join(path, entry.name));
    } else if (path.endsWith(".jsonl") || path.endsWith(".jsonl.zst")) {
      files.push(path);
    }
  }
  for (const path of paths) {
    const info = await stat(path);
    if (info.isFile()) files.push(path);
    else await visit(path);
  }
  return files;
}

async function hashPrefix(path: string, offset: number): Promise<string> {
  const length = Math.min(PREFIX_BYTES, offset);
  const hash = createHash("sha256");
  if (length > 0) {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset - length);
      hash.update(buffer.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  }
  return hash.digest("hex");
}

async function prefixUnchanged(path: string, entry: UsageCacheEntry): Promise<boolean> {
  try {
    return (await hashPrefix(path, entry.offset)) === entry.prefixHash;
  } catch {
    return false;
  }
}

function entryFrom(
  extracted: ExtractResult,
  info: { mtimeMs: number; size: number },
  prefixHash: string,
  evidence: boolean,
): UsageCacheEntry {
  return {
    version: CACHE_VERSION,
    mtimeMs: info.mtimeMs,
    size: info.size,
    offset: extracted.offset,
    prefixHash,
    evidence,
    records: extracted.records,
    skippedLines: extracted.skippedLines,
    tail: { records: extracted.tail.records, skippedLines: extracted.tail.skippedLines },
  };
}

async function scanFile(
  state: ScanState,
  file: string,
  group: number | null,
  options: UsageScanOptions,
  counts: UsageCacheCounts,
): Promise<boolean> {
  const info = await stat(file);
  // Lines are appended, so none is newer than the file's mtime: a file last written before `since` has nothing in range.
  if (state.since !== null && info.mtimeMs < state.since) return true;
  const { cache, signal, deadlineMs } = options;
  const key = resolve(file);
  state.file = { path: file, codex: null, group, cwd: "" };
  const evidence = group !== null;
  // A compressed archive is immutable and has no usable byte offsets: it is reused only when size and mtime match.
  const compressed = isCompressedRollout(file);
  const cached = cache?.get(key);
  const entry = cached && (cached.evidence || !evidence) ? cached : undefined;
  let current: UsageCacheEntry | undefined;
  let unreadable = false;
  if (entry && entry.mtimeMs === info.mtimeMs && entry.size === info.size) {
    counts.reused += 1;
    current = entry;
  } else if (!compressed && entry && info.size >= entry.offset && (await prefixUnchanged(file, entry))) {
    const added = await extractFile(file, { start: entry.offset, signal, deadlineMs, evidence: entry.evidence });
    counts.bytesRead += added.bytesRead;
    if (added.codexLines === 0) {
      counts.appended += 1;
      const records = entry.records;
      for (const record of added.records) records.push(record);
      current = {
        ...entry,
        mtimeMs: info.mtimeMs,
        size: info.size,
        offset: added.offset,
        prefixHash: await hashPrefix(file, added.offset),
        records,
        skippedLines: entry.skippedLines + added.skippedLines,
        tail: { records: added.tail.records, skippedLines: added.tail.skippedLines },
      };
      cache?.set(key, current);
    }
  }
  if (!current) {
    // Codex lines in a file keep it out of the cache: their per-file state depends on other files.
    const full = await extractFile(file, {
      signal,
      deadlineMs,
      evidence,
      onCodexLine: (line) => handleCodexLine(state, line),
    });
    counts.parsed += 1;
    counts.bytesRead += full.bytesRead;
    state.formats.codexLines += full.codexLines;
    unreadable = full.unreadable;
    if (full.unreadable) {
      // A partly read archive must not be cached: the next scan has to try it again.
      cache?.delete(key);
      current = entryFrom(full, info, "", evidence);
    } else if (full.codexLines === 0) {
      current = entryFrom(full, info, compressed ? "" : await hashPrefix(file, full.offset), evidence);
      cache?.set(key, current);
    } else {
      cache?.delete(key);
      current = entryFrom(full, info, "", evidence);
    }
  }
  if (unreadable) state.unreadableFiles += 1;
  state.formats.claudeCodeLines += current.records.length + current.tail.records.length;
  state.skippedLines += current.skippedLines + current.tail.skippedLines;
  reduceClaudeRecords(state, current.records);
  reduceClaudeRecords(state, current.tail.records);
  endCodexFile(state, !unreadable);
  return false;
}

async function planFiles(
  paths: string[],
  options: UsageScanOptions,
): Promise<{ file: string; group: number | null }[]> {
  const plan: { file: string; group: number | null }[] = (await expandPaths(paths, options)).map((file) => ({
    file,
    group: null,
  }));
  const seen = new Set(plan.map((entry) => resolve(entry.file)));
  for (const [index, group] of (options.allocation?.groups ?? []).entries()) {
    for (const file of await expandPaths(group.paths, options)) {
      if (seen.has(resolve(file))) continue;
      seen.add(resolve(file));
      plan.push({ file, group: index });
    }
  }
  return withoutCompressedTwins(plan);
}

/** While Codex compresses a rollout, the plain file and its archive coexist: the plain one is the one counted. */
function withoutCompressedTwins<T extends { file: string }>(plan: T[]): T[] {
  const plainIds = new Set<string>();
  for (const { file } of plan) {
    const id = isCompressedRollout(file) ? null : codexFileId(file);
    if (id !== null) plainIds.add(id.toLowerCase());
  }
  return plan.filter(({ file }) => {
    if (!isCompressedRollout(file)) return true;
    const id = codexFileId(file);
    return id === null || !plainIds.has(id.toLowerCase());
  });
}

async function probeSkippedParents(
  state: ScanState,
  skipped: string[],
  options: UsageScanOptions,
  counts: UsageCacheCounts,
): Promise<void> {
  if (skipped.length === 0) return;
  const byId = new Map<string, string>();
  for (const file of skipped) {
    const id = codexFileId(file)?.toLowerCase();
    if (id !== undefined && !byId.has(id)) byId.set(id, file);
  }
  for (const fork of state.codexForks) {
    if (state.codexThreadTuples.has(fork.parent)) continue;
    const parentId = fork.parent.toLowerCase();
    const parentFile = byId.get(parentId);
    if (parentFile === undefined) continue;
    byId.delete(parentId);
    const probed = await extractFile(parentFile, {
      signal: options.signal,
      deadlineMs: options.deadlineMs,
      onCodexLine: codexParentProbe(state, fork.parent),
    });
    counts.parentProbes += 1;
    counts.parentProbeBytes += probed.bytesRead;
    if (probed.unreadable) state.unreadableParentFiles += 1;
    noteThreadRead(state, fork.parent, !probed.unreadable);
  }
}

export async function summarizeFiles(paths: string[], options: UsageScanOptions = {}): Promise<UsageReport> {
  const state = createState(options);
  const counts: UsageCacheCounts = {
    reused: 0,
    appended: 0,
    parsed: 0,
    bytesRead: 0,
    parentProbes: 0,
    parentProbeBytes: 0,
  };
  const skipped: string[] = [];
  for (const { file, group } of await planFiles(paths, options)) {
    checkScanLimits(options.signal, options.deadlineMs);
    if (await scanFile(state, file, group, options, counts)) skipped.push(file);
  }
  await probeSkippedParents(state, skipped, options, counts);
  linkCodexCompactions(state);
  linkCodexForks(state);
  const { allocation, excluded } = allocateSessions(state);
  for (const key of excluded) state.sessions.delete(key);
  if (excluded.size > 0)
    state.events = state.events.filter((event) => event.key === undefined || !excluded.has(event.key));
  const ordered = [...state.sessions.values()].sort((a, b) =>
    (a.firstTimestamp ?? "") < (b.firstTimestamp ?? "")
      ? -1
      : (a.firstTimestamp ?? "") > (b.firstTimestamp ?? "")
        ? 1
        : 0,
  );
  const sessions = ordered.map((session, index) => {
    const { key, ...rest } = session;
    const metrics = publicMetrics(rest);
    mergeMetrics(state.total, rest);
    const hash = createHash("sha256").update(key).digest("hex").slice(0, 8);
    return { label: `session-${index + 1}`, hash, ...metrics };
  });
  return {
    formats: state.formats,
    sessions,
    total: { sessions: sessions.length, ...publicMetrics(state.total) },
    skippedLines: state.skippedLines,
    unreadableFiles: state.unreadableFiles,
    unreadableParentFiles: state.unreadableParentFiles,
    codexForksUnverified: state.codexUnverifiedForks.filter((key) => !excluded.has(key)).length,
    codexTokenMismatches: state.codexTokenMismatches,
    codexTokenSourceDisagreements: state.codexTokenSourceDisagreements,
    codexForkedSessions: state.codexForkedSessions,
    codexIgnoredLines: state.codexIgnoredLines,
    codexCompactionLinked: state.codexCompactionLinked,
    codexCompactionCarryovers: state.codexCompactionCarryovers,
    codexContextOutputs: state.codexContextOutputs,
    blocks: buildActiveBlocks(state.events, state.now),
    cache: counts,
    allocation,
  };
}

function shapeKind(value: unknown): string {
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
}

function walkShape(paths: Map<string, Set<string>>, value: unknown, path: string, depth: number, hops: number): void {
  if (path !== "") {
    let kinds = paths.get(path);
    if (!kinds && paths.size < SHAPE_PATH_CAP) {
      kinds = new Set();
      paths.set(path, kinds);
    }
    kinds?.add(shapeKind(value));
  }
  if (hops > 16) return;
  if (Array.isArray(value)) {
    for (const item of value) walkShape(paths, item, `${path}[]`, depth, hops + 1);
  } else if (isRecord(value) && depth < SHAPE_MAX_DEPTH) {
    for (const key of Object.keys(value)) {
      const safe = SAFE_KEY.test(key) ? key : "(key)";
      walkShape(paths, value[key], path === "" ? safe : `${path}.${safe}`, depth + 1, hops + 1);
    }
  }
}

function shapeDiscriminator(value: unknown): string {
  if (value === undefined) return "-";
  return typeof value === "string" && SAFE_DISCRIMINATOR.test(value) ? value : "(other)";
}

export async function summarizeShapes(paths: string[]): Promise<ShapeReport> {
  const shapes = new Map<string, { count: number; paths: Map<string, Set<string>> }>();
  let skippedLines = 0;
  for (const file of await expandPaths(paths, {})) {
    const lines = createInterface({ input: openRolloutStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const text of lines) {
      if (text.trim() === "") continue;
      let line: unknown;
      try {
        line = JSON.parse(text);
      } catch {
        skippedLines += 1;
        continue;
      }
      if (!isRecord(line)) {
        skippedLines += 1;
        continue;
      }
      const key = `${shapeDiscriminator(line.type)}/${isRecord(line.payload) ? shapeDiscriminator(line.payload.type) : "-"}`;
      let entry = shapes.get(key);
      if (!entry) {
        entry = { count: 0, paths: new Map() };
        shapes.set(key, entry);
      }
      entry.count += 1;
      walkShape(entry.paths, line, "", 0, 0);
    }
  }
  return {
    skippedLines,
    shapes: [...shapes.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([key, entry]) => ({
        key,
        count: entry.count,
        paths: [...entry.paths.entries()]
          .sort((a, b) => (a[0] < b[0] ? -1 : 1))
          .map(([path, kinds]) => ({ path, types: [...kinds].sort() })),
      })),
  };
}
