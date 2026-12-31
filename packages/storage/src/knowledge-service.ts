import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  combineCompleteness,
  contradictionsShown,
  KNOWLEDGE_CONTENT_FIELDS,
  KNOWLEDGE_WRITE_BASIS,
  KNOWLEDGE_CONVENTION_LIMIT,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { prepared } from "./prepared-statements.js";
import { advancedAtSql } from "./version-rank.js";
import type {
  AgentReviewLaterSession,
  FinalizeSessionInput,
  KnowledgeAuditAction,
  KnowledgeAuditRecord,
  KnowledgeConventionActor,
  KnowledgeConventionRefusal,
  KnowledgeConventionWithdrawalReason,
  KnowledgeEvidence,
  KnowledgeFeedbackCounts,
  KnowledgeHistoryQuery,
  KnowledgeHistoryResult,
  KnowledgeQuery,
  KnowledgeQueryResult,
  KnowledgeCursorQuery,
  KnowledgeCursorResult,
  KnowledgeRecord,
  KnowledgeSkippedResult,
  KnowledgeStaleness,
  KnowledgeVerdictRefusal,
  KnowledgeVerdictRefusedResult,
  KnowledgeWarningCode,
  PendingCompleteness,
  PolicyDecision,
  ProjectRecord,
  RecordedKnowledgeResult,
  RecordKnowledgeInput,
  RecordKnowledgeResult,
  KeepKnowledgeForkInput,
  KeepKnowledgeForkResult,
  KnowledgeForkQueryResult,
  SetKnowledgeConventionInput,
  SetKnowledgeConventionResult,
  UpdatedKnowledgeResult,
  KnowledgeFeedbackWarningCode,
  SessionSideEffects,
  KnowledgePersonWriteAnswer,
  StoredBeforeResult,
  UpdateKnowledgeByPersonInput,
  UpdateKnowledgeByPersonResult,
  UpdateKnowledgeInput,
  UpdateKnowledgeResult,
} from "@work-intelligence/core";
import { storableAppliesTo } from "./applies-to-match.js";
import { broadAppliesToWarning, scanAppliesToBreadth, BreadthWindows } from "./knowledge-breadth.js";
import { codedWarnings, type CodedWarning } from "./coded-warnings.js";
import { basisOf, sameContent, sentBefore, staleWrite, type StoredOperation } from "./knowledge-person-write.js";
import { ownStatus, type StoredStatus } from "./knowledge-own-status.js";
import { replacedKnowledgeText } from "./knowledge-replaced-text.js";
import { sourceBlocksKnowledge } from "./knowledge-candidates.js";
import { forkMarks, forkMarksOf, forkOf, KEPT_BRANCHES_FIELD, onCircle, rulesOf } from "./knowledge-forks.js";
import {
  broadChangesSince,
  catchUpStaleness,
  countLaterSessions,
  laterChanges,
  newestChanges,
  readStaleness,
  shownChanges,
  type LaterChange,
  type LaterCount,
  type StalenessOnce,
  type StalenessState,
} from "./knowledge-staleness.js";
import { SESSION_PATHS } from "./projector/session-paths.js";
import { REASON_ZH } from "./result-reason-text.js";
import { runAfterImmediateTransaction, runReadTransaction } from "./sqlite-transaction.js";
import {
  readAuditPage,
  readChangesPage,
  readFeedbackWithTotals,
  readHistoryCursorPage,
} from "./knowledge-history-pages.js";
import { keysetScope } from "./query/keyset.js";
import { CONFIRMED_CONVENTION_SQL } from "./query/knowledge-index-sql.js";
import { cleanList, knowledgeColumns, toKnowledge, withKnowledgeDefaults } from "./session-record-codecs.js";
import type { KnowledgeRow } from "./session-record-codecs.js";
import type { ReadScope } from "./read-scope.js";
import { combineRedactionSummaries, redactFields, redactText } from "./secret-redaction.js";
import { redactStoredCopy } from "./stored-json-shapes.js";
import { knowledgeRevision } from "./agent-decision-order.js";
import {
  judgeDirectWrite,
  personStanding,
  recordDirectVerdict,
  type VerdictId,
  type WithdrawnMark,
} from "./agent-verdicts.js";
import {
  COUNTED_FEEDBACK_SQL,
  IN_DOUBT_SQL,
  insertPersonsReport,
  KNOWLEDGE_DOUBT_SQL,
  knowledgeDoubtOf,
  CONVENTION_LOST_SQL,
  markedInDoubtIds,
  parseReportTotals,
  personsReportTime,
  recordSessionReport,
  REPORT_TOTALS_SQL,
  type KnowledgeDoubtRow,
  type ReportTotals,
} from "./knowledge-feedback.js";
import { DataRevisionCache, readConnectionDatabaseId } from "./data-revision-cache.js";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson, PROJECT_NAME_SQL, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import { projectAsAsked, refusal } from "./policy-helper.js";
import { admitting, forFolder, UNDER_LOCK, writeAdmitted, writeFor } from "./observation-stamp.js";
import { keptCopy } from "./stored-value-limits.js";

export interface KnowledgeFeedbackResult {
  /** Each id not recorded as sent, with the code that says which list holds it. */
  warningItems: Array<{ id: string; code: KnowledgeFeedbackWarningCode }>;
  counts?: KnowledgeFeedbackCounts;
  /** The Knowledge whose convention mark a contradiction took away, and that whose lost mark taking one back left lost. */
  conventions: Pick<SessionSideEffects, "conventionsWithdrawn" | "conventionsStillWithdrawn">;
}

/** How Knowledge ids a Session named stand: reported by it since (withdrawn or not), or not in its project. */
export interface NamedKnowledge {
  readonly done: ReadonlySet<string>;
  /** Those that lost their convention mark to a doubt and do not have it again. */
  readonly conventionLost: ReadonlySet<string>;
  readonly blocked: ReadonlyMap<string, { readonly code: "not_found" }>;
}

export interface WithdrawnConfirmation {
  withdrawn: boolean;
}

export interface KnowledgeServiceDependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
  searchKnowledge(options: KnowledgeQuery): KnowledgeQueryResult | KnowledgeSkippedResult;
  searchKnowledgeByCursor(options: KnowledgeCursorQuery): KnowledgeCursorQueryResult;
}

export type KnowledgeCursorQueryResult =
  KnowledgeCursorResult | KnowledgeSkippedResult | { outcome: "invalid_cursor"; reason: string };

type StalenessSignals = Pick<KnowledgeRecord, "possiblyStale" | "broadChangesSince">;

/** A record with what later work says of it; `completeness` only when that could not be told in full. */
export interface TrustedKnowledge {
  knowledge: KnowledgeRecord;
  completeness?: PendingCompleteness;
}

type LaterCounts = Pick<KnowledgeStaleness, "sessionCount" | "directSessions" | "areaSessions">;

/** The later Sessions of a record, and what a reader is shown of them when that was asked for. */
export interface LaterSessions {
  changes: readonly LaterChange[];
  shown?: { sessions: readonly AgentReviewLaterSession[]; counts: LaterCounts };
}

/** Where a record comes from, when that is not an Agent's own call. */
export interface RecordOrigin {
  actor: KnowledgeConventionActor;
  /** The Agent review verdict this replaces `supersedesId` for, already judged. */
  verdictId?: VerdictId;
  /** That of the input's folder, from a caller whose transaction has asked for it. */
  decision?: PolicyDecision;
  /** The caller's transaction has found the source Session live. */
  sourceIsLive?: boolean;
}

interface AppliedKnowledgeRow {
  session_id: string;
  knowledge_id: string;
}

/** One Knowledge item by its key, with its project's name; the project is checked by the caller. */
const KNOWLEDGE_IN_PROJECT_SQL = `SELECT ${knowledgeColumns("k", ["change_seq"])}, ${PROJECT_NAME_SQL("k")} AS project_name
  FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")} WHERE k.id = ? AND k.project_id = ?`;
const KNOWLEDGE_BY_IDS_SQL = `SELECT ${knowledgeColumns("k")}, ${PROJECT_NAME_SQL("k")} AS project_name
  FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value ORDER BY ids.key`;
const FORK_RULES_LIMIT = 20;
/** An active Knowledge item replacing `k`, found through the index of replacements by what they replace. */
const ACTIVE_SUCCESSOR_SQL = (alias: string) => `SELECT 1 FROM ${throughIndex("idx_knowledge_supersedes", "successor")}
  WHERE successor.supersedes_id = ${alias}.id AND successor.status = 'active'`;

export const CONVENTION_WITHDRAWN_WARNING =
  "This Knowledge was a user-confirmed project convention and this change withdrew it. Tell the user; they can confirm it again in the Web UI.";

const CONTRADICTIONS_NOT_NAMED_WARNING =
  "This confirmation settled every report against the Knowledge, because the call did not say which ones were read.";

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

type StoredChainRow = ChainRow & StoredStatus;

/** What the supersede rule says of the items around a write, each list in id order. */
export interface Supersession {
  /** Shown active behind an active newer version. */
  superseded: string[];
  /** Behind one still, and shown archived for that alone (`status_overridden`). */
  held: string[];
  /** Shown archived for that alone, with no active newer version left. */
  released: string[];
}

const CHAIN_COLUMNS =
  "k.id, k.project_id AS projectId, k.status, k.status_overridden AS overridden, k.supersedes_id AS supersedesId";

/** The rows by the item each replaces. */
function successorsAmong(rows: Iterable<StoredChainRow>): Map<string, StoredChainRow[]> {
  const successors = new Map<string, StoredChainRow[]>();
  for (const row of rows) {
    if (row.supersedesId === null) continue;
    const list = successors.get(row.supersedesId);
    if (list) list.push(row);
    else successors.set(row.supersedesId, [row]);
  }
  return successors;
}

/** The chains around some items, `planned` laid over the stored rows, read level by level: one query for each. */
class SupersedeChains {
  public readonly rows: Map<string, StoredChainRow>;
  private readonly planned: ReadonlySet<string>;
  private readonly plannedSuccessors: ReadonlyMap<string, readonly StoredChainRow[]>;
  private readonly byId: StatementSync;
  private readonly bySuperseded: StatementSync;
  private readonly followed = new Set<string>();

  public constructor(db: DatabaseSync, planned: ReadonlyMap<string, ChainRow>) {
    // A write gives a row its own status and nothing over it.
    this.rows = new Map([...planned].map(([id, row]) => [id, { ...row, overridden: 0 }]));
    this.planned = new Set(planned.keys());
    this.plannedSuccessors = successorsAmong(this.rows.values());
    this.byId = db.prepare(`SELECT ${CHAIN_COLUMNS} FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")}
      ON k.id = ids.value`);
    this.bySuperseded = db.prepare(`SELECT ${CHAIN_COLUMNS} FROM json_each(?) ids
      CROSS JOIN ${throughIndex("idx_knowledge_supersedes", "k")} ON k.supersedes_id = ids.value`);
  }

  /** The item this one replaced, when both are of one project. */
  public readonly previous = (id: string): string | undefined => {
    const row = this.rows.get(id)!;
    const earlier = row.supersedesId === null ? undefined : this.rows.get(row.supersedesId);
    return earlier?.projectId === row.projectId ? earlier.id : undefined;
  };

  /** Reads the items and everything that replaced them. */
  public readLater(ids: readonly string[]): void {
    this.load(ids);
    for (let level = ids.filter((id) => this.rows.has(id)); level.length > 0;) {
      level = [...new Set(level)].filter((id) => !this.followed.has(id));
      for (const id of level) this.followed.add(id);
      if (level.length === 0) return;
      level = this.replacing(level);
    }
  }

  /** Reads everything the items replaced; which items that and they are. */
  public readEarlier(ids: Iterable<string>): Set<string> {
    const reached = new Set([...ids].filter((id) => this.rows.has(id)));
    for (let level = [...reached]; level.length > 0;) {
      const earlier = level.flatMap((id) => this.rows.get(id)!.supersedesId ?? []);
      this.load(earlier);
      level = [...new Set(earlier)].filter((id) => this.rows.has(id) && !reached.has(id));
      for (const id of level) reached.add(id);
    }
    return reached;
  }

  private replacing(ids: readonly string[]): string[] {
    const stored = this.bySuperseded.all(JSON.stringify(ids)) as unknown as StoredChainRow[];
    const successors = [
      ...ids.flatMap((id) => this.plannedSuccessors.get(id) ?? []),
      ...stored.filter((row) => !this.planned.has(row.id)),
    ].filter((row) => row.projectId === this.rows.get(row.supersedesId!)!.projectId);
    for (const row of successors) if (!this.rows.has(row.id)) this.rows.set(row.id, row);
    return successors.map(({ id }) => id);
  }

  private load(ids: readonly string[]): void {
    const missing = ids.filter((id) => !this.rows.has(id));
    if (missing.length === 0) return;
    for (const row of this.byId.all(JSON.stringify(missing)) as unknown as StoredChainRow[]) this.rows.set(row.id, row);
  }
}

/**
 * The one supersede rule, for a write as planned or as stored: an item whose own status is active is superseded while
 * an active item outside any cycle reaches it along `supersedes_id`, so one version of a rule stays shown as active.
 * `planned` is laid over the stored rows, and only the chains of `writtenIds` are walked: level by level over the
 * primary key and idx_knowledge_supersedes, O(rows of those chains) with one query per level.
 */
export function supersession(
  db: DatabaseSync,
  writtenIds: readonly string[],
  planned: ReadonlyMap<string, ChainRow> = new Map(),
): Supersession {
  if (writtenIds.length === 0) return { superseded: [], held: [], released: [] };
  const chains = new SupersedeChains(db, planned);
  chains.readLater(writtenIds);
  const overridden = [...chains.readEarlier(chains.rows.keys())].filter((id) => chains.rows.get(id)!.overridden === 1);
  // Another replacement of such an item may still hold it back.
  chains.readLater(overridden);

  // Nothing says which version of a cycle replaced which, so an active item on one archives nothing.
  const cyclic = onCircle(chains.rows.keys(), chains.previous);
  const behind = new Set<string>();
  for (const [head, row] of chains.rows) {
    if (ownStatus(row) !== "active" || cyclic.has(head)) continue;
    for (let id = chains.previous(head); id !== undefined && !behind.has(id); id = chains.previous(id)) behind.add(id);
  }
  return {
    superseded: [...behind].filter((id) => chains.rows.get(id)!.status === "active").sort(),
    held: overridden.filter((id) => behind.has(id)).sort(),
    released: overridden.filter((id) => !behind.has(id)).sort(),
  };
}

/**
 * Archives items as a user's or an Agent's action at `now`: each loses its convention mark and gets an audit row. All of
 * them are active by their own status, also one a newer version already hid.
 */
export function archiveKnowledge(
  db: DatabaseSync,
  ids: readonly string[],
  now: string,
  /** The Agent verdict that archives one of them, whose audit row takes its ID. */
  verdict?: { id: VerdictId; knowledgeId: string },
): { conventionsWithdrawn: number } {
  let conventionsWithdrawn = 0;
  for (const id of ids) {
    const before: KnowledgeRecord = { ...toKnowledge(knowledgeRowById(db, id)!), status: "active" };
    const after: KnowledgeRecord = { ...before, status: "archived" };
    const conventionWithdrawn = withdrawConvention(after, "superseded", "system", now);
    if (conventionWithdrawn) conventionsWithdrawn += 1;
    const written = db
      .prepare(
        `UPDATE knowledge SET status = 'archived', updated_at = ${advancedAtSql("knowledge", "@now")},
           convention_confirmed_at = ?, convention_withdrawal_json = ?
         WHERE id = ? RETURNING updated_at`,
      )
      .get(
        { now },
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
      occurredAt: now,
    });
  }
  return { conventionsWithdrawn };
}

/** Archives everything a written item replaced, as part of the action at `now` that wrote it. */
function archiveBehind(
  db: DatabaseSync,
  id: string,
  now: string,
  verdict?: { id: VerdictId; knowledgeId: string },
): { conventionsWithdrawn: number } {
  const { superseded, held } = supersession(db, [id]);
  if (held.length > 0) {
    db.prepare("UPDATE knowledge SET status_overridden = 0 WHERE id IN (SELECT value FROM json_each(?))").run(
      idListJson(held),
    );
  }
  return archiveKnowledge(db, [...superseded, ...held].sort(), now, verdict);
}

/**
 * Shows the items as their own status and the newer versions say. Nobody decided this, so it is no version of the item:
 * neither its time nor its history moves. An item shown as archived keeps no convention mark.
 */
export function showSupersession(
  db: DatabaseSync,
  { superseded, released }: Pick<Supersession, "superseded" | "released">,
  at: string,
): void {
  if (released.length > 0) {
    db.prepare(
      "UPDATE knowledge SET status = 'active', status_overridden = 0 WHERE id IN (SELECT value FROM json_each(?))",
    ).run(idListJson(released));
  }
  if (superseded.length === 0) return;
  const marked = db
    .prepare(
      `UPDATE knowledge SET status = 'archived', status_overridden = 1 WHERE id IN (SELECT value FROM json_each(?))
       RETURNING id, convention_confirmed_at AS mark`,
    )
    .all(idListJson(superseded)) as Array<{ id: string; mark: string | null }>;
  for (const { id, mark } of marked) {
    if (!mark) continue;
    const record = toKnowledge(knowledgeRowById(db, id)!);
    if (withdrawConvention(record, "superseded", "system", at)) writeConventionMark(db, record);
  }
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

/** `CONVENTION_LOST_SQL` of a record. */
const lostToDoubt = ({ conventionConfirmedAt, conventionWithdrawal }: KnowledgeRecord) =>
  !conventionConfirmedAt && conventionWithdrawal?.reason === "needs_review";

/** What a write did to conventions, as its result says it: a list with nothing in it is left out. */
export const conventionEffects = (
  withdrawn: readonly string[],
  stillWithdrawn: readonly string[],
): KnowledgeFeedbackResult["conventions"] => ({
  ...(withdrawn.length > 0 ? { conventionsWithdrawn: withdrawn } : {}),
  ...(stillWithdrawn.length > 0 ? { conventionsStillWithdrawn: stillWithdrawn } : {}),
});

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

function countsOf({ sessions, direct }: LaterCount): LaterCounts {
  return {
    sessionCount: sessions,
    ...(direct === undefined ? {} : { directSessions: direct, areaSessions: sessions - direct }),
  };
}

/**
 * The contradictions of `current` the caller's reader was shown, undefined when the caller does not say. A verdict's
 * `seen` was `compared` with the record as it stands, so its reader was shown what stands now.
 */
function shownToReader(
  current: KnowledgeRecord,
  input: UpdateKnowledgeInput,
  compared: boolean,
): readonly string[] | undefined {
  return compared ? contradictionsShown(current.review) : input.seenContradictions;
}

/** A confirmation that settled contradictions without saying which were read says so. */
function unnamedContradictions(
  current: KnowledgeRecord,
  input: UpdateKnowledgeInput,
  shown: readonly string[] | undefined,
): Array<CodedWarning<KnowledgeWarningCode>> {
  if (!input.confirm || shown || contradictionsShown(current.review).length === 0) return [];
  return [["contradictions_not_named", CONTRADICTIONS_NOT_NAMED_WARNING]];
}

interface KnowledgeAuditInput {
  /** The Agent verdict behind the change (`agent-verdicts.ts`); a new ID otherwise. */
  id?: string;
  knowledge: KnowledgeRecord;
  before?: KnowledgeRecord;
  action: KnowledgeAuditAction;
  changedFields: string[];
  occurredAt: string;
  /** Who wrote the text of `knowledge`; none for a change that writes none. */
  writer?: KnowledgeConventionActor;
}

/** A record as an audit row keeps it: without what each read works out from its source and its other reports. */
function storedSnapshot(knowledge: KnowledgeRecord): KnowledgeRecord {
  const stored = { ...knowledge };
  delete stored.sourceState;
  if (stored.review?.reason === "source_voided") delete stored.review;
  if (stored.review?.sessionIds) {
    stored.review = { ...stored.review };
    delete stored.review.sessionIds;
  }
  return stored;
}

function insertKnowledgeAuditRow(db: DatabaseSync, input: KnowledgeAuditInput): string {
  const audit: KnowledgeAuditRecord = {
    id: input.id ?? randomUUID(),
    knowledgeId: input.knowledge.id,
    projectId: input.knowledge.projectId,
    action: input.action,
    ...(input.before ? { before: storedSnapshot(input.before) } : {}),
    after: { ...storedSnapshot(input.knowledge), ...(input.writer ? { writer: input.writer } : {}) },
    changedFields: [...new Set(input.changedFields)],
    occurredAt: input.occurredAt,
  };
  prepared(
    db,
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
  return prepared(
    db,
    `SELECT ${knowledgeColumns("k")}, p.name AS project_name FROM knowledge k JOIN projects p ON p.id = k.project_id
       WHERE k.id = ?`,
  ).get(knowledgeId) as KnowledgeRow | undefined;
}

/**
 * A record with a convention mark is not in doubt: every write that can add or bring back a contradiction, or take away
 * what settled one, calls this. A mark is no content of the record (`mark` in `PROJECT_DATA_FIELDS`), so no version moves.
 * Returns those it took the mark from.
 */
export function withdrawConventionsInDoubt(db: DatabaseSync, knowledgeIds: readonly string[], at: string): string[] {
  const inDoubt = markedInDoubtIds(db, knowledgeIds);
  for (const id of inDoubt) {
    const before = toKnowledge(knowledgeRowById(db, id)!);
    const after = { ...before };
    withdrawConvention(after, "needs_review", "system", at);
    storeConventionChange(db, before, after, at);
  }
  return inDoubt;
}

/** Stores a change of the mark alone, with its audit row. */
function storeConventionChange(
  db: DatabaseSync,
  before: KnowledgeRecord,
  after: KnowledgeRecord,
  at: string,
  /** The person's operation it is. */
  id?: string,
): void {
  writeConventionMark(db, after);
  insertKnowledgeAuditRow(db, {
    ...(id ? { id } : {}),
    knowledge: after,
    before,
    action: "updated",
    changedFields: ["convention"],
    occurredAt: at,
  });
}

function writeConventionMark(db: DatabaseSync, record: KnowledgeRecord): void {
  db.prepare("UPDATE knowledge SET convention_confirmed_at = ?, convention_withdrawal_json = ? WHERE id = ?").run(
    record.conventionConfirmedAt ?? null,
    record.conventionWithdrawal ? JSON.stringify(record.conventionWithdrawal) : null,
    record.id,
  );
}

/** A record's evidence from the totals of its reports; none while no report counts. */
function evidenceOf(
  { lastConfirmedAt }: Pick<KnowledgeRecord, "lastConfirmedAt">,
  { confirmed, contradicted, lastContradictedAt }: ReportTotals,
): KnowledgeEvidence | undefined {
  if (confirmed + contradicted === 0) return undefined;
  return {
    confirmed,
    contradicted,
    ...(lastConfirmedAt ? { lastConfirmedAt } : {}),
    ...(lastContradictedAt ? { lastContradictedAt } : {}),
  };
}

type SanitizedKnowledge = ReturnType<typeof sanitizedKnowledge>;

/** The content of a record request, cleaned and masked as it is stored. */
function sanitizedKnowledge(input: RecordKnowledgeInput) {
  const { value, redactions } = redactFields({
    title: input.title.trim(),
    body: input.body.trim(),
    tags: [...new Set((input.tags ?? []).map((tag) => tag.trim()).filter(Boolean))],
    references: [...new Set((input.references ?? []).map((reference) => reference.trim()).filter(Boolean))],
    appliesTo: cleanList(input.appliesTo),
  });
  return { value: { ...value, appliesTo: storableAppliesTo(value.appliesTo) }, redactions };
}

/** The record with the edit in it, both masked; `before` is the stored one, masked. */
function editedKnowledge(
  current: KnowledgeRecord,
  input: UpdateKnowledgeInput,
  updatedAt: string,
): { next: KnowledgeRecord; before: KnowledgeRecord; redactions: ReturnType<typeof combineRedactionSummaries> } {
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
  const before = { ...current, ...currentSanitized.value };
  const next: KnowledgeRecord = {
    ...before,
    kind: input.kind ?? current.kind,
    title: inputSanitized.value.title || before.title,
    body: inputSanitized.value.body || before.body,
    tags: input.tags ? [...new Set(inputSanitized.value.tags ?? [])] : before.tags,
    references: input.references ? [...new Set(inputSanitized.value.references ?? [])] : before.references,
    status: input.status ?? current.status,
    updatedAt,
    appliesTo: input.appliesTo ? storableAppliesTo(inputSanitized.value.appliesTo ?? []) : before.appliesTo,
  };
  return { next, before, redactions };
}

/** Whether a stored operation is what this update asks for, both sides under today's masking. */
function askedAs({ after, changedFields }: StoredOperation, input: UpdateKnowledgeInput): boolean {
  const { next } = editedKnowledge(after, input, after.updatedAt);
  const masked = (record: KnowledgeRecord) => redactStoredCopy("knowledge_audit", "after_json", record).value;
  return (
    sameContent(masked(after), masked(next)) && changedFields.includes("lastConfirmedAt") === (input.confirm === true)
  );
}

/** What an audit calls the edit. */
function actionOf(current: KnowledgeRecord, next: KnowledgeRecord): KnowledgeAuditAction {
  if (current.status === next.status) return "updated";
  return next.status === "archived" ? "archived" : "restored";
}

/** The reports a request asks for, each Knowledge once; one in both lists counts as contradicted. */
function requestedReports(
  input: Pick<FinalizeSessionInput, "appliedKnowledgeIds" | "contradictedKnowledgeIds">,
  warn: (id: string, code: KnowledgeFeedbackWarningCode) => void,
): Array<{ id: string; applied: boolean }> {
  const contradicted = new Set(input.contradictedKnowledgeIds ?? []);
  return [
    ...[...new Set(input.appliedKnowledgeIds ?? [])]
      .filter((id) => {
        if (contradicted.has(id)) {
          warn(id, "in_both_lists");
          return false;
        }
        return true;
      })
      .map((id) => ({ id, applied: true })),
    ...[...contradicted].map((id) => ({ id, applied: false })),
  ];
}

/** What a report changed of the record, as its audit names it. */
function changedByReport(before: KnowledgeRecord, after: KnowledgeRecord, conventionWithdrawn: boolean): string[] {
  return [
    ...(before.lastConfirmedAt !== after.lastConfirmedAt ? ["lastConfirmedAt"] : []),
    ...(isDeepStrictEqual(storedSnapshot(before).review, storedSnapshot(after).review) ? [] : ["review"]),
    ...(conventionWithdrawn ? ["convention"] : []),
  ];
}

export class KnowledgeService {
  private readonly breadthWindows: BreadthWindows;
  /**
   * What `newestChanges` gave for a list of ids. Its rows are derived of the project data alone, so once nothing of
   * their projects is pending they are a function of the data revision; until then the answer is not kept.
   */
  private readonly newestChanges: DataRevisionCache<ReadonlyMap<string, KnowledgeStaleness>>;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: KnowledgeServiceDependencies,
    /** A read-only store writes nothing, so its reads do not catch the path projection up. */
    private readonly readOnly = false,
    readScope?: ReadScope,
  ) {
    this.breadthWindows = new BreadthWindows(db, readScope);
    this.newestChanges = new DataRevisionCache(db);
  }

  public applyKnowledgeFeedback(
    projectId: string,
    sessionId: string,
    completedAt: string,
    input: Pick<FinalizeSessionInput, "appliedKnowledgeIds" | "contradictedKnowledgeIds">,
  ): KnowledgeFeedbackResult {
    const warningItems: KnowledgeFeedbackResult["warningItems"] = [];
    const warn = (id: string, code: KnowledgeFeedbackWarningCode) => {
      warningItems.push({ id, code });
    };
    const feedback = requestedReports(input, warn);
    const withdrawn: string[] = [];
    const stillWithdrawn: string[] = [];
    if (feedback.length === 0) return { warningItems, conventions: {} };

    const rows = prepared(
      this.db,
      `SELECT ${knowledgeColumns("k")}, p.name AS project_name
         FROM json_each(@ids) ids
         CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = +k.project_id
         WHERE k.project_id = @projectId`,
    ).all({ projectId, ids: idListJson(feedback.map(({ id }) => id)) }) as unknown as KnowledgeRow[];
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    const counts: KnowledgeFeedbackCounts = { applied: 0, contradicted: 0 };
    for (const { id, applied } of feedback) {
      const row = rowsById.get(id);
      const kind = applied ? "applied" : "contradicted";
      if (!row) {
        warn(id, `${kind}_not_found`);
        continue;
      }
      const auditId = randomUUID();
      const said = recordSessionReport(this.db, {
        id: auditId,
        knowledgeId: id,
        projectId,
        sessionId,
        kind,
        at: completedAt,
        now: nowIso(),
      });
      if (said === "used") {
        warn(id, `${kind}_already_corrected`);
        continue;
      }
      counts[kind] += 1;
      if (said === "repeated") continue;
      if (said === "corrected") {
        warn(id, applied ? "applied_replaced_contradiction" : "contradicted_replaced_application");
      }
      const before = toKnowledge(row);
      const after = toKnowledge(knowledgeRowById(this.db, id)!);
      const conventionWithdrawn =
        after.review !== undefined && withdrawConvention(after, "needs_review", "system", completedAt);
      if (conventionWithdrawn) writeConventionMark(this.db, after);
      if (conventionWithdrawn || (applied && said === "corrected" && lostToDoubt(after)))
        (applied ? stillWithdrawn : withdrawn).push(id);
      this.insertKnowledgeAudit({
        id: auditId,
        knowledge: after,
        before,
        action: "updated",
        changedFields: changedByReport(before, after, conventionWithdrawn),
        occurredAt: completedAt,
      });
    }
    return { warningItems, counts, conventions: conventionEffects(withdrawn, stillWithdrawn) };
  }

  /** One statement for the whole list, none for an empty one. */
  public namedKnowledge(projectId: string, sessionId: string, ids: readonly string[]): NamedKnowledge {
    if (ids.length === 0) return { done: new Set(), blocked: new Map(), conventionLost: new Set() };
    const rows = this.db
      .prepare(
        `SELECT k.id, EXISTS (SELECT 1 FROM knowledge_feedback f
                              WHERE f.knowledge_id = k.id AND f.session_id = @sessionId) AS reported,
                ${CONVENTION_LOST_SQL("k")} AS conventionLost
         FROM json_each(@ids) ids
         CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         WHERE k.project_id = @projectId`,
      )
      .all({ projectId, sessionId, ids: idListJson(ids) }) as Array<{
      id: string;
      reported: number;
      conventionLost: number;
    }>;
    const found = new Set(rows.map(({ id }) => id));
    return {
      done: new Set(rows.filter(({ reported }) => reported === 1).map(({ id }) => id)),
      blocked: new Map(ids.filter((id) => !found.has(id)).map((id) => [id, { code: "not_found" }])),
      conventionLost: new Set(rows.filter(({ conventionLost }) => conventionLost === 1).map(({ id }) => id)),
    };
  }

  public appliedKnowledgeIdsBySessions(sessionIds: readonly string[]): Map<string, string[]> {
    const uniqueSessionIds = [...new Set(sessionIds)];
    if (uniqueSessionIds.length === 0) return new Map();

    const rows = prepared(
      this.db,
      `SELECT DISTINCT f.session_id, f.knowledge_id
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
         CROSS JOIN ${throughIndex("idx_knowledge_feedback_session_occurred", "f")} ON f.session_id = +s.id
         CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = f.knowledge_id
         WHERE s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("s")} AND f.project_id = s.project_id
           AND f.kind = 'applied' AND ${COUNTED_FEEDBACK_SQL("f")} AND k.project_id = f.project_id AND k.status = 'active'
           AND NOT EXISTS (${ACTIVE_SUCCESSOR_SQL("k")})
         ORDER BY f.session_id, f.occurred_at DESC, f.knowledge_id ASC`,
    ).all(JSON.stringify(uniqueSessionIds)) as unknown as AppliedKnowledgeRow[];
    const knowledgeBySession = new Map<string, string[]>();
    for (const row of rows) {
      const knowledgeIds = knowledgeBySession.get(row.session_id);
      if (knowledgeIds) knowledgeIds.push(row.knowledge_id);
      else knowledgeBySession.set(row.session_id, [row.knowledge_id]);
    }
    return knowledgeBySession;
  }

  /**
   * Each record with its evidence and whether later work put it in doubt, the newest change alone. While that cannot be
   * told nothing is flagged, and `scans` takes why; without `scans` the caller answers for it otherwise. `staleness` is the
   * state of the items' projects in the caller's snapshot.
   */
  public withKnowledgeTrustMany(
    items: readonly KnowledgeRecord[],
    scans: PendingCompleteness[],
    staleness?: StalenessOnce,
  ): KnowledgeRecord[] {
    const forks = forkMarksOf(this.db, items);
    const evidence = this.evidenceFor(items);
    const stale = this.staleOf(items, scans, staleness);
    return items.map((item) => {
      const possiblyStale = stale.get(item.id);
      const counts = evidence.get(item.id);
      const forkedWith = forks.get(item.id);
      return {
        ...item,
        ...(possiblyStale ? { possiblyStale } : {}),
        ...(counts ? { evidence: counts } : {}),
        ...(forkedWith ? { forkedWith } : {}),
      };
    });
  }

  private staleOf(
    items: readonly KnowledgeRecord[],
    scans: PendingCompleteness[],
    staleness?: StalenessOnce,
  ): ReadonlyMap<string, KnowledgeStaleness> {
    const compared = items.filter((item) => item.appliesTo.length > 0);
    if (compared.length === 0) return new Map();
    const read = ({ pending, told }: StalenessState): ReadonlyMap<string, KnowledgeStaleness> => {
      if (pending) scans.push(pending);
      if (!told) return new Map();
      const ids = compared.map(({ id }) => id);
      const changes = () => newestChanges(this.db, ids, this.breadthWindows);
      return pending ? changes() : this.newestChanges.get(JSON.stringify(ids), changes);
    };
    return staleness
      ? read(staleness())
      : readStaleness(this.db, [...new Set(compared.map((item) => item.projectId))], read);
  }

  /** What later work says against a record opened by itself: also how many Sessions, and how direct their changes are. */
  private stalenessOfOne(knowledge: KnowledgeRecord): Omit<TrustedKnowledge, "knowledge"> & StalenessSignals {
    if (knowledge.appliesTo.length === 0) return {};
    const { id, projectId } = knowledge;
    catchUpStaleness(this.db, this.readOnly);
    return readStaleness(this.db, [projectId], ({ pending, told }) => {
      const state = pending ? { completeness: pending } : {};
      if (!told) return state;
      const newest = newestChanges(this.db, [id], this.breadthWindows).get(id);
      const later = countLaterSessions(this.db, id);
      const broad = broadChangesSince(this.db, id);
      return {
        ...state,
        ...(newest && later ? { possiblyStale: { ...newest, ...countsOf(later) } } : {}),
        ...(broad > 0 ? { broadChangesSince: broad } : {}),
      };
    });
  }

  /**
   * With what the records themselves say: its evidence, from `totals` when its reports are read already, and the other
   * rules that replaced the same item.
   */
  private withStanding(knowledge: KnowledgeRecord, totals?: ReportTotals): KnowledgeRecord {
    const evidence = totals ? evidenceOf(knowledge, totals) : this.evidenceFor([knowledge]).get(knowledge.id);
    const forkedWith = forkMarksOf(this.db, [knowledge]).get(knowledge.id);
    return { ...knowledge, ...(evidence ? { evidence } : {}), ...(forkedWith ? { forkedWith } : {}) };
  }

  /** With its doubt as the database has it now, for a record the write itself put together. */
  private withDoubt(knowledge: KnowledgeRecord): KnowledgeRecord {
    const row = prepared(
      this.db,
      `SELECT ${KNOWLEDGE_DOUBT_SQL("k")} FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")} WHERE k.id = ?`,
    ).get(knowledge.id) as KnowledgeDoubtRow;
    const { review, sourceState } = knowledgeDoubtOf(row);
    const next = { ...knowledge, review, sourceState };
    if (!review) delete next.review;
    if (!sourceState) delete next.sourceState;
    return next;
  }

  /** A record opened by itself. */
  private withKnowledgeTrust(knowledge: KnowledgeRecord, totals?: ReportTotals): TrustedKnowledge {
    const { completeness, ...signals } = this.stalenessOfOne(knowledge);
    return {
      knowledge: { ...this.withStanding(knowledge, totals), ...signals },
      ...(completeness ? { completeness } : {}),
    };
  }

  /**
   * The answer of a write: the path projection takes the write in only after the commit, so what later work says is
   * added then, the newest change alone. A failed read must not fail a committed write; the answer then says it could
   * not tell.
   */
  public trustedOnceCommitted<Answer extends TrustedKnowledge>(answer: Answer): Answer {
    answer.knowledge = this.withStanding(this.withDoubt(answer.knowledge));
    runAfterImmediateTransaction(this.db, () => {
      const scans: PendingCompleteness[] = [];
      try {
        catchUpStaleness(this.db, this.readOnly);
        const possiblyStale = this.staleOf([answer.knowledge], scans).get(answer.knowledge.id);
        if (possiblyStale) answer.knowledge.possiblyStale = possiblyStale;
      } catch {
        scans.push({ state: "pending", projection: SESSION_PATHS.name, reason: "behind" });
      }
      if (scans[0]) answer.completeness = scans[0];
    });
    return answer;
  }

  /**
   * What later work changed under each stale record of a few, with `shown` Sessions of each in full when that is given.
   * While it cannot be told there is none, and `scans` takes why. `staleness` as in `withKnowledgeTrustMany`.
   */
  public laterSessionsOf(
    items: readonly KnowledgeRecord[],
    scans: PendingCompleteness[],
    staleness: StalenessOnce,
    shown?: number,
  ): Map<string, LaterSessions> {
    const compared = items.filter((item) => item.appliesTo.length > 0);
    if (compared.length === 0) return new Map();
    const ids = compared.map((item) => item.id);
    const { pending, told } = staleness();
    if (pending) scans.push(pending);
    if (!told) return new Map();
    if (shown === undefined) return new Map([...laterChanges(this.db, ids)].map(([id, changes]) => [id, { changes }]));
    return new Map(
      [...shownChanges(this.db, ids, shown)].map(([id, { changes, direct, newest }]) => [
        id,
        { changes, shown: { sessions: newest, counts: countsOf({ sessions: changes.length, direct }) } },
      ]),
    );
  }

  /** The evidence of each listed Knowledge that has any: one range of the feedback index per ID. */
  private evidenceFor(items: readonly KnowledgeRecord[]): Map<string, KnowledgeEvidence> {
    const evidence = new Map<string, KnowledgeEvidence>();
    if (items.length === 0) return evidence;
    const records = new Map(items.map((item) => [item.id, item]));
    const rows = prepared(
      this.db,
      `SELECT ids.value AS knowledge_id, ${REPORT_TOTALS_SQL("ids.value")} AS totals
         FROM json_each(?) AS ids
         WHERE EXISTS (SELECT 1 FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "any_report")}
                       WHERE any_report.knowledge_id = ids.value)`,
    ).all(idListJson([...records.keys()])) as Array<{ knowledge_id: string; totals: string }>;
    for (const { knowledge_id: id, totals } of rows) {
      const counted = evidenceOf(records.get(id)!, parseReportTotals(totals));
      if (counted) evidence.set(id, counted);
    }
    return evidence;
  }

  public recordKnowledge(input: RecordKnowledgeInput, origin: RecordOrigin): RecordKnowledgeResult {
    const { actor, verdictId, sourceIsLive } = origin;
    const { decision = this.dependencies.checkProjectRoot(input.projectRoot) } = origin;
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }
    const project = decision.project;
    const sanitizedContent = sanitizedKnowledge(input);
    const { sessionId } = input;
    /** The Session the request names and this project does not hold. */
    const readForeign = () => (sessionId && !this.isSessionOf(sessionId, project.id) ? sessionId : undefined);
    const admit = () => admitting(this.db, forFolder(decision), readForeign);
    const replay = ({ read: foreign }: { read: string | undefined }) =>
      foreign === undefined ? this.repeatedRecord(input, project.id, sanitizedContent) : undefined;
    return writeAdmitted(this.db, admit, replay, ({ read: foreign }): RecordKnowledgeResult => {
      if (foreign !== undefined) return { outcome: "not_found", sessionId: foreign };
      if (!sourceIsLive && sourceBlocksKnowledge(this.db, project.id, sessionId)) {
        const refused = {
          projectStatus: project.status,
          reason: REASON_ZH.knowledgeSourceVoided,
          cause: "session_voided",
        } as const;
        return refusal(refused, { projectRoot: decision.canonicalRoot });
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

      this.insertKnowledge(knowledge, actor);
      if (superseded) {
        const archived = archiveBehind(
          this.db,
          knowledge.id,
          createdAt,
          judged.verdictId ? { id: judged.verdictId, knowledgeId: superseded.id } : undefined,
        );
        this.recordVerdictOf(judged, {
          projectId: project.id,
          knowledgeId: superseded.id,
          verdict: "supersede",
          seen: input.review?.seen,
          reason: input.review && redactText(input.review.reason.trim()).value,
          successorId: knowledge.id,
          at: createdAt,
        });
        if (archived.conventionsWithdrawn > 0) warnings.push(["convention_withdrawn", CONVENTION_WITHDRAWN_WARNING]);
      }

      const recorded = this.trustedOnceCommitted<RecordedKnowledgeResult>({
        outcome: "knowledge_recorded",
        duplicate: false,
        knowledge,
        ...codedWarnings(warnings),
        redactions: sanitizedContent.redactions,
      });
      this.addBreadthAfterCommit(recorded, project, knowledge.appliesTo);
      return recorded;
    });
  }

  /** What a record under this key already answers: the record it made, or a conflict when it holds other content. */
  private repeatedRecord(
    input: RecordKnowledgeInput,
    projectId: string,
    sanitizedContent: SanitizedKnowledge,
  ): RecordKnowledgeResult | undefined {
    const existing = this.db
      .prepare(
        `SELECT ${knowledgeColumns("k")}, ${PROJECT_NAME_SQL("k")} AS project_name
           FROM ${throughIndex("sqlite_autoindex_knowledge_2", "k")}
           WHERE k.project_id = ? AND k.idempotency_key = ?`,
      )
      .get(projectId, input.idempotencyKey) as KnowledgeRow | undefined;
    if (!existing) return undefined;
    const asked = { ...sanitizedContent.value, sessionId: input.sessionId, kind: input.kind };
    if (!this.asksAsCreated(existing.id, projectId, asked, input.supersedesId)) {
      return {
        outcome: "idempotency_conflict",
        reason: REASON_ZH.knowledgeKeyTaken,
      };
    }
    return this.trustedOnceCommitted({
      outcome: "knowledge_recorded" as const,
      duplicate: true,
      knowledge: toKnowledge(existing),
      redactions: sanitizedContent.redactions,
    });
  }

  private isSessionOf(sessionId: string, projectId: string): boolean {
    const session = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(sessionId) as
      { project_id: string } | undefined;
    return session?.project_id === projectId;
  }

  /** Stores a new Knowledge record and the audit row of its creation. */
  private insertKnowledge(knowledge: KnowledgeRecord, writer: KnowledgeConventionActor): void {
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
      writer,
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
        storableAppliesTo(value.appliesTo),
        value.supersedesId,
      ];
    };
    return isDeepStrictEqual(
      content(created),
      content({ ...created, ...asked, supersedesId: namesNothing ? undefined : supersedesId }),
    );
  }

  /** The Knowledge in force that replaced this one, directly or through others. */
  private successorInForce(knowledgeId: string, projectId: string): { id: string } | undefined {
    return this.db
      .prepare(
        `${SUCCESSORS_CTE}
         SELECT later.id FROM later CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = later.id
         WHERE k.status = 'active' AND k.id <> @knowledgeId LIMIT 1`,
      )
      .get({ knowledgeId, projectId }) as { id: string } | undefined;
  }

  /** Stores what a person or an Agent edited, and gives `next` the time the row took. */
  private storeEdited(next: KnowledgeRecord): void {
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
        conventionConfirmedAt: next.conventionConfirmedAt ?? null,
        conventionWithdrawal: next.conventionWithdrawal ? JSON.stringify(next.conventionWithdrawal) : null,
      }) as { updated_at: string };
    next.updatedAt = written.updated_at;
  }

  /** The person's own confirmation of the text they saved, with what the record says of itself after it. */
  private confirmEdited(next: KnowledgeRecord, auditId: string, updatedAt: string, shown?: readonly string[]): void {
    const at = personsReportTime(this.db, next.id, updatedAt);
    insertPersonsReport(this.db, { id: auditId, knowledgeId: next.id, projectId: next.projectId, at }, shown);
    const confirmed = toKnowledge(knowledgeRowById(this.db, next.id)!);
    delete next.lastConfirmedSessionId;
    delete next.review;
    if (confirmed.lastConfirmedSessionId) next.lastConfirmedSessionId = confirmed.lastConfirmedSessionId;
    if (confirmed.lastConfirmedAt) next.lastConfirmedAt = confirmed.lastConfirmedAt;
    if (confirmed.review) next.review = confirmed.review;
  }

  /**
   * Restoring a replaced item would leave two active versions of one rule. Asked under the write lock, because the
   * successor may have been recorded since the caller last looked.
   */
  private restoreRefused(current: KnowledgeRecord, input: UpdateKnowledgeInput): UpdateKnowledgeResult | undefined {
    if (input.status !== "active" || current.status === "active") return undefined;
    const successor = this.successorInForce(current.id, current.projectId);
    if (!successor) return undefined;
    return {
      outcome: "rejected",
      reason: "superseded_by_active",
      knowledgeId: current.id,
      successorId: successor.id,
    };
  }

  /** The answer of a person's update that writes nothing: it was sent before, or what it rests on is gone. */
  private personsUnwritten(
    current: KnowledgeRecord,
    input: UpdateKnowledgeByPersonInput,
  ): KnowledgePersonWriteAnswer | undefined {
    const sent = sentBefore(this.db, current.id, input, (stored) => askedAs(stored, input));
    if (sent !== "stored") return sent ?? staleWrite(current, input, basisOf(input));
    return this.trustedOnceCommitted<StoredBeforeResult>({
      outcome: "knowledge_updated",
      duplicate: true,
      knowledge: current,
    });
  }

  /**
   * Writes what an update leaves behind: the confirmation it carries, its audit entry and the verdict it was. Answers
   * with the text of the user it may have replaced.
   */
  private auditEdited(
    input: UpdateKnowledgeInput,
    judged: JudgedWrite,
    edit: {
      current: KnowledgeRecord;
      /** `current` as the audit stores it: masked. */
      before: KnowledgeRecord;
      next: KnowledgeRecord;
      changedFields: string[];
      updatedAt: string;
      /** The contradictions the reader was shown, when the caller says. */
      shown: readonly string[] | undefined;
      actor: KnowledgeConventionActor;
    },
  ): Pick<UpdatedKnowledgeResult, "replaced"> {
    const { current, before, next, changedFields, updatedAt, actor } = edit;
    const replaced = actor === "agent" ? replacedKnowledgeText(this.db, before, next, input) : [];
    const id = judged.verdictId ?? randomUUID();
    const confirmed: string[] = [];
    if (input.confirm) {
      this.confirmEdited(next, id, updatedAt, edit.shown);
      confirmed.push("lastConfirmedAt", ...(current.review && !next.review ? ["review"] : []));
    }
    this.insertKnowledgeAudit({
      id,
      knowledge: next,
      before,
      action: actionOf(current, next),
      changedFields: [...changedFields, ...confirmed],
      occurredAt: updatedAt,
      writer: actor,
    });
    this.recordVerdictOf(judged, {
      projectId: next.projectId,
      knowledgeId: next.id,
      verdict: input.confirm ? "confirm" : "archive",
      seen: input.review?.seen,
      reason: input.review && redactText(input.review.reason.trim()).value,
      at: updatedAt,
    });
    return replaced.length > 0 ? { replaced } : {};
  }

  /**
   * Archives again what a restored record replaced, and shows again what an archived one hid; how many conventions that
   * ends.
   */
  private settleReplaced(current: KnowledgeRecord, next: KnowledgeRecord, updatedAt: string): number {
    if (current.status === next.status) return 0;
    if (next.status === "active") return archiveBehind(this.db, next.id, updatedAt).conventionsWithdrawn;
    showSupersession(this.db, supersession(this.db, [next.id]), updatedAt);
    return 0;
  }

  public updateKnowledge(
    input: UpdateKnowledgeInput,
    actor: KnowledgeConventionActor,
    /** The Agent review verdict behind the update, already judged. */
    verdictId?: VerdictId,
  ): UpdateKnowledgeResult {
    return this.storeUpdate(input, actor, verdictId, (current) => this.restoreRefused(current, input));
  }

  /** A person's update, which also says what their screen showed and which operation it is. */
  public updateKnowledgeByPerson(input: UpdateKnowledgeByPersonInput): UpdateKnowledgeByPersonResult {
    return this.storeUpdate(
      // A report they do not say they read still stands.
      { ...input, seenContradictions: input.seenContradictions ?? [] },
      "user",
      input.operationId,
      (current) => this.personsUnwritten(current, input) ?? this.restoreRefused(current, input),
    );
  }

  private storeUpdate<Unwritten>(
    input: UpdateKnowledgeInput,
    actor: KnowledgeConventionActor,
    /** The id of its audit row: the Agent review verdict or the person's operation it is. */
    verdictId: VerdictId | undefined,
    /** Asked in the write transaction: the answer when nothing is to be stored. */
    unwritten: (current: KnowledgeRecord) => Unwritten | undefined,
  ): UpdateKnowledgeResult | Unwritten {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }
    const project = decision.project;
    const write = (): UpdateKnowledgeResult | Unwritten => {
      const row = this.db.prepare(KNOWLEDGE_IN_PROJECT_SQL).get(input.knowledgeId, project.id) as
        KnowledgeRow | undefined;
      if (!row) {
        return { outcome: "not_found", knowledgeId: input.knowledgeId };
      }

      const current = toKnowledge(row);
      const refused = unwritten(current);
      if (refused) return refused;

      const updatedAt = nowIso();
      const { next, before: cleanCurrent, redactions } = editedKnowledge(current, input, updatedAt);
      const edited = textEdited(cleanCurrent, next);
      const judged = actor === "agent" && !verdictId ? this.judgeUpdate(row, input, edited) : { verdictId };
      if ("outcome" in judged) return judged;
      const conventionWithdrawn =
        actionOf(current, next) === "archived" && withdrawConvention(next, "archived", actor, updatedAt);
      const changedFields = [
        ...KNOWLEDGE_CONTENT_FIELDS.filter((field) => !isDeepStrictEqual(current[field], next[field])),
        ...(conventionWithdrawn ? ["convention"] : []),
      ];

      this.storeEdited(next);
      this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(updatedAt, project.id);
      const compared = actor === "agent" && (input.review !== undefined || verdictId !== undefined);
      const shown = shownToReader(current, input, compared);
      const edit = { current, before: cleanCurrent, next, changedFields, updatedAt, shown, actor };
      const replaced = this.auditEdited(input, judged, edit);
      const predecessorConventions = this.settleReplaced(current, next, updatedAt);

      const updated = this.trustedOnceCommitted<UpdatedKnowledgeResult>({
        outcome: "knowledge_updated",
        knowledge: next,
        redactions,
        ...replaced,
        ...codedWarnings<KnowledgeWarningCode>([
          ...((conventionWithdrawn && actor === "agent") || predecessorConventions > 0
            ? [["convention_withdrawn", CONVENTION_WITHDRAWN_WARNING] as const]
            : []),
          ...unnamedContradictions(current, input, shown),
        ]),
      });
      if (changedFields.includes("appliesTo") && next.status === "active") {
        this.addBreadthAfterCommit(updated, project, next.appliesTo);
      }
      return updated;
    };
    return writeFor(this.db, forFolder(decision), UNDER_LOCK, write);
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
    return supersession(this.db, [id], new Map([[id, { id, projectId, status: "active", supersedesId }]])).superseded;
  }

  /** Stores the verdict a general tool's write was, its reason masked; one an Agent review gave is stored by the review. */
  private recordVerdictOf(
    judged: JudgedWrite,
    write: Omit<Parameters<typeof recordDirectVerdict>[1], "id" | "seen" | "reason"> & {
      seen: string | undefined;
      reason: string | undefined;
    },
  ): void {
    if (!judged.direct) return;
    const { seen = "", reason = "", ...verdict } = write;
    recordDirectVerdict(this.db, { ...verdict, id: judged.verdictId!, seen, reason });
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
  ): JudgedWrite | KnowledgeVerdictRefusedResult {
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
    return input.confirm || judged.verdict ? { verdictId: randomUUID(), direct: true } : {};
  }

  /** What an update touches that may be a person's: the record they stand behind, else what restoring it would archive. */
  private touchedByUpdate(row: KnowledgeRow, update: { changes: boolean; restore: boolean }): string[] {
    if (personStanding(this.db, row.id)) return update.changes ? [row.id] : [];
    return update.restore
      ? this.archivedBy({ id: row.id, projectId: row.project_id, supersedesId: row.supersedes_id ?? null })
      : [];
  }

  /** The answer of a convention mark that writes nothing: sent before, resting on what is gone, there already, refused. */
  private conventionUnwritten(
    current: KnowledgeRecord,
    input: SetKnowledgeConventionInput,
  ): SetKnowledgeConventionResult | undefined {
    const sent = sentBefore(
      this.db,
      current.id,
      input,
      ({ after, changedFields }) =>
        changedFields.includes("convention") && Boolean(after.conventionConfirmedAt) === input.confirmed,
    );
    const stale =
      sent === "stored" ? undefined : (sent ?? staleWrite(current, input, KNOWLEDGE_WRITE_BASIS.convention));
    if (stale) return stale;
    if (sent || input.confirmed === Boolean(current.conventionConfirmedAt)) {
      return this.trustedOnceCommitted({
        outcome: "knowledge_updated" as const,
        ...(sent ? { duplicate: true as const } : {}),
        knowledge: current,
        conventionCount: this.countConventions(current.projectId),
      });
    }
    const refused = input.confirmed ? this.conventionRefusal(current) : undefined;
    return refused && { outcome: "rejected", reason: refused, knowledgeId: current.id };
  }

  public setKnowledgeConvention(input: SetKnowledgeConventionInput): SetKnowledgeConventionResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }
    const project = decision.project;
    const write = (): SetKnowledgeConventionResult => {
      const row = this.db.prepare(KNOWLEDGE_IN_PROJECT_SQL).get(input.knowledgeId, project.id) as
        KnowledgeRow | undefined;
      if (!row) return { outcome: "not_found", knowledgeId: input.knowledgeId };

      const before = toKnowledge(row);
      const unwritten = this.conventionUnwritten(before, input);
      if (unwritten) return unwritten;

      const at = nowIso();
      const after: KnowledgeRecord = { ...before };
      if (input.confirmed) {
        after.conventionConfirmedAt = at;
        delete after.conventionWithdrawal;
      } else {
        withdrawConvention(after, "unmarked", "user", at);
      }
      storeConventionChange(this.db, before, after, at, input.operationId);
      return this.trustedOnceCommitted({
        outcome: "knowledge_updated" as const,
        knowledge: after,
        conventionCount: this.countConventions(project.id),
      });
    };
    return writeFor(this.db, forFolder(decision), UNDER_LOCK, write);
  }

  /**
   * In the caller's write transaction: the mark an archive withdrew, with its own time, on a record restored from that
   * archive. `undefined` when the person took the mark away on this computer, whose own history the archive (made on
   * another one) does not know.
   */
  public putBackConvention(
    projectId: string,
    knowledgeId: string,
    mark: WithdrawnMark,
  ): "restored" | "text_changed" | KnowledgeConventionRefusal | undefined {
    const row = knowledgeRowById(this.db, knowledgeId);
    if (row?.project_id !== projectId) return undefined;
    const before = toKnowledge(row);
    if (before.conventionWithdrawal?.reason === "unmarked") return undefined;
    const { confirmedAt, title, body } = mark;
    if (!confirmedAt || before.title !== title || before.body !== body) return "text_changed";
    // The mark supports the rule again, so a voided source is no reason to leave it out.
    const { review, ...supported } = before;
    const refused = this.conventionRefusal(review?.reason === "source_voided" ? supported : before);
    if (refused) return refused;
    const after: KnowledgeRecord = { ...before, conventionConfirmedAt: confirmedAt };
    delete after.conventionWithdrawal;
    storeConventionChange(this.db, before, after, nowIso());
    return "restored";
  }

  public getKnowledgeFork(input: { projectRoot: string; knowledgeId: string }): KnowledgeForkQueryResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }
    const { id: projectId } = decision.project;
    catchUpStaleness(this.db, this.readOnly);
    return runReadTransaction(this.db, (): KnowledgeForkQueryResult => {
      const row = this.db.prepare(KNOWLEDGE_IN_PROJECT_SQL).get(input.knowledgeId, projectId) as
        KnowledgeRow | undefined;
      if (!row) return { outcome: "not_found", knowledgeId: input.knowledgeId };
      const fork = forkOf(this.db, row.id)!;
      const ruleIds = rulesOf(fork);
      const rules = this.db
        .prepare(KNOWLEDGE_BY_IDS_SQL)
        .all(idListJson(ruleIds.slice(0, FORK_RULES_LIMIT))) as KnowledgeRow[];
      const scans: PendingCompleteness[] = [];
      const [replaced, ...records] = this.withKnowledgeTrustMany([row, ...rules].map(toKnowledge), scans);
      return {
        outcome: "knowledge_fork",
        replaced: replaced!,
        open: fork.open,
        branches: fork.branches,
        ruleIds,
        rules: records,
        ...(ruleIds.length > FORK_RULES_LIMIT ? { rulesTruncated: true as const } : {}),
        ...(scans[0] ? { completeness: scans[0] } : {}),
      };
    });
  }

  /**
   * The user's decision that every replacement of an item holds. It names the active items the user was shown and is
   * refused when they are not the ones that are active now; what it covers is what was shown, at this item and below, so
   * a later version of one of them asks nothing again and a new rule on a branch of its own does.
   */
  public keepKnowledgeFork(input: KeepKnowledgeForkInput): KeepKnowledgeForkResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }
    const { id: projectId } = decision.project;
    const write = (): KeepKnowledgeForkResult => {
      const row = this.db.prepare(KNOWLEDGE_IN_PROJECT_SQL).get(input.knowledgeId, projectId) as
        KnowledgeRow | undefined;
      if (!row) return { outcome: "not_found", knowledgeId: input.knowledgeId };
      const fork = forkOf(this.db, row.id)!;
      const ruleIds = rulesOf(fork);
      const seen = new Set(input.ruleIds);
      if (fork.branches.length < 2 || seen.size !== ruleIds.length || !ruleIds.every((id) => seen.has(id))) {
        return { outcome: "rejected", reason: "fork_changed", knowledgeId: row.id, ruleIds };
      }
      const kept = { outcome: "knowledge_fork_kept", knowledgeId: row.id, ruleIds } as const;
      if (!fork.open) return { ...kept, duplicate: true };
      if (!this.readAsShown(ruleIds, input.seenRules)) {
        return { outcome: "rejected", reason: "fork_changed", knowledgeId: row.id, ruleIds };
      }
      const before = toKnowledge(row);
      this.insertKnowledgeAudit({
        knowledge: {
          ...before,
          [KEPT_BRANCHES_FIELD]: [...new Set([...fork.branches.map(({ id }) => id), ...ruleIds])],
        } as KnowledgeRecord,
        before,
        action: "updated",
        changedFields: [KEPT_BRANCHES_FIELD],
        occurredAt: nowIso(),
      });
      return { ...kept, duplicate: false };
    };
    return writeFor(this.db, forFolder(decision), UNDER_LOCK, write);
  }

  /**
   * In the caller's write transaction: whether every one of these records still reads as the person was shown it. A
   * caller that says nothing of what was shown is not held to it.
   */
  private readAsShown(ids: readonly string[], shown: KeepKnowledgeForkInput["seenRules"]): boolean {
    if (!shown) return true;
    const seen = new Map(shown.map((rule) => [rule.id, rule]));
    return ids.every((id) => {
      const rule = seen.get(id);
      const row = knowledgeRowById(this.db, id);
      return Boolean(rule && row && sameContent(rule, toKnowledge(row), KNOWLEDGE_WRITE_BASIS.confirm));
    });
  }

  public listConventionPointers(projectId: string): Array<{ id: string; title: string; forked?: true }> {
    const items = prepared(
      this.db,
      `SELECT k.id, k.title FROM ${throughIndex("idx_knowledge_conventions", "k")}
         WHERE k.project_id = ? AND ${CONFIRMED_CONVENTION_SQL("k.")} AND NOT ${IN_DOUBT_SQL("k")}
         ORDER BY k.convention_confirmed_at ASC, k.id ASC LIMIT ?`,
    ).all(projectId, KNOWLEDGE_CONVENTION_LIMIT) as Array<{ id: string; title: string }>;
    const forks = forkMarks(
      this.db,
      items.map(({ id }) => id),
    );
    return items.map((item) => (forks.has(item.id) ? { ...item, forked: true } : item));
  }

  /**
   * In the caller's write transaction. Only while it is still the record's latest confirmation: a later one by a person
   * or a Session stands.
   */
  public withdrawConfirmation(
    projectId: string,
    knowledgeId: string,
    confirmedSince: string,
    /** The verdict being taken back: its own report, when it left one, else the first from `confirmedSince`. */
    verdictId: VerdictId = "",
  ): WithdrawnConfirmation | undefined {
    const row = knowledgeRowById(this.db, knowledgeId);
    if (row?.project_id !== projectId) return undefined;
    const current = toKnowledge(row);
    const confirmation = this.db
      .prepare(
        `SELECT f.id, f.occurred_at FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "f")}
           WHERE f.knowledge_id = @knowledgeId AND f.kind = 'manual_confirm' AND f.reversed_at IS NULL
             AND CASE WHEN EXISTS (SELECT 1 FROM knowledge_feedback own WHERE own.id = @verdictId)
                      THEN f.id = @verdictId ELSE f.occurred_at >= @since END
           ORDER BY f.occurred_at ASC, f.id ASC LIMIT 1`,
      )
      .get({ knowledgeId, verdictId, since: confirmedSince }) as { id: string; occurred_at: string } | undefined;
    // The latest confirmation is this one only when no later one, by a person or a Session, stands.
    if (current.lastConfirmedSessionId || current.lastConfirmedAt !== confirmation?.occurred_at || !confirmation) {
      return { withdrawn: false };
    }
    const updatedAt = nowIso();
    // The row stays as withdrawn so an import from another computer cannot bring the confirmation back.
    this.db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE id = ?").run(updatedAt, confirmation.id);
    const next = toKnowledge(knowledgeRowById(this.db, knowledgeId)!);
    const conventionWithdrawn =
      next.review !== undefined && withdrawConvention(next, "needs_review", "system", updatedAt);
    if (conventionWithdrawn) writeConventionMark(this.db, next);
    this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(updatedAt, projectId);
    this.insertKnowledgeAudit({
      knowledge: next,
      before: current,
      action: "updated",
      changedFields: [
        "lastConfirmedAt",
        ...(isDeepStrictEqual(current.review, next.review) ? [] : ["review"]),
        ...(conventionWithdrawn ? ["convention"] : []),
      ],
      occurredAt: updatedAt,
    });
    return { withdrawn: true };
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
        ...this.withKnowledgeTrust(toKnowledge(row)),
        seen: knowledgeRevision(readConnectionDatabaseId(this.db), { ...row, change_seq: row.change_seq! }),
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
    const reports = readFeedbackWithTotals(this.db, input.knowledgeId, { limit: input.limit }, scope);
    if ("outcome" in reports) return reports;

    return {
      outcome: "knowledge_history",
      project: projectAsAsked(decision.project, decision),
      ...this.withKnowledgeTrust(toKnowledge(row), reports.totals),
      history,
      feedback: reports.page,
    };
  }

  public searchKnowledge(options: KnowledgeQuery = {}): KnowledgeQueryResult | KnowledgeSkippedResult {
    return this.listing(() => {
      const result = this.dependencies.searchKnowledge(options);
      if (result.outcome !== "knowledge") return result;
      const scans: PendingCompleteness[] = [];
      const items = this.withKnowledgeTrustMany(result.items, scans);
      const pending = result.completeness ?? scans[0];
      return { ...result, items, ...(pending ? { completeness: pending } : {}) };
    });
  }

  /**
   * The Agent's list with each record's trust (staleness and evidence), which is read once per page. A record without
   * its trust is a lower bound of its size, so a budgeted page is cut by its exact sizes once its trust is read
   * (`KeysetBudget.exact`, filter and refine), and that trust is the one the page returns.
   */
  public searchKnowledgeByCursor(options: KnowledgeCursorQuery = {}): KnowledgeCursorQueryResult {
    return this.listing(() => {
      const trusted = new Map<string, KnowledgeRecord>();
      const scans: PendingCompleteness[] = [];
      const withTrust = (items: readonly KnowledgeRecord[]): KnowledgeRecord[] => {
        for (const item of this.withKnowledgeTrustMany(
          items.filter((each) => !trusted.has(each.id)),
          scans,
        ))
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
      if (result.outcome !== "knowledge") return result;
      const items = withTrust(result.items);
      return { ...result, items, completeness: combineCompleteness(result.completeness, scans) };
    });
  }

  /** The records a list picks and what it says of each are of one snapshot, so none is picked as stale and not marked. */
  private listing<T>(read: () => T): T {
    catchUpStaleness(this.db, this.readOnly);
    return runReadTransaction(this.db, read);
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
          { name: project.name, rootPath: project.rootPath },
          appliesTo,
          this.breadthWindows,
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

  /** The one check of who may be a convention, for a person who marks a record and for a mark that is put back. */
  private conventionRefusal(record: KnowledgeRecord): KnowledgeConventionRefusal | undefined {
    if (record.status !== "active") return "not_active";
    if (record.review) return "needs_review";
    return this.countConventions(record.projectId) >= KNOWLEDGE_CONVENTION_LIMIT
      ? "convention_limit_reached"
      : undefined;
  }

  private countConventions(projectId: string): number {
    const { total } = this.db
      .prepare(
        `SELECT COUNT(*) AS total FROM ${throughIndex("idx_knowledge_conventions", "k")}
         WHERE k.project_id = ? AND ${CONFIRMED_CONVENTION_SQL("k.")} AND NOT ${IN_DOUBT_SQL("k")}`,
      )
      .get(projectId) as { total: number };
    return total;
  }

  private insertKnowledgeAudit(input: KnowledgeAuditInput): string {
    return insertKnowledgeAuditRow(this.db, input);
  }
}
