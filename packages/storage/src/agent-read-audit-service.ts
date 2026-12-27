import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  AgentReadAuditItem,
  AgentReadAuditPage,
  AgentReadReferences,
  AgentReadResponseCharsStats,
  AgentReadStats,
  AgentReadToolStats,
} from "@work-intelligence/core";
import { nowIso, sliceWholeCharacters } from "@work-intelligence/shared";
import { throughIndex } from "./database-schema.js";
import { createPageInfo } from "./pagination.js";
import { PROJECT_NAME_SQL, TRACKED_PROJECT_IDS_SQL, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import { distinctAgentClients } from "./query/loose-index-scan.js";
import { redactCallerName, storedCallerNames } from "./secret-redaction.js";
import { runImmediateTransaction, withoutBusyWait } from "./sqlite-transaction.js";

export type {
  AgentReadAuditItem,
  AgentReadAuditPage,
  AgentReadReference,
  AgentReadReferences,
  AgentReadStats,
  AgentReadToolStats,
} from "@work-intelligence/core";

export type AgentReadRecordType = "session" | "knowledge";

export const AGENT_READ_AUDIT_MAX_IDS = 50;
export const AGENT_READ_AUDIT_MAX_ROWS = 5_000;
export const AGENT_READ_AUDIT_MAX_AGE_DAYS = 30;
const PRUNE_EVERY_INSERTS = 100;
const MAX_WALK_NODES = 20_000;
const MAX_WALK_DEPTH = 10;
const REFERENCE_LIMIT = 20;
const CODE_PATTERN = /^[a-z0-9_]{1,40}$/;
const KNOWLEDGE_MATCHES = new Set(["strict", "relaxed", "none"]);
/** Stored for a missing or malformed code, so a bad caller cannot write free text. */
export const AGENT_READ_FALLBACK_ERROR_CODE = "internal_error";
/** One day; anything longer is a clock problem, not a read. */
const MAX_DURATION_MS = 86_400_000;

export interface AgentReadExtraction {
  projectId?: string;
  sessionIds: string[];
  knowledgeIds: string[];
}

export interface RecordAgentReadInput {
  tool: string;
  agentClient?: string;
  connectionId?: string;
  result?: unknown;
  projectId?: string;
  durationMs?: number;
  /** UTF-16 code units of the MCP response; a number only, never content. Anything but a non-negative integer is NULL. */
  responseChars?: number | null;
  /** A snake_case code only, never a message; a malformed code becomes internal_error. */
  errorCode?: string;
  now?: string;
}

export interface ListAgentReadsOptions {
  projectId?: string;
  agentClient?: string;
  page?: number;
  pageSize?: number;
}

export interface SummarizeAgentReadsOptions {
  projectId?: string;
  agentClient?: string;
}

interface AuditRow {
  id: string;
  created_at: string;
  tool: string;
  agent_client: string | null;
  project_id: string | null;
  project_name: string | null;
  outcome: string;
  returned_count: number;
  session_ids_json: string;
  knowledge_ids_json: string;
  omitted_session_count: number;
  omitted_knowledge_count: number;
  duration_ms: number | null;
  response_chars: number | null;
  error_code: string | null;
}

interface StatsRow {
  tool: string;
  outcome: string;
  duration_ms: number | null;
  response_chars: number | null;
  error_code: string | null;
}

interface ToolAccumulator {
  count: number;
  errorCount: number;
  durations: number[];
  responseChars: number[];
  errorCodes: Record<string, number>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function idOf(value: Record<string, unknown>): string | undefined {
  return typeof value.id === "string" && value.id.length > 0 && value.id.length <= 200 ? value.id : undefined;
}

function recordTypeOf(value: Record<string, unknown>, scoped: boolean): AgentReadRecordType | undefined {
  if (!idOf(value)) return undefined;
  if (value.type === "session" || value.type === "knowledge") return value.type;
  if (typeof value.projectId !== "string" && !scoped) return undefined;
  if ("completedAt" in value && ("verificationStatus" in value || "summary" in value)) return "session";
  if ("kind" in value && "title" in value && ("body" in value || "excerpt" in value)) return "knowledge";
  return undefined;
}

/** Reads ids only; no text from the response is kept. */
export function extractAgentReadRecords(result: unknown): AgentReadExtraction {
  const sessions = new Set<string>();
  const knowledge = new Set<string>();
  const projects = new Set<string>();
  let visited = 0;
  const scoped = isObject(result) && isObject(result.project) && typeof result.project.id === "string";
  const walk = (node: unknown, depth: number): void => {
    if (visited++ >= MAX_WALK_NODES || depth > MAX_WALK_DEPTH) return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, depth + 1);
      return;
    }
    if (!isObject(node)) return;
    const type = recordTypeOf(node, scoped);
    if (type) {
      (type === "session" ? sessions : knowledge).add(idOf(node)!);
      if (typeof node.projectId === "string") projects.add(node.projectId);
    }
    for (const child of Object.values(node)) {
      if (typeof child === "object" && child !== null) walk(child, depth + 1);
    }
  };
  if (
    isObject(result) &&
    (isObject(result.projection) || result.outcome === "session_unchanged") &&
    isObject(result.session) &&
    idOf(result.session)
  ) {
    sessions.add(idOf(result.session)!);
    if (typeof result.session.projectId === "string") projects.add(result.session.projectId);
  }
  walk(result, 0);
  let scopedProject: string | undefined;
  if (isObject(result)) {
    if (isObject(result.project) && typeof result.project.id === "string") scopedProject = result.project.id;
    else if (typeof result.projectId === "string") scopedProject = result.projectId;
  }
  const projectId = scopedProject ?? (projects.size === 1 ? [...projects][0] : undefined);
  return { projectId, sessionIds: [...sessions], knowledgeIds: [...knowledge] };
}

function outcomeOf(result: unknown): string {
  if (!isObject(result) || typeof result.outcome !== "string" || !CODE_PATTERN.test(result.outcome)) {
    return "ok";
  }
  if (result.outcome === "knowledge" && typeof result.match === "string" && KNOWLEDGE_MATCHES.has(result.match)) {
    return `knowledge_${result.match}`;
  }
  return result.outcome;
}

function notFoundReasonCodeOf(result: unknown): string | undefined {
  if (!isObject(result) || result.outcome !== "not_found") return undefined;
  return typeof result.reasonCode === "string" && CODE_PATTERN.test(result.reasonCode) ? result.reasonCode : undefined;
}

function normalizeDuration(value: number | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(Math.max(Math.round(value), 0), MAX_DURATION_MS);
}

function normalizeResponseChars(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeErrorCode(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return CODE_PATTERN.test(value) ? value : AGENT_READ_FALLBACK_ERROR_CODE;
}

function nearestRank(sorted: readonly number[], percentile: number): number {
  const rank = Math.ceil((percentile / 100) * sorted.length);
  return sorted[Math.min(Math.max(rank, 1), sorted.length) - 1]!;
}

function responseCharsStats(values: number[]): AgentReadResponseCharsStats {
  const sorted = values.sort((left, right) => left - right);
  let total = 0;
  for (const value of sorted) total += value;
  return {
    count: sorted.length,
    p50: sorted.length > 0 ? nearestRank(sorted, 50) : null,
    p95: sorted.length > 0 ? nearestRank(sorted, 95) : null,
    total,
  };
}

function toolStats(tool: string, group: ToolAccumulator): AgentReadToolStats {
  const sorted = group.durations.sort((left, right) => left - right);
  const timed = sorted.length > 0;
  return {
    tool,
    count: group.count,
    errorCount: group.errorCount,
    timedCount: sorted.length,
    p50Ms: timed ? nearestRank(sorted, 50) : null,
    p95Ms: timed ? nearestRank(sorted, 95) : null,
    maxMs: timed ? sorted[sorted.length - 1]! : null,
    responseChars: responseCharsStats(group.responseChars),
    errorCodes: group.errorCodes,
  };
}

function parseIds(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function mapRow(row: AuditRow): AgentReadAuditItem {
  return {
    id: row.id,
    at: row.created_at,
    tool: row.tool,
    ...(row.agent_client ? { agentClient: row.agent_client } : {}),
    ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.project_name ? { projectName: row.project_name } : {}),
    outcome: row.outcome,
    returnedCount: row.returned_count,
    sessionIds: parseIds(row.session_ids_json),
    knowledgeIds: parseIds(row.knowledge_ids_json),
    omittedSessionCount: row.omitted_session_count,
    omittedKnowledgeCount: row.omitted_knowledge_count,
    ...(row.duration_ms !== null && row.duration_ms !== undefined ? { durationMs: row.duration_ms } : {}),
    ...(row.response_chars !== null && row.response_chars !== undefined ? { responseChars: row.response_chars } : {}),
    ...(row.error_code ? { errorCode: row.error_code } : {}),
  };
}

/** Stores ids, counts, tool names, client name, durations and error codes only: never queries, paths, text or messages. */
export class AgentReadAuditService {
  private insertsSincePrune = 0;

  public constructor(private readonly db: DatabaseSync) {}

  /** Never throws: the audit must not break or slow the read. */
  public record(input: RecordAgentReadInput): void {
    try {
      const errorCode = normalizeErrorCode(input.errorCode);
      const outcome = errorCode ? "error" : outcomeOf(input.result);
      const skipped = outcome === "skipped" || outcome.endsWith("_skipped");
      const extraction: AgentReadExtraction =
        skipped || errorCode ? { sessionIds: [], knowledgeIds: [] } : extractAgentReadRecords(input.result);
      const projectId = skipped ? undefined : (input.projectId ?? extraction.projectId);
      const storedCode = errorCode ?? notFoundReasonCodeOf(input.result);
      const sessionIds = extraction.sessionIds.slice(0, AGENT_READ_AUDIT_MAX_IDS);
      const knowledgeIds = extraction.knowledgeIds.slice(0, AGENT_READ_AUDIT_MAX_IDS);
      const auditId = randomUUID();
      this.withoutLockWait(() =>
        runImmediateTransaction(this.db, () => {
          this.db
            .prepare(
              `INSERT INTO agent_read_audit
             (id, created_at, tool, agent_client, connection_id, project_id, outcome, returned_count,
              session_ids_json, knowledge_ids_json, omitted_session_count, omitted_knowledge_count,
              duration_ms, error_code, response_chars)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              auditId,
              input.now ?? nowIso(),
              sliceWholeCharacters(input.tool, 0, 100),
              redactCallerName(input.agentClient)?.value ?? null,
              input.connectionId ? sliceWholeCharacters(input.connectionId, 0, 100) : null,
              projectId ?? null,
              outcome,
              extraction.sessionIds.length + extraction.knowledgeIds.length,
              JSON.stringify(sessionIds),
              JSON.stringify(knowledgeIds),
              extraction.sessionIds.length - sessionIds.length,
              extraction.knowledgeIds.length - knowledgeIds.length,
              normalizeDuration(input.durationMs),
              storedCode ?? null,
              normalizeResponseChars(input.responseChars),
            );
          if (sessionIds.length + knowledgeIds.length > 0) {
            const insertRecord = this.db.prepare(
              "INSERT OR IGNORE INTO agent_read_audit_records (audit_id, record_type, record_id) VALUES (?, ?, ?)",
            );
            for (const id of sessionIds) insertRecord.run(auditId, "session", id);
            for (const id of knowledgeIds) insertRecord.run(auditId, "knowledge", id);
          }
          if (this.insertsSincePrune++ % PRUNE_EVERY_INSERTS === 0) {
            this.prune(input.now);
          }
        }),
      );
    } catch {
      // Audit is best effort.
    }
  }

  public listRecent(options: ListAgentReadsOptions = {}): AgentReadAuditPage {
    const { where, parameters, walk } = this.filterClause(options);
    const pageInfo = createPageInfo(options.page, options.pageSize, this.countShown(options), 100);
    const rows = this.db
      .prepare(
        `SELECT a.*, ${PROJECT_NAME_SQL("a")} AS project_name FROM ${walk} WHERE ${where}
         ORDER BY a.created_at DESC, a.rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(...parameters, pageInfo.pageSize, (pageInfo.page - 1) * pageInfo.pageSize) as unknown as AuditRow[];
    return { items: rows.map(mapRow), pageInfo, agents: distinctAgentClients(this.db, "agentReads") };
  }

  public summarize(options: SummarizeAgentReadsOptions = {}): AgentReadStats {
    const { where, parameters, walk } = this.filterClause(options);
    const rows = this.db
      .prepare(
        `SELECT a.tool, a.outcome, a.duration_ms, a.response_chars, a.error_code
         FROM ${walk} WHERE ${where}
         ORDER BY a.created_at DESC LIMIT ?`,
      )
      .all(...parameters, AGENT_READ_AUDIT_MAX_ROWS) as unknown as StatsRow[];
    const groups = new Map<string, ToolAccumulator>();
    for (const row of rows) {
      let group = groups.get(row.tool);
      if (!group) {
        group = { count: 0, errorCount: 0, durations: [], responseChars: [], errorCodes: {} };
        groups.set(row.tool, group);
      }
      group.count += 1;
      if (row.duration_ms !== null) group.durations.push(row.duration_ms);
      if (row.response_chars !== null) group.responseChars.push(row.response_chars);
      if (row.outcome === "error") group.errorCount += 1;
      if (row.error_code) group.errorCodes[row.error_code] = (group.errorCodes[row.error_code] ?? 0) + 1;
    }
    const tools = [...groups].map(([tool, group]) => toolStats(tool, group));
    tools.sort(
      (left, right) =>
        (right.p95Ms ?? -1) - (left.p95Ms ?? -1) || right.count - left.count || left.tool.localeCompare(right.tool),
    );
    return { tools };
  }

  public forRecord(type: AgentReadRecordType, recordId: string, limit = REFERENCE_LIMIT): AgentReadReferences {
    const total = (
      this.db
        .prepare("SELECT COUNT(*) AS count FROM agent_read_audit_records WHERE record_type = ? AND record_id = ?")
        .get(type, recordId) as { count: number }
    ).count;
    const rows = this.db
      .prepare(
        `SELECT a.created_at, a.tool, a.agent_client
         FROM agent_read_audit_records r JOIN agent_read_audit a ON a.id = r.audit_id
         WHERE r.record_type = ? AND r.record_id = ?
         ORDER BY a.created_at DESC, a.rowid DESC LIMIT ?`,
      )
      .all(type, recordId, Math.min(Math.max(Math.trunc(limit), 1), 100)) as unknown as Array<{
      created_at: string;
      tool: string;
      agent_client: string | null;
    }>;
    return {
      total,
      items: rows.map((row) => ({
        at: row.created_at,
        tool: row.tool,
        ...(row.agent_client ? { agentClient: row.agent_client } : {}),
      })),
    };
  }

  public prune(now: string = nowIso()): void {
    const cutoff = new Date(Date.parse(now) - AGENT_READ_AUDIT_MAX_AGE_DAYS * 86_400_000).toISOString();
    runImmediateTransaction(this.db, () =>
      this.db
        .prepare(
          `DELETE FROM agent_read_audit WHERE created_at < ?
            OR id IN (SELECT id FROM agent_read_audit ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)`,
        )
        .run(cutoff, AGENT_READ_AUDIT_MAX_ROWS),
    );
  }

  private withoutLockWait(operation: () => void): void {
    if (this.db.isTransaction) return operation();
    withoutBusyWait(this.db, operation);
  }

  /**
   * |{shown reads}| = sum of |index range(project, Agent name)| over the tracked projects and "no project": a read names
   * one project or none, so the ranges are disjoint. Cost: a seek per range and the entries counted; a paused project's
   * reads are never reached. `LIMIT -1` keeps the scope one table and `+scope.x` leaves no key to seek it by, so it can
   * only be the outer loop.
   */
  private countShown({ projectId, agentClient }: SummarizeAgentReadsOptions): number {
    const names = agentClient ? storedCallerNames(agentClient) : [];
    const projects = projectId
      ? `${TRACKED_PROJECT_IDS_SQL} AND p.id = ?`
      : `${TRACKED_PROJECT_IDS_SQL} UNION ALL SELECT NULL`;
    const agents = names.length > 0 ? names.map(() => "SELECT ? AS name").join(" UNION ALL ") : "SELECT NULL AS name";
    const index = names.length > 0 ? "idx_agent_read_audit_client_project" : "idx_agent_read_audit_project";
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM ${throughIndex(index, "a")}
         JOIN (SELECT project.id, agent.name FROM (${projects}) project CROSS JOIN (${agents}) agent LIMIT -1) scope
           ON a.project_id IS +scope.id ${names.length > 0 ? "AND a.agent_client = +scope.name" : ""}`,
      )
      .get(...(projectId ? [projectId] : []), ...names) as { count: number };
    return row.count;
  }

  /**
   * The filter and the index a newest-first list walks: one project's rows through the project index, otherwise the
   * time index. Reads of untracked projects stay hidden in every listing.
   */
  private filterClause(options: SummarizeAgentReadsOptions): { where: string; parameters: string[]; walk: string } {
    const clauses = [`(a.project_id IS NULL OR ${TRACKED_PROJECT_SQL("a")})`];
    const parameters: string[] = [];
    if (options.projectId) {
      clauses.push("a.project_id = ?");
      parameters.push(options.projectId);
    }
    if (options.agentClient) {
      const names = storedCallerNames(options.agentClient);
      clauses.push(`a.agent_client IN (${names.map(() => "?").join(", ")})`);
      parameters.push(...names);
    }
    const walk = throughIndex(options.projectId ? "idx_agent_read_audit_project" : "idx_agent_read_audit_created", "a");
    return { where: clauses.join(" AND "), parameters, walk };
  }
}
