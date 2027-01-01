import { randomUUID } from "node:crypto";
import type { RecordOrigin } from "./knowledge-service.js";
import type { DatabaseSync } from "node:sqlite";
import type {
  CancelKnowledgeCandidateRequestResult,
  DecideKnowledgeCandidateInput,
  DecideKnowledgeCandidateResult,
  KnowledgeCandidate,
  KnowledgeCandidateContextQuery,
  KnowledgeCandidateContextRequest,
  KnowledgeCandidateContextResult,
  KnowledgeCandidateBacklog,
  KnowledgeCandidateBacklogCounts,
  ExistingKnowledge,
  ExistingKnowledgeOmitted,
  KnowledgeCandidateContext,
  KnowledgeCandidateInput,
  KnowledgeCandidateListInput,
  KnowledgeCandidateListResult,
  KnowledgeCandidateRequest,
  KnowledgeCandidateRequestStatus,
  KnowledgeCandidateSection,
  KnowledgeCandidateSkippedResult,
  SkippedKnowledgeCandidate,
  KnowledgeCandidateSourceSession,
  KnowledgeCandidateStatus,
  KnowledgeKind,
  PolicyDecision,
  RecordKnowledgeInput,
  ReviewActor,
  RecordKnowledgeResult,
  RequestKnowledgeCandidatesResult,
  SubmitKnowledgeCandidatesResult,
} from "@work-intelligence/core";
import {
  AGENT_ANSWER_CHARACTERS,
  AGENT_ID_WIDTH,
  AGENT_LABEL_WIDTH,
  answerId,
  answerLabel,
  clipToJsonWidth,
  COMPLETE,
  combineCompleteness,
  countedSources,
  fitRow,
  itemWeight,
  maxMinShares,
  serializedLength,
  SERVER_STATUS_RESERVE,
  WIDEST_INTEGER,
  isWorkableStatus,
  requestStatuses,
} from "@work-intelligence/core";
import { nowIso, truncateAtCodeUnitLimit, sliceWholeCharacters } from "@work-intelligence/shared";
import { storableAppliesTo } from "./applies-to-match.js";
import { DataRevisionCache } from "./data-revision-cache.js";
import { forkMarks } from "./knowledge-forks.js";
import { readCandidatePage } from "./knowledge-candidate-pages.js";
import {
  countUnreadableRequests,
  CONTEXT_BACKLOG_MIN_DAYS_SINCE_REQUEST,
  CONTEXT_BACKLOG_MIN_HIGH_VALUE,
  loadUncoveredBacklogSessions,
  selectRequestSessions,
  summarizeBacklog,
  summarizeBacklogByProject,
} from "./knowledge-candidate-backlog.js";
import {
  findKnowledgeCandidateOverlaps,
  overlapScanOf,
  resolveStoredOverlaps,
  storedOverlapsJson,
  storedOverlapsOf,
} from "./knowledge-candidate-overlap.js";
import { prepared } from "./prepared-statements.js";
import {
  closedRequestReason,
  currentRequest,
  OPEN_STATUSES,
  openStatusSql,
  UNENDED_CANDIDATE_STATUSES,
  unpacedStatusSql,
} from "./request-statuses.js";
import { REASON_ZH } from "./result-reason-text.js";
import { asMarkedAt, failStalledRequests, readContext, CANDIDATE_REQUESTS } from "./stalled-requests.js";
import { throughIndex } from "./database-schema.js";
import { perTrackedProject, PROJECT_NAME_SQL } from "./query/single-candidate.js";
import { SESSION_STANDS_SQL, SOURCE_ADMITS_SQL } from "./query/validity.js";
import { storedSource } from "./session-source.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { combineRedactionSummaries, redactFields } from "./secret-redaction.js";
import { refusal } from "./policy-helper.js";
import {
  forFolder,
  UNDER_LOCK,
  writeAdmitted,
  writeFor,
  type Admission,
  type OneProject,
} from "./observation-stamp.js";
import { selectList } from "./session-record-codecs.js";
import { copiedLists } from "./unreadable-cells.js";
import { readFields } from "./stored-fields.js";
import { unreadableSourcesNotice } from "./request-lists.js";

const MAX_SOURCE_SESSIONS = 10;
const EXISTING_KNOWLEDGE_LIMITS = { active: 300, archived: 100, rejected: 50, proposed: 30 } as const;
const KNOWLEDGE_TITLES = { index: "idx_knowledge_project_status_updated_walk", order: "updated_at" } as const;
const PENDING_CANDIDATE_TITLES = { index: "idx_knowledge_candidates_project_status", order: "created_at" } as const;
const DECIDED_CANDIDATE_TITLES = {
  index: "idx_knowledge_candidates_project_status_decided",
  order: "decided_at",
} as const;
const EXISTING_KNOWLEDGE_CHAR_CAP = 12_000;
const EXISTING_TITLE_LIMIT = 120;
const EXISTING_STATUS_ORDER: readonly ExistingKnowledgeStatus[] = [
  "active",
  "forked",
  "archived",
  "rejected",
  "proposed",
];
/** The widest `existingKnowledgeOmitted`, for the room an answer keeps free for it. */
export const WIDEST_KNOWLEDGE_OMITTED: ExistingKnowledgeOmitted = {
  active: WIDEST_INTEGER,
  archived: WIDEST_INTEGER,
  rejected: WIDEST_INTEGER,
  proposed: WIDEST_INTEGER,
};
/** The sections a Session shows, in the order its share is filled. */
const CONTEXT_SECTIONS = ["decisions", "outcomes", "nextSteps"] as const satisfies readonly KnowledgeCandidateSection[];
const SUMMARY_PREVIEW_LIMIT = 240;
const OPEN_SQL = openStatusSql("knowledge_candidate_requests");
const DAY_MS = 24 * 60 * 60 * 1000;

interface RequestInfo {
  hasOpenRequest: boolean;
  lastRequestedAt: string | undefined;
}

interface Dependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
  /** `origin.decision` is that of the input's folder in the caller's transaction. */
  recordKnowledge(input: RecordKnowledgeInput, origin: RecordOrigin): RecordKnowledgeResult;
}

type ContextRefusal = Exclude<KnowledgeCandidateContextResult, { outcome: "knowledge_candidate_context" }>;

/** A claimed request with what its answer is made of, all of one snapshot. */
type ClaimedRequest = {
  request: KnowledgeCandidateRequest;
  sources: { sessions: KnowledgeCandidateSourceSession[]; unlisted: number; unavailable: number };
  known: ReturnType<typeof loadExistingKnowledge>;
  proposed: ReturnType<typeof loadProposedKnowledge>;
};

type NextRequest = NonNullable<Extract<SubmitKnowledgeCandidatesResult, { candidates: unknown }>["next"]>;

type RequestRow = {
  id: string;
  project_id: string;
  project_name: string | null;
  status: KnowledgeCandidateRequestStatus;
  requested_at: string;
  started_at: string | null;
  completed_at: string | null;
  failure_reason: string | null;
  source_session_ids_json: string;
  candidate_count: number;
};

type SourceSessionRow = {
  id: string;
  title: string;
  summary: string;
  completed_at: string;
  checkout: string | null;
  work_summary_json: string | null;
};

type TitleRow = { id: string; kind: KnowledgeKind; title: string };
/** Where one status's titles live and the time its index orders them by (migrations 47 and 49). */
interface TitleSource {
  index:
    | "idx_knowledge_project_status_updated_walk"
    | "idx_knowledge_candidates_project_status"
    | "idx_knowledge_candidates_project_status_decided";
  order: "updated_at" | "created_at" | "decided_at";
}
type ExistingKnowledgeStatus = keyof ExistingKnowledge;
interface ExistingKnowledgeEntry {
  status: ExistingKnowledgeStatus;
  kind: KnowledgeKind;
  title: string;
}

/** Titles read, and by status how many the read left out. */
interface KnownTitles {
  entries: ExistingKnowledgeEntry[];
  omitted: ExistingKnowledgeOmitted;
}

export type CandidateRow = {
  id: string;
  request_id: string;
  project_id: string;
  project_name: string | null;
  session_id: string | null;
  session_title: string | null;
  kind: KnowledgeKind;
  title: string;
  body: string;
  tags_json: string;
  references_json: string;
  applies_to_json: string;
  rationale: string;
  status: KnowledgeCandidateStatus;
  knowledge_id: string | null;
  created_at: string;
  decided_at: string | null;
  overlaps_json: string | null;
  reviewed_by: ReviewActor | null;
  review_reason: string | null;
  review_request_id: string | null;
};

const CANDIDATE_COLUMNS = [
  "id",
  "request_id",
  "project_id",
  "session_id",
  "kind",
  "title",
  "body",
  "tags_json",
  "references_json",
  "applies_to_json",
  "rationale",
  "status",
  "knowledge_id",
  "created_at",
  "decided_at",
  "overlaps_json",
  "reviewed_by",
  "review_reason",
  "review_request_id",
] as const satisfies readonly (keyof CandidateRow)[];

export const candidateColumns = selectList(CANDIDATE_COLUMNS);

function cleanList(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

function toRequest(row: RequestRow): KnowledgeCandidateRequest {
  const { values, marks } = readFields("knowledge_candidate_requests", row, ["sourceSessionIds"]);
  return {
    id: row.id,
    projectId: row.project_id,
    ...(row.project_name ? { projectName: row.project_name } : {}),
    status: row.status,
    requestedAt: row.requested_at,
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    ...(row.failure_reason ? { failureReason: row.failure_reason } : {}),
    sourceSessionIds: values.sourceSessionIds ?? [],
    candidateCount: row.candidate_count,
    ...marks,
  };
}

function toNextRequest(request: KnowledgeCandidateRequest, remaining: KnowledgeCandidateBacklogCounts): NextRequest {
  const { sourceSessionCount: sourceSessions } = countedSources(request);
  return { requestId: request.id, ...(sourceSessions === undefined ? {} : { sourceSessions }), remaining };
}

function nextField(next: NextRequest | undefined): { next: NextRequest } | Record<string, never> {
  return next ? { next } : {};
}

export function toCandidate(row: CandidateRow): KnowledgeCandidate {
  const { values, marks } = readFields("knowledge_candidates", row, ["tags", "references", "appliesTo", "overlaps"]);
  return {
    id: row.id,
    requestId: row.request_id,
    projectId: row.project_id,
    ...(row.project_name ? { projectName: row.project_name } : {}),
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    ...(row.session_title ? { sessionTitle: row.session_title } : {}),
    kind: row.kind,
    title: row.title,
    body: row.body,
    tags: values.tags ?? [],
    references: values.references ?? [],
    appliesTo: values.appliesTo ?? [],
    rationale: row.rationale,
    status: row.status,
    ...(row.knowledge_id ? { knowledgeId: row.knowledge_id } : {}),
    createdAt: row.created_at,
    // A decision an Agent's review took back leaves its time in the row, which the version comparison of an import reads.
    ...(row.status !== "proposed" && row.decided_at ? { decidedAt: row.decided_at } : {}),
    ...(row.status !== "proposed" ? { reviewedBy: row.reviewed_by ?? "user" } : {}),
    ...(row.review_reason ? { reviewReason: row.review_reason } : {}),
    ...(row.review_request_id ? { reviewRequestId: row.review_request_id } : {}),
    ...marks,
  };
}

function withOverlapList(
  candidate: KnowledgeCandidate,
  overlaps: KnowledgeCandidate["overlaps"] | undefined,
): KnowledgeCandidate {
  return overlaps?.length ? { ...candidate, overlaps } : candidate;
}

function candidateFingerprint(candidate: {
  sourceSessionId?: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  tags: string[];
  references: string[];
  appliesTo: string[];
  rationale: string;
}): string {
  return JSON.stringify([
    candidate.sourceSessionId ?? null,
    candidate.kind,
    candidate.title,
    candidate.body,
    candidate.tags,
    candidate.references,
    candidate.appliesTo,
    candidate.rationale,
  ]);
}

function sanitizeCandidate(candidate: KnowledgeCandidateInput) {
  const { value, redactions } = redactFields({
    ...candidate,
    title: candidate.title.trim(),
    body: candidate.body.trim(),
    tags: cleanList(candidate.tags),
    references: cleanList(candidate.references),
    appliesTo: cleanList(candidate.appliesTo),
    rationale: candidate.rationale.trim(),
  });
  return { value: { ...value, appliesTo: storableAppliesTo(value.appliesTo) }, redactions };
}

/** |stored| + |skipped| = |sent|. */
function skippedCandidates(
  sent: readonly KnowledgeCandidateInput[],
  storedAt: ReadonlySet<number>,
): { skippedCandidates?: SkippedKnowledgeCandidate[] } {
  const skipped = sent.flatMap(({ sourceSessionId }, candidateIndex): SkippedKnowledgeCandidate[] =>
    storedAt.has(candidateIndex) ? [] : [{ candidateIndex, sourceSessionId, outcome: "skipped_source_voided" }],
  );
  return skipped.length > 0 ? { skippedCandidates: skipped } : {};
}

function skipped(decision: PolicyDecision): KnowledgeCandidateSkippedResult {
  return refusal(decision, { projectRoot: decision.canonicalRoot });
}

/** A candidate to decide, and the folder of the project that takes its Knowledge. */
interface OpenedCandidate {
  readonly candidate: KnowledgeCandidate;
  readonly decision: Extract<PolicyDecision, { allowed: true }>;
}

function requestNotFound(requestId: string) {
  return { outcome: "not_found" as const, requestId, reason: "Knowledge candidate request does not exist." };
}

function noOpenRequest(requestId: string | undefined) {
  return { outcome: "not_found" as const, requestId, reason: "No open Knowledge candidate request." };
}

const idFits = (id: string): boolean => serializedLength(id) <= AGENT_ID_WIDTH;

function toContextRequest(request: KnowledgeCandidateRequest): KnowledgeCandidateContextRequest {
  const { id, projectId, projectName, failureReason, ...rest } = countedSources(request);
  return {
    ...answerId("id", id),
    ...answerId("projectId", projectId),
    ...answerLabel("projectName", projectName),
    ...rest,
    ...answerLabel("failureReason", failureReason),
  };
}

/** A source Session with every item it stores: what it asks of the answer. */
function toSourceSession(row: SourceSessionRow, hasHandoff: boolean): KnowledgeCandidateSourceSession {
  const { values, marks } = readFields("sessions", row, ["workSummary"]);
  const workSummary = {
    decisions: values.workSummary?.decisions ?? [],
    outcomes: values.workSummary?.outcomes ?? [],
    nextSteps: values.workSummary?.nextSteps ?? [],
  };
  const sections = {
    decisions: workSummary.decisions.length,
    outcomes: workSummary.outcomes.length,
    nextSteps: workSummary.nextSteps.length,
  };
  const title = clipToJsonWidth(row.title, AGENT_LABEL_WIDTH);
  const empty = CONTEXT_SECTIONS.every((section) => sections[section] === 0);
  const summary = empty ? truncateAtCodeUnitLimit(row.summary, SUMMARY_PREVIEW_LIMIT) : undefined;
  return {
    id: row.id,
    title: title.text,
    completedAt: row.completed_at,
    checkout: storedSource(row.checkout),
    sections,
    hasHandoff,
    ...(summary ? { summary: summary.text } : { workSummary }),
    ...(title.truncated || summary?.truncated ? { truncated: true } : {}),
    ...marks,
  };
}

/** f: a Session without its content, marked as cut. */
function bareSession(session: KnowledgeCandidateSourceSession): KnowledgeCandidateSourceSession {
  return {
    ...session,
    ...(session.workSummary ? { workSummary: { decisions: [], outcomes: [], nextSteps: [] } } : { summary: "" }),
    truncated: true,
  };
}

/**
 * A Session in at most `room` characters, for `room` >= f: the longest prefix of its decisions, outcomes and nextSteps
 * that fits, the item it ends in cut to what is left. One pass over what it shows: O(room).
 */
function fitSession(session: KnowledgeCandidateSourceSession, room: number): KnowledgeCandidateSourceSession {
  if (serializedLength(session) <= room) return session;
  const fitted = bareSession(session);
  let left = room - serializedLength(fitted);
  if (session.summary !== undefined) {
    return { ...fitted, summary: clipToJsonWidth(session.summary, left + serializedLength("")).text };
  }
  const shown = fitted.workSummary!;
  for (const section of CONTEXT_SECTIONS) {
    for (const item of session.workSummary![section]) {
      const separator = shown[section].length > 0 ? 1 : 0;
      const { text, truncated } = clipToJsonWidth(item, left - separator);
      // A cut that keeps no character of the item shows nothing of it.
      if (truncated && text.length <= 1) return fitted;
      shown[section].push(text);
      if (truncated) return fitted;
      left -= serializedLength(text) + separator;
    }
  }
  return fitted;
}

export function loadExistingKnowledge(db: DatabaseSync, projectId: string): KnownTitles {
  const groups = [
    { status: "active", ...loadTitles(db, projectId, KNOWLEDGE_TITLES, "active", EXISTING_KNOWLEDGE_LIMITS.active) },
    {
      status: "archived",
      ...loadTitles(db, projectId, KNOWLEDGE_TITLES, "archived", EXISTING_KNOWLEDGE_LIMITS.archived),
    },
    {
      status: "rejected",
      ...loadTitles(db, projectId, DECIDED_CANDIDATE_TITLES, "rejected", EXISTING_KNOWLEDGE_LIMITS.rejected),
    },
  ] as const;
  const forks = forkMarks(
    db,
    groups[0].rows.map(({ id }) => id),
  );
  return {
    entries: groups.flatMap(({ status, rows }) =>
      rows.map((row) => toEntry(status === "active" && forks.has(row.id) ? "forked" : status, row)),
    ),
    omitted: Object.fromEntries(groups.map(({ status, omitted }) => [status, omitted])),
  };
}

/** Drops repeated titles per status and kind, shortens them, and orders them for fitting: the strongest duplicate guards first. */
function prepareExistingKnowledge(entries: readonly ExistingKnowledgeEntry[]): ExistingKnowledgeEntry[] {
  const seen = new Set<string>();
  const unique = entries.filter((entry) => {
    const key = JSON.stringify([entry.status, entry.kind, entry.title]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return [...EXISTING_STATUS_ORDER]
    .reverse()
    .flatMap((status) =>
      unique
        .filter((entry) => entry.status === status)
        .map((entry) => ({ ...entry, title: shortenTitle(entry.title) })),
    );
}

function groupExistingKnowledge(entries: readonly ExistingKnowledgeEntry[]): ExistingKnowledge {
  const grouped: ExistingKnowledge = {};
  for (const status of EXISTING_STATUS_ORDER) {
    for (const entry of entries) {
      if (entry.status !== status) continue;
      const kinds = (grouped[status] ??= {});
      (kinds[entry.kind] ??= []).push(entry.title);
    }
  }
  return grouped;
}

/** The grouped shape with empty titles: what the group and kind keys cost, whichever titles are kept. */
function reserveExistingKnowledge(entries: readonly ExistingKnowledgeEntry[]): ExistingKnowledge {
  const reserved: ExistingKnowledge = {};
  for (const { status, kind } of entries) (reserved[status] ??= {})[kind] = [""];
  return reserved;
}

function existingKnowledgeWeight(entry: ExistingKnowledgeEntry): number {
  return JSON.stringify(entry.title).length + 1;
}

/**
 * The grouped titles within `characters` (the candidate handoff's `EXISTING_KNOWLEDGE_CHAR_CAP` unless given), strongest
 * duplicate guards first, and by status how many were left out, there or here.
 */
export function capExistingKnowledge(
  { entries, omitted }: KnownTitles,
  characters: number = EXISTING_KNOWLEDGE_CHAR_CAP,
): Pick<KnowledgeCandidateContext, "existingKnowledge" | "existingKnowledgeOmitted"> {
  const prepared = prepareExistingKnowledge(entries);
  let remaining = characters - JSON.stringify(reserveExistingKnowledge(prepared)).length;
  const kept: ExistingKnowledgeEntry[] = [];
  const left = { ...omitted };
  for (const entry of prepared) {
    if ((remaining -= existingKnowledgeWeight(entry)) >= 0) kept.push(entry);
    else {
      const status = entry.status === "forked" ? "active" : entry.status;
      left[status] = (left[status] ?? 0) + 1;
    }
  }
  const counted = Object.entries(left).filter(([, count]) => count > 0);
  return {
    existingKnowledge: groupExistingKnowledge(kept),
    ...(counted.length > 0 ? { existingKnowledgeOmitted: Object.fromEntries(counted) } : {}),
  };
}

function toEntry(status: ExistingKnowledgeStatus, row: TitleRow): ExistingKnowledgeEntry {
  return { status, kind: row.kind, title: row.title };
}

function shortenTitle(title: string): string {
  return sliceWholeCharacters(title, 0, EXISTING_TITLE_LIMIT);
}

/**
 * The newest titles of one status, read in the order of the source's (project, status, time, id) index so the read stops
 * at the limit. The rest are counted only when the page is full, on that index's (project, status) prefix.
 */
function loadTitles(
  db: DatabaseSync,
  projectId: string,
  source: TitleSource,
  status: string,
  limit: number,
): { rows: TitleRow[]; omitted: number } {
  const rows = db
    .prepare(
      `SELECT t.id, t.kind, t.title FROM ${throughIndex(source.index, "t")} WHERE t.project_id = ? AND t.status = ?
       ORDER BY t.${source.order} DESC, t.id DESC LIMIT ?`,
    )
    .all(projectId, status, limit) as TitleRow[];
  if (rows.length < limit) return { rows, omitted: 0 };
  const { count } = db
    .prepare(`SELECT COUNT(*) AS count FROM ${throughIndex(source.index, "t")} WHERE t.project_id = ? AND t.status = ?`)
    .get(projectId, status) as { count: number };
  return { rows, omitted: count - rows.length };
}

/** Those a voided source holds back too: they return with it, so proposing one again would make a second. */
function loadProposedKnowledge(db: DatabaseSync, projectId: string): KnownTitles {
  const { rows, omitted } = loadTitles(
    db,
    projectId,
    PENDING_CANDIDATE_TITLES,
    "proposed",
    EXISTING_KNOWLEDGE_LIMITS.proposed,
  );
  return { entries: rows.map((row) => toEntry("proposed", row)), omitted: { proposed: omitted } };
}

const REQUEST_COLUMNS = `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name`;
/** A request by its key. */
const REQUEST_BY_ID_SQL = `${REQUEST_COLUMNS} FROM ${throughIndex("sqlite_autoindex_knowledge_candidate_requests_1", "r")} WHERE r.id = ?`;
/** One project's requests, through its (project, status, requested) index. */
const PROJECT_REQUESTS_SQL = `${REQUEST_COLUMNS} FROM ${throughIndex("idx_knowledge_candidate_requests_project", "r")}
  WHERE r.project_id = ?`;
/**
 * The requests in the statuses of the first parameter (JSON) of the tracked projects, or with `given` of the one bound
 * project (its id the second parameter): each status, then each project id, drives one seek of the (project, status)
 * index. As `status IN (...)` on the index, the statistics decided whether SQLite sought each status or stepped through
 * the index past them (`OP_SeekScan`). Cost: a seek per status and project, and the requests found.
 */
function trackedRequestsSql(given: boolean): string {
  return `${REQUEST_COLUMNS} FROM json_each(?) listed_status
    CROSS JOIN ${perTrackedProject("idx_knowledge_candidate_requests_project", "r", given)}
      AND r.status = listed_status.value`;
}
/** A row of `CANDIDATE_SELECT`; `source_admits`: `SOURCE_ADMITS_SQL`. */
export type SelectedCandidateRow = CandidateRow & { source_admits: 0 | 1 };

export const CANDIDATE_SELECT = `SELECT ${candidateColumns("c")}, p.name AS project_name, s.title AS session_title,
    ${SOURCE_ADMITS_SQL("c")} AS source_admits
  FROM knowledge_candidates c
  JOIN projects p ON p.id = c.project_id
  LEFT JOIN sessions s ON s.id = c.session_id`;

/**
 * The Sessions among `ids` new Knowledge or a candidate may come from: stored, not void, and of the project. Read it in
 * the transaction that writes. One primary-key seek per distinct id.
 */
function liveSourceIds(db: DatabaseSync, projectId: string, ids: readonly (string | undefined)[]): Set<string> {
  const live = db.prepare(
    `SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
     WHERE s.id = ? AND s.project_id = ? AND ${SESSION_STANDS_SQL("s")}`,
  );
  return new Set([...new Set(ids)].filter((id): id is string => id !== undefined && !!live.get(id, projectId)));
}

/**
 * Whether its source stops Knowledge being written: it names a Session that is not live. A candidate whose source was
 * permanently deleted names none and is still accepted (`SOURCE_ADMITS_SQL` of a stored candidate). Accepting one by hand
 * and a direct record ask this.
 */
export function sourceBlocksKnowledge(
  db: DatabaseSync,
  projectId: string,
  sessionId: string | null | undefined,
): boolean {
  return !!sessionId && !liveSourceIds(db, projectId, [sessionId]).size;
}

const SOURCE_VOIDED_REASON = REASON_ZH.candidateSourceVoided;

export class KnowledgeCandidateService {
  private readonly backlogSnapshots: DataRevisionCache<KnowledgeCandidateBacklogCounts>;
  private readonly requestInfos: DataRevisionCache<RequestInfo>;
  private readonly listedBacklogs: DataRevisionCache<KnowledgeCandidateBacklog[]>;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: Dependencies,
  ) {
    this.backlogSnapshots = new DataRevisionCache(db);
    this.requestInfos = new DataRevisionCache(db);
    this.listedBacklogs = new DataRevisionCache(db);
  }

  public request(projectRoot: string): RequestKnowledgeCandidatesResult {
    const decision = this.dependencies.checkProjectRoot(projectRoot);
    if (!decision.allowed || !decision.project) {
      return skipped(decision);
    }
    const project = decision.project;
    return writeFor(this.db, forFolder(decision), UNDER_LOCK, (): RequestKnowledgeCandidatesResult => {
      this.recoverStale();
      const open = this.openRequestOf(project.id);
      if (open) {
        return { outcome: "knowledge_candidate_request", duplicate: true, request: toRequest(open) };
      }
      const created = this.createRequest(project.id, false);
      if (!created) {
        return {
          outcome: "knowledge_candidates_not_needed",
          reason: REASON_ZH.candidatesNotNeeded,
        };
      }
      return {
        outcome: "knowledge_candidate_request",
        duplicate: false,
        request: created.request,
        remaining: created.remaining,
      };
    });
  }

  /**
   * The request's source Sessions and the titles already known, in at most B characters:
   *
   *   s = floor((B - F - |server| - K) / max(n, 1)),   f + 1 <= s
   *
   * F is the answer without its Sessions and titles, K the titles (at most `EXISTING_KNOWLEDGE_CHAR_CAP`, and less when
   * a wide server status would leave a Session under f), n <= 10 the listed Sessions, f a Session without content. The
   * room is dealt max-min (`maxMinShares`), so each Session has at least s or all it asks for. O(text read + n log n).
   */
  public context({ budget, ...input }: KnowledgeCandidateContextQuery): KnowledgeCandidateContextResult {
    const capacity = budget?.capacity ?? AGENT_ANSWER_CHARACTERS;
    /** F of an answer, the server status counted: at least the reserve, more once the caller adds more. */
    const frameLength = (answer: object): number =>
      Math.max(serializedLength(answer) - 1 + SERVER_STATUS_RESERVE, budget?.frame(answer) ?? 0);
    const refuse = <Refusal extends Exclude<KnowledgeCandidateContextResult, KnowledgeCandidateContext>>(
      refusal: Refusal,
    ): KnowledgeCandidateContextResult => {
      if (refusal.outcome !== "skipped") return refusal;
      // A stored project folder has no limit of its own.
      const room = capacity - (frameLength(refusal) - serializedLength(refusal));
      return fitRow(refusal as Extract<KnowledgeCandidateContextResult, { outcome: "skipped" }>, room, {
        lists: [],
        textMarks: { projectRoot: "projectRootTruncated" },
      });
    };
    const asked = this.resolveRequest(input);
    if ("outcome" in asked) return refuse(asked);
    const { requestId, scope } = asked;
    const claimed = readContext(
      this.db,
      CANDIDATE_REQUESTS,
      scope,
      requestId,
      (now) => this.claim(requestId, now),
      () => this.claimed(requestId),
    );
    if (!("sources" in claimed)) return refuse(claimed);
    const { known, proposed } = claimed;
    const { sessions, unlisted, unavailable } = claimed.sources;
    const answered = toContextRequest(claimed.request);
    const answerWith = (
      listed: KnowledgeCandidateSourceSession[],
      titles: ReturnType<typeof capExistingKnowledge>,
    ): KnowledgeCandidateContext => ({
      outcome: "knowledge_candidate_context",
      request: answered,
      sessions: listed,
      ...(unlisted > 0 ? { unlistedSessionCount: unlisted } : {}),
      ...(unavailable > 0 ? { unavailableSessionCount: unavailable } : {}),
      ...unreadableSourcesNotice(claimed.request),
      omittedWorkSummarySections: ["scope", "verification"],
      sessionReadWith: "work_get_session",
      ...titles,
    });
    const widestBare = Math.max(0, ...sessions.map((session) => itemWeight(bareSession(session))));
    const titles = capExistingKnowledge(
      { entries: [...known.entries, ...proposed.entries], omitted: { ...known.omitted, ...proposed.omitted } },
      Math.min(
        EXISTING_KNOWLEDGE_CHAR_CAP,
        capacity -
          frameLength(answerWith([], { existingKnowledge: {}, existingKnowledgeOmitted: WIDEST_KNOWLEDGE_OMITTED })) -
          sessions.length * widestBare,
      ),
    );
    const shares = maxMinShares(sessions.map(itemWeight), capacity - frameLength(answerWith([], titles)));
    // A weight counts the comma after the Session, so its text has one character less.
    return answerWith(
      sessions.map((session, index) => fitSession(session, shares[index]! - 1)),
      titles,
    );
  }

  public submit(input: { requestId: string; candidates: KnowledgeCandidateInput[] }): SubmitKnowledgeCandidatesResult {
    const request = this.getRequest(input.requestId);
    if (!request) return requestNotFound(input.requestId);
    const decision = this.dependencies.checkProjectById(request.projectId);
    if (!decision.allowed) {
      return skipped(decision);
    }
    if (!isWorkableStatus("knowledge_candidate_requests", request.status))
      return this.closedAnswer(request, input.candidates);
    const sources = this.sourcesAmong(
      request,
      input.candidates.map(({ sourceSessionId }) => sourceSessionId),
    );
    const outside = input.candidates.flatMap(({ sourceSessionId }, index) =>
      sources.has(sourceSessionId) ? [] : [{ sourceSessionId, index }],
    );
    if (outside[0]) {
      return {
        outcome: "invalid_candidates",
        reason: `sourceSessionId ${outside[0].sourceSessionId} is not one of this request's source Sessions.`,
        code: "source_not_in_request",
        candidateIndexes: outside.map(({ index }) => index),
      };
    }
    const sanitizedCandidates = input.candidates.map(sanitizeCandidate);
    const redactions = combineRedactionSummaries(...sanitizedCandidates.map((candidate) => candidate.redactions));
    const createdAt = nowIso();
    // Read-only, so computed before the write lock; records created after createdAt never compare, so a replay matches.
    const { overlaps, scan: overlapScan } = findKnowledgeCandidateOverlaps(
      this.db,
      { projectId: request.projectId, requestId: request.id, createdAtOrBefore: createdAt },
      sanitizedCandidates.map((candidate) => candidate.value),
    );
    return writeFor(this.db, forFolder(decision), UNDER_LOCK, (): SubmitKnowledgeCandidatesResult => {
      const live = liveSourceIds(this.db, request.projectId, [...sources]);
      const kept = sanitizedCandidates.flatMap((candidate, index) =>
        live.has(candidate.value.sourceSessionId) ? [{ ...candidate, index }] : [],
      );
      // A request takes one submission: this state change decides it, in the transaction that writes the candidates.
      const completed = this.db
        .prepare(
          `UPDATE knowledge_candidate_requests
           SET status = 'completed', completed_at = ?, candidate_count = ?, failure_reason = NULL
           WHERE id = ? AND status IN ${OPEN_SQL} RETURNING id`,
        )
        .get(createdAt, kept.length, request.id);
      if (!completed) {
        const current = this.getRequest(request.id);
        return current ? this.closedAnswer(current, input.candidates) : requestNotFound(request.id);
      }
      const insert = this.db.prepare(
        `INSERT INTO knowledge_candidates (
           id, request_id, project_id, session_id, kind, title, body, tags_json, references_json,
           applies_to_json, rationale, status, created_at, overlaps_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?)`,
      );
      const candidates = kept.map(({ value: candidate, index }) => {
        const id = randomUUID();
        insert.run(
          id,
          request.id,
          request.projectId,
          candidate.sourceSessionId,
          candidate.kind,
          candidate.title,
          candidate.body,
          JSON.stringify(candidate.tags),
          JSON.stringify(candidate.references),
          JSON.stringify(candidate.appliesTo),
          candidate.rationale,
          createdAt,
          storedOverlapsJson(overlaps[index] ?? []),
        );
        return withOverlapList(this.getCandidate(id)!, overlaps[index]);
      });
      const next = this.openNextRequest(request.projectId);
      return {
        outcome: "knowledge_candidates_submitted",
        request: this.getRequest(request.id)!,
        candidates,
        ...skippedCandidates(input.candidates, new Set(kept.map(({ index }) => index))),
        completeness: combineCompleteness(COMPLETE, [overlapScan]),
        redactions,
        ...nextField(next),
      };
    });
  }

  public cancel(requestId: string): CancelKnowledgeCandidateRequestResult {
    const request = this.getRequest(requestId);
    if (!request) return requestNotFound(requestId);
    const decision = this.dependencies.checkProjectById(request.projectId);
    if (!decision.allowed) {
      return skipped(decision);
    }
    return writeFor(this.db, forFolder(decision), UNDER_LOCK, (): CancelKnowledgeCandidateRequestResult => {
      const current = this.getRequest(requestId);
      if (!current) return requestNotFound(requestId);
      const duplicate = current.status === "cancelled";
      if (!duplicate && !isWorkableStatus("knowledge_candidate_requests", current.status)) {
        return { outcome: "request_not_open", request: current, reason: closedRequestReason(current.status) };
      }
      if (!duplicate) {
        this.db
          .prepare(
            "UPDATE knowledge_candidate_requests SET status = 'cancelled', completed_at = ?, failure_reason = NULL WHERE id = ?",
          )
          .run(nowIso(), requestId);
      }
      return {
        outcome: "knowledge_candidate_request_cancelled",
        request: this.getRequest(requestId)!,
        duplicate,
      };
    });
  }

  public list(input: KnowledgeCandidateListInput): KnowledgeCandidateListResult {
    let projectId: string | undefined;
    if (input.projectRoot) {
      const decision = this.dependencies.checkProjectRoot(input.projectRoot);
      if (!decision.allowed || !decision.project) {
        return skipped(decision);
      }
      projectId = decision.project.id;
    }
    this.recoverStale(projectId);
    const page = readCandidatePage(
      this.db,
      { projectId, status: input.status ?? "proposed", ...(input.reviewedBy ? { reviewedBy: input.reviewedBy } : {}) },
      { cursor: input.cursor, limit: input.limit },
    );
    if ("outcome" in page) return page;
    const items = this.withStoredOverlaps(page.items);
    const listed = { outcome: "knowledge_candidates" as const, items, completeness: page.completeness };
    // A cursor call continues the list alone; the total, the open requests and the backlog belong to the first page.
    if (input.cursor) return listed;
    const unended = this.toldRequests(UNENDED_CANDIDATE_STATUSES, projectId);
    const [openRequests, elsewhereRequests] = [true, false].map((workable) =>
      unended.filter(({ status }) => isWorkableStatus("knowledge_candidate_requests", status) === workable),
    );
    const backlog = this.listedBacklogs.get(projectId ?? "", () =>
      summarizeBacklogByProject(
        loadUncoveredBacklogSessions(this.db, projectId),
        countUnreadableRequests(this.db, projectId),
      ).filter((counts) => counts.highValueSessions > 0),
    );
    return { ...listed, total: page.total!, openRequests, elsewhereRequests, backlog };
  }

  /** The status read and the writes it allows are one transaction: a candidate is decided once. */
  public decide(input: DecideKnowledgeCandidateInput): DecideKnowledgeCandidateResult {
    const { candidateId } = input;
    const admit = (): Admission<OpenedCandidate, DecideKnowledgeCandidateResult> => {
      const candidate = this.getCandidate(candidateId);
      if (!candidate) return { refused: { outcome: "not_found", candidateId } };
      const decision = this.dependencies.checkProjectById(candidate.projectId);
      if (!decision.allowed) return { refused: skipped(decision) };
      return { found: { candidate, decision } };
    };
    return writeAdmitted(this.db, admit, UNDER_LOCK, (opened) => this.decideInTransaction(input, opened));
  }

  public openRequests(projectId?: string, limit = 5): KnowledgeCandidateRequest[] {
    this.recoverStale(projectId);
    return this.toldRequests(OPEN_STATUSES.knowledge_candidate_requests, projectId, limit);
  }

  /** The unended requests in `statuses`, newest first by (requested_at, id). One that stalled is open still, so the marking moves none in or out. */
  private toldRequests(statuses: readonly string[], projectId?: string, limit = -1): KnowledgeCandidateRequest[] {
    return runReadTransaction(this.db, () => {
      const { row: asMarked } = asMarkedAt(this.db, CANDIDATE_REQUESTS, { projectId });
      const rows = prepared(
        this.db,
        `${trackedRequestsSql(projectId !== undefined)} ORDER BY r.requested_at DESC, r.id DESC LIMIT ?`,
      ).all(JSON.stringify(statuses), ...(projectId ? [projectId] : []), limit) as RequestRow[];
      return rows.map((row) => toRequest(asMarked(row)));
    });
  }

  public contextBacklog(projectId: string, now = Date.now()): KnowledgeCandidateBacklog | undefined {
    const requests = this.requestInfo(projectId);
    if (requests.hasOpenRequest) {
      return undefined;
    }
    if (
      requests.lastRequestedAt !== undefined &&
      now - Date.parse(requests.lastRequestedAt) <= CONTEXT_BACKLOG_MIN_DAYS_SINCE_REQUEST * DAY_MS
    ) {
      return undefined;
    }
    // The hint is advisory: a failure of its signals must never fail the read-only context.
    let counts: KnowledgeCandidateBacklogCounts;
    try {
      counts = this.backlogCounts(projectId);
    } catch {
      return undefined;
    }
    return counts.highValueSessions < CONTEXT_BACKLOG_MIN_HIGH_VALUE ? undefined : { projectId, ...counts };
  }

  private decideInTransaction(
    input: DecideKnowledgeCandidateInput,
    { candidate, decision }: OpenedCandidate,
  ): DecideKnowledgeCandidateResult {
    if (candidate.status !== "proposed") {
      return { outcome: "already_decided", candidate };
    }
    const decidedAt = nowIso();
    if (input.decision === "reject") {
      this.db
        .prepare(
          "UPDATE knowledge_candidates SET status = 'rejected', decided_at = ?, reviewed_by = 'user' WHERE id = ?",
        )
        .run(decidedAt, candidate.id);
      return { outcome: "knowledge_candidate_decided", candidate: this.getCandidate(candidate.id)! };
    }
    if (sourceBlocksKnowledge(this.db, candidate.projectId, candidate.sessionId)) {
      return { outcome: "skipped_source_voided", candidate, reason: SOURCE_VOIDED_REASON };
    }
    const edits = input.edits ?? {};
    const lists = copiedLists(candidate, edits);
    if ("outcome" in lists) return lists;
    const recorded = this.dependencies.recordKnowledge(
      {
        projectRoot: decision.project.rootPath,
        idempotencyKey: `knowledge-candidate-${candidate.id}`,
        kind: edits.kind ?? candidate.kind,
        title: edits.title?.trim() || candidate.title,
        body: edits.body?.trim() || candidate.body,
        ...(candidate.sessionId ? { sessionId: candidate.sessionId } : {}),
        ...lists,
      },
      { actor: "user", decision, sourceIsLive: true },
    );
    // Anyone can record under this key, so Knowledge of other content may already hold it: the candidate stays open.
    if (recorded.outcome === "idempotency_conflict") {
      return {
        outcome: "idempotency_conflict",
        reason: REASON_ZH.candidateKeyTaken,
      };
    }
    if (recorded.outcome !== "knowledge_recorded") {
      return recorded.outcome === "skipped"
        ? refusal(recorded, { projectRoot: recorded.projectRoot })
        : { outcome: "not_found", candidateId: candidate.id };
    }
    this.db
      .prepare(
        "UPDATE knowledge_candidates SET status = 'accepted', decided_at = ?, knowledge_id = ?, reviewed_by = 'user' WHERE id = ?",
      )
      .run(decidedAt, recorded.knowledge.id, candidate.id);
    return {
      outcome: "knowledge_candidate_decided",
      candidate: this.getCandidate(candidate.id)!,
      knowledge: recorded.knowledge,
    };
  }

  /** The sources of a request among `ids`: where nobody can read its list, every Session of its project may be one. */
  private sourcesAmong(request: KnowledgeCandidateRequest, ids: readonly string[]): ReadonlySet<string> {
    if (!request.unreadable) return new Set(request.sourceSessionIds);
    const ofProject = this.db.prepare(
      `SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ? AND s.project_id = ?`,
    );
    return new Set(ids.filter((id) => ofProject.get(id, request.projectId)));
  }

  /** What a submission to a closed request gets: the first answer when it is the same submission, else a refusal. */
  private closedAnswer(
    request: KnowledgeCandidateRequest,
    candidates: KnowledgeCandidateInput[],
  ): SubmitKnowledgeCandidatesResult {
    return (
      this.replaySubmission(request, candidates) ?? {
        outcome: "request_not_open",
        request,
        reason: closedRequestReason(request.status),
      }
    );
  }

  private replaySubmission(
    request: KnowledgeCandidateRequest,
    candidates: KnowledgeCandidateInput[],
  ): SubmitKnowledgeCandidatesResult | undefined {
    if (request.status !== "completed") return undefined;
    const rows = this.db
      .prepare(`${CANDIDATE_SELECT} WHERE c.request_id = ? ORDER BY c.rowid ASC`)
      .all(request.id) as CandidateRow[];
    const stored = rows.map(toCandidate);
    const sanitized = candidates.map(sanitizeCandidate);
    const submitted = sanitized.map((candidate) => candidateFingerprint(candidate.value));
    // The first write may have left some out: the stored ones are the sent ones in order, and every other one still
    // names a source that takes no candidate. Skips are not stored, so once such a source is restored this is no replay.
    const keptAt = new Set<number>();
    let at = 0;
    for (const candidate of stored) {
      const print = candidateFingerprint({ ...candidate, sourceSessionId: candidate.sessionId });
      while (at < submitted.length && submitted[at] !== print) at += 1;
      if (at === submitted.length) return undefined;
      keptAt.add(at);
      at += 1;
    }
    const left = sanitized.flatMap(({ value }, index) => (keptAt.has(index) ? [] : [value.sourceSessionId]));
    const sources = this.sourcesAmong(request, left);
    const live = liveSourceIds(this.db, request.projectId, left);
    if (left.some((id) => !sources.has(id) || live.has(id))) return undefined;
    const legacy = rows.filter((row) => row.overlaps_json === null).map(toCandidate);
    const scope = {
      projectId: request.projectId,
      requestId: request.id,
      createdAtOrBefore: stored[0]?.createdAt ?? request.completedAt ?? nowIso(),
    };
    const recomputed = findKnowledgeCandidateOverlaps(this.db, scope, legacy).overlaps;
    const legacyOverlaps = new Map(legacy.map((candidate, index) => [candidate.id, recomputed[index]]));
    const storedOverlaps = new Map(this.withStoredOverlaps(rows).map((candidate) => [candidate.id, candidate]));
    return {
      outcome: "knowledge_candidates_submitted",
      duplicate: true,
      request,
      candidates: stored.map((candidate) =>
        legacyOverlaps.has(candidate.id)
          ? withOverlapList(candidate, legacyOverlaps.get(candidate.id))
          : storedOverlaps.get(candidate.id)!,
      ),
      ...skippedCandidates(candidates, keptAt),
      // The same scope as the first answer, counted against today's records: once records leave the counted statuses,
      // a replay can say complete where the first answer said partial (Phase 1, #551).
      completeness: combineCompleteness(COMPLETE, [overlapScanOf(this.db, scope)]),
      redactions: combineRedactionSummaries(...sanitized.map((candidate) => candidate.redactions)),
      ...nextField(this.existingNextRequest(request.projectId)),
    };
  }

  private createRequest(
    projectId: string,
    highValueOnly: boolean,
  ): { request: KnowledgeCandidateRequest; remaining: KnowledgeCandidateBacklogCounts } | undefined {
    const uncovered = loadUncoveredBacklogSessions(this.db, projectId);
    const sourceSessionIds = selectRequestSessions(uncovered, MAX_SOURCE_SESSIONS, highValueOnly).map(
      (session) => session.id,
    );
    if (sourceSessionIds.length === 0) return undefined;
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO knowledge_candidate_requests (id, project_id, status, requested_at, source_session_ids_json)
         VALUES (?, ?, 'pending', ?, ?)`,
      )
      .run(id, projectId, nowIso(), JSON.stringify(sourceSessionIds));
    return {
      request: this.getRequest(id)!,
      remaining: summarizeBacklog(uncovered, this.unreadableRequestsOf(projectId), new Set(sourceSessionIds)),
    };
  }

  private openNextRequest(projectId: string): NextRequest | undefined {
    if (this.openRequestOf(projectId)) return undefined;
    const created = this.createRequest(projectId, true);
    return created && toNextRequest(created.request, created.remaining);
  }

  private existingNextRequest(projectId: string): NextRequest | undefined {
    const open = this.openRequestOf(projectId);
    return open && toNextRequest(toRequest(open), this.countBacklog(projectId));
  }

  private openRequestOf(projectId: string): RequestRow | undefined {
    return this.db
      .prepare(
        `${PROJECT_REQUESTS_SQL} AND r.status IN ${OPEN_SQL}
         ORDER BY r.requested_at DESC LIMIT 1`,
      )
      .get(projectId) as RequestRow | undefined;
  }

  /** One seek per status of the (project, status, requested) index, however long the project's history. */
  private newestRequestOf(projectId: string): RequestRow | undefined {
    const newestIn = this.db.prepare(
      `${PROJECT_REQUESTS_SQL} AND r.status = ? ORDER BY r.requested_at DESC, r.id DESC LIMIT 1`,
    );
    return requestStatuses("knowledge_candidate_requests")
      .flatMap((status) => (newestIn.get(projectId, status) as RequestRow | undefined) ?? [])
      .sort((a, b) => b.requested_at.localeCompare(a.requested_at) || b.id.localeCompare(a.id))[0];
  }

  private withStoredOverlaps(rows: readonly CandidateRow[]): KnowledgeCandidate[] {
    const parsed = rows.map((row) => storedOverlapsOf(row.overlaps_json));
    const resolved = resolveStoredOverlaps(
      this.db,
      rows.map((row, index) => ({ projectId: row.project_id, overlaps: parsed[index]! })),
    );
    return rows.map((row, index) => withOverlapList(toCandidate(row), resolved[index]));
  }

  private requestInfo(projectId: string): RequestInfo {
    return this.requestInfos.get(projectId, () => {
      const row = this.db
        .prepare(
          `SELECT MAX(requested_at) AS last_requested_at,
                  COALESCE(MAX(status IN ${OPEN_SQL}), 0) AS has_open
           FROM ${throughIndex("idx_knowledge_candidate_requests_project", "r")}
           WHERE r.project_id = ? AND r.status NOT IN ${unpacedStatusSql("knowledge_candidate_requests")}`,
        )
        .get(projectId) as { last_requested_at: string | null; has_open: number };
      return { hasOpenRequest: row.has_open === 1, lastRequestedAt: row.last_requested_at ?? undefined };
    });
  }

  private backlogCounts(projectId: string): KnowledgeCandidateBacklogCounts {
    return this.backlogSnapshots.get(projectId, () => this.countBacklog(projectId));
  }

  private countBacklog(projectId: string): KnowledgeCandidateBacklogCounts {
    return summarizeBacklog(loadUncoveredBacklogSessions(this.db, projectId), this.unreadableRequestsOf(projectId));
  }

  private unreadableRequestsOf(projectId: string): number | undefined {
    return countUnreadableRequests(this.db, projectId).get(projectId);
  }

  /** The request a context call names, and the project its claim is for: the folder's, or the request's own. */
  private resolveRequest(input: {
    requestId?: string;
    projectRoot?: string;
  }):
    | { requestId: string; scope: OneProject<{ projectRoot: string }> }
    | Exclude<ContextRefusal, { outcome: "request_not_open" }> {
    const byId = input.requestId ? this.getRequest(input.requestId) : undefined;
    if (!byId && (input.requestId || !input.projectRoot)) return noOpenRequest(input.requestId);
    const decision = byId
      ? this.dependencies.checkProjectById(byId.projectId)
      : this.dependencies.checkProjectRoot(input.projectRoot!);
    if (!decision.allowed) return skipped(decision);
    const requestId =
      byId?.id ??
      currentRequest("knowledge_candidate_requests", this.openRequestOf(decision.project.id), () =>
        this.newestRequestOf(decision.project.id),
      )?.id;
    return requestId ? { requestId, scope: forFolder(decision) } : noOpenRequest(undefined);
  }

  private claim(requestId: string, now: string): void {
    this.db
      .prepare(
        `UPDATE knowledge_candidate_requests SET status = 'processing', started_at = ?, failure_reason = NULL
         WHERE id = ? AND status IN ${OPEN_SQL}`,
      )
      .run(now, requestId);
  }

  /** Undefined while the request is open and not claimed. */
  private claimed(requestId: string): ContextRefusal | ClaimedRequest | undefined {
    const request = this.getRequest(requestId);
    if (!request) {
      const { requestId: id, ...missing } = requestNotFound(requestId);
      return { ...missing, ...answerId("requestId", id) };
    }
    if (request.status !== "processing") {
      if (isWorkableStatus("knowledge_candidate_requests", request.status)) return undefined;
      return {
        outcome: "request_not_open",
        request: toContextRequest(request),
        reason: closedRequestReason(request.status),
      };
    }
    return {
      request,
      sources: this.sourceSessions(request.sourceSessionIds),
      known: loadExistingKnowledge(this.db, request.projectId),
      proposed: loadProposedKnowledge(this.db, request.projectId),
    };
  }

  /** The first ten live sources whose id fits an answer, in the request's order, and how many of the others are live. */
  private sourceSessions(ids: readonly string[]): ClaimedRequest["sources"] {
    const read = this.db.prepare(
      `SELECT id, title, summary, completed_at, checkout, work_summary_json FROM sessions
       WHERE id = ? AND voided_at IS NULL`,
    );
    const live = this.db.prepare("SELECT 1 FROM sessions WHERE id = ? AND voided_at IS NULL");
    const handoff = this.db.prepare(
      "SELECT EXISTS (SELECT 1 FROM raw_snapshots WHERE session_id = ? AND content <> '') AS found",
    );
    const sessions: KnowledgeCandidateSourceSession[] = [];
    let unlisted = 0;
    let unavailable = 0;
    for (const id of ids) {
      if (sessions.length < MAX_SOURCE_SESSIONS && idFits(id)) {
        const row = read.get(id) as SourceSessionRow | undefined;
        if (row) sessions.push(toSourceSession(row, (handoff.get(id) as { found: number }).found === 1));
        else unavailable += 1;
      } else if (live.get(id)) unlisted += 1;
      else unavailable += 1;
    }
    return { sessions, unlisted, unavailable };
  }

  private getRequest(id: string): KnowledgeCandidateRequest | undefined {
    const row = this.db.prepare(REQUEST_BY_ID_SQL).get(id) as RequestRow | undefined;
    return row ? toRequest(row) : undefined;
  }

  private getCandidate(id: string): KnowledgeCandidate | undefined {
    const row = this.db.prepare(`${CANDIDATE_SELECT} WHERE c.id = ?`).get(id) as CandidateRow | undefined;
    return row ? toCandidate(row) : undefined;
  }

  private recoverStale(projectId?: string): void {
    failStalledRequests(this.db, CANDIDATE_REQUESTS, { projectId });
  }
}
