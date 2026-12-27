import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { KNOWLEDGE_CONVENTION_LIMIT } from "@work-intelligence/core";
import { storedKnowledgeSnapshotSchema } from "@work-intelligence/schema";
import { nowIso } from "@work-intelligence/shared";
import { advancedAtSql, rankSql, rankSuccessor } from "./version-rank.js";
import type {
  ProjectDataRow,
  ProjectDataValue,
  AgentReviewLaterSession,
  FinalizeSessionInput,
  KnowledgeAuditAction,
  KnowledgeAuditRecord,
  KnowledgeConventionActor,
  KnowledgeConventionWithdrawalReason,
  KnowledgeEvidence,
  KnowledgeFeedbackCounts,
  KnowledgeFeedbackKind,
  KnowledgeHistoryQuery,
  KnowledgeHistoryResult,
  KnowledgeQuery,
  KnowledgeQueryResult,
  KnowledgeCursorQuery,
  KnowledgeCursorResult,
  KnowledgeRecord,
  KnowledgeReview,
  KnowledgeSkippedResult,
  KnowledgeStaleness,
  KnowledgeVerdictRefusal,
  KnowledgeVerdictRefusedResult,
  KnowledgeWarningCode,
  PolicyDecision,
  ProjectRecord,
  RecordedKnowledgeResult,
  RecordKnowledgeInput,
  RecordKnowledgeResult,
  SetKnowledgeConventionResult,
  UpdatedKnowledgeResult,
  KnowledgeFeedbackWarningCode,
  UpdateKnowledgeInput,
  UpdateKnowledgeResult,
} from "@work-intelligence/core";
import {
  chargeAppliesTo,
  classifyAppliesTo,
  createAppliesToBudget,
  hasAppliesToSql,
  MAX_STORED_CHANGED_FILES_JSON_BYTES,
  normalizedAppliesTo,
  type AppliesToBudget,
} from "./applies-to-match.js";
import { DataRevisionCache } from "./data-revision-cache.js";
import {
  appliesToBreadthOf,
  BREADTH_SCAN_LIMIT,
  breadthWindowOf,
  broadAppliesToWarning,
  FOCUSED_SESSION_SQL,
  isBroadAppliesTo,
  scanAppliesToBreadth,
  touchedInWindow,
  type BreadthWindow,
} from "./knowledge-breadth.js";
import { codedWarnings, type CodedWarning } from "./coded-warnings.js";
import { directFlags, knowledgeTextRows, mentionSetOf, type KnowledgeText } from "./knowledge-mentions.js";
import { LaterChangeIndex, stalenessUnitLimits, type PatternCoverage } from "./later-change-index.js";
import { ReadScope } from "./read-scope.js";
import type { PathContext } from "./search-text.js";
import {
  runAfterImmediateTransaction,
  runImmediateTransaction as runImmediateSqlTransaction,
} from "./sqlite-transaction.js";
import { readAuditPage, readChangesPage, readFeedbackPage, readHistoryCursorPage } from "./knowledge-history-pages.js";
import { keysetScope } from "./query/keyset.js";
import { cleanList, knowledgeColumns, parseJson, toKnowledge, withKnowledgeDefaults } from "./session-record-codecs.js";
import type { KnowledgeRow } from "./session-record-codecs.js";
import { combineRedactionSummaries, redactFields, redactText } from "./secret-redaction.js";
import { redactStoredCopy } from "./stored-json-shapes.js";
import { readKnowledgeRevision } from "./agent-decision-order.js";
import { judgeDirectWrite, personStanding, recordDirectVerdict, type VerdictId } from "./agent-verdicts.js";
import { isLiveFeedback, LIVE_FEEDBACK_SQL } from "./query/validity.js";
import { throughIndex } from "./database-schema.js";
import {
  byIdList,
  idListJson,
  PROJECT_NAME_SQL,
  perTrackedProject,
  perTrackedProjectRow,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";
import { projectAsAsked, refusal } from "./policy-helper.js";
import { writeFor } from "./observation-stamp.js";
import { keptCopy } from "./stored-value-limits.js";

export interface KnowledgeFeedbackResult {
  warnings: string[];
  /** The id and the code of each warning, in the order of `warnings`. */
  warningItems: Array<{ id: string; code: KnowledgeFeedbackWarningCode }>;
  counts?: KnowledgeFeedbackCounts;
}

export interface WithdrawnConfirmation {
  knowledge: KnowledgeRecord;
  withdrawn: boolean;
}

export interface KnowledgeServiceDependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
  getProjectById(projectId: string): ProjectRecord | undefined;
  searchKnowledge(options: KnowledgeQuery): KnowledgeQueryResult | KnowledgeSkippedResult;
  searchKnowledgeByCursor(options: KnowledgeCursorQuery): KnowledgeCursorQueryResult;
}

export type KnowledgeCursorQueryResult =
  KnowledgeCursorResult | KnowledgeSkippedResult | { outcome: "invalid_cursor"; reason: string };

type StalenessSubject = Pick<
  KnowledgeRecord,
  "id" | "projectId" | "appliesTo" | "createdAt" | "lastConfirmedAt" | "lastConfirmedSessionId" | "sessionId"
>;

export type InDoubtKnowledge = StalenessSubject &
  Pick<KnowledgeRecord, "projectName" | "title" | "updatedAt" | "review" | "possiblyStale">;

export interface InDoubtResult {
  items: InDoubtKnowledge[];
  available: number;
  /** Knowledge whose staleness was not computed: the comparison budget ran out. */
  unchecked: number;
}

type InDoubtRow = Pick<
  KnowledgeRow,
  | "id"
  | "project_id"
  | "project_name"
  | "session_id"
  | "title"
  | "created_at"
  | "updated_at"
  | "applies_to_json"
  | "last_confirmed_at"
  | "last_confirmed_session_id"
  | "review_json"
>;

interface ItemPatterns {
  patterns: string[];
}

interface StalenessSignals {
  possiblyStale?: KnowledgeStaleness;
  broadChangesSince?: number;
}

interface LaterChanges {
  coverage: PatternCoverage[];
  touched: Set<number>;
}

interface LaterSplit {
  focused: number[];
  direct: ReadonlySet<number>;
}

interface EvidenceRow {
  knowledge_id: string;
  confirmed: number;
  contradicted: number;
  last_confirmed_at: string | null;
  last_contradicted_at: string | null;
}

interface AppliedKnowledgeRow {
  session_id: string;
  knowledge_id: string;
}

interface FeedbackTargetRow extends KnowledgeRow {
  reported_applied: number;
  reported_contradicted: number;
}

function inDoubtColumns(projectName: string): string {
  return `k.id, k.project_id, ${projectName} AS project_name, k.session_id, k.title, k.created_at, k.updated_at,
  k.applies_to_json, k.last_confirmed_at, k.last_confirmed_session_id, k.review_json`;
}

const IN_DOUBT_COLUMNS = inDoubtColumns(PROJECT_NAME_SQL("k"));
/** The active Knowledge of every tracked project, one seek of the project-and-status index per project. */
const ACTIVE_TRACKED_FROM = `${perTrackedProject("idx_knowledge_project_status_updated_walk", "k")} AND k.status = 'active'`;
/** One Knowledge item by its key, with its project's name; the project is checked by the caller. */
const KNOWLEDGE_IN_PROJECT_SQL = `SELECT ${knowledgeColumns("k")}, ${PROJECT_NAME_SQL("k")} AS project_name
  FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")} WHERE k.id = ? AND k.project_id = ?`;
/** An active Knowledge item replacing `k`, found through the index of replacements by what they replace. */
const ACTIVE_SUCCESSOR_SQL = (alias: string) => `SELECT 1 FROM ${throughIndex("idx_knowledge_supersedes", "successor")}
  WHERE successor.supersedes_id = ${alias}.id AND successor.status = 'active'`;

export const CONVENTION_WITHDRAWN_WARNING =
  "This Knowledge was a user-confirmed project convention and this change withdrew it. Tell the user; they can confirm it again in the Web UI.";

/**
 * `later(id)`: the transitive successors of `@knowledgeId` in `@projectId`, nearest first. `UNION` walks each row
 * once, so a cycle ends; O(rows of the chain) index probes.
 */
const SUCCESSORS_CTE = `WITH RECURSIVE later(id) AS (
  SELECT k.id FROM ${throughIndex("idx_knowledge_supersedes", "k")}
    WHERE k.supersedes_id = @knowledgeId AND k.project_id = @projectId
  UNION
  SELECT k.id FROM later CROSS JOIN ${throughIndex("idx_knowledge_supersedes", "k")} ON k.supersedes_id = later.id
    WHERE k.project_id = @projectId
)`;

/** What the supersede rule reads of a Knowledge row. */
export interface ChainRow {
  id: string;
  projectId: string;
  status: string;
  supersedesId: string | null;
}

const CHAIN_COLUMNS = "k.id, k.project_id AS projectId, k.status, k.supersedes_id AS supersedesId";

/**
 * The one supersede rule, for a write as planned or as stored: every active item that an active item outside any cycle
 * reaches along `supersedes_id` is superseded, so one version of a rule stays active. `planned` is laid over the stored
 * rows, and only the chains of `writtenIds` are walked: level by level over the primary key and
 * idx_knowledge_supersedes, O(rows of those chains) with one query per level.
 */
export function supersededKnowledge(
  db: DatabaseSync,
  writtenIds: readonly string[],
  planned: ReadonlyMap<string, ChainRow> = new Map(),
): string[] {
  if (writtenIds.length === 0) return [];
  const byId = db.prepare(`SELECT ${CHAIN_COLUMNS} FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")}
    ON k.id = ids.value`);
  const bySuperseded = db.prepare(`SELECT ${CHAIN_COLUMNS} FROM json_each(?) ids
    CROSS JOIN ${throughIndex("idx_knowledge_supersedes", "k")} ON k.supersedes_id = ids.value`);
  const chain = new Map<string, ChainRow>(planned);
  const load = (ids: string[]) => {
    const missing = ids.filter((id) => !chain.has(id));
    if (missing.length === 0) return;
    for (const row of byId.all(JSON.stringify(missing)) as unknown as ChainRow[]) chain.set(row.id, row);
  };
  const plannedSuccessors = new Map<string, ChainRow[]>();
  for (const row of planned.values()) {
    if (row.supersedesId === null) continue;
    const list = plannedSuccessors.get(row.supersedesId);
    if (list) list.push(row);
    else plannedSuccessors.set(row.supersedesId, [row]);
  }
  const previous = (id: string): string | undefined => {
    const row = chain.get(id)!;
    const earlier = row.supersedesId === null ? undefined : chain.get(row.supersedesId);
    return earlier?.projectId === row.projectId ? earlier.id : undefined;
  };

  load([...writtenIds]);
  const later = new Set(writtenIds.filter((id) => chain.has(id)));
  for (let level = [...later]; level.length > 0;) {
    const successors = [
      ...level.flatMap((id) => plannedSuccessors.get(id) ?? []),
      ...(bySuperseded.all(JSON.stringify(level)) as unknown as ChainRow[]).filter((row) => !planned.has(row.id)),
    ];
    level = [];
    for (const row of successors) {
      if (later.has(row.id) || row.projectId !== chain.get(row.supersedesId!)!.projectId) continue;
      if (!chain.has(row.id)) chain.set(row.id, row);
      later.add(row.id);
      level.push(row.id);
    }
  }
  const heads = [...later].filter((id) => chain.get(id)!.status === "active");
  const reached = new Set(heads);
  for (let level = heads; level.length > 0;) {
    const earlier = level.flatMap((id) => chain.get(id)!.supersedesId ?? []);
    load(earlier);
    level = [...new Set(earlier)].filter((id) => chain.has(id) && !reached.has(id));
    for (const id of level) reached.add(id);
  }

  // Nothing says which version of a cycle replaced which, so a head on one archives nothing.
  const cyclic = new Set<string>();
  const checked = new Set<string>();
  for (const start of chain.keys()) {
    const path = new Map<string, number>();
    let id: string | undefined = start;
    for (; id !== undefined && !checked.has(id) && !path.has(id); id = previous(id)) path.set(id, path.size);
    const loop = id === undefined ? undefined : path.get(id);
    for (const [member, position] of path) {
      checked.add(member);
      if (loop !== undefined && position >= loop) cyclic.add(member);
    }
  }
  const behind = new Set<string>();
  for (const head of heads) {
    if (cyclic.has(head)) continue;
    for (let id = previous(head); id !== undefined && !behind.has(id); id = previous(id)) behind.add(id);
  }
  return [...behind].filter((id) => chain.get(id)!.status === "active").sort();
}

/**
 * Archives superseded items: each loses its convention mark and gets an audit row. `now` is the time of the user's or
 * Agent's action behind it. Without one the archive is automatic and dated by its row alone (`rankSuccessor`): dated by
 * this machine's clock it would outrank, on the other machine, an edit made after the archived text.
 */
export function archiveKnowledge(
  db: DatabaseSync,
  ids: readonly string[],
  now?: string,
  /** The Agent verdict that archives one of them, whose audit row takes its ID. */
  verdict?: { id: VerdictId; knowledgeId: string },
): { conventionsWithdrawn: number } {
  let conventionsWithdrawn = 0;
  for (const id of ids) {
    const row = knowledgeRowById(db, id)!;
    const at = now ?? rankSuccessor("knowledge", row);
    const before = toKnowledge(row);
    const after: KnowledgeRecord = { ...before, status: "archived" };
    const conventionWithdrawn = withdrawConvention(after, "superseded", "system", at);
    if (conventionWithdrawn) conventionsWithdrawn += 1;
    const written = db
      .prepare(
        `UPDATE knowledge SET status = 'archived', updated_at = ${advancedAtSql("knowledge", "@now")},
           convention_confirmed_at = ?, convention_withdrawal_json = ?
         WHERE id = ? RETURNING updated_at`,
      )
      .get(
        { now: at },
        after.conventionConfirmedAt ?? null,
        after.conventionWithdrawal ? JSON.stringify(after.conventionWithdrawal) : null,
        before.id,
      ) as { updated_at: string };
    after.updatedAt = written.updated_at;
    insertKnowledgeAuditRow(db, {
      ...(verdict?.knowledgeId === id ? { id: verdict.id } : {}),
      knowledge: after,
      before,
      action: "archived",
      changedFields: ["status", ...(conventionWithdrawn ? ["convention"] : [])],
      occurredAt: at,
    });
  }
  return { conventionsWithdrawn };
}

function withdrawConvention(
  record: KnowledgeRecord,
  reason: KnowledgeConventionWithdrawalReason,
  by: KnowledgeConventionActor,
  at: string,
): boolean {
  if (!record.conventionConfirmedAt) return false;
  delete record.conventionConfirmedAt;
  record.conventionWithdrawal = { at, by, reason };
  return true;
}

/** The Agent verdict a write carries, whose ID its audit row takes; `direct` when the write itself is the verdict. */
interface JudgedWrite {
  verdictId?: VerdictId;
  direct?: true;
}

const VERDICT_FIXES: Record<KnowledgeVerdictRefusal, string> = {
  review_needed:
    "A person confirmed this Knowledge, so nothing was written. Read it with work_get_knowledge_history (view current), then send the same call with review { seen, reason }: seen from that read, reason the evidence.",
  read_again:
    "The Knowledge changed after the read seen came from, so nothing was written. Read it again with work_get_knowledge_history (view current) and send its seen.",
  person_only:
    "A person confirmed this Knowledge, so nothing was written. Its title and body are theirs: replace it with work_record_knowledge (supersedesId and review), or archive or confirm it with review. Restoring is the person's, in Web.",
  overturned_by_person: "A person reversed an Agent's verdict on this Knowledge, so nothing was written. Ask them.",
};

function refusedVerdict(judged: {
  refusal: KnowledgeVerdictRefusal;
  knowledgeId: string;
}): KnowledgeVerdictRefusedResult {
  return {
    outcome: "rejected",
    reason: judged.refusal,
    knowledgeId: judged.knowledgeId,
    fix: VERDICT_FIXES[judged.refusal],
  };
}

/**
 * Whether a write changes what a person confirmed or takes as their convention: the title or the body. A value sent as it
 * stands is no change, and tags, references, paths and kind say where the text applies, not what it says.
 */
function textEdited(before: Pick<KnowledgeRecord, "title" | "body">, after: Pick<KnowledgeRecord, "title" | "body">) {
  return before.title !== after.title || before.body !== after.body;
}

/** A confirmation recorded for a Session that finished before the Knowledge existed does not move the baseline back. */
function stalenessSince(knowledge: StalenessSubject): string {
  return knowledge.lastConfirmedAt && knowledge.lastConfirmedAt > knowledge.createdAt
    ? knowledge.lastConfirmedAt
    : knowledge.createdAt;
}

function itemPatterns(knowledge: StalenessSubject, contexts: PathContext[], budget: AppliesToBudget): ItemPatterns {
  const patterns = [
    ...new Set(normalizedAppliesTo(knowledge.appliesTo, contexts, budget).map((entry) => entry.pattern)),
  ];
  return { patterns };
}

function lowerBound(values: Int32Array, target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle]! >= target) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

function laterChanges(
  knowledge: StalenessSubject,
  patterns: readonly string[],
  later: LaterChangeIndex,
  budget: AppliesToBudget,
): LaterChanges | undefined {
  const start = later.firstAfter(stalenessSince(knowledge));
  const coverage: PatternCoverage[] = [];
  for (const pattern of patterns) {
    const covered = later.coverage(pattern, budget);
    if (!covered) return undefined;
    coverage.push(covered);
  }
  const touched = new Set<number>();
  for (const { sessions } of coverage) {
    const from = lowerBound(sessions, start);
    if (!chargeAppliesTo(budget, sessions.length - from + 1)) return undefined;
    for (let at = from; at < sessions.length; at += 1) {
      touched.add(sessions[at]!);
    }
  }
  for (const id of [knowledge.sessionId, knowledge.lastConfirmedSessionId]) {
    const excludedIndex = id ? later.indexOfSession(id) : undefined;
    if (excludedIndex !== undefined) touched.delete(excludedIndex);
  }
  return { coverage, touched };
}

function coveredPaths(
  later: LaterChangeIndex,
  sessionIndex: number,
  coverage: readonly PatternCoverage[],
  budget: AppliesToBudget,
): string[] | undefined {
  const session = later.sessions[sessionIndex]!;
  if (!chargeAppliesTo(budget, session.files.length * coverage.length + 1)) return undefined;
  return session.files.filter((_, index) => {
    const pathId = session.pathIds[index]!;
    return pathId >= 0 && coverage.some(({ paths: covered }) => covered.has(pathId));
  });
}

function coveredBy(coverage: readonly PatternCoverage[]): (pathId: number) => boolean {
  return (pathId) => coverage.some(({ paths }) => paths.has(pathId));
}

/** Labels only: `undefined` when the budget ran out, and it never changes what is flagged. */
function splitLaterSessions(
  { coverage, touched }: LaterChanges,
  patterns: readonly string[],
  text: KnowledgeText,
  later: LaterChangeIndex,
  contexts: PathContext[],
  budget: AppliesToBudget,
): LaterSplit | undefined {
  const isCovered = coveredBy(coverage);
  const focused = [...touched].filter((sessionIndex) => !later.isBroad(sessionIndex));
  const focusedPaths = new Set<number>();
  for (const sessionIndex of focused) {
    const { pathIds } = later.sessions[sessionIndex]!;
    if (!chargeAppliesTo(budget, pathIds.length * coverage.length + 1)) return undefined;
    for (const pathId of pathIds) if (pathId >= 0 && isCovered(pathId)) focusedPaths.add(pathId);
  }
  const plain: string[] = [];
  for (const pattern of patterns) {
    const isGlob = classifyAppliesTo(pattern, budget);
    if (isGlob === undefined || !chargeAppliesTo(budget, pattern.length + 1)) return undefined;
    if (!isGlob) plain.push(pattern);
  }
  const mentions = mentionSetOf(text, plain, contexts, budget);
  if (!mentions) return undefined;
  const pathIds = [...focusedPaths];
  const flags = directFlags(
    mentions,
    pathIds.map((pathId) => later.pathOf(pathId)),
    true,
    budget,
  );
  if (!flags) return undefined;
  const directPaths = new Set(pathIds.filter((_, index) => flags[index]));
  const direct = new Set<number>();
  for (const sessionIndex of focused) {
    if (later.sessions[sessionIndex]!.pathIds.some((pathId) => directPaths.has(pathId))) direct.add(sessionIndex);
  }
  return { focused, direct };
}

/** "unchecked" when the budget ran out: a partial comparison can neither prove nor rule out staleness. */
function knowledgeStaleness(
  knowledge: StalenessSubject,
  { patterns }: ItemPatterns,
  later: LaterChangeIndex,
  window: BreadthWindow,
  budget: AppliesToBudget,
): StalenessSignals | "unchecked" | undefined {
  if (budget.exhausted) {
    return "unchecked";
  }
  if (patterns.length === 0) {
    return undefined;
  }
  const changes = laterChanges(knowledge, patterns, later, budget);
  if (!changes) return "unchecked";
  const { coverage, touched } = changes;
  let broadSessions = 0;
  let focusedTouched = 0;
  let firstIndex = Number.POSITIVE_INFINITY;
  for (const sessionIndex of touched) {
    if (later.isBroad(sessionIndex)) {
      broadSessions += 1;
    } else {
      focusedTouched += 1;
      if (sessionIndex < firstIndex) {
        firstIndex = sessionIndex;
      }
    }
  }
  const broadChangesSince = broadSessions > 0 ? { broadChangesSince: broadSessions } : {};
  if (focusedTouched === 0) {
    return broadSessions > 0 ? broadChangesSince : undefined;
  }
  const session = later.sessions[firstIndex]!;
  const paths = coveredPaths(later, firstIndex, coverage, budget);
  if (!paths) return "unchecked";
  const windowTouched = touchedInWindow(later, coverage, window, budget);
  if (windowTouched === undefined) return "unchecked";
  const appliesToBreadth = appliesToBreadthOf(windowTouched, window.sessions);
  return {
    possiblyStale: {
      sessionId: session.id,
      sessionTitle: session.title,
      completedAt: session.completedAt,
      paths: paths.slice(0, 5),
      sessionCount: focusedTouched,
      reason: isBroadAppliesTo(windowTouched, window.sessions) ? "broad_applies_to" : "applies_to_changed",
      ...(appliesToBreadth ? { appliesToBreadth } : {}),
    },
    ...broadChangesSince,
  };
}

function toInDoubtCandidate(row: InDoubtRow): InDoubtKnowledge {
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name ?? undefined,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    appliesTo: parseJson<string[]>(row.applies_to_json ?? null, []),
    ...(row.last_confirmed_at ? { lastConfirmedAt: row.last_confirmed_at } : {}),
    ...(row.last_confirmed_session_id ? { lastConfirmedSessionId: row.last_confirmed_session_id } : {}),
    ...(row.review_json
      ? { review: parseJson<KnowledgeReview>(row.review_json, { reason: "contradicted", at: "" }) }
      : {}),
  };
}

function groupByProject<T extends { projectId: string }>(items: readonly T[]): Map<string, T[]> {
  const byProject = new Map<string, T[]>();
  for (const item of items) {
    const group = byProject.get(item.projectId);
    if (group) group.push(item);
    else byProject.set(item.projectId, [item]);
  }
  return byProject;
}

function inDoubtWith(
  candidate: InDoubtKnowledge,
  staleness: StalenessSignals | "unchecked" | undefined,
): InDoubtKnowledge | undefined {
  const possiblyStale = staleness && staleness !== "unchecked" ? staleness.possiblyStale : undefined;
  if (!candidate.review && !possiblyStale) return undefined;
  return possiblyStale ? { ...candidate, possiblyStale } : candidate;
}

const STALENESS_CACHE_KEYS = 512;

const LATER_INDEXES = Symbol("later change indexes");

type LaterIndexLoader = (
  projectId: string,
  since: string,
  contexts: PathContext[],
  history: AppliesToBudget,
) => LaterChangeIndex | undefined;

interface SharedLaterIndex {
  revision: string;
  since: string;
  history: AppliesToBudget;
  index: LaterChangeIndex;
}

interface KnowledgeAuditInput {
  /** The Agent verdict behind the change (`agent-verdicts.ts`); a new ID otherwise. */
  id?: string;
  knowledge: KnowledgeRecord;
  before?: KnowledgeRecord;
  action: KnowledgeAuditAction;
  changedFields: string[];
  occurredAt: string;
}

function insertKnowledgeAuditRow(db: DatabaseSync, input: KnowledgeAuditInput): string {
  const audit: KnowledgeAuditRecord = {
    id: input.id ?? randomUUID(),
    knowledgeId: input.knowledge.id,
    projectId: input.knowledge.projectId,
    action: input.action,
    ...(input.before ? { before: input.before } : {}),
    after: input.knowledge,
    changedFields: [...new Set(input.changedFields)],
    occurredAt: input.occurredAt,
  };
  db.prepare(
    `INSERT INTO knowledge_audit (
       id, knowledge_id, project_id, action, before_json, after_json,
       changed_fields_json, occurred_at, sequence
     ) VALUES (
       @id, @knowledgeId, @projectId, @action, @before, @after,
       @changedFields, @occurredAt,
       COALESCE((SELECT MAX(sequence) FROM knowledge_audit WHERE knowledge_id = @knowledgeId), 0) + 1
     )`,
  ).run({
    id: audit.id,
    knowledgeId: audit.knowledgeId,
    projectId: audit.projectId,
    action: audit.action,
    // Each snapshot of the record is one stored field, so it is masked as one document, as export reads it; its parts
    // were masked field by field already.
    before: audit.before
      ? JSON.stringify(keptCopy(redactStoredCopy("knowledge_audit", "before_json", audit.before).value))
      : null,
    after: JSON.stringify(keptCopy(redactStoredCopy("knowledge_audit", "after_json", audit.after).value)),
    changedFields: JSON.stringify(audit.changedFields),
    occurredAt: audit.occurredAt,
  });
  return audit.id;
}

function knowledgeRowById(db: DatabaseSync, knowledgeId: string): KnowledgeRow | undefined {
  return db
    .prepare(
      `SELECT ${knowledgeColumns("k")}, p.name AS project_name FROM knowledge k JOIN projects p ON p.id = k.project_id
       WHERE k.id = ?`,
    )
    .get(knowledgeId) as KnowledgeRow | undefined;
}

const priorConfirmationSchema = storedKnowledgeSnapshotSchema.pick({
  lastConfirmedAt: true,
  lastConfirmedSessionId: true,
  review: true,
});
/** What an audit row's `before_json` says of the confirmation before the change. */
export type PriorConfirmation = Pick<KnowledgeRecord, "lastConfirmedAt" | "lastConfirmedSessionId" | "review">;

/**
 * prior(t) = the confirmation fields of t ⟺ t is a stored Knowledge snapshot in those fields; undefined otherwise.
 *
 * A file can carry any JSON here. It is read once, by this function, so the plan of an import and its writes cannot
 * read it differently; a text that is no snapshot says nothing of the state before, and the confirmation stays.
 */
function priorConfirmation(beforeJson: ProjectDataValue | undefined): PriorConfirmation | undefined {
  if (typeof beforeJson !== "string") return undefined;
  return priorConfirmationSchema.safeParse(parseJson<unknown>(beforeJson, null)).data;
}

/** Puts back the confirmation state a manual confirmation's audit row recorded before it, and audits the change. */
function revertConfirmation(
  db: DatabaseSync,
  current: KnowledgeRecord,
  before: PriorConfirmation,
  updatedAt: string,
  projectUpdatedAt = updatedAt,
): KnowledgeRecord {
  const projectId = current.projectId;
  const baselineSession = before.lastConfirmedSessionId
    ? db
        .prepare("SELECT 1 AS found FROM sessions WHERE id = ? AND project_id = ?")
        .get(before.lastConfirmedSessionId, projectId)
    : undefined;
  const next: KnowledgeRecord = { ...current };
  delete next.lastConfirmedAt;
  delete next.lastConfirmedSessionId;
  // A Session's confirmation comes back only with its Session: its time alone would read as a manual confirmation.
  if (before.lastConfirmedAt && (!before.lastConfirmedSessionId || baselineSession)) {
    next.lastConfirmedAt = before.lastConfirmedAt;
  }
  if (baselineSession) next.lastConfirmedSessionId = before.lastConfirmedSessionId;
  if (!current.review && before.review) next.review = before.review;
  const conventionWithdrawn =
    !current.review && next.review !== undefined && withdrawConvention(next, "needs_review", "system", updatedAt);
  const written = db
    .prepare(
      `UPDATE knowledge SET updated_at = ${advancedAtSql("knowledge", "@now")}, last_confirmed_at = ?,
         last_confirmed_session_id = ?, review_json = ?, convention_confirmed_at = ?, convention_withdrawal_json = ?
       WHERE id = ? AND project_id = ? RETURNING updated_at`,
    )
    .get(
      { now: updatedAt },
      next.lastConfirmedAt ?? null,
      next.lastConfirmedSessionId ?? null,
      next.review ? JSON.stringify(next.review) : null,
      next.conventionConfirmedAt ?? null,
      next.conventionWithdrawal ? JSON.stringify(next.conventionWithdrawal) : null,
      current.id,
      projectId,
    ) as { updated_at: string };
  next.updatedAt = written.updated_at;
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(projectUpdatedAt, projectId);
  insertKnowledgeAuditRow(db, {
    knowledge: next,
    before: current,
    action: "updated",
    changedFields: [
      "lastConfirmedAt",
      ...(!current.review && next.review ? ["review"] : []),
      ...(conventionWithdrawn ? ["convention"] : []),
    ],
    occurredAt: updatedAt,
  });
  return next;
}

/** The rows an import writes, by ID, with every column: laid over the stored ones. */
export interface PlannedConfirmationRows {
  knowledge: ReadonlyMap<string, ProjectDataRow>;
  feedback: ReadonlyMap<string, ProjectDataRow>;
  audit: ReadonlyMap<string, ProjectDataRow>;
}

/** The columns the withdrawn-confirmation rule reads of a Knowledge row and of a report on it. */
type ConfirmationSubject = Partial<Record<"id" | "last_confirmed_at" | "last_confirmed_session_id", ProjectDataValue>>;
type ConfirmationReport = Partial<
  Record<"id" | "knowledge_id" | "kind" | "occurred_at" | "reversed_at", ProjectDataValue>
>;

/**
 * A Knowledge row can win the newer-wins comparison while the confirmation it shows was withdrawn on the other
 * computer. Such a row goes back to its state before that confirmation, as a withdrawal does: answered here, per ID,
 * with that state, over the rows as the import will leave them.
 */
export function reversedConfirmations(
  db: DatabaseSync,
  knowledgeIds: readonly string[],
  planned: PlannedConfirmationRows,
): Array<{ id: string; before: PriorConfirmation }> {
  if (knowledgeIds.length === 0) return [];
  const ids = [...new Set(knowledgeIds)].sort();
  const json = JSON.stringify(ids);
  const byId = <T extends { id?: ProjectDataValue }>(rows: T[]) => new Map(rows.map((row) => [String(row.id), row]));
  const stored = byId(
    db
      .prepare(
        `SELECT k.id, k.last_confirmed_at, k.last_confirmed_session_id
         FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`,
      )
      .all(json) as ConfirmationSubject[],
  );
  const feedback = byId<ConfirmationReport>(
    db
      .prepare(
        `SELECT f.id, f.knowledge_id, f.kind, f.occurred_at, f.reversed_at FROM json_each(?) ids
         CROSS JOIN ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "f")} ON f.knowledge_id = ids.value`,
      )
      .all(json) as ConfirmationReport[],
  );
  for (const [id, row] of planned.feedback) feedback.set(id, row);
  const byKnowledge = new Map<string, ConfirmationReport[]>();
  for (const row of feedback.values()) {
    const list = byKnowledge.get(String(row.knowledge_id));
    if (list) list.push(row);
    else byKnowledge.set(String(row.knowledge_id), [row]);
  }
  const storedBefore = db.prepare("SELECT before_json FROM knowledge_audit WHERE id = ?");
  const beforeOf = (id: string) =>
    (planned.audit.get(id) ?? (storedBefore.get(id) as ProjectDataRow | undefined))?.before_json;

  return ids.flatMap((id) => {
    const current = planned.knowledge.get(id) ?? stored.get(id);
    if (!current || typeof current.last_confirmed_session_id === "string") return [];
    const reports = byKnowledge.get(id) ?? [];
    const withdrawn = reports
      .filter(
        (report) =>
          report.kind === "manual_confirm" &&
          !isLiveFeedback(report) &&
          report.occurred_at === current.last_confirmed_at &&
          !reports.some(
            (later) =>
              later.kind !== "contradicted" &&
              isLiveFeedback(later) &&
              String(later.occurred_at) >= String(report.occurred_at),
          ),
      )
      .map((report) => priorConfirmation(beforeOf(String(report.id))))
      .find((before) => before !== undefined);
    return withdrawn === undefined ? [] : [{ id, before: withdrawn }];
  });
}

/**
 * Puts each planned row back to its state before the withdrawn confirmation. Always automatic, so each is dated by its
 * row alone, as `archiveKnowledge` without a time; the project's own time is this machine's and never compared.
 */
export function revertConfirmations(
  db: DatabaseSync,
  reversed: ReadonlyArray<{ id: string; before: PriorConfirmation }>,
): void {
  for (const { id, before } of reversed) {
    const row = knowledgeRowById(db, id)!;
    revertConfirmation(db, toKnowledge(row), before, rankSuccessor("knowledge", row), nowIso());
  }
}

export class KnowledgeService {
  private readonly stalenessResults: DataRevisionCache<StalenessSignals | null>;
  private readonly inDoubtResults: DataRevisionCache<InDoubtResult>;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: KnowledgeServiceDependencies,
    private readonly readScope = new ReadScope(),
  ) {
    this.stalenessResults = new DataRevisionCache(db, STALENESS_CACHE_KEYS);
    this.inDoubtResults = new DataRevisionCache(db);
  }

  public applyKnowledgeFeedback(
    projectId: string,
    sessionId: string,
    completedAt: string,
    input: Pick<FinalizeSessionInput, "appliedKnowledgeIds" | "contradictedKnowledgeIds">,
  ): KnowledgeFeedbackResult {
    const warnings: string[] = [];
    const warningItems: KnowledgeFeedbackResult["warningItems"] = [];
    const warn = (id: string, code: KnowledgeFeedbackWarningCode, sentence: string) => {
      warnings.push(`${id}: ${sentence}`);
      warningItems.push({ id, code });
    };
    const contradicted = new Set(input.contradictedKnowledgeIds ?? []);
    const feedback = [
      ...[...new Set(input.appliedKnowledgeIds ?? [])]
        .filter((id) => {
          if (contradicted.has(id)) {
            warn(id, "in_both_lists", "listed as both applied and contradicted; kept as contradicted.");
            return false;
          }
          return true;
        })
        .map((id) => ({ id, applied: true })),
      ...[...contradicted].map((id) => ({ id, applied: false })),
    ];
    if (feedback.length === 0) return { warnings, warningItems };

    const rows = this.db
      .prepare(
        `SELECT ${knowledgeColumns("k")}, p.name AS project_name,
           EXISTS (SELECT 1 FROM knowledge_feedback f
                   WHERE f.knowledge_id = k.id AND f.session_id = @sessionId AND f.kind = 'applied'
                     AND ${LIVE_FEEDBACK_SQL("f")}) AS reported_applied,
           EXISTS (SELECT 1 FROM knowledge_feedback f
                   WHERE f.knowledge_id = k.id AND f.session_id = @sessionId AND f.kind = 'contradicted'
                     AND ${LIVE_FEEDBACK_SQL("f")}) AS reported_contradicted
         FROM json_each(@ids) ids
         CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = +k.project_id
         WHERE k.project_id = @projectId`,
      )
      .all({
        sessionId,
        projectId,
        ids: idListJson(feedback.map(({ id }) => id)),
      }) as unknown as FeedbackTargetRow[];
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    const counts: KnowledgeFeedbackCounts = { applied: 0, contradicted: 0 };
    for (const { id, applied } of feedback) {
      const row = rowsById.get(id);
      if (!row) {
        warn(id, applied ? "applied_not_found" : "contradicted_not_found", "Knowledge was not found in this project.");
        continue;
      }
      counts[applied ? "applied" : "contradicted"] += 1;
      if (applied ? row.reported_applied : row.reported_contradicted) continue;
      const before = toKnowledge(row);
      // A backfilled Session can predate the last confirmation: the feedback is recorded, but the baseline only moves
      // forward and an older contradiction does not put the Knowledge in doubt; on a tie the confirmation stands.
      const confirmationMoves = applied && (!before.lastConfirmedAt || completedAt > before.lastConfirmedAt);
      const reviewClears = applied && before.review !== undefined && completedAt >= before.review.at;
      const reviewMoves =
        !applied &&
        (!before.lastConfirmedAt || completedAt > before.lastConfirmedAt) &&
        (!before.review || completedAt >= before.review.at);
      const after: KnowledgeRecord = {
        ...before,
        ...(confirmationMoves ? { lastConfirmedAt: completedAt, lastConfirmedSessionId: sessionId } : {}),
        ...(reviewMoves ? { review: { reason: "contradicted" as const, sessionId, at: completedAt } } : {}),
      };
      if (reviewClears) {
        delete after.review;
      }
      const conventionWithdrawn = reviewMoves && withdrawConvention(after, "needs_review", "system", completedAt);
      // A change another machine must see needs a higher rank; a confirmation time past the old rank gives it one.
      const changed = confirmationMoves || reviewClears || reviewMoves;
      const written = this.db
        .prepare(
          `UPDATE knowledge SET updated_at = CASE
               WHEN @changed AND NOT COALESCE(@confirmedAt > ${rankSql("knowledge")}, 0)
               THEN ${advancedAtSql("knowledge", "@now")} ELSE updated_at END,
             last_confirmed_at = ?, last_confirmed_session_id = ?, review_json = ?,
             convention_confirmed_at = ?, convention_withdrawal_json = ?
           WHERE id = ? RETURNING updated_at`,
        )
        .get(
          { now: nowIso(), changed: changed ? 1 : 0, confirmedAt: after.lastConfirmedAt ?? null },
          after.lastConfirmedAt ?? null,
          after.lastConfirmedSessionId ?? null,
          after.review ? JSON.stringify(after.review) : null,
          after.conventionConfirmedAt ?? null,
          after.conventionWithdrawal ? JSON.stringify(after.conventionWithdrawal) : null,
          id,
        ) as { updated_at: string };
      after.updatedAt = written.updated_at;
      const auditId = this.insertKnowledgeAudit({
        knowledge: after,
        before,
        action: "updated",
        changedFields: [
          ...(confirmationMoves ? ["lastConfirmedAt"] : []),
          ...(reviewClears || reviewMoves ? ["review"] : []),
          ...(conventionWithdrawn ? ["convention"] : []),
        ],
        occurredAt: completedAt,
      });
      this.insertFeedback(auditId, after, applied ? "applied" : "contradicted", completedAt, sessionId);
    }
    return { warnings, warningItems, counts };
  }

  public appliedKnowledgeIdsBySessions(sessionIds: readonly string[]): Map<string, string[]> {
    const uniqueSessionIds = [...new Set(sessionIds)];
    if (uniqueSessionIds.length === 0) return new Map();

    const rows = this.db
      .prepare(
        `SELECT DISTINCT f.session_id, f.knowledge_id
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
         CROSS JOIN ${throughIndex("idx_knowledge_feedback_session_occurred", "f")} ON f.session_id = +s.id
         CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = f.knowledge_id
         WHERE s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("s")} AND f.project_id = s.project_id
           AND f.kind = 'applied' AND ${LIVE_FEEDBACK_SQL("f")} AND k.project_id = f.project_id AND k.status = 'active'
           AND NOT EXISTS (${ACTIVE_SUCCESSOR_SQL("k")})
         ORDER BY f.session_id, f.occurred_at DESC, f.knowledge_id ASC`,
      )
      .all(JSON.stringify(uniqueSessionIds)) as unknown as AppliedKnowledgeRow[];
    const knowledgeBySession = new Map<string, string[]>();
    for (const row of rows) {
      const knowledgeIds = knowledgeBySession.get(row.session_id);
      if (knowledgeIds) knowledgeIds.push(row.knowledge_id);
      else knowledgeBySession.set(row.session_id, [row.knowledge_id]);
    }
    return knowledgeBySession;
  }

  public withKnowledgeTrust(knowledge: KnowledgeRecord): KnowledgeRecord {
    return this.withKnowledgeTrustMany([knowledge])[0] ?? knowledge;
  }

  public withKnowledgeTrustMany(items: KnowledgeRecord[]): KnowledgeRecord[] {
    const evidence = this.evidenceFor(items.map((item) => item.id));
    const staleness = this.stalenessOf(groupByProject(items.filter((item) => item.appliesTo.length > 0)));
    return items.map((item) => {
      const result = staleness.get(item.id);
      const counts = evidence.get(item.id);
      return {
        ...item,
        ...(result === "unchecked" ? { stalenessUnchecked: true as const } : (result ?? {})),
        ...(counts ? { evidence: counts } : {}),
      };
    });
  }

  /** Active Knowledge of tracked projects that needs a person: a pending review, or Sessions that changed its appliesTo. */
  public inDoubt(projectId?: string): InDoubtResult {
    const limits = stalenessUnitLimits();
    return this.inDoubtResults.get(
      `${limits.history}:${limits.match}:${projectId ?? "*"}`,
      () => this.readInDoubt(projectId),
      (result) => result.unchecked === 0,
    );
  }

  public inDoubtOf(projectId: string, id: string): InDoubtKnowledge | undefined {
    const row = this.db
      .prepare(
        `SELECT ${IN_DOUBT_COLUMNS} FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")}
         WHERE k.id = ? AND k.project_id = ? AND k.status = 'active' AND ${TRACKED_PROJECT_SQL("k")}`,
      )
      .get(id, projectId) as InDoubtRow | undefined;
    if (!row) return undefined;
    const candidate = toInDoubtCandidate(row);
    const staleness =
      candidate.appliesTo.length > 0 ? this.stalenessOf(new Map([[projectId, [candidate]]])).get(id) : undefined;
    return inDoubtWith(candidate, staleness);
  }

  public laterSessionsOf(items: readonly KnowledgeRecord[], limit: number): Map<string, AgentReviewLaterSession[]> {
    const byProject = groupByProject(items.filter((item) => item.appliesTo.length > 0));
    const revision = this.readScope.active && byProject.size > 0 ? this.stalenessResults.currentRevision() : undefined;
    return this.withLaterIndexes(revision, (load) => this.compareLaterSessions(byProject, limit, load)).result;
  }

  private compareLaterSessions(
    byProject: Map<string, KnowledgeRecord[]>,
    limit: number,
    load: LaterIndexLoader,
  ): { result: Map<string, AgentReviewLaterSession[]>; complete: boolean } {
    const result = new Map<string, AgentReviewLaterSession[]>();
    const limits = stalenessUnitLimits();
    const history = createAppliesToBudget(limits.history);
    const budget = createAppliesToBudget(limits.match);
    const labelBudget = createAppliesToBudget(limits.match);
    for (const [projectId, group] of byProject) {
      const project = this.dependencies.getProjectById(projectId);
      const contexts = project ? [{ name: project.name, rootPath: project.rootPath }] : [];
      const earliest = group.map(stalenessSince).reduce((min, since) => (since < min ? since : min));
      const later = load(projectId, earliest, contexts, history);
      if (!later) continue;
      const prepared = group.map((item) => itemPatterns(item, contexts, budget));
      later.expect(new Set(prepared.flatMap(({ patterns }) => patterns)).size);
      group.forEach((item, index) => {
        const { patterns } = prepared[index]!;
        if (budget.exhausted || patterns.length === 0) return;
        const changes = laterChanges(item, patterns, later, budget);
        if (!changes) return;
        const newest = [...changes.touched]
          .filter((at) => !later.isBroad(at))
          .sort((left, right) => right - left)
          .slice(0, limit);
        const sessions: AgentReviewLaterSession[] = [];
        for (const at of newest) {
          const paths = coveredPaths(later, at, changes.coverage, budget);
          if (!paths) return;
          const session = later.sessions[at]!;
          sessions.push({
            id: session.id,
            title: session.title,
            completedAt: session.completedAt,
            paths: paths.slice(0, 5),
          });
        }
        const split = splitLaterSessions(changes, patterns, item, later, contexts, labelBudget);
        if (split) {
          newest.forEach((at, position) => {
            sessions[position]!.scope = split.direct.has(at) ? "direct" : "area";
          });
        }
        result.set(item.id, sessions);
      });
    }
    return { result, complete: !history.exhausted && !budget.exhausted && !labelBudget.exhausted };
  }

  /** Nothing is remembered from a call whose budget ran out: such answers depend on which records shared the budget. */
  private stalenessOf(byProject: Map<string, StalenessSubject[]>): Map<string, StalenessSignals | "unchecked"> {
    const limits = stalenessUnitLimits();
    const keyOf = (id: string): string => `${limits.history}:${limits.match}:${id}`;
    const items = new Map<string, StalenessSubject>();
    for (const group of byProject.values()) for (const item of group) items.set(keyOf(item.id), item);
    const results = this.stalenessResults.getMany([...items.keys()], (missing, revision) => {
      const byMissingProject = groupByProject(missing.map((key) => items.get(key)!));
      const computed = this.withLaterIndexes(revision, (load) => this.computeStaleness(byMissingProject, limits, load));
      const values = new Map<string, StalenessSignals | null>();
      for (const key of missing) {
        const result = computed.results.get(items.get(key)!.id);
        if (result !== "unchecked") values.set(key, result ?? null);
      }
      return { values, cacheable: computed.complete };
    });
    const staleness = new Map<string, StalenessSignals | "unchecked">();
    for (const item of items.values()) {
      const result = results.get(keyOf(item.id));
      if (result) staleness.set(item.id, result);
      else if (result === undefined) staleness.set(item.id, "unchecked");
    }
    return staleness;
  }

  private computeStaleness(
    byProject: Map<string, StalenessSubject[]>,
    limits: ReturnType<typeof stalenessUnitLimits>,
    load: LaterIndexLoader,
  ): {
    results: Map<string, StalenessSignals | "unchecked">;
    complete: boolean;
  } {
    const staleness = new Map<string, StalenessSignals | "unchecked">();
    const history = createAppliesToBudget(limits.history);
    const budget = createAppliesToBudget(limits.match);
    const labelBudget = createAppliesToBudget(limits.match);
    for (const [projectId, group] of byProject) {
      const project = this.dependencies.getProjectById(projectId);
      const contexts = project ? [{ name: project.name, rootPath: project.rootPath }] : [];
      const earliest = group.map(stalenessSince).reduce((min, since) => (since < min ? since : min));
      // Patterns first, so the index knows how many it will resolve (one or two skip the segment index).
      const prepared = group.map((item) => itemPatterns(item, contexts, budget));
      const later = load(projectId, earliest, contexts, history);
      if (!later) {
        for (const item of group) staleness.set(item.id, "unchecked");
        continue;
      }
      const window = breadthWindowOf(later);
      later.expect(new Set(prepared.flatMap(({ patterns }) => patterns)).size);
      group.forEach((item, index) => {
        const result = knowledgeStaleness(item, prepared[index]!, later, window, budget);
        if (result) {
          staleness.set(item.id, result);
        }
      });
      this.labelStaleness(group, prepared, staleness, later, contexts, labelBudget);
    }
    const complete =
      !history.exhausted &&
      !budget.exhausted &&
      !labelBudget.exhausted &&
      ![...staleness.values()].includes("unchecked");
    return { results: staleness, complete };
  }

  /**
   * The indexes of the later Sessions a read scope holds are reused: same data revision, and built from a time no later
   * than the one asked, so it holds every Session a fresh one would, and each Knowledge still compares from its own
   * time. A built index keeps the history budget of the call that built it. An answer that reused one and ran out of
   * any budget is computed again with none reused, so only complete answers can differ from building every time.
   */
  private withLaterIndexes<T extends { complete: boolean }>(
    revision: string | undefined,
    compute: (load: LaterIndexLoader) => T,
  ): T {
    const fresh: LaterIndexLoader = (projectId, since, contexts, history) =>
      this.loadLaterSessions(projectId, since, contexts, history);
    const shared = revision === undefined ? undefined : this.readScope.mapOf<SharedLaterIndex>(LATER_INDEXES);
    if (!shared) return compute(fresh);
    const reused: AppliesToBudget[] = [];
    const answer = compute((projectId, since, contexts, history) => {
      const held = shared.get(projectId);
      if (
        held &&
        held.revision === revision &&
        held.since <= since &&
        held.history.limit === history.limit &&
        !held.history.exhausted
      ) {
        reused.push(held.history);
        return held.index;
      }
      // Dropped before the next is built, so two of one project are never held at once.
      shared.delete(projectId);
      const index = fresh(projectId, since, contexts, history);
      if (index) shared.set(projectId, { revision: revision!, since, history, index });
      return index;
    });
    if (reused.length === 0 || (answer.complete && !reused.some((history) => history.exhausted))) return answer;
    return compute(fresh);
  }

  /** Adds the direct and area counts to what is already flagged; the flags themselves are never touched. */
  private labelStaleness(
    group: readonly StalenessSubject[],
    prepared: readonly ItemPatterns[],
    staleness: Map<string, StalenessSignals | "unchecked">,
    later: LaterChangeIndex,
    contexts: PathContext[],
    budget: AppliesToBudget,
  ): void {
    const flagged = group.filter((item) => {
      const signals = staleness.get(item.id);
      return signals !== undefined && signals !== "unchecked" && signals.possiblyStale !== undefined;
    });
    if (flagged.length === 0) return;
    const texts = new Map<string, KnowledgeText>();
    for (const row of knowledgeTextRows(
      this.db,
      flagged.map((item) => item.id),
    ))
      texts.set(row.id, row);
    group.forEach((item, index) => {
      const signals = staleness.get(item.id);
      const text = texts.get(item.id);
      if (!signals || signals === "unchecked" || !signals.possiblyStale || !text) return;
      const changes = laterChanges(item, prepared[index]!.patterns, later, budget);
      const split = changes && splitLaterSessions(changes, prepared[index]!.patterns, text, later, contexts, budget);
      if (!split) return;
      staleness.set(item.id, {
        ...signals,
        possiblyStale: {
          ...signals.possiblyStale,
          directSessions: split.direct.size,
          areaSessions: split.focused.length - split.direct.size,
        },
      });
    });
  }

  /**
   * One project is checked once and read as one table, its active Knowledge by their index and then sorted (the read
   * has no LIMIT, so an index order would save nothing); a joined `projects` was read first or per row as the planner
   * statistics decided (docs/architecture.md, "資料庫沒有規劃器統計").
   */
  private inDoubtRowsOf(projectId: string): { available: number; rows: InDoubtRow[] } {
    const project = this.db.prepare("SELECT name FROM projects WHERE id = ? AND status = 'tracked'").get(projectId) as
      { name: string } | undefined;
    if (!project) return { available: 0, rows: [] };
    const { available } = this.db
      .prepare(
        `SELECT COUNT(*) AS available FROM ${throughIndex("idx_knowledge_project_status_updated_walk", "k")}
         WHERE k.project_id = ? AND k.status = 'active'`,
      )
      .get(projectId) as { available: number };
    const rows = this.db
      .prepare(
        `SELECT ${inDoubtColumns("?")} FROM ${throughIndex("idx_knowledge_project_status_updated_walk", "k")}
         WHERE k.project_id = ? AND k.status = 'active' AND (${hasAppliesToSql("k.applies_to_json")} OR k.review_json IS NOT NULL)
         ORDER BY k.created_at ASC, k.id ASC`,
      )
      .all(project.name, projectId) as InDoubtRow[];
    return { available, rows };
  }

  private inDoubtRowsAcross(): { available: number; rows: InDoubtRow[] } {
    const { available } = this.db.prepare(`SELECT COUNT(*) AS available FROM ${ACTIVE_TRACKED_FROM}`).get() as {
      available: number;
    };
    const rows = this.db
      .prepare(
        `SELECT ${inDoubtColumns("tracked_project.name")}
         FROM ${perTrackedProjectRow("idx_knowledge_project_status_updated_walk", "k")} AND k.status = 'active'
         WHERE ${hasAppliesToSql("k.applies_to_json")} OR k.review_json IS NOT NULL
         ORDER BY k.created_at ASC, k.id ASC`,
      )
      .all() as InDoubtRow[];
    return { available, rows };
  }

  private readInDoubt(projectId: string | undefined): InDoubtResult {
    const { available, rows } = projectId ? this.inDoubtRowsOf(projectId) : this.inDoubtRowsAcross();
    const candidates = rows.map(toInDoubtCandidate);
    // Through the per-item cache, so a page of these items in the same request reads its staleness from here.
    const results = this.stalenessOf(groupByProject(candidates.filter((candidate) => candidate.appliesTo.length > 0)));
    const items: InDoubtKnowledge[] = [];
    let unchecked = 0;
    for (const candidate of candidates) {
      const staleness = results.get(candidate.id);
      if (staleness === "unchecked") {
        unchecked += 1;
      }
      const item = inDoubtWith(candidate, staleness);
      if (item) items.push(item);
    }
    return { items, available, unchecked };
  }

  /**
   * Live confirmations and contradictions of each listed Knowledge: one range of the feedback index per ID, in list
   * order. With `IN (...)` and statistics of different ages on the table, the planner scanned all feedback and grouped
   * it in a temporary B-tree.
   */
  public evidenceFor(knowledgeIds: readonly string[]): Map<string, KnowledgeEvidence> {
    const evidence = new Map<string, KnowledgeEvidence>();
    if (knowledgeIds.length === 0) {
      return evidence;
    }
    const rows = this.db
      .prepare(
        `SELECT knowledge_id,
                SUM(kind <> 'contradicted') AS confirmed,
                SUM(kind = 'contradicted') AS contradicted,
                MAX(CASE WHEN kind <> 'contradicted' THEN occurred_at END) AS last_confirmed_at,
                MAX(CASE WHEN kind = 'contradicted' THEN occurred_at END) AS last_contradicted_at
         FROM ${byIdList("idx_knowledge_feedback_knowledge_occurred_walk", "f")} ON f.knowledge_id = ids.value
         WHERE ${LIVE_FEEDBACK_SQL("f")}
         GROUP BY f.knowledge_id`,
      )
      .all(JSON.stringify([...new Set(knowledgeIds)])) as unknown as EvidenceRow[];
    for (const row of rows) {
      evidence.set(row.knowledge_id, {
        confirmed: row.confirmed,
        contradicted: row.contradicted,
        ...(row.last_confirmed_at ? { lastConfirmedAt: row.last_confirmed_at } : {}),
        ...(row.last_contradicted_at ? { lastContradictedAt: row.last_contradicted_at } : {}),
      });
    }
    return evidence;
  }

  /**
   * The project's live Sessions completed after `since`, and its newest `BREADTH_SCAN_LIMIT` focused ones, oldest first.
   * Both sets lie at or after the older of `since` and the oldest of those focused Sessions (`floor`), so the walk is one
   * range of the project's live-Session index from there: its cost is the Sessions after that bound, not the project's
   * history. The two conditions only filter that range (the hint leaves the walk one index): as an `OR` of two ranges,
   * the planner statistics chose between reading every live Session of the project and a `MULTI-INDEX OR` that sorted
   * every match with its changed files (docs/architecture.md, "資料庫沒有規劃器統計"). Read one row at a time: one .all()
   * of 5,000 Sessions of 50 x 100 characters took 433 ms and 235 MB.
   */
  private loadLaterSessions(
    projectId: string,
    since: string,
    contexts: PathContext[],
    history: AppliesToBudget,
  ): LaterChangeIndex | undefined {
    const live = throughIndex("idx_sessions_project_voided_completed", "s");
    const floor = this.db
      .prepare(
        `SELECT s.completed_at, s.walk_seq FROM ${live}
         WHERE s.project_id = ? AND s.voided_at IS NULL AND ${FOCUSED_SESSION_SQL}
         ORDER BY s.completed_at DESC, s.walk_seq DESC
         LIMIT 1 OFFSET ?`,
      )
      .get(projectId, BREADTH_SCAN_LIMIT - 1) as { completed_at: string; walk_seq: number } | undefined;
    // With fewer focused Sessions than the limit, every focused one is read: the floor is the start of the index.
    const floorKey = floor ?? { completed_at: "", walk_seq: 0 };
    const lower = floorKey.completed_at < since ? floorKey.completed_at : since;
    const rows = this.db
      .prepare(
        `SELECT s.id, s.title, s.completed_at,
                CASE WHEN octet_length(s.changed_files_json) <= ${MAX_STORED_CHANGED_FILES_JSON_BYTES}
                     THEN s.changed_files_json END AS changed_files_json
         FROM ${live}
         WHERE s.project_id = ? AND s.voided_at IS NULL AND s.completed_at >= ?
           AND (s.completed_at > ? OR (${FOCUSED_SESSION_SQL} AND (s.completed_at, s.walk_seq) >= (?, ?)))
         ORDER BY s.completed_at ASC, s.walk_seq ASC`,
      )
      .iterate(projectId, lower, since, floorKey.completed_at, floorKey.walk_seq) as Iterable<{
      id: string;
      title: string;
      completed_at: string;
      changed_files_json: string | null;
    }>;
    const index = new LaterChangeIndex(contexts, history);
    for (const row of rows) {
      if (!index.add(row.id, row.title, row.completed_at, row.changed_files_json)) return undefined;
    }
    return index;
  }

  /** `verdictId`: the Agent review verdict this replaces `supersedesId` for, already judged. */
  public recordKnowledge(
    input: RecordKnowledgeInput,
    actor: KnowledgeConventionActor = "agent",
    verdictId?: VerdictId,
  ): RecordKnowledgeResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }
    const project = decision.project;
    const write = (): RecordKnowledgeResult => {
      const sanitizedContent = redactFields({
        title: input.title.trim(),
        body: input.body.trim(),
        tags: [...new Set((input.tags ?? []).map((tag) => tag.trim()).filter(Boolean))],
        references: [...new Set((input.references ?? []).map((reference) => reference.trim()).filter(Boolean))],
        appliesTo: cleanList(input.appliesTo),
      });
      return runImmediateSqlTransaction(this.db, () => {
        if (input.sessionId && !this.isSessionOf(input.sessionId, project.id)) {
          return { outcome: "not_found", sessionId: input.sessionId };
        }

        const existing = this.db
          .prepare(
            `SELECT ${knowledgeColumns("k")}, ${PROJECT_NAME_SQL("k")} AS project_name
           FROM ${throughIndex("sqlite_autoindex_knowledge_2", "k")}
           WHERE k.project_id = ? AND k.idempotency_key = ?`,
          )
          .get(project.id, input.idempotencyKey) as KnowledgeRow | undefined;
        if (existing) {
          const asked = { ...sanitizedContent.value, sessionId: input.sessionId, kind: input.kind };
          if (!this.asksAsCreated(existing.id, project.id, asked, input.supersedesId)) {
            return {
              outcome: "idempotency_conflict",
              reason:
                "這個 idempotencyKey 已經記錄過內容不同的 Knowledge；這次沒有寫入。要另外記錄請換一個 idempotencyKey。",
            };
          }
          return {
            outcome: "knowledge_recorded",
            duplicate: true,
            knowledge: this.withKnowledgeTrust(toKnowledge(existing)),
            redactions: sanitizedContent.redactions,
          };
        }

        const createdAt = nowIso();
        const knowledge: KnowledgeRecord = {
          id: randomUUID(),
          projectId: project.id,
          projectName: project.name,
          sessionId: input.sessionId,
          idempotencyKey: input.idempotencyKey,
          kind: input.kind,
          title: sanitizedContent.value.title,
          body: sanitizedContent.value.body,
          tags: sanitizedContent.value.tags,
          references: sanitizedContent.value.references,
          status: "active",
          createdAt,
          updatedAt: createdAt,
          appliesTo: sanitizedContent.value.appliesTo,
        };
        const warnings: Array<CodedWarning<KnowledgeWarningCode>> = [];
        const superseded = input.supersedesId
          ? (this.db.prepare(KNOWLEDGE_IN_PROJECT_SQL).get(input.supersedesId, project.id) as KnowledgeRow | undefined)
          : undefined;
        if (input.supersedesId && !superseded) {
          warnings.push(["supersedes_not_found", `supersedesId ${input.supersedesId} was not found in this project.`]);
        }
        if (superseded) {
          knowledge.supersedesId = superseded.id;
        }
        const judged = this.judgeSupersede(knowledge, input, actor, verdictId);
        if ("outcome" in judged) return judged;

        this.insertKnowledge(knowledge);
        if (superseded) {
          const archived = archiveKnowledge(
            this.db,
            supersededKnowledge(this.db, [knowledge.id]),
            createdAt,
            judged.verdictId ? { id: judged.verdictId, knowledgeId: superseded.id } : undefined,
          );
          this.recordVerdictOf(judged, {
            projectId: project.id,
            knowledgeId: superseded.id,
            verdict: "supersede",
            review: input.review,
            successorId: knowledge.id,
            at: createdAt,
          });
          if (archived.conventionsWithdrawn > 0) warnings.push(["convention_withdrawn", CONVENTION_WITHDRAWN_WARNING]);
        }

        const recorded: RecordedKnowledgeResult = {
          outcome: "knowledge_recorded",
          duplicate: false,
          knowledge: this.withKnowledgeTrust(knowledge),
          ...codedWarnings(warnings),
          redactions: sanitizedContent.redactions,
        };
        this.addBreadthAfterCommit(recorded, project, knowledge.appliesTo);
        return recorded;
      });
    };
    return writeFor(this.db, decision, write);
  }

  private isSessionOf(sessionId: string, projectId: string): boolean {
    const session = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(sessionId) as
      { project_id: string } | undefined;
    return session?.project_id === projectId;
  }

  /** Stores a new Knowledge record and the audit row of its creation. */
  private insertKnowledge(knowledge: KnowledgeRecord): void {
    this.db
      .prepare(
        `INSERT INTO knowledge (
         id, project_id, session_id, idempotency_key, kind, title, body,
         tags_json, references_json, status, created_at, updated_at, applies_to_json, supersedes_id
       ) VALUES (
         @id, @projectId, @sessionId, @idempotencyKey, @kind, @title, @body,
         @tags, @references, @status, @createdAt, @updatedAt, @appliesTo, @supersedesId
       )`,
      )
      .run({
        id: knowledge.id,
        projectId: knowledge.projectId,
        sessionId: knowledge.sessionId ?? null,
        idempotencyKey: knowledge.idempotencyKey,
        kind: knowledge.kind,
        title: knowledge.title,
        body: knowledge.body,
        tags: JSON.stringify(knowledge.tags),
        references: JSON.stringify(knowledge.references),
        status: knowledge.status,
        createdAt: knowledge.createdAt,
        updatedAt: knowledge.updatedAt,
        appliesTo: JSON.stringify(knowledge.appliesTo),
        supersedesId: knowledge.supersedesId ?? null,
      });
    this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(knowledge.createdAt, knowledge.projectId);
    this.insertKnowledgeAudit({
      knowledge,
      action: "created",
      changedFields: [
        "kind",
        "title",
        "body",
        "tags",
        "references",
        "status",
        ...(knowledge.appliesTo.length > 0 ? ["appliesTo"] : []),
        ...(knowledge.supersedesId ? ["supersedesId"] : []),
      ],
      occurredAt: knowledge.createdAt,
    });
  }

  /**
   * Whether a record request asks for what its key already stored, read from the creation audit because the item may
   * have been edited since; both sides under today's masking. A supersedesId naming nothing here stores nothing, so it
   * asks for none. Without a creation record there is nothing to compare, so it counts as the same.
   */
  private asksAsCreated(
    knowledgeId: string,
    projectId: string,
    asked: Pick<KnowledgeRecord, "sessionId" | "kind" | "title" | "body" | "tags" | "references" | "appliesTo">,
    supersedesId: string | undefined,
  ): boolean {
    const audit = this.db
      .prepare(
        `SELECT after_json FROM knowledge_audit WHERE knowledge_id = ? AND action = 'created'
         ORDER BY sequence LIMIT 1`,
      )
      .get(knowledgeId) as { after_json: string } | undefined;
    if (!audit) return true;
    const created = withKnowledgeDefaults(JSON.parse(audit.after_json) as KnowledgeRecord);
    const namesNothing =
      supersedesId !== undefined &&
      supersedesId !== created.supersedesId &&
      !this.db.prepare(KNOWLEDGE_IN_PROJECT_SQL).get(supersedesId, projectId);
    const content = (record: KnowledgeRecord) => {
      const { value } = redactStoredCopy("knowledge_audit", "after_json", record);
      return [
        value.sessionId,
        value.kind,
        value.title,
        value.body,
        value.tags,
        value.references,
        value.appliesTo,
        value.supersedesId,
      ];
    };
    return isDeepStrictEqual(
      content(created),
      content({ ...created, ...asked, supersedesId: namesNothing ? undefined : supersedesId }),
    );
  }

  public updateKnowledge(
    input: UpdateKnowledgeInput,
    actor: KnowledgeConventionActor = "agent",
    /** The Agent review verdict behind the update, already judged. */
    verdictId?: VerdictId,
  ): UpdateKnowledgeResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }
    const project = decision.project;
    const write = (): UpdateKnowledgeResult => {
      return runImmediateSqlTransaction(this.db, (): UpdateKnowledgeResult => {
        const row = this.db.prepare(KNOWLEDGE_IN_PROJECT_SQL).get(input.knowledgeId, project.id) as
          KnowledgeRow | undefined;
        if (!row) {
          return { outcome: "not_found", knowledgeId: input.knowledgeId };
        }

        // Restoring a replaced item would leave two active versions of one rule. Checked here, under the write lock,
        // because the successor may have been recorded since the caller last looked.
        if (input.status === "active" && row.status !== "active") {
          const successor = this.db
            .prepare(
              `${SUCCESSORS_CTE}
             SELECT later.id FROM later CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = later.id
             WHERE k.status = 'active' AND k.id <> @knowledgeId LIMIT 1`,
            )
            .get({ knowledgeId: input.knowledgeId, projectId: project.id }) as { id: string } | undefined;
          if (successor) {
            return {
              outcome: "rejected",
              reason: "superseded_by_active",
              knowledgeId: input.knowledgeId,
              successorId: successor.id,
            };
          }
        }
        const current = toKnowledge(row);
        const currentSanitized = redactFields({
          title: current.title,
          body: current.body,
          tags: current.tags,
          references: current.references,
          appliesTo: current.appliesTo,
        });
        const inputSanitized = redactFields({
          title: input.title?.trim(),
          body: input.body?.trim(),
          tags: input.tags?.map((tag) => tag.trim()).filter(Boolean),
          references: input.references?.map((reference) => reference.trim()).filter(Boolean),
          appliesTo: input.appliesTo ? cleanList(input.appliesTo) : undefined,
        });
        const redactions = combineRedactionSummaries(currentSanitized.redactions, inputSanitized.redactions);
        const cleanCurrent = { ...current, ...currentSanitized.value };
        const updatedAt = nowIso();
        const next: KnowledgeRecord = {
          ...cleanCurrent,
          kind: input.kind ?? current.kind,
          title: inputSanitized.value.title || cleanCurrent.title,
          body: inputSanitized.value.body || cleanCurrent.body,
          tags: input.tags ? [...new Set(inputSanitized.value.tags ?? [])] : cleanCurrent.tags,
          references: input.references ? [...new Set(inputSanitized.value.references ?? [])] : cleanCurrent.references,
          status: input.status ?? current.status,
          updatedAt,
          appliesTo: input.appliesTo ? (inputSanitized.value.appliesTo ?? []) : cleanCurrent.appliesTo,
          ...(input.confirm ? { lastConfirmedAt: updatedAt } : {}),
        };
        if (input.confirm) {
          delete next.lastConfirmedSessionId;
          delete next.review;
        }
        const edited = textEdited(cleanCurrent, next);
        const judged = actor === "agent" && !verdictId ? this.judgeUpdate(row, input, edited) : undefined;
        if (judged && "outcome" in judged) return judged;
        const auditId = verdictId ?? judged?.verdictId;
        const conventionWithdrawn =
          next.status === "archived" && current.status !== "archived"
            ? withdrawConvention(next, "archived", actor, updatedAt)
            : false;
        const changedFields = [
          ...(current.kind !== next.kind ? ["kind"] : []),
          ...(current.title !== next.title ? ["title"] : []),
          ...(current.body !== next.body ? ["body"] : []),
          ...(JSON.stringify(current.tags) !== JSON.stringify(next.tags) ? ["tags"] : []),
          ...(JSON.stringify(current.references) !== JSON.stringify(next.references) ? ["references"] : []),
          ...(current.status !== next.status ? ["status"] : []),
          ...(JSON.stringify(current.appliesTo) !== JSON.stringify(next.appliesTo) ? ["appliesTo"] : []),
          ...(input.confirm ? ["lastConfirmedAt"] : []),
          ...(input.confirm && current.review ? ["review"] : []),
          ...(conventionWithdrawn ? ["convention"] : []),
        ];
        const action: KnowledgeAuditAction =
          current.status !== next.status ? (next.status === "archived" ? "archived" : "restored") : "updated";

        const written = this.db
          .prepare(
            `UPDATE knowledge
           SET kind = @kind,
               title = @title,
               body = @body,
               tags_json = @tags,
               references_json = @references,
               status = @status,
               updated_at = ${advancedAtSql("knowledge", "@updatedAt")},
               applies_to_json = @appliesTo,
               last_confirmed_at = @lastConfirmedAt,
               last_confirmed_session_id = @lastConfirmedSessionId,
               review_json = @review,
               convention_confirmed_at = @conventionConfirmedAt,
               convention_withdrawal_json = @conventionWithdrawal
           WHERE id = @id AND project_id = @projectId RETURNING updated_at`,
          )
          .get({
            id: next.id,
            projectId: next.projectId,
            kind: next.kind,
            title: next.title,
            body: next.body,
            tags: JSON.stringify(next.tags),
            references: JSON.stringify(next.references),
            status: next.status,
            updatedAt: next.updatedAt,
            appliesTo: JSON.stringify(next.appliesTo),
            lastConfirmedAt: next.lastConfirmedAt ?? null,
            lastConfirmedSessionId: next.lastConfirmedSessionId ?? null,
            review: next.review ? JSON.stringify(next.review) : null,
            conventionConfirmedAt: next.conventionConfirmedAt ?? null,
            conventionWithdrawal: next.conventionWithdrawal ? JSON.stringify(next.conventionWithdrawal) : null,
          }) as { updated_at: string };
        next.updatedAt = written.updated_at;
        this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(updatedAt, project.id);
        const writtenAuditId = this.insertKnowledgeAudit({
          ...(auditId ? { id: auditId } : {}),
          knowledge: next,
          before: cleanCurrent,
          action,
          changedFields,
          occurredAt: updatedAt,
        });
        if (input.confirm) {
          this.insertFeedback(writtenAuditId, next, "manual_confirm", updatedAt);
        }
        if (judged?.verdictId) {
          recordDirectVerdict(this.db, {
            id: judged.verdictId,
            projectId: project.id,
            knowledgeId: next.id,
            verdict: input.confirm ? "confirm" : "archive",
            seen: input.review?.seen ?? "",
            reason: input.review ? redactText(input.review.reason.trim()).value : "",
            at: updatedAt,
          });
        }
        const restored = current.status !== "active" && next.status === "active";
        const predecessorConventions = restored
          ? archiveKnowledge(this.db, supersededKnowledge(this.db, [next.id]), updatedAt).conventionsWithdrawn
          : 0;

        const updated: UpdatedKnowledgeResult = {
          outcome: "knowledge_updated",
          knowledge: this.withKnowledgeTrust(next),
          redactions,
          ...((conventionWithdrawn && actor === "agent") || predecessorConventions > 0
            ? codedWarnings<KnowledgeWarningCode>([["convention_withdrawn", CONVENTION_WITHDRAWN_WARNING]])
            : {}),
        };
        if (changedFields.includes("appliesTo") && next.status === "active") {
          this.addBreadthAfterCommit(updated, project, next.appliesTo);
        }
        return updated;
      });
    };
    return writeFor(this.db, decision, write);
  }

  /**
   * What an Agent's replacement would archive, judged before anything is written. A review is compared also when its
   * record is not here: nothing has that seen.
   */
  private judgeSupersede(
    planned: KnowledgeRecord,
    input: RecordKnowledgeInput,
    actor: KnowledgeConventionActor,
    verdictId: VerdictId | undefined,
  ): JudgedWrite | KnowledgeVerdictRefusedResult {
    if (actor !== "agent" || !(planned.supersedesId || input.review)) return {};
    const archived = this.archivedBy({ ...planned, supersedesId: input.supersedesId! });
    const touched = verdictId ? archived.filter((id) => id !== input.supersedesId) : archived;
    const judged = judgeDirectWrite(this.db, {
      named: input.supersedesId!,
      touched,
      alone: true,
      review: input.review,
    });
    if ("refusal" in judged) return refusedVerdict(judged);
    if (verdictId) return { verdictId };
    return judged.verdict ? { verdictId: randomUUID(), direct: true } : {};
  }

  /** What `planned` would archive once it is active. */
  private archivedBy(planned: { id: string; projectId: string; supersedesId: string | null }): string[] {
    const { id, projectId, supersedesId } = planned;
    return supersededKnowledge(this.db, [id], new Map([[id, { id, projectId, status: "active", supersedesId }]]));
  }

  /** Stores the verdict a general tool's write was; one an Agent review gave is stored by the review. */
  private recordVerdictOf(
    judged: JudgedWrite,
    write: Omit<Parameters<typeof recordDirectVerdict>[1], "id" | "seen" | "reason"> & {
      review: RecordKnowledgeInput["review"];
    },
  ): void {
    if (!judged.direct) return;
    const { review, ...verdict } = write;
    recordDirectVerdict(this.db, {
      ...verdict,
      id: judged.verdictId!,
      seen: review?.seen ?? "",
      reason: review ? redactText(review.reason.trim()).value : "",
    });
  }

  /**
   * An Agent's confirmation is always a verdict, so it is never taken for a person's. On a record a person stands behind,
   * what changes its state or its text is one too (archive or confirm) or is refused: a new text belongs in a
   * replacement, which keeps the one the person confirmed. A restore may not archive a person's earlier version either.
   */
  private judgeUpdate(
    row: KnowledgeRow,
    input: UpdateKnowledgeInput,
    edited: boolean,
  ): { verdictId?: VerdictId } | KnowledgeVerdictRefusedResult {
    // The same status sent again, as after a lost answer, changes nothing.
    const archive = input.status === "archived" && row.status !== "archived";
    const restore = input.status === "active" && row.status !== "active";
    const changes = archive || restore || edited || input.confirm === true;
    const judged = judgeDirectWrite(this.db, {
      named: row.id,
      touched: this.touchedByUpdate(row, { changes, restore }),
      alone: !edited && !restore && row.status === "active" && !(archive && input.confirm),
      review: input.review,
    });
    if ("refusal" in judged) return refusedVerdict(judged);
    return input.confirm || judged.verdict ? { verdictId: randomUUID() } : {};
  }

  /** What an update touches that may be a person's: the record they stand behind, else what restoring it would archive. */
  private touchedByUpdate(row: KnowledgeRow, update: { changes: boolean; restore: boolean }): string[] {
    if (personStanding(this.db, row.id)) return update.changes ? [row.id] : [];
    return update.restore
      ? this.archivedBy({ id: row.id, projectId: row.project_id, supersedesId: row.supersedes_id ?? null })
      : [];
  }

  public setKnowledgeConvention(input: {
    projectRoot: string;
    knowledgeId: string;
    confirmed: boolean;
  }): SetKnowledgeConventionResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }
    const project = decision.project;
    const write = (): SetKnowledgeConventionResult => {
      return runImmediateSqlTransaction(this.db, (): Exclude<SetKnowledgeConventionResult, KnowledgeSkippedResult> => {
        const row = this.db.prepare(KNOWLEDGE_IN_PROJECT_SQL).get(input.knowledgeId, project.id) as
          KnowledgeRow | undefined;
        if (!row) return { outcome: "not_found", knowledgeId: input.knowledgeId };

        const before = toKnowledge(row);
        const countConventions = () =>
          (
            this.db
              .prepare(
                `SELECT COUNT(*) AS total FROM ${throughIndex("idx_knowledge_project_status_updated_walk", "k")}
               WHERE k.project_id = ? AND k.status = 'active' AND k.convention_confirmed_at IS NOT NULL
                 AND k.convention_confirmed_at <> '' AND k.review_json IS NULL`,
              )
              .get(project.id) as { total: number }
          ).total;
        if (input.confirmed === Boolean(before.conventionConfirmedAt)) {
          return {
            outcome: "knowledge_updated",
            knowledge: this.withKnowledgeTrust(before),
            conventionCount: countConventions(),
          };
        }
        if (input.confirmed) {
          if (before.status !== "active") {
            return { outcome: "rejected", reason: "not_active", knowledgeId: before.id };
          }
          if (before.review) {
            return { outcome: "rejected", reason: "needs_review", knowledgeId: before.id };
          }
          if (countConventions() >= KNOWLEDGE_CONVENTION_LIMIT) {
            return { outcome: "rejected", reason: "convention_limit_reached", knowledgeId: before.id };
          }
        }

        const at = nowIso();
        const after: KnowledgeRecord = { ...before };
        if (input.confirmed) {
          after.conventionConfirmedAt = at;
          delete after.conventionWithdrawal;
        } else {
          withdrawConvention(after, "unmarked", "user", at);
        }
        this.db
          .prepare(
            "UPDATE knowledge SET convention_confirmed_at = ?, convention_withdrawal_json = ? WHERE id = ? AND project_id = ?",
          )
          .run(
            after.conventionConfirmedAt ?? null,
            after.conventionWithdrawal ? JSON.stringify(after.conventionWithdrawal) : null,
            after.id,
            project.id,
          );
        this.insertKnowledgeAudit({
          knowledge: after,
          before,
          action: "updated",
          changedFields: ["convention"],
          occurredAt: at,
        });
        return {
          outcome: "knowledge_updated",
          knowledge: this.withKnowledgeTrust(after),
          conventionCount: countConventions(),
        };
      });
    };
    return writeFor(this.db, decision, write);
  }

  public listConventionPointers(projectId: string): Array<{ id: string; title: string }> {
    return this.db
      .prepare(
        `SELECT k.id, k.title FROM ${throughIndex("idx_knowledge_project_status_updated_walk", "k")}
         WHERE k.project_id = ? AND k.status = 'active' AND k.convention_confirmed_at IS NOT NULL
           AND k.convention_confirmed_at <> '' AND k.review_json IS NULL
         ORDER BY k.convention_confirmed_at ASC, k.id ASC LIMIT ?`,
      )
      .all(projectId, KNOWLEDGE_CONVENTION_LIMIT) as Array<{ id: string; title: string }>;
  }

  /** Only while it is still the record's latest confirmation: a later one by a person or a Session stands. */
  public withdrawConfirmation(
    projectId: string,
    knowledgeId: string,
    confirmedSince: string,
    /** The verdict being taken back: its own report, when it left one, else the first from `confirmedSince`. */
    verdictId: VerdictId = "",
  ): WithdrawnConfirmation | undefined {
    return runImmediateSqlTransaction(this.db, (): WithdrawnConfirmation | undefined => {
      const row = knowledgeRowById(this.db, knowledgeId);
      if (row?.project_id !== projectId) return undefined;
      const current = toKnowledge(row);
      const confirmation = this.db
        .prepare(
          `SELECT f.id, f.occurred_at, a.before_json,
                  EXISTS (SELECT 1 FROM knowledge_feedback later
                          WHERE later.knowledge_id = f.knowledge_id AND later.kind = 'manual_confirm'
                            AND (later.occurred_at > f.occurred_at
                                 OR (later.occurred_at = f.occurred_at AND a.sequence <
                                     (SELECT b.sequence FROM knowledge_audit b WHERE b.id = later.id)))
                            AND ${LIVE_FEEDBACK_SQL("later")}) AS confirmed_again
           FROM knowledge_feedback f JOIN knowledge_audit a ON a.id = f.id
           WHERE f.knowledge_id = @knowledgeId AND f.kind = 'manual_confirm' AND ${LIVE_FEEDBACK_SQL("f")}
             AND CASE WHEN EXISTS (SELECT 1 FROM knowledge_feedback own WHERE own.id = @verdictId)
                      THEN f.id = @verdictId ELSE f.occurred_at >= @since END
           ORDER BY f.occurred_at ASC, a.sequence ASC LIMIT 1`,
        )
        .get({ knowledgeId, verdictId, since: confirmedSince }) as
        { id: string; occurred_at: string; before_json: string | null; confirmed_again: number } | undefined;
      const before = confirmation && this.confirmedBefore(knowledgeId, confirmation);
      const stillLatest =
        confirmation !== undefined &&
        !confirmation.confirmed_again &&
        !current.lastConfirmedSessionId &&
        current.lastConfirmedAt === confirmation.occurred_at;
      if (!before || !stillLatest) {
        return { knowledge: this.withKnowledgeTrust(current), withdrawn: false };
      }
      const updatedAt = nowIso();
      const next = revertConfirmation(this.db, current, before, updatedAt);
      // The row stays as reversed so an import from another computer cannot bring the confirmation back.
      this.db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE id = ?").run(updatedAt, confirmation.id);
      return { knowledge: this.withKnowledgeTrust(next), withdrawn: true };
    });
  }

  /**
   * The confirmation that stands without this one: the latest other live manual confirmation, or what the audit row
   * recorded when that is as late. The row does not know of one an import brought from another computer since.
   */
  private confirmedBefore(
    knowledgeId: string,
    confirmation: { id: string; before_json: string | null },
  ): PriorConfirmation | undefined {
    const recorded = priorConfirmation(confirmation.before_json);
    const { latest } = this.db
      .prepare(
        `SELECT MAX(f.occurred_at) AS latest FROM knowledge_feedback f
         WHERE f.knowledge_id = ? AND f.kind = 'manual_confirm' AND f.id <> ? AND ${LIVE_FEEDBACK_SQL("f")}`,
      )
      .get(knowledgeId, confirmation.id) as { latest: string | null };
    return recorded && latest !== null && latest > (recorded.lastConfirmedAt ?? "")
      ? { lastConfirmedAt: latest }
      : recorded;
  }

  public getKnowledgeHistory(input: KnowledgeHistoryQuery): KnowledgeHistoryResult {
    let decision: PolicyDecision;
    if (input.projectRoot !== undefined) {
      decision = this.dependencies.checkProjectRoot(input.projectRoot);
    } else {
      // Only the owning project is read before its policy is checked.
      const owner = this.db.prepare("SELECT project_id FROM knowledge WHERE id = ?").get(input.knowledgeId) as
        { project_id: string } | undefined;
      if (!owner) return { outcome: "not_found", knowledgeId: input.knowledgeId };
      decision = this.dependencies.checkProjectById(owner.project_id);
    }
    if (!decision.allowed || !decision.project) {
      return refusal(decision, {
        knowledgeId: input.knowledgeId,
        ...(input.projectRoot === undefined ? {} : { projectRoot: decision.canonicalRoot }),
      });
    }

    if (input.view === "changes") {
      // The record itself is not read: only that this project holds it.
      const held = this.db
        .prepare("SELECT 1 FROM knowledge WHERE id = ? AND project_id = ?")
        .get(input.knowledgeId, decision.project.id);
      if (!held) return { outcome: "not_found", knowledgeId: input.knowledgeId };
      const changes = readChangesPage(this.db, input.knowledgeId, decision.project.id, {
        cursor: input.cursor,
        limit: input.limit,
      });
      return "outcome" in changes ? changes : { outcome: "knowledge_changes", knowledgeId: input.knowledgeId, changes };
    }

    const row = this.db.prepare(KNOWLEDGE_IN_PROJECT_SQL).get(input.knowledgeId, decision.project.id) as
      KnowledgeRow | undefined;
    if (!row) {
      return { outcome: "not_found", knowledgeId: input.knowledgeId };
    }
    if (input.view === "current") {
      const { id, name } = decision.project;
      return {
        outcome: "knowledge_current",
        project: { id, name },
        knowledge: this.withKnowledgeTrust(toKnowledge(row)),
        seen: readKnowledgeRevision(this.db, row.id)!,
      };
    }

    const scope = keysetScope(this.db);
    if (input.cursor !== undefined) {
      const page = readHistoryCursorPage(
        this.db,
        input.knowledgeId,
        decision.project.id,
        { cursor: input.cursor, limit: input.limit },
        scope,
      );
      return "outcome" in page ? page : { outcome: "knowledge_history_page", ...page };
    }
    const history = readAuditPage(this.db, input.knowledgeId, decision.project.id, { limit: input.limit }, scope);
    if ("outcome" in history) return history;
    const feedback = readFeedbackPage(this.db, input.knowledgeId, { limit: input.limit }, scope);
    if ("outcome" in feedback) return feedback;

    return {
      outcome: "knowledge_history",
      project: projectAsAsked(decision.project, decision),
      knowledge: this.withKnowledgeTrust(toKnowledge(row)),
      history,
      feedback,
    };
  }

  public searchKnowledge(options: KnowledgeQuery = {}): KnowledgeQueryResult | KnowledgeSkippedResult {
    const result = this.dependencies.searchKnowledge(options);
    return result.outcome === "knowledge" ? { ...result, items: this.withKnowledgeTrustMany(result.items) } : result;
  }

  /**
   * The Agent's list with each record's trust (staleness and evidence), which is read once per page. A record without
   * its trust is a lower bound of its size, so a budgeted page is cut by its exact sizes once its trust is read
   * (`KeysetBudget.exact`, filter and refine), and that trust is the one the page returns.
   */
  public searchKnowledgeByCursor(options: KnowledgeCursorQuery = {}): KnowledgeCursorQueryResult {
    const trusted = new Map<string, KnowledgeRecord>();
    const withTrust = (items: readonly KnowledgeRecord[]): KnowledgeRecord[] => {
      for (const item of this.withKnowledgeTrustMany(items.filter((each) => !trusted.has(each.id))))
        trusted.set(item.id, item);
      return items.map((item) => trusted.get(item.id)!);
    };
    const { budget } = options;
    const result = this.dependencies.searchKnowledgeByCursor({
      ...options,
      ...(budget
        ? {
            budget: {
              ...budget,
              exact: (items) => (budget.exact ? budget.exact(withTrust(items)) : withTrust(items).map(budget.weigh)),
            },
          }
        : {}),
    });
    return result.outcome === "knowledge" ? { ...result, items: withTrust(result.items) } : result;
  }

  /** After the commit and outside the write lock; any failure leaves the result as it is. */
  private addBreadthAfterCommit(
    result: RecordedKnowledgeResult | UpdatedKnowledgeResult,
    project: ProjectRecord,
    appliesTo: readonly string[],
  ): void {
    if (appliesTo.length === 0) return;
    runAfterImmediateTransaction(this.db, () => {
      try {
        const scan = scanAppliesToBreadth(
          this.db,
          project.id,
          [{ name: project.name, rootPath: project.rootPath }],
          appliesTo,
        );
        if (scan.breadth) result.appliesToBreadth = scan.breadth;
        const warn = (code: KnowledgeWarningCode, text: string) => {
          result.warnings = [...(result.warnings ?? []), text];
          result.warningCodes = [...(result.warningCodes ?? []), code];
        };
        if (scan.broad && scan.breadth) warn("applies_to_broad", broadAppliesToWarning(scan.breadth));
        if (scan.unchecked) {
          warn(
            "breadth_unchecked",
            "appliesTo breadth was not checked: the entries were too large or too many to compare.",
          );
        }
      } catch {
        // The hint is advice; a failed read must not fail a committed write.
      }
    });
  }

  private insertKnowledgeAudit(input: KnowledgeAuditInput): string {
    return insertKnowledgeAuditRow(this.db, input);
  }

  private insertFeedback(
    auditId: string,
    knowledge: KnowledgeRecord,
    kind: KnowledgeFeedbackKind,
    occurredAt: string,
    sessionId?: string,
  ): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(auditId, knowledge.id, knowledge.projectId, sessionId ?? null, kind, occurredAt);
  }
}
