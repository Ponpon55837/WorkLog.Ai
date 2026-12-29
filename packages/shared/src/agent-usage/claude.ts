import { countPath, createEvidence, type SessionEvidence } from "./allocation.js";
import { bump, bumpOperation, creditBreakdown, isRecord, TOKEN_FIELDS, touchTimestamps } from "./metrics.js";
import { safeModelId } from "./model.js";
import { dirOf, normalizePath } from "./paths.js";
import { inRange, parseTimestamp, recordUsageEvent, sessionFor, type ScanState } from "./state.js";
import { classifyTool, filePathOf, projectRootOf } from "./tools.js";
import type { ClaudeRecord, ClaudeToolResultRecord, ClaudeToolUseRecord } from "./types.js";

/** A transcript line `isClaudeLine` accepted: only its message is known to be an object. */
type ClaudeLine = Record<string, unknown> & { message: Record<string, unknown> };

function toolResultLength(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const block of content) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") total += block.text.length;
  }
  return total;
}

function isHumanTurn(line: ClaudeLine): boolean {
  if (line.isSidechain === true || line.isMeta === true) return false;
  const content = line.message.content;
  if (typeof content === "string") return true;
  return (
    Array.isArray(content) &&
    content.some((block) => isRecord(block) && block.type === "text") &&
    !content.some((block) => isRecord(block) && block.type === "tool_result")
  );
}

function positiveNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function isClaudeLine(line: Record<string, unknown>): line is ClaudeLine {
  return (line.type === "assistant" || line.type === "user") && isRecord(line.message);
}

export function extractClaudeLine(line: ClaudeLine, intern: (value: string) => string, evidence = false): ClaudeRecord {
  const message = line.message;
  const record: ClaudeRecord = {
    s: intern(typeof line.sessionId === "string" && line.sessionId !== "" ? line.sessionId : "(unknown)"),
    t: parseTimestamp(line.timestamp),
  };
  if (line.isSidechain === true) record.sc = 1;
  if (line.type === "assistant") {
    if (typeof message.id === "string") {
      record.m = message.id;
      const model = safeModelId(message.model);
      if (model !== "") record.md = model;
      const counts = message.usage;
      if (isRecord(counts)) {
        const usage = TOKEN_FIELDS.map(([, key]) => positiveNumber(counts[key])) as [number, number, number, number];
        if (usage.some((value) => value > 0)) record.u = usage;
      }
    }
    if (Array.isArray(message.content)) {
      const uses: ClaudeToolUseRecord[] = [];
      for (const block of message.content) {
        if (!isRecord(block) || block.type !== "tool_use" || typeof block.id !== "string") continue;
        const tool = classifyTool(block.name, block.input);
        const use: ClaudeToolUseRecord = { id: block.id, n: tool.name };
        if (tool.work) use.k = tool.key;
        if (evidence) {
          const raw = tool.work ? projectRootOf(block.input) : filePathOf(block.name, block.input);
          const path = raw === undefined ? null : normalizePath(raw);
          if (path !== null) {
            if (tool.work) use.r = path;
            else use.f = dirOf(path);
          }
        }
        uses.push(use);
      }
      if (uses.length > 0) record.tu = uses;
    }
    return record;
  }
  if (isHumanTurn(line)) record.h = 1;
  if (Array.isArray(message.content)) {
    const results: ClaudeToolResultRecord[] = [];
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== "tool_result") continue;
      results.push({
        id: typeof block.tool_use_id === "string" ? block.tool_use_id : null,
        length: toolResultLength(block.content),
      });
    }
    if (results.length > 0) record.tr = results;
  }
  return record;
}

function collectEvidence(state: ScanState, evidence: SessionEvidence, record: ClaudeRecord): void {
  if (record.c !== undefined) state.file.cwd = record.c;
  if (state.file.cwd !== "") bump(evidence.cwds, state.file.cwd);
  for (const use of record.tu ?? []) {
    if (use.r === undefined && use.f === undefined) continue;
    if (state.evidenceToolIds.has(use.id)) continue;
    state.evidenceToolIds.add(use.id);
    countPath(use.r === undefined ? evidence.files : evidence.roots, use.r ?? use.f);
  }
}

export function reduceClaudeRecords(state: ScanState, records: readonly ClaudeRecord[]): void {
  for (const record of records) {
    if (state.file.group !== null) {
      let evidence = state.evidence.get(record.s);
      if (!evidence) {
        evidence = createEvidence(state.file.group);
        state.evidence.set(record.s, evidence);
      }
      collectEvidence(state, evidence, record);
    }
    if (!inRange(state, record.t)) continue;
    const session = sessionFor(state, record.s);
    touchTimestamps(session, record.t);
    if (record.sc === 1) session.sidechainLines += 1;
    if (record.m !== undefined) {
      let seen = state.messageUsage.get(record.m);
      if (!seen) {
        seen = { model: "", input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
        state.messageUsage.set(record.m, seen);
        session.assistantMessages += 1;
        if (seen.model === "" && record.md !== undefined) seen.model = record.md;
        creditBreakdown(
          session,
          "claude-code",
          seen.model,
          record.t,
          { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
          1,
        );
      } else if (seen.model === "" && record.md !== undefined) seen.model = record.md;
      if (record.u) {
        const delta = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
        for (const [index, [field]] of TOKEN_FIELDS.entries()) {
          const value = record.u[index] ?? 0;
          if (value <= seen[field]) continue;
          delta[field] = value - seen[field];
          session.tokens[field] += delta[field];
          seen[field] = value;
        }
        if (TOKEN_FIELDS.some(([field]) => delta[field] > 0)) {
          creditBreakdown(session, "claude-code", seen.model, record.t, delta, 0);
          recordUsageEvent(state, "claude-code", record.t, delta, record.s);
        }
      }
    }
    for (const use of record.tu ?? []) {
      if (state.toolNames.has(use.id)) continue;
      const work = use.k !== undefined;
      state.toolNames.set(use.id, {
        name: use.n,
        work,
        mcp: work || use.n.startsWith("mcp__"),
        key: use.k,
      });
      session.toolCalls += 1;
      bump(work ? session.workIntelligenceTools : session.toolCallsByName, use.n);
      if (use.k !== undefined) bumpOperation(session, use.k, "calls", 1);
    }
    if (record.h === 1) session.turns += 1;
    for (const result of record.tr ?? []) {
      if (result.id !== null) {
        if (state.seenToolResults.has(result.id)) continue;
        state.seenToolResults.add(result.id);
      }
      const tool = result.id === null ? undefined : state.toolNames.get(result.id);
      if (!tool) session.unknownToolResultChars += result.length;
      else if (tool.mcp) {
        session.mcpToolResultChars += result.length;
        if (tool.work) {
          session.workIntelligenceToolResultChars += result.length;
          if (tool.key !== undefined) bumpOperation(session, tool.key, "resultChars", result.length);
        }
      }
    }
  }
}
