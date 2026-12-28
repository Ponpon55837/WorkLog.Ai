import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  isSafeRepositoryUrl,
  KNOWLEDGE_CONVENTION_LIMIT,
  PROJECT_DATA_TABLES,
  serializeReportCalendar,
  type ProjectDataCounts,
  type ProjectDataExport,
  type ProjectDataAutoRemap,
  type ProjectDataImportConflict,
  type ProjectDataImportConflictCategory,
  type ProjectDataImportConflictGroup,
  type ProjectDataImportStrategy,
  type ProjectDataImportInput,
  type ProjectDataImportPreview,
  type ProjectDataImportResult,
  type ProjectDataRow,
  type ProjectDataTable,
  type ProjectDataValue,
  type ProjectPathRemap,
  type ProjectDataExportScope,
  type RedactionSummary,
} from "@work-intelligence/core";
import {
  projectDataImportInputSchema,
  projectDataImportOptionsSchema,
  projectDataColumnValue,
  projectDataExportTableColumns,
  validationIssueMessage,
} from "@work-intelligence/schema";
import { nowIso, sliceWholeCharacters } from "@work-intelligence/shared";
import type { BackupRetentionOptions } from "./backup.js";
import { parseStoredSections, sectionsText } from "./knowledge-page-row.js";
import { redactArchitectureDiagramSource } from "./diagram-source-redaction.js";
import {
  REPORT_GROUP_COLUMNS,
  legacyReportReplacements,
  legacyReportRequest,
  reportCalendarKey,
  reportReplacementId,
} from "./report-versions.js";
import {
  buildProjectDataExport,
  ProjectDataTransferError,
  readProjectDataRows,
  redactableFields,
  SessionRedactionTally,
  rowsByIds,
  runReadTransaction,
  type ProjectDataTransferErrorCode,
} from "./project-data-export.js";
import { PageImport, type PageTransfer } from "./knowledge-page-import.js";
import { writeProjectDataExport } from "./project-data-export-stream.js";
import {
  applyDecisionSets,
  emptyDecisionSets,
  planDecisionSets,
  type DecisionSetPlan,
} from "./project-data-decision-sets.js";
import { computePlanDigest, type PlanDigestEntry } from "./plan-digest.js";
import type { Placement } from "./outstanding-item-membership.js";
import {
  applyItemSets,
  emptyItemSets,
  itemSetsDigest,
  planItemSets,
  type ItemSetPlan,
} from "./project-data-item-sets.js";
import { hashProjectDataImportInput, hydrateRow, type ProjectDataSpill } from "./project-data-spill.js";
import { readDataRevision } from "./change-revisions.js";
import { importedForm, importedRow, type SessionLists } from "./project-data-stored-lists.js";
import { hideInTitleHistory, noteReplacedValues, sessionsBeforeImport } from "./project-data-overwritten.js";
import { remapPathPrefix, storedProjectRoot } from "./project-path-remap.js";
import { NEXT_RECEIPT_REVISION_SQL, receiptRevisionAssignment } from "./session-receipt.js";
import { deleteLocalFacts, LOCAL_FACT_KEYS, EVIDENCE_SUMMARY_FIELD } from "./server-facts.js";
import { runImmediateTransactionWithBackup } from "./pre-write-backup.js";
import {
  linkDecidedAt,
  linkDisposition,
  linkPairKey,
  linkRowOf,
  readPairLink,
  settleLinks,
  writeLink,
} from "./session-link-merge.js";
import { importForks } from "./knowledge-forks.js";
import {
  convertFileReports,
  dropDeletedSeen,
  IN_DOUBT_SQL,
  joinReports,
  markedInDoubtIds,
  reportedKnowledgeIds,
  sameReportRow,
  standsInDoubt,
  storedSameReport,
} from "./knowledge-feedback.js";
import { clearFileForeignSessionCitations, KNOWLEDGE_CITATION_RULE_COLUMNS } from "./knowledge-own-session.js";
import { archiveKnowledge, withdrawConventionsInDoubt, supersededKnowledge } from "./knowledge-service.js";
import { MIGRATION_77_SESSION_CLASSES } from "./schema-migrations.js";
import { sameDecisions } from "./session-content-time.js";
import {
  SESSION_UNCOMPARED_COLUMNS,
  VERSION_TIME_FIELDS,
  compareVersions,
  hasContentTime,
  versionColumns,
  versionRank,
} from "./version-rank.js";
import {
  applyRequestEffects,
  completeFileRequests,
  dropOpenRequests,
  isRequestTable,
  mergeOutcome,
  planRequestEffects,
  REQUEST_DERIVED_FIELDS,
  type RequestEffect,
} from "./request-merge.js";
import type { RequestTable } from "./request-statuses.js";
import { DECISION_VERDICT_SQL, rowCarriesVerdict } from "./session-decision-service.js";
import { LATEST_SCHEMA_VERSION } from "./schema-migrations.js";

export { ProjectDataTransferError, type ProjectDataTransferErrorCode };

/** @internal test-only */
export const TABLE_ORDER: readonly ProjectDataTable[] = [
  "projects",
  // Before the decisions and candidates that cite a request in review_request_id.
  "agent_review_requests",
  "agent_review_submissions",
  "sessions",
  "work_events",
  "raw_snapshots",
  "evidence",
  "void_audit",
  "session_verification_updates",
  "session_links",
  "knowledge",
  "session_decisions",
  "knowledge_audit",
  "knowledge_feedback",
  "knowledge_candidate_requests",
  "knowledge_candidates",
  "report_synthesis_requests",
  "report_summaries",
  "report_summary_replacements",
  "report_presentations",
  "attention_preferences",
  "metadata_backfill_requests",
  "session_summary_updates",
  "session_work_summary_updates",
  "outstanding_items",
  "outstanding_cleanup_requests",
  "outstanding_cleanup_submissions",
  "outstanding_cleanup_request_items",
  "outstanding_cleanup_proposals",
  "outstanding_cleanup_proposal_evidence",
  "outstanding_item_events",
  "agent_review_request_items",
  "knowledge_pages",
  "knowledge_page_versions",
  "session_diagrams",
];

/** @internal test-only */
export const UNIQUE_FIELDS: Partial<Record<ProjectDataTable, readonly (readonly string[])[]>> = {
  sessions: [["idempotency_key"]],
  evidence: [["session_id", "kind", "reference"]],
  knowledge: [["project_id", "idempotency_key"]],
  report_synthesis_requests: [["idempotency_key"]],
  report_presentations: [["summary_id", "revision"]],
  attention_preferences: [["project_id", "kind", "source_id"]],
  metadata_backfill_requests: [["idempotency_key"]],
  session_summary_updates: [["idempotency_key"]],
  session_work_summary_updates: [["idempotency_key"]],
  outstanding_items: [["source_session_id", "position", "id"]],
  outstanding_cleanup_requests: [["idempotency_key"]],
  outstanding_cleanup_submissions: [["request_id", "idempotency_key"]],
  outstanding_cleanup_request_items: [
    ["request_id", "item_id"],
    ["request_id", "position"],
  ],
  outstanding_cleanup_proposals: [["request_item_id"]],
  outstanding_cleanup_proposal_evidence: [["proposal_id", "session_id"]],
  agent_review_requests: [["idempotency_key"]],
  agent_review_submissions: [["request_id", "idempotency_key"]],
  agent_review_request_items: [
    ["request_id", "item_kind", "item_id"],
    ["request_id", "position"],
  ],
  outstanding_item_events: [["id"]],
  knowledge_feedback: [["knowledge_id", "session_id", "kind"]],
  session_decisions: [["session_id", "position"]],
  knowledge_pages: [["project_id", "slug"]],
  // (page_id, version) is resolved by renumbering both machines' versions by time instead of conflicting.
  knowledge_page_versions: [["page_id", "idempotency_key"]],
  session_diagrams: [["session_id", "idempotency_key"]],
};

/** Every column or table added by a migration after this version needs an import default (see project-data-import-floor.test.ts). */
export const OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION = 31;
const CONFLICT_DETAIL_LIMIT = 100;
const MAX_CONFLICT_ID_LENGTH = 200;

/** Columns an import never compares: each side derives or chooses its own. Exported for tests: @internal test-only. */
export const LOCAL_DERIVED_FIELDS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  // An update takes the later updated_at, and the larger count.
  sessions: SESSION_UNCOMPARED_COLUMNS,
  // A copy without one (submitted before schema 33) is the same candidate.
  knowledge_candidates: ["overlaps_json"],
  // The convention is the user's choice on this machine; a copy from another machine never changes what Agents are shown.
  knowledge: ["convention_confirmed_at", "convention_withdrawal_json"],
  ...REQUEST_DERIVED_FIELDS,
};

/** What an update leaves as this machine has it. A Session's derived columns describe its text; see planExistingRow. */
function keptLocalFields(table: ProjectDataTable): readonly string[] {
  return table === "sessions" ? [] : (LOCAL_DERIVED_FIELDS[table] ?? []);
}

/**
 * The first schema whose `content_updated_at` is the time of the content wherever it is not NULL (migration 81). A file
 * from before it is read as the upgrade reads its rows: without the column.
 */
const CONTENT_TIME_SCHEMA_VERSION = 81;

/** Local-only columns: never exported, never part of the plan or digest. An added row takes this machine's value. */
const LOCAL_RECEIPT_COLUMNS: Partial<Record<ProjectDataTable, { column: string; value: string }>> = {
  sessions: { column: "receipt_revision", value: NEXT_RECEIPT_REVISION_SQL },
};

const UNORDERED_JSON_FIELDS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  sessions: ["changed_files_provenance_json"],
};

/** Pruning rewrites these to "{}" and the table has no version column, so "{}" on either side means the same update. */
const CLEARABLE_REPLAY_FIELDS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  session_work_summary_updates: ["previous_work_summary_json", "resulting_work_summary_json"],
};
const PRUNED_REPLAY_VALUE = "{}";

/** Columns the product itself rewrites (knowledge.session_id, knowledge_candidates.knowledge_id) are deliberately absent. */
const IMMUTABLE_PARENT_COLUMNS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  evidence: ["session_id"],
  session_decisions: ["session_id"],
  session_diagrams: ["session_id"],
  knowledge_candidates: ["request_id"],
  report_summaries: ["request_id"],
  outstanding_items: ["source_session_id"],
  outstanding_cleanup_request_items: ["request_id", "item_id", "source_session_id"],
  outstanding_cleanup_proposals: ["request_id", "request_item_id"],
  agent_review_submissions: ["request_id"],
  agent_review_request_items: ["request_id", "item_kind", "item_id"],
};
const NON_BLOCKING_CONFLICTS: ReadonlySet<ProjectDataImportConflictCategory> = new Set(["content", "newer_content"]);
const PATH_COLUMNS: Partial<Record<ProjectDataTable, readonly string[]>> = { raw_snapshots: ["source_path"] };
/** An older file has no state_changed_at, so the planner derives it from the file's own void events. */
const EXTRA_PLANNER_COLUMNS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  void_audit: ["occurred_at", "action"],
  // Read by `completeFileRequests`: an item's conclusion and the time a cleanup submission concluded it.
  agent_review_request_items: ["outcome"],
  outstanding_cleanup_submissions: ["created_at"],
  // The last two are read by `normalizePagePositions`.
  knowledge_pages: ["update_requested_at", "sourced_through", "covered_through_completed_at"],
  sessions: ["completed_at"],
  knowledge_page_versions: ["created_at"],
  // `reviewed_by` and the two verdict times say whether two copies hold one verdict, and so keep its citation.
  session_decisions: ["origin", "retired_at", "reviewed_at", "reviewed_by"],
  knowledge_candidates: ["decided_at", "reviewed_by"],
  outstanding_items: ["retired_at"],
  knowledge_feedback: ["reversed_at"],
  // The whole row: it is merged with the row its pair has here.
  session_links: projectDataExportTableColumns.session_links,
  // Read before the plan: the calendar is validated and its key computed, and a request without one is converted.
  report_synthesis_requests: ["time_zone", "calendar_json", "calendar_key", "failure_reason"],
  report_summaries: ["calendar_key"],
  report_summary_replacements: ["calendar_key"],
  // Read and written by the rule that removes a citation of another project's Session, whatever else reads them.
  knowledge: KNOWLEDGE_CITATION_RULE_COLUMNS,
};
const IMPORT_PLAN_CHANGED_MESSAGE =
  "確認前資料已變動，匯入計畫與你看到的預覽不同，資料沒有變更。請重新檢視預覽後再確認。";
const CONTENT_DIFFERS_REASON = "相同 ID 的既有資料內容不同。";
const OTHER_OWNER_REASON = "相同 ID 的既有資料屬於另一個專案或上層資料，不會被覆寫。";
const NEWER_CONTENT_REASON = "匯入資料較新；選擇「較新者優先」即可更新本機資料。";
/**
 * The same row on two machines need not agree on these: import renumbers page versions, and an audit step number and an
 * Agent decision's sequence were backfilled per machine from its local row order (or are 0 from a format-1 file).
 */
const REASSIGNED_COLUMNS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  // The reading start belongs to the machine that made the version; the same version keeps the local one.
  knowledge_page_versions: ["version", "read_from_completed_at", "read_from_session_id"],
  knowledge_audit: ["sequence"],
  agent_review_request_items: ["decision_sequence"],
};
/** A page's body travels with its history; every other page column is maintenance state or the row's identity. */
const PAGE_BODY_COLUMNS: readonly string[] = ["sections_json", "sourced_through", "last_author"];
const PAGE_IDENTITY_COLUMNS: readonly string[] = ["project_id", "slug", "created_at"];
const PAGE_NON_BODY_COLUMNS: readonly string[] = projectDataExportTableColumns.knowledge_pages.filter(
  (column) => !PAGE_BODY_COLUMNS.includes(column),
);
/** A streamed import spills every other long value; project-data-import-stream.test.ts fails on a planner read of one. */
const PLANNER_VALUE_COLUMNS: ReadonlySet<string> = new Set([
  "status",
  "root_path",
  "name",
  "repository_url",
  "version",
  "kind",
  "target_type",
  "target_status",
  "review_status",
  "to_status",
  "scope_type",
  "source_session_ids_json",
  "period",
  "range_from",
  "range_to",
  "state",
  "snoozed_until",
  "redaction_count",
  "source",
]);
const plannerColumnCache = new Map<ProjectDataTable, ReadonlySet<string>>();
const PAGE_VERSION_OFFSET = 1_000_000;
const NO_IDS: ReadonlySet<string> = new Set();
const CONFLICT_GROUP_SAMPLE_LIMIT = 5;
/** Added to what a conflict says of an item that more than one other replaces once the file is in. */
const FORK_REASON = "匯入後會有多條規則取代這一筆，它們都保留有效，請到待處理清單決定。";
const OPPOSED_REASON =
  "兩台電腦對這組規則的決定相反，這一組這次不匯入。請在其中一台封存或恢復後再匯入。 The two computers decided opposite things about this group of rules, so it was not imported. Archive or restore one of them on either computer, then import again.";
const UNAVAILABLE_KNOWLEDGE_REASON = "關聯的 Knowledge 發生衝突或不存在。";
const PARENT_OTHER_PROJECT_REASON = "上層資料屬於另一個專案。";
const VOID_SESSION_MISMATCH_REASON = "作廢紀錄的 Session 與它的目標所屬的 Session 不一致。";
const REVIEW_SESSION_MISMATCH_REASON = "Agent 審查項目的來源 Session 與它引用的決策所屬的 Session 不一致。";
const MISSING_PROJECT_REASON = "所屬專案不在匯入檔中。";
const MISSING_SESSION_REASON = "所屬 Session 不在匯入檔中。";
const MISSING_REQUEST_REASON = "報告所屬的請求不在匯入檔中。";
const MISSING_SUMMARY_REASON = "報告呈現的原始版本不在匯入檔中。";
const DELETED_PAGE_REASON = "知識頁已在本機刪除，匯入不會把它加回。";
const DELETED_SESSION_REASON = "Session 已在本機永久刪除，匯入不會把它加回。";
const UNPROVABLE_VOID_ORDER_REASON = "無法判斷作廢與還原的先後，保留本機狀態。";
const CORRECTION_NOT_TAKEN_NOTE = "歷程說已更正，這台的證據仍是作廢。";
const UNIQUE_TAKEN_REASON = "唯一識別值已被另一筆資料使用。";
const DUPLICATE_IN_FILE_REASON = "匯入檔內有重複的唯一識別值。";
/** What the two copies of a verdict share when they are one verdict: its state, time, reviewer and Knowledge. */
const VERDICT_COLUMNS = ["review_status", "status", "reviewed_at", "decided_at", "reviewed_by", "knowledge_id"];

/**
 * The columns that cite a request with `ON DELETE SET NULL`, read from the schema: such a row arrives without the
 * citation when its request does not, and takes it once the request is here.
 */
interface RequestReference {
  column: string;
  requests: RequestTable;
}

function requestReferences(db: DatabaseSync): Map<ProjectDataTable, RequestReference[]> {
  const references = new Map<ProjectDataTable, RequestReference[]>();
  for (const table of TABLE_ORDER) {
    const list = (
      db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{
        table: string;
        from: string;
        on_delete: string;
      }>
    ).flatMap(({ table: parent, from, on_delete }) =>
      on_delete === "SET NULL" && isRequestTable(parent as ProjectDataTable)
        ? [{ column: from, requests: parent as RequestTable }]
        : [],
    );
    if (list.length > 0) references.set(table, list);
  }
  return references;
}

function firstIssueMessage(issues: Parameters<typeof validationIssueMessage>[0][]): string {
  return validationIssueMessage(issues[0]) ?? "欄位驗證失敗。";
}

/**
 * Refuses an import request whose file has a version outside `[OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION,
 * LATEST_SCHEMA_VERSION]`. Asked before anything else of the file, since only the version says what the rest means. A
 * version that is absent or no number is left to the schema, which refuses it as `invalid_input`.
 */
export function assertImportableSchemaVersion(request: unknown): void {
  const { bundle } = (request ?? {}) as { bundle?: { schemaVersion?: unknown } | null };
  const version = bundle?.schemaVersion;
  if (typeof version !== "number") return;
  if (version > LATEST_SCHEMA_VERSION) {
    throw new ProjectDataTransferError(
      "unsupported_schema",
      `匯入檔使用較新的 schema 版本 ${version}，此程式最高支援 ${LATEST_SCHEMA_VERSION}。請先更新 Work Intelligence 再匯入。`,
    );
  }
  if (version < OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION) {
    throw new ProjectDataTransferError(
      "unsupported_schema",
      `匯入檔使用 schema 版本 ${version}，此程式可匯入 ${OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION} 至 ${LATEST_SCHEMA_VERSION} 的匯出檔。`,
    );
  }
}

export function plannerColumns(table: ProjectDataTable): ReadonlySet<string> {
  let columns = plannerColumnCache.get(table);
  if (!columns) {
    const listed = [
      ...(UNIQUE_FIELDS[table] ?? []).flat(),
      ...versionColumns(table),
      ...(IMMUTABLE_PARENT_COLUMNS[table] ?? []),
      ...(PATH_COLUMNS[table] ?? []),
      ...(EXTRA_PLANNER_COLUMNS[table] ?? []),
      ...(LOCAL_DERIVED_FIELDS[table] ?? []),
    ];
    columns = new Set(
      projectDataExportTableColumns[table].filter(
        (column) =>
          column === "id" || column.endsWith("_id") || PLANNER_VALUE_COLUMNS.has(column) || listed.includes(column),
      ),
    );
    plannerColumnCache.set(table, columns);
  }
  return columns;
}

/** Only `validate` creates one and the planner accepts nothing else, so an unchecked bundle cannot reach it. */
export class ValidatedProjectDataImport {
  private constructor(
    public readonly input: ProjectDataImportInput,
    public readonly redactions: RedactionSummary,
    /** Stored times the file wrote another way, counted over the whole file as `redactions` are (`importedRow`). */
    public readonly instantsRewritten: number,
    /** The Session lists masking changed, for the planner to place item rows by (`planItemSets`). */
    public readonly lists: SessionLists,
    private readonly spill?: ProjectDataSpill,
    private readonly content: { digest?: string } = {},
  ) {}

  /** Not exported from the package: only the streaming reader may vouch for an input this way. */
  public static fromStream(
    input: ProjectDataImportInput,
    redactions: RedactionSummary,
    instantsRewritten: number,
    lists: SessionLists,
    spill: ProjectDataSpill,
  ): ValidatedProjectDataImport {
    return new ValidatedProjectDataImport(input, redactions, instantsRewritten, lists, spill);
  }

  public static validate(value: unknown): ValidatedProjectDataImport {
    try {
      return ValidatedProjectDataImport.validateUnchecked(value);
    } catch (error) {
      if (error instanceof ProjectDataTransferError) throw error;
      // A hostile bundle can still trip an unforeseen limit (stack depth, memory); it is a bad input, not a server fault.
      throw new ProjectDataTransferError("invalid_input", "匯入檔無法處理：內容結構異常或過於複雜。");
    }
  }

  private static validateUnchecked(value: unknown): ValidatedProjectDataImport {
    assertImportableSchemaVersion(value);
    const parsed = projectDataImportInputSchema.safeParse(value);
    if (!parsed.success) {
      throw new ProjectDataTransferError("invalid_input", `匯入檔格式錯誤：${firstIssueMessage(parsed.error.issues)}`);
    }
    const input = parsed.data.bundle.tables;
    // Each row through the one row pipeline the streamed import runs, so both store and digest the same text.
    const tally = new SessionRedactionTally();
    let instantsRewritten = 0;
    const lists: SessionLists = new Map();
    const tables = Object.fromEntries(
      PROJECT_DATA_TABLES.map((table) => [
        table,
        input[table].map((row, index) => {
          const imported = importedRow(table, row, index);
          if (imported.issue)
            throw new ProjectDataTransferError("invalid_input", `匯入檔格式錯誤：${imported.issue.message}`);
          tally.add(table, row, imported.row, imported.redactions);
          instantsRewritten += imported.instantsRewritten;
          if (imported.lists) lists.set(String(imported.row.id), imported.lists);
          return imported.row;
        }),
      ]),
    ) as unknown as Record<ProjectDataTable, ProjectDataRow[]>;
    tables.sessions = tables.sessions.map((session) => tally.session(session));
    return new ValidatedProjectDataImport(
      { ...parsed.data, bundle: { ...parsed.data.bundle, tables } },
      tally.total,
      instantsRewritten,
      lists,
    );
  }

  public static from(value: ProjectDataImportInput | ValidatedProjectDataImport): ValidatedProjectDataImport {
    return value instanceof ValidatedProjectDataImport ? value : ValidatedProjectDataImport.validate(value);
  }

  public withOptions(options: unknown): ValidatedProjectDataImport {
    const parsed = projectDataImportOptionsSchema.safeParse(options);
    if (!parsed.success) {
      throw new ProjectDataTransferError(
        "invalid_input",
        `匯入選項格式錯誤：${firstIssueMessage(parsed.error.issues)}`,
      );
    }
    return new ValidatedProjectDataImport(
      { bundle: this.input.bundle, ...parsed.data },
      this.redactions,
      this.instantsRewritten,
      this.lists,
      this.spill,
      this.content,
    );
  }

  public sourceDigest(): string {
    const hash = createHash("sha256");
    hashProjectDataImportInput(hash, this.input);
    return hash.digest("hex");
  }

  /**
   * What a plan is made from: the file's content and the options that change the plan, however the request spelled
   * them, so a confirmation matches its preview even when one omits an option the other sends with its default.
   */
  public planSource(): string {
    if (this.content.digest === undefined) {
      const hash = createHash("sha256");
      hashProjectDataImportInput(hash, { bundle: this.input.bundle });
      this.content.digest = hash.digest("hex");
    }
    const remap = (this.input.remap ?? []).map((entry) => [entry.from, entry.to]);
    return JSON.stringify([this.content.digest, this.input.strategy ?? "merge", remap]);
  }

  public dispose(): void {
    this.spill?.dispose();
  }
}

interface PlannedRow {
  row: ProjectDataRow;
  disposition: "add" | "skip" | "conflict" | "update" | "keep";
  reason?: string;
  category?: ProjectDataImportConflictCategory;
}

type InsertStatement = ReturnType<DatabaseSync["prepare"]>;

interface MissingParentRow {
  table: ProjectDataTable;
  row: ProjectDataRow;
  reason: string;
}

interface TransferPlan {
  strategy: ProjectDataImportStrategy;
  rows: Record<ProjectDataTable, PlannedRow[]>;
  projectIds: Map<string, string>;
  selectedProjects: ProjectDataImportPreview["selectedProjects"];
  remappedPaths: ProjectDataImportPreview["remappedPaths"];
  autoRemaps: ProjectDataAutoRemap[];
  conflicts: ProjectDataImportConflict[];
  conflictDetailsTruncated: boolean;
  conflictGroups: ProjectDataImportConflictGroup[];
  pageVersionRenumbers: Array<{ id: string; version: number }>;
  /** What the new candidates and summaries make of their requests (`planRequestEffects`). */
  requestEffects: RequestEffect[];
  renumbered: ProjectDataCounts;
  decisionSets: DecisionSetPlan;
  itemSets: ItemSetPlan;
  replacedLocal: ProjectDataCounts;
  /** The Knowledge the tail changes beyond the planned rows; the write phase decides nothing of its own. */
  supersededKnowledge: string[];
  doubtedConventions: string[];
  /** Items this import leaves with several active replacements that the user has not seen together. */
  knowledgeForks: number;
  conventionsWithdrawn: number;
  instantsRewritten: number;
  knowledgeSessionCleared: number;
  openRequestsNotCarried: ProjectDataCounts;
  pages: PagePlan;
  digest: string;
}

interface PlannedImport {
  revision: number;
  plan: TransferPlan;
}

function emptyCounts(): Record<ProjectDataTable, number> {
  return Object.fromEntries(PROJECT_DATA_TABLES.map((table) => [table, 0])) as Record<ProjectDataTable, number>;
}

function emptyRows(): Record<ProjectDataTable, PlannedRow[]> {
  return Object.fromEntries(PROJECT_DATA_TABLES.map((table) => [table, []])) as unknown as Record<
    ProjectDataTable,
    PlannedRow[]
  >;
}

function getRows(db: DatabaseSync, table: ProjectDataTable): Set<string> {
  const ids = db.prepare(`SELECT id FROM ${table}`).all() as Array<{ id: string }>;
  return new Set(ids.map((row) => row.id));
}

function knowledgePageIdOf(table: ProjectDataTable, row: ProjectDataRow): string | undefined {
  if (table === "knowledge_pages") return String(row.id);
  if (table === "attention_preferences" && row.kind === "knowledge_page") return String(row.source_id);
  return undefined;
}

function deletedKnowledgePageIds(db: DatabaseSync, tables: Record<ProjectDataTable, ProjectDataRow[]>): Set<string> {
  const pageIds = [
    ...tables.knowledge_pages.map((row) => String(row.id)),
    ...tables.attention_preferences.flatMap((row) => knowledgePageIdOf("attention_preferences", row) ?? []),
  ];
  if (pageIds.length === 0) return new Set();
  const rows = db
    .prepare("SELECT page_id FROM knowledge_page_deletion_audit WHERE page_id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify([...new Set(pageIds)])) as Array<{ page_id: string }>;
  return new Set(rows.map((row) => row.page_id));
}

/**
 * Ids of bundle Sessions deleted here for good; references that deletion only clears become NULL like locally, a
 * last-confirming Session with its confirmation time.
 */
function applyDeletedSessions(db: DatabaseSync, tables: Record<ProjectDataTable, ProjectDataRow[]>): Set<string> {
  if (tables.sessions.length === 0) return new Set();
  const ids = JSON.stringify([...new Set(tables.sessions.map((row) => String(row.id)))]);
  const rows = db
    .prepare(
      `SELECT session_id FROM session_deletion_audit
       WHERE session_id IN (SELECT value FROM json_each(?))
         AND session_id NOT IN (SELECT id FROM sessions)`,
    )
    .all(ids) as Array<{ session_id: string }>;
  const deleted = new Set(rows.map((row) => row.session_id));
  if (deleted.size === 0) return deleted;
  const clearing: Array<[ProjectDataTable, ReadonlyArray<readonly [string, ...string[]]>]> = [
    ["knowledge", [["session_id"], ["last_confirmed_session_id", "last_confirmed_at"]]],
    ["knowledge_candidates", [["session_id"]]],
    ["knowledge_pages", [["checked_through_session_id"]]],
  ];
  for (const [table, groups] of clearing) {
    tables[table] = tables[table].map((row) => {
      const cleared = groups.filter(([column]) => typeof row[column] === "string" && deleted.has(String(row[column])));
      return cleared.length === 0
        ? row
        : { ...row, ...Object.fromEntries(cleared.flat().map((column) => [column, null])) };
    });
  }
  return deleted;
}

function isDeletedSessionRow(
  table: ProjectDataTable,
  row: ProjectDataRow,
  id: string,
  deletedSessions: ReadonlySet<string>,
  deletedDecisionIds: ReadonlySet<string>,
): boolean {
  if (table === "sessions") return deletedSessions.has(id);
  if (table === "agent_review_request_items") {
    return row.item_kind === "decision" && deletedSessions.has(String(row.source_session_id));
  }
  return table === "attention_preferences" && row.kind === "decision" && deletedDecisionIds.has(String(row.source_id));
}

function citesAnySession(value: ProjectDataValue | undefined, sessionIds: ReadonlySet<string>): boolean {
  if (typeof value !== "string") return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.some((id) => typeof id === "string" && sessionIds.has(id));
  } catch {
    return false;
  }
}

/** A row's report group, as one comparable text. */
function reportGroupKey(row: ProjectDataRow): string {
  return JSON.stringify(REPORT_GROUP_COLUMNS.map((column) => row[column] ?? null));
}

/** What a request's id stands for on every machine. Its project may be mapped to another local id. */
const REPORT_DATE_COLUMNS = ["period", "range_from", "range_to"] as const;

/** The part of a report group a version or record takes from its request as the file holds both; the key is derived. */
function reportScopeKey(row: ProjectDataRow): string {
  return JSON.stringify(
    REPORT_GROUP_COLUMNS.filter((column) => column !== "calendar_key").map((column) => row[column] ?? null),
  );
}

/**
 * The report rows of a file as this version stores them, before the scope is chosen. A request's calendar is stored as
 * the one serialiser writes it and its key is computed from it; a request without a calendar is converted as the
 * upgrade converts it (`legacyReportRequest`). A summary takes its request's calendar key (the file's request, else
 * the local one). A record of the file takes the calendar key of the version that wrote it (`replaced_by_id`, else the
 * replaced one). A summary whose period, dates or project differ from its request's, or a record whose differ from a
 * version it names, refuses the whole file: accept(row) <=> row.c = parent.c for every group column but the derived
 * key. A request stored here under the same id with other dates refuses it too: whichever of the two the import kept,
 * summaries of the other would no longer match it. A file that still carries 1.7's `is_current` flag gets, per group of its own summaries, the records the upgrade
 * writes (`legacyReportReplacements`), and the flag is dropped. No input row is changed.
 */
function normalizeReportRows(db: DatabaseSync, bundle: ProjectDataExport): ProjectDataExport {
  const requests = bundle.tables.report_synthesis_requests.map((row): ProjectDataRow => {
    if (row.calendar_json === null || row.calendar_json === undefined) return legacyReportRequest(row);
    const text = serializeReportCalendar(JSON.parse(String(row.calendar_json)) as number[]);
    return { ...row, calendar_json: text, calendar_key: reportCalendarKey(text) };
  });
  const fileKeys = new Map(requests.map((row) => [String(row.id), row.calendar_key ?? null]));
  const scopes = new Map(requests.map((row) => [String(row.id), reportScopeKey(row)]));
  const local = db
    .prepare(
      `SELECT id, ${REPORT_GROUP_COLUMNS.join(", ")} FROM report_synthesis_requests
       WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .all(
      JSON.stringify([
        ...new Set([...fileKeys.keys(), ...bundle.tables.report_summaries.map((row) => String(row.request_id))]),
      ]),
    ) as Array<ProjectDataRow & { id: string; calendar_key: string | null }>;
  const localKeys = new Map(local.map((row) => [row.id, row.calendar_key]));
  const fileRequests = new Map(requests.map((row) => [String(row.id), row]));
  for (const row of local) {
    const inFile = fileRequests.get(row.id);
    if (!inFile) scopes.set(row.id, reportScopeKey(row));
    else if (REPORT_DATE_COLUMNS.some((column) => inFile[column] !== row[column]))
      throw new ProjectDataTransferError(
        "invalid_input",
        `報告請求 ${row.id} 的期間或日期範圍與本機同一筆請求不同；沒有匯入任何資料。`,
      );
  }
  for (const row of bundle.tables.report_summaries) {
    const scope = scopes.get(String(row.request_id));
    if (scope !== undefined && scope !== reportScopeKey(row))
      throw new ProjectDataTransferError(
        "invalid_input",
        `報告摘要 ${String(row.id)} 的期間、日期範圍或專案與它的請求 ${String(row.request_id)} 不同；沒有匯入任何資料。`,
      );
  }
  const legacyGroups = new Map<
    string,
    Array<{ id: string; created_at: string; is_current: number; row: ProjectDataRow }>
  >();
  const summaries = bundle.tables.report_summaries.map((row): ProjectDataRow => {
    const { is_current: flag, ...rest } = row;
    const requestId = String(row.request_id);
    const converted = { ...rest, calendar_key: fileKeys.get(requestId) ?? localKeys.get(requestId) ?? null };
    if (flag !== undefined) {
      // The 1.7 conversion reads the file alone: the group's key is its file request's.
      const groupRow = { ...converted, calendar_key: fileKeys.get(requestId) ?? null };
      const key = reportGroupKey(groupRow);
      const entry = { id: String(row.id), created_at: String(row.created_at), is_current: Number(flag), row: groupRow };
      const members = legacyGroups.get(key);
      if (members) members.push(entry);
      else legacyGroups.set(key, [entry]);
    }
    return converted;
  });
  const versions = new Map(summaries.map((row) => [String(row.id), row]));
  const records = bundle.tables.report_summary_replacements.map((record): ProjectDataRow => {
    const named = [record.replaced_by_id, record.replaced_id].flatMap((id): ProjectDataRow[] => {
      const version = versions.get(String(id));
      return version ? [version] : [];
    });
    const differing = named.find((version) => reportScopeKey(version) !== reportScopeKey(record));
    if (differing)
      throw new ProjectDataTransferError(
        "invalid_input",
        `報告取代紀錄 ${String(record.id)} 的期間、日期範圍或專案與它指向的版本 ${String(differing.id)} 不同；沒有匯入任何資料。`,
      );
    // A version whose request is unknown has no key to give.
    const writer = named.find((version) => scopes.has(String(version.request_id)));
    return writer ? { ...record, calendar_key: writer.calendar_key ?? null } : record;
  });
  const recordIds = new Set(records.map((row) => String(row.id)));
  for (const members of legacyGroups.values()) {
    for (const record of legacyReportReplacements(members)) {
      const id = reportReplacementId(record.replaced_id, record.replaced_by_id);
      if (recordIds.has(id)) continue;
      recordIds.add(id);
      records.push({
        id,
        replaced_id: record.replaced_id,
        replaced_by_id: record.replaced_by_id,
        ...Object.fromEntries(REPORT_GROUP_COLUMNS.map((column) => [column, members[0]!.row[column] ?? null])),
      });
    }
  }
  return {
    ...bundle,
    tables: {
      ...bundle.tables,
      report_synthesis_requests: requests,
      report_summaries: summaries,
      report_summary_replacements: records,
    },
  };
}

function bundleForScope(
  bundle: ProjectDataExport,
  projectId?: string,
): { bundle: ProjectDataExport; missingParents: MissingParentRow[] } {
  const selectedIds = new Set(
    (projectId ? [projectId] : bundle.tables.projects.map((project) => String(project.id))).filter(
      (id) => id.length > 0,
    ),
  );
  if (selectedIds.size === 0) {
    throw new ProjectDataTransferError("invalid_bundle", "匯入檔中沒有可匯入的專案。");
  }
  if (bundle.scope.type === "project" && !selectedIds.has(bundle.scope.projectId)) {
    throw new ProjectDataTransferError("invalid_bundle", "所選專案不在這份單一專案匯出檔中。");
  }
  const selectedProjects = bundle.tables.projects.filter((project) => selectedIds.has(String(project.id)));
  if (selectedProjects.length !== selectedIds.size) {
    throw new ProjectDataTransferError("invalid_bundle", "所選專案不在匯入檔中。");
  }

  const missingParents: MissingParentRow[] = [];
  const missingRows = new Set<ProjectDataRow>();
  const reportMissing = (table: ProjectDataTable, row: ProjectDataRow, reason: string): void => {
    missingParents.push({ table, row, reason });
    missingRows.add(row);
  };
  const fileProjectIds = new Set(bundle.tables.projects.map((project) => String(project.id)));
  const unselectedProject = (id: ProjectDataValue | undefined) =>
    fileProjectIds.has(String(id)) && !selectedIds.has(String(id));
  const byProject = (table: ProjectDataTable): ProjectDataRow[] =>
    bundle.tables[table].filter((row) => {
      if (selectedIds.has(String(row.project_id))) return true;
      if (!unselectedProject(row.project_id)) reportMissing(table, row, MISSING_PROJECT_REASON);
      return false;
    });

  const sessions = byProject("sessions");
  const sessionIds = new Set(sessions.map((session) => String(session.id)));
  const fileSessionProjects = new Map(
    bundle.tables.sessions.map((session) => [String(session.id), session.project_id] as const),
  );
  const unselectedSession = (id: ProjectDataValue | undefined) =>
    fileSessionProjects.has(String(id)) && unselectedProject(fileSessionProjects.get(String(id)));
  const bySession = (table: ProjectDataTable, rows: ProjectDataRow[]): ProjectDataRow[] =>
    rows.filter((row) => {
      if (sessionIds.has(String(row.session_id))) return true;
      if (!unselectedSession(row.session_id)) reportMissing(table, row, MISSING_SESSION_REASON);
      return false;
    });
  const byRequestScope = (table: "report_synthesis_requests" | "metadata_backfill_requests"): ProjectDataRow[] =>
    bundle.tables[table].filter((item) => {
      if (item.scope_type === "all") {
        return projectId === undefined || citesAnySession(item.source_session_ids_json, sessionIds);
      }
      if (selectedIds.has(String(item.project_id))) return true;
      if (!unselectedProject(item.project_id)) {
        reportMissing(table, item, MISSING_PROJECT_REASON);
      }
      return false;
    });

  const knowledge = byProject("knowledge");
  const candidateRequests = byProject("knowledge_candidate_requests");
  const reportRequests = byRequestScope("report_synthesis_requests");
  const reportRequestIds = new Set(reportRequests.map((item) => String(item.id)));
  const fileReportRequestIds = new Set(
    bundle.tables.report_synthesis_requests.filter((item) => !missingRows.has(item)).map((item) => String(item.id)),
  );
  const metadataRequests = byRequestScope("metadata_backfill_requests");
  const filterSessionChildrenByScope = bundle.scope.type === "all" && projectId !== undefined;
  const sessionChildren = (table: ProjectDataTable): ProjectDataRow[] =>
    filterSessionChildrenByScope ? bySession(table, bundle.tables[table]) : bundle.tables[table];
  const reportSummaries =
    projectId === undefined
      ? bundle.tables.report_summaries
      : bundle.tables.report_summaries.filter((row) => {
          if (reportRequestIds.has(String(row.request_id))) return true;
          if (!fileReportRequestIds.has(String(row.request_id))) {
            reportMissing("report_summaries", row, MISSING_REQUEST_REASON);
          }
          return false;
        });
  const scopedSummaryIds = new Set(reportSummaries.map((summary) => String(summary.id)));
  // A record travels with its group: it is kept when the group has a selected version.
  const scopedReportGroups = new Set(reportSummaries.map(reportGroupKey));
  const fileSummaryIds = new Set(
    bundle.tables.report_summaries.filter((summary) => !missingRows.has(summary)).map((summary) => String(summary.id)),
  );
  const sessionLinks = bundle.tables.session_links.filter((row) => {
    const linked =
      sessionIds.has(String(row.session_id)) &&
      (!filterSessionChildrenByScope || sessionIds.has(String(row.related_session_id)));
    if (linked) return true;
    const endpoints = filterSessionChildrenByScope ? [row.session_id, row.related_session_id] : [row.session_id];
    if (endpoints.some((id) => !sessionIds.has(String(id)) && !unselectedSession(id))) {
      reportMissing("session_links", row, MISSING_SESSION_REASON);
    }
    return false;
  });
  const tables: Record<ProjectDataTable, ProjectDataRow[]> = {
    projects: selectedProjects,
    sessions,
    work_events: sessionChildren("work_events"),
    raw_snapshots: byProject("raw_snapshots"),
    evidence: byProject("evidence"),
    void_audit: byProject("void_audit"),
    session_verification_updates: sessionChildren("session_verification_updates"),
    session_links: sessionLinks,
    knowledge,
    session_decisions: byProject("session_decisions"),
    knowledge_pages: byProject("knowledge_pages"),
    knowledge_page_versions: byProject("knowledge_page_versions"),
    knowledge_audit: byProject("knowledge_audit"),
    knowledge_feedback: byProject("knowledge_feedback"),
    session_diagrams: byProject("session_diagrams"),
    knowledge_candidate_requests: candidateRequests,
    knowledge_candidates: byProject("knowledge_candidates"),
    report_synthesis_requests: reportRequests,
    // Portable source identities cannot prove that a hidden issue is still the same problem.
    attention_preferences: byProject("attention_preferences").map((row) => ({
      ...row,
      state: "visible",
      snoozed_until: null,
    })),
    report_presentations: bundle.tables.report_presentations.filter((row) => {
      if (scopedSummaryIds.has(String(row.summary_id))) return true;
      if (!fileSummaryIds.has(String(row.summary_id))) {
        reportMissing("report_presentations", row, MISSING_SUMMARY_REASON);
      }
      return false;
    }),
    report_summaries: reportSummaries,
    report_summary_replacements: bundle.tables.report_summary_replacements.filter((row) =>
      scopedReportGroups.has(reportGroupKey(row)),
    ),
    metadata_backfill_requests: metadataRequests,
    session_summary_updates: sessionChildren("session_summary_updates"),
    session_work_summary_updates: sessionChildren("session_work_summary_updates"),
    outstanding_items: byProject("outstanding_items"),
    outstanding_cleanup_requests: byProject("outstanding_cleanup_requests"),
    outstanding_cleanup_submissions: byProject("outstanding_cleanup_submissions"),
    outstanding_cleanup_request_items: byProject("outstanding_cleanup_request_items"),
    outstanding_cleanup_proposals: byProject("outstanding_cleanup_proposals"),
    outstanding_cleanup_proposal_evidence: byProject("outstanding_cleanup_proposal_evidence"),
    outstanding_item_events: byProject("outstanding_item_events"),
    agent_review_requests: byProject("agent_review_requests"),
    agent_review_submissions: byProject("agent_review_submissions"),
    agent_review_request_items: byProject("agent_review_request_items"),
  };

  for (const table of PROJECT_DATA_TABLES) {
    tables[table] = tables[table].map((row) => ({ ...row }));
  }

  return { bundle: { ...bundle, scope: { type: "all" }, tables }, missingParents };
}

function applyPathRemaps(
  tables: Record<ProjectDataTable, ProjectDataRow[]>,
  mappings: readonly ProjectPathRemap[],
): ProjectDataImportPreview["remappedPaths"] {
  return mappings.map((mapping) => {
    let projects = 0;
    let snapshots = 0;
    for (const row of tables.projects) {
      const path = String(row.root_path);
      const moved = remapPathPrefix(path, mapping);
      if (moved !== path) {
        row.root_path = moved;
        projects += 1;
      }
    }
    for (const row of tables.raw_snapshots) {
      if (typeof row.source_path !== "string") {
        continue;
      }
      const moved = remapPathPrefix(row.source_path, mapping);
      if (moved !== row.source_path) {
        row.source_path = moved;
        snapshots += 1;
      }
    }
    return { projects, snapshots };
  });
}

function equalProjectRoot(left: string, right: string): boolean {
  return projectRootKey(left) === projectRootKey(right);
}

function projectRootKey(value: string): string {
  const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  const windowsPath = /^[A-Za-z]:\//.test(normalized) || normalized.startsWith("//");
  return windowsPath ? normalized.toLowerCase() : normalized;
}

function uniqueIndexKey(fields: readonly string[], row: ProjectDataRow): string | undefined {
  const values: ProjectDataValue[] = [];
  for (const field of fields) {
    const value = row[field];
    if (value === null || value === undefined) {
      return undefined;
    }
    values.push(value);
  }
  return JSON.stringify([fields, values]);
}

function plannedUniqueKeysForRow(table: ProjectDataTable, row: ProjectDataRow): string[] {
  return (UNIQUE_FIELDS[table] ?? [])
    .map((fields) => uniqueIndexKey(fields, row))
    .filter((key): key is string => key !== undefined);
}

function normalizeUnorderedJson(value: ProjectDataValue | undefined): ProjectDataValue | undefined {
  if (typeof value !== "string") {
    return value;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value;
  }
  if (!Array.isArray(parsed)) {
    return value;
  }
  const entries = parsed.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return JSON.stringify(entry);
    }
    const record = entry as Record<string, unknown>;
    return JSON.stringify(
      Object.keys(record)
        .sort()
        .map((key) => {
          const field = record[key];
          return [key, Array.isArray(field) ? [...new Set(field.map((item) => JSON.stringify(item)))].sort() : field];
        }),
    );
  });
  return JSON.stringify([...new Set(entries)].sort());
}

function sameColumnValue(
  table: ProjectDataTable,
  column: string,
  leftValue: ProjectDataValue | undefined,
  rightValue: ProjectDataValue | undefined,
): boolean {
  if (leftValue === rightValue) return true;
  if (
    CLEARABLE_REPLAY_FIELDS[table]?.includes(column) &&
    (leftValue === PRUNED_REPLAY_VALUE || rightValue === PRUNED_REPLAY_VALUE)
  ) {
    return true;
  }
  if (column === "sections_json") return sectionsText(String(leftValue)) === sectionsText(String(rightValue));
  return (
    UNORDERED_JSON_FIELDS[table]?.includes(column) === true &&
    normalizeUnorderedJson(leftValue) === normalizeUnorderedJson(rightValue)
  );
}

function sameComparableColumns(
  table: ProjectDataTable,
  left: ProjectDataRow,
  right: ProjectDataRow,
  ignored: readonly string[],
): boolean {
  const derived = LOCAL_DERIVED_FIELDS[table];
  const paths = PATH_COLUMNS[table];
  for (const column of projectDataExportTableColumns[table]) {
    if (ignored.includes(column)) continue;
    const leftValue = projectDataColumnValue(table, left, column);
    const rightValue = projectDataColumnValue(table, right, column);
    if (derived?.includes(column) || sameColumnValue(table, column, leftValue, rightValue)) continue;
    // A copy without a content time says nothing about the content.
    if (table === "sessions" && column === "content_updated_at" && !(leftValue && rightValue)) continue;
    // Windows paths are case-insensitive: a stored root is lowercase while a handoff path keeps its case.
    if (
      paths?.includes(column) &&
      typeof leftValue === "string" &&
      typeof rightValue === "string" &&
      projectRootKey(leftValue) === projectRootKey(rightValue)
    ) {
      continue;
    }
    return false;
  }
  return true;
}

/** Exported Session columns that say what a page is written from (the classes `content_seq` is generated from). */
const PAGE_SOURCE_COLUMNS = projectDataExportTableColumns.sessions.filter(
  (column) => MIGRATION_77_SESSION_CLASSES[column as keyof typeof MIGRATION_77_SESSION_CLASSES] === "value",
);

/**
 * Whether the Session stored here says something else than `row`, the file's copy: a `value` column differs as
 * `equalRows` compares it, or one of the two is voided and the other is not. O(columns) and one read by primary key.
 */
function sessionContentDiffers(db: DatabaseSync, row: ProjectDataRow): boolean {
  const local = db
    .prepare(`SELECT ${projectDataExportTableColumns.sessions.join(", ")} FROM sessions WHERE id = ?`)
    .get(String(row.id)) as ProjectDataRow | undefined;
  if (!local) return true;
  if ((local.voided_at ?? null) === null) {
    if ((row.voided_at ?? null) !== null) return true;
  } else if ((row.voided_at ?? null) === null) return true;
  const ignored = projectDataExportTableColumns.sessions.filter((column) => !PAGE_SOURCE_COLUMNS.includes(column));
  return !equalRows("sessions", local, row, ignored);
}

/**
 * The local row is redacted with the same rules and its JSON respelled first, as an import stores them, so text masked
 * only by newer rules, or JSON spelled another way, is not a difference.
 */
function equalRows(
  table: ProjectDataTable,
  local: ProjectDataRow,
  light: ProjectDataRow,
  ignoredColumns: readonly string[] = [],
): boolean {
  const imported = hydrateRow(light);
  const ignored = [...(REASSIGNED_COLUMNS[table] ?? []), ...ignoredColumns];
  if (sameComparableColumns(table, local, imported, ignored)) {
    return true;
  }
  return (
    redactableFields(table).length > 0 &&
    sameComparableColumns(table, importedForm(table, local).row, imported, ignored)
  );
}

const statementCache = new WeakMap<DatabaseSync, Map<string, InsertStatement>>();

function cachedStatement(db: DatabaseSync, sql: string): InsertStatement {
  let statements = statementCache.get(db);
  if (!statements) {
    statements = new Map();
    statementCache.set(db, statements);
  }
  let statement = statements.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    statements.set(sql, statement);
  }
  return statement;
}

function existingUniqueRow(
  db: DatabaseSync,
  table: ProjectDataTable,
  row: ProjectDataRow,
  exceptId?: string,
  ignoreIds: ReadonlySet<string> = NO_IDS,
): ProjectDataRow | undefined {
  for (const fields of UNIQUE_FIELDS[table] ?? []) {
    const values: ProjectDataValue[] = [];
    let missingValue = false;
    for (const field of fields) {
      const value = row[field];
      if (value === null || value === undefined) {
        missingValue = true;
        break;
      }
      values.push(value);
    }
    if (missingValue) {
      continue;
    }
    const where = fields.map((field) => `${field} = ?`).join(" AND ");
    const columns = projectDataExportTableColumns[table].join(", ");
    const found = cachedStatement(db, `SELECT ${columns} FROM ${table} WHERE ${where}`).get(...values) as
      ProjectDataRow | undefined;
    if (found && String(found.id) !== exceptId && !ignoreIds.has(String(found.id))) {
      return found;
    }
  }
  return undefined;
}

function countPlan(plan: TransferPlan): Record<PlannedRow["disposition"], ProjectDataCounts> {
  const counts = {
    add: emptyCounts(),
    skip: emptyCounts(),
    conflict: emptyCounts(),
    update: emptyCounts(),
    keep: emptyCounts(),
  };
  for (const table of TABLE_ORDER) {
    for (const entry of plan.rows[table]) {
      counts[entry.disposition][table] += 1;
    }
  }
  return counts;
}

function isAvailable(
  table: ProjectDataTable,
  id: string,
  selectedIds: Set<string>,
  availableIds: Record<ProjectDataTable, Set<string>>,
  conflictIds: Record<ProjectDataTable, Set<string>>,
): boolean {
  if (selectedIds.has(id) && conflictIds[table].has(id)) {
    return false;
  }
  return availableIds[table].has(id);
}

type CleanupRequestReference = { projectId: string };
type CleanupSubmissionReference = { requestId: string; projectId: string };
type CleanupRequestItemReference = {
  requestId: string;
  projectId: string;
  itemId: string;
  sourceSessionId: string;
  examinedSubmissionId: string | null;
};
type CleanupProposalReference = {
  requestId: string;
  projectId: string;
  requestItemId: string;
  submissionId: string;
  targetStatus: string;
  reviewStatus: string;
};

type OwnedParentTable =
  | "sessions"
  | "evidence"
  | "knowledge"
  | "knowledge_pages"
  | "knowledge_candidate_requests"
  | "agent_review_requests"
  | "report_synthesis_requests"
  | "report_summaries";

type ParentOwnerMap = Record<OwnedParentTable, Map<string, string | null>>;
/** A table whose row belongs to one Session, cited by id from rows that repeat that Session in a column of their own. */
type SessionOwnedTable = "evidence" | "session_decisions";
type ParentOwners = {
  effective: ParentOwnerMap;
  inFile: ParentOwnerMap;
  /** Each cited row's Session, as the database has it, else as the file has it (as `effective` is read). */
  sessionOf: Record<SessionOwnedTable, Map<string, string>>;
};

/**
 * A child must sit in the same project as each parent it cites. `crossProject` marks the one column the product lets
 * point into another project (session_links.related_session_id): it is checked for existence, not ownership.
 */
const PARENT_REFERENCES: ReadonlyArray<{
  table: ProjectDataTable;
  column: string;
  parent: OwnedParentTable;
  crossProject?: true;
}> = [
  ...(
    [
      "work_events",
      "raw_snapshots",
      "evidence",
      "void_audit",
      "session_verification_updates",
      "session_links",
      "knowledge",
      "session_decisions",
      "session_diagrams",
      "knowledge_feedback",
      "knowledge_candidates",
      "session_summary_updates",
      "session_work_summary_updates",
    ] as const
  ).map((table) => ({ table, column: "session_id", parent: "sessions" as const })),
  { table: "session_links", column: "related_session_id", parent: "sessions", crossProject: true },
  { table: "knowledge", column: "last_confirmed_session_id", parent: "sessions" },
  { table: "knowledge", column: "supersedes_id", parent: "knowledge" },
  { table: "session_decisions", column: "knowledge_id", parent: "knowledge" },
  { table: "knowledge_audit", column: "knowledge_id", parent: "knowledge" },
  { table: "knowledge_feedback", column: "knowledge_id", parent: "knowledge" },
  { table: "knowledge_candidates", column: "knowledge_id", parent: "knowledge" },
  { table: "knowledge_page_versions", column: "page_id", parent: "knowledge_pages" },
  { table: "knowledge_candidates", column: "request_id", parent: "knowledge_candidate_requests" },
  { table: "session_decisions", column: "review_request_id", parent: "agent_review_requests" },
  { table: "knowledge_candidates", column: "review_request_id", parent: "agent_review_requests" },
  { table: "agent_review_submissions", column: "request_id", parent: "agent_review_requests" },
  { table: "agent_review_request_items", column: "request_id", parent: "agent_review_requests" },
  { table: "agent_review_request_items", column: "knowledge_id", parent: "knowledge" },
  { table: "agent_review_request_items", column: "source_session_id", parent: "sessions" },
  { table: "report_summaries", column: "request_id", parent: "report_synthesis_requests" },
  { table: "report_presentations", column: "summary_id", parent: "report_summaries" },
];

const PROJECTLESS_TABLES: readonly ProjectDataTable[] = [
  "work_events",
  "session_verification_updates",
  "session_links",
  "session_summary_updates",
  "session_work_summary_updates",
  "report_presentations",
];

function collectParentOwners(
  db: DatabaseSync,
  tables: Record<ProjectDataTable, ProjectDataRow[]>,
  projectIds: ReadonlyMap<string, string>,
): ParentOwners {
  const emptyOwners = (): ParentOwnerMap => ({
    sessions: new Map(),
    evidence: new Map(),
    knowledge: new Map(),
    knowledge_pages: new Map(),
    knowledge_candidate_requests: new Map(),
    agent_review_requests: new Map(),
    report_synthesis_requests: new Map(),
    report_summaries: new Map(),
  });
  const owners: ParentOwners = {
    effective: emptyOwners(),
    inFile: emptyOwners(),
    sessionOf: { evidence: new Map(), session_decisions: new Map() },
  };
  for (const parent of Object.keys(owners.effective) as OwnedParentTable[]) {
    const cited = new Set<string>();
    for (const reference of PARENT_REFERENCES) {
      if (reference.parent !== parent || reference.crossProject) continue;
      for (const row of tables[reference.table]) {
        const value = row[reference.column];
        if (typeof value === "string") cited.add(value);
      }
    }
    if (parent === "evidence") {
      for (const row of tables.void_audit) {
        if (row.target_type !== "session" && typeof row.target_id === "string") cited.add(row.target_id);
      }
    }
    if (parent === "sessions") {
      for (const row of tables.void_audit) {
        if (row.target_type === "session" && typeof row.target_id === "string") cited.add(row.target_id);
      }
    }
    for (const row of tables[parent]) {
      const projectId = typeof row.project_id === "string" ? row.project_id : null;
      owners.inFile[parent].set(String(row.id), projectId === null ? null : (projectIds.get(projectId) ?? projectId));
    }
    if (cited.size === 0) continue;
    for (const local of db
      .prepare(`SELECT id, project_id FROM ${parent} WHERE id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify([...cited])) as Array<{ id: string; project_id: string | null }>) {
      owners.effective[parent].set(local.id, local.project_id);
    }
    for (const [id, projectId] of owners.inFile[parent]) {
      if (!owners.effective[parent].has(id)) owners.effective[parent].set(id, projectId);
    }
  }
  // A row that repeats its target's Session in a column of its own (a void record's `session_id`, a review item's
  // `source_session_id`) is deleted by that column when the Session is deleted: the two must name the same Session.
  const sessionOwned: Array<[SessionOwnedTable, Set<string>]> = [
    [
      "evidence",
      new Set(
        tables.void_audit.flatMap((row) =>
          row.target_type !== "session" && typeof row.target_id === "string" ? [row.target_id] : [],
        ),
      ),
    ],
    [
      "session_decisions",
      new Set(
        tables.agent_review_request_items.flatMap((row) =>
          row.item_kind === "decision" && typeof row.item_id === "string" ? [row.item_id] : [],
        ),
      ),
    ],
  ];
  for (const [table, cited] of sessionOwned) {
    if (cited.size === 0) continue;
    for (const row of tables[table]) {
      if (cited.has(String(row.id)) && typeof row.session_id === "string") {
        owners.sessionOf[table].set(String(row.id), row.session_id);
      }
    }
    for (const local of db
      .prepare(`SELECT id, session_id FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify([...cited])) as Array<{ id: string; session_id: string }>) {
      owners.sessionOf[table].set(local.id, local.session_id);
    }
  }
  return owners;
}

function parentOwnerIssue(table: ProjectDataTable, row: ProjectDataRow, owners: ParentOwners): string | undefined {
  // A parent stored only here proves nothing about which project the file meant.
  const projectless = PROJECTLESS_TABLES.includes(table);
  let expected: string | null | undefined = projectless
    ? undefined
    : typeof row.project_id === "string"
      ? row.project_id
      : null;
  const check = (parent: OwnedParentTable, value: ProjectDataValue | undefined): string | undefined => {
    if (typeof value !== "string") return undefined;
    if (expected === undefined) {
      const declared = owners.inFile[parent].get(value);
      if (declared === undefined) return PARENT_OTHER_PROJECT_REASON;
      expected = declared;
    }
    const actual = owners.effective[parent].get(value);
    // Missing parents are reported by the availability checks.
    if (actual === undefined) return undefined;
    return actual === expected ? undefined : PARENT_OTHER_PROJECT_REASON;
  };
  // Named before the general reason below, which a Session of another project would also give.
  if (table === "agent_review_request_items" && row.item_kind === "decision") {
    const owner = owners.sessionOf.session_decisions.get(String(row.item_id));
    if (owner !== undefined && row.source_session_id !== owner) return REVIEW_SESSION_MISMATCH_REASON;
  }
  for (const reference of PARENT_REFERENCES) {
    if (reference.table !== table || reference.crossProject) continue;
    const issue = check(reference.parent, row[reference.column]);
    if (issue) return issue;
  }
  if (table === "void_audit") {
    const issue = check(row.target_type === "session" ? "sessions" : "evidence", row.target_id);
    if (issue) return issue;
    // The Session a record belongs to is its target's: the Session itself, or the one that holds the Evidence.
    const owner = row.target_type === "session" ? row.target_id : owners.sessionOf.evidence.get(String(row.target_id));
    return owner !== undefined && row.session_id !== owner ? VOID_SESSION_MISMATCH_REASON : undefined;
  }
  return undefined;
}

function dependencyIssue(
  table: ProjectDataTable,
  row: ProjectDataRow,
  projectIds: Map<string, string>,
  selectedIds: Record<ProjectDataTable, Set<string>>,
  availableIds: Record<ProjectDataTable, Set<string>>,
  conflictIds: Record<ProjectDataTable, Set<string>>,
  sessionProjectIds: Map<string, string>,
  outstandingItemProjectIds: Map<string, string>,
  outstandingItemSourceSessionIds: Map<string, string>,
  cleanupRequestReferences: Map<string, CleanupRequestReference>,
  cleanupSubmissionReferences: Map<string, CleanupSubmissionReference>,
  cleanupRequestItemReferences: Map<string, CleanupRequestItemReference>,
  cleanupProposalReferences: Map<string, CleanupProposalReference>,
  parentOwners: ParentOwners,
): string | undefined {
  if (table !== "projects" && typeof row.project_id === "string") {
    const mappedProjectId = projectIds.get(row.project_id);
    if (
      !mappedProjectId ||
      !isAvailable("projects", mappedProjectId, selectedIds.projects, availableIds, conflictIds)
    ) {
      return "所屬專案發生衝突或不存在。";
    }
    row.project_id = mappedProjectId;
  }

  const parentOwnerProblem = parentOwnerIssue(table, row, parentOwners);
  if (parentOwnerProblem) {
    return parentOwnerProblem;
  }

  const sessionId = typeof row.session_id === "string" ? row.session_id : undefined;
  if (sessionId && !isAvailable("sessions", sessionId, selectedIds.sessions, availableIds, conflictIds)) {
    return "關聯的 Session 發生衝突或不存在。";
  }
  if (table === "session_links") {
    const relatedSessionId = String(row.related_session_id);
    if (sessionId === relatedSessionId) {
      return "Session 不可與自己建立關聯。";
    }
    if (!selectedIds.sessions.has(sessionId ?? "") || !selectedIds.sessions.has(relatedSessionId)) {
      return "Session 關聯的兩端都必須包含在匯入範圍內。";
    }
    if (!isAvailable("sessions", relatedSessionId, selectedIds.sessions, availableIds, conflictIds)) {
      return "關聯的另一端 Session 發生衝突或不存在。";
    }
  }

  if (table === "knowledge") {
    const lastConfirmedSessionId =
      typeof row.last_confirmed_session_id === "string" ? row.last_confirmed_session_id : undefined;
    if (
      lastConfirmedSessionId &&
      !isAvailable("sessions", lastConfirmedSessionId, selectedIds.sessions, availableIds, conflictIds)
    ) {
      return "Knowledge 的最後確認 Session 發生衝突或不存在。";
    }
    const supersedesId = typeof row.supersedes_id === "string" ? row.supersedes_id : undefined;
    if (supersedesId && !selectedIds.knowledge.has(supersedesId)) {
      return "Knowledge 的 supersedes 關聯不在匯入範圍內。";
    }
    if (supersedesId && !isAvailable("knowledge", supersedesId, selectedIds.knowledge, availableIds, conflictIds)) {
      return "Knowledge 的 supersedes 目標發生衝突或不存在。";
    }
  }

  if (table === "session_decisions") {
    const knowledgeId = typeof row.knowledge_id === "string" ? row.knowledge_id : undefined;
    if (knowledgeId && !isAvailable("knowledge", knowledgeId, selectedIds.knowledge, availableIds, conflictIds)) {
      return "決策引用的 Knowledge 發生衝突或不存在。";
    }
  }

  if (table === "agent_review_submissions" || table === "agent_review_request_items") {
    const requestId = String(row.request_id);
    if (
      !isAvailable("agent_review_requests", requestId, selectedIds.agent_review_requests, availableIds, conflictIds)
    ) {
      return "Agent 審查資料對應的請求發生衝突或不存在。";
    }
  }

  if (table === "agent_review_request_items") {
    const knowledgeId = typeof row.knowledge_id === "string" ? row.knowledge_id : undefined;
    if (knowledgeId && !isAvailable("knowledge", knowledgeId, selectedIds.knowledge, availableIds, conflictIds)) {
      return "Agent 審查項目引用的 Knowledge 發生衝突或不存在。";
    }
  }

  if (table === "outstanding_items") {
    const sourceSessionId = String(row.source_session_id);
    if (
      !isAvailable("sessions", sourceSessionId, selectedIds.sessions, availableIds, conflictIds) ||
      sessionProjectIds.get(sourceSessionId) !== row.project_id
    ) {
      return "待結項必須關聯同一專案中可用的來源 Session。";
    }
  }

  if (table === "outstanding_item_events") {
    const itemId = String(row.item_id);
    if (!isAvailable("outstanding_items", itemId, selectedIds.outstanding_items, availableIds, conflictIds)) {
      return "待結項稽核事件對應的項目發生衝突或不存在。";
    }
    if (outstandingItemProjectIds.get(itemId) !== row.project_id) {
      return "待結項稽核事件必須屬於對應項目的專案。";
    }
    const actorSessionId = typeof row.actor_session_id === "string" ? row.actor_session_id : undefined;
    if (
      actorSessionId &&
      sessionProjectIds.has(actorSessionId) &&
      (!isAvailable("sessions", actorSessionId, selectedIds.sessions, availableIds, conflictIds) ||
        sessionProjectIds.get(actorSessionId) !== row.project_id)
    ) {
      return "待結項稽核事件的 actor Session 必須位於同一專案。";
    }

    const hasCleanupRequestId = typeof row.cleanup_request_id === "string";
    const hasCleanupProposalId = typeof row.cleanup_proposal_id === "string";
    const cleanupRequestId = hasCleanupRequestId ? String(row.cleanup_request_id) : undefined;
    const cleanupProposalId = hasCleanupProposalId ? String(row.cleanup_proposal_id) : undefined;
    if (hasCleanupRequestId !== hasCleanupProposalId) {
      return "清理稽核事件必須同時引用請求與提案。";
    }
    if (hasCleanupRequestId && hasCleanupProposalId) {
      const requestId = cleanupRequestId ?? "";
      const proposalId = cleanupProposalId ?? "";
      const request = cleanupRequestReferences.get(requestId);
      const proposal = cleanupProposalReferences.get(proposalId);
      const requestItem = proposal ? cleanupRequestItemReferences.get(proposal.requestItemId) : undefined;
      if (
        !isAvailable(
          "outstanding_cleanup_requests",
          requestId,
          selectedIds.outstanding_cleanup_requests,
          availableIds,
          conflictIds,
        ) ||
        !isAvailable(
          "outstanding_cleanup_proposals",
          proposalId,
          selectedIds.outstanding_cleanup_proposals,
          availableIds,
          conflictIds,
        ) ||
        !request ||
        !proposal ||
        !requestItem
      ) {
        return "清理稽核事件引用的請求或提案發生衝突或不存在。";
      }
      if (
        request.projectId !== row.project_id ||
        proposal.projectId !== row.project_id ||
        proposal.requestId !== requestId ||
        requestItem.projectId !== row.project_id ||
        requestItem.requestId !== requestId ||
        requestItem.itemId !== itemId
      ) {
        return "清理稽核事件的請求、提案、項目必須屬於同一專案與請求。";
      }
      if (
        (row.source !== "web" && row.source !== "agent") ||
        proposal.reviewStatus !== "accepted" ||
        proposal.targetStatus !== row.to_status
      ) {
        return "清理稽核事件必須對應已接受且狀態一致的提案。";
      }
    }
  }

  if (table === "outstanding_cleanup_submissions") {
    const requestId = String(row.request_id);
    const request = cleanupRequestReferences.get(requestId);
    if (
      !isAvailable(
        "outstanding_cleanup_requests",
        requestId,
        selectedIds.outstanding_cleanup_requests,
        availableIds,
        conflictIds,
      ) ||
      !request
    ) {
      return "清理提案提交對應的請求發生衝突或不存在。";
    }
    if (request.projectId !== row.project_id) {
      return "清理提案提交與請求必須屬於同一專案。";
    }
  }

  if (table === "outstanding_cleanup_request_items") {
    const requestId = String(row.request_id);
    const request = cleanupRequestReferences.get(requestId);
    const itemId = String(row.item_id);
    const sourceSessionId = String(row.source_session_id);
    if (
      !isAvailable(
        "outstanding_cleanup_requests",
        requestId,
        selectedIds.outstanding_cleanup_requests,
        availableIds,
        conflictIds,
      ) ||
      !request
    ) {
      return "清理快照項目對應的請求發生衝突或不存在。";
    }
    if (request.projectId !== row.project_id) {
      return "清理快照項目與請求必須屬於同一專案。";
    }
    if (
      !isAvailable("outstanding_items", itemId, selectedIds.outstanding_items, availableIds, conflictIds) ||
      outstandingItemProjectIds.get(itemId) !== row.project_id
    ) {
      return "清理快照項目必須引用同一專案中可用的待結項。";
    }
    if (outstandingItemSourceSessionIds.get(itemId) !== sourceSessionId) {
      return "清理快照項目的來源 Session 必須與待結項來源一致。";
    }
    if (
      !isAvailable("sessions", sourceSessionId, selectedIds.sessions, availableIds, conflictIds) ||
      sessionProjectIds.get(sourceSessionId) !== row.project_id
    ) {
      return "清理快照項目的來源 Session 必須位於同一專案。";
    }
    const examinedSubmissionId =
      typeof row.examined_submission_id === "string" ? row.examined_submission_id : undefined;
    if (examinedSubmissionId !== undefined) {
      const submission = cleanupSubmissionReferences.get(examinedSubmissionId);
      if (
        !isAvailable(
          "outstanding_cleanup_submissions",
          examinedSubmissionId,
          selectedIds.outstanding_cleanup_submissions,
          availableIds,
          conflictIds,
        ) ||
        !submission
      ) {
        return "清理快照項目的提交紀錄發生衝突或不存在。";
      }
      if (submission.projectId !== row.project_id || submission.requestId !== requestId) {
        return "清理快照項目的提交紀錄必須屬於同一專案與請求。";
      }
    }
  }

  if (table === "outstanding_cleanup_proposals") {
    const requestId = String(row.request_id);
    const requestItemId = String(row.request_item_id);
    const submissionId = String(row.submission_id);
    const request = cleanupRequestReferences.get(requestId);
    const requestItem = cleanupRequestItemReferences.get(requestItemId);
    const submission = cleanupSubmissionReferences.get(submissionId);
    if (
      !isAvailable(
        "outstanding_cleanup_requests",
        requestId,
        selectedIds.outstanding_cleanup_requests,
        availableIds,
        conflictIds,
      ) ||
      !isAvailable(
        "outstanding_cleanup_request_items",
        requestItemId,
        selectedIds.outstanding_cleanup_request_items,
        availableIds,
        conflictIds,
      ) ||
      !isAvailable(
        "outstanding_cleanup_submissions",
        submissionId,
        selectedIds.outstanding_cleanup_submissions,
        availableIds,
        conflictIds,
      ) ||
      !request ||
      !requestItem ||
      !submission
    ) {
      return "清理提案關聯的請求、快照項目或提交紀錄發生衝突或不存在。";
    }
    if (
      request.projectId !== row.project_id ||
      requestItem.projectId !== row.project_id ||
      submission.projectId !== row.project_id ||
      requestItem.requestId !== requestId ||
      submission.requestId !== requestId
    ) {
      return "清理提案及其關聯資料必須屬於同一專案與請求。";
    }
    if (requestItem.examinedSubmissionId === null) {
      return "清理提案對應的快照項目必須已被檢視。";
    }
  }

  if (table === "outstanding_cleanup_proposal_evidence") {
    const proposalId = String(row.proposal_id);
    const sessionId = String(row.session_id);
    const proposal = cleanupProposalReferences.get(proposalId);
    if (
      !isAvailable(
        "outstanding_cleanup_proposals",
        proposalId,
        selectedIds.outstanding_cleanup_proposals,
        availableIds,
        conflictIds,
      ) ||
      !proposal
    ) {
      return "清理提案證據對應的提案發生衝突或不存在。";
    }
    if (
      proposal.projectId !== row.project_id ||
      !isAvailable("sessions", sessionId, selectedIds.sessions, availableIds, conflictIds) ||
      sessionProjectIds.get(sessionId) !== row.project_id
    ) {
      return "清理提案證據 Session 必須位於提案所屬專案。";
    }
  }

  if (table === "knowledge_page_versions") {
    const pageId = String(row.page_id);
    if (!selectedIds.knowledge_pages.has(pageId)) {
      return "知識頁版本對應的頁面不在匯入範圍內。";
    }
    if (!isAvailable("knowledge_pages", pageId, selectedIds.knowledge_pages, availableIds, conflictIds)) {
      return "知識頁版本對應的頁面發生衝突或不存在。";
    }
  }

  if (table === "knowledge_pages") {
    const checkedThroughSessionId =
      typeof row.checked_through_session_id === "string" ? row.checked_through_session_id : undefined;
    if (checkedThroughSessionId) {
      if (
        !isAvailable("sessions", checkedThroughSessionId, selectedIds.sessions, availableIds, conflictIds) ||
        sessionProjectIds.get(checkedThroughSessionId) !== row.project_id
      ) {
        return "知識頁的已檢查游標必須指向同一專案中可用的 Session。";
      }
    }
  }

  if (table === "knowledge_feedback") {
    const knowledgeId = String(row.knowledge_id);
    if (!selectedIds.knowledge.has(knowledgeId)) {
      return "Knowledge 回饋對應的 Knowledge 不在匯入範圍內。";
    }
    if (!isAvailable("knowledge", knowledgeId, selectedIds.knowledge, availableIds, conflictIds)) {
      return "Knowledge 回饋對應的 Knowledge 發生衝突或不存在。";
    }
  }

  if (table === "knowledge_audit" || table === "knowledge_candidates") {
    const knowledgeId = typeof row.knowledge_id === "string" ? row.knowledge_id : undefined;
    if (knowledgeId && !isAvailable("knowledge", knowledgeId, selectedIds.knowledge, availableIds, conflictIds)) {
      return UNAVAILABLE_KNOWLEDGE_REASON;
    }
  }

  if (table === "report_presentations") {
    const summaryId = String(row.summary_id);
    if (
      !selectedIds.report_summaries.has(summaryId) ||
      !isAvailable("report_summaries", summaryId, selectedIds.report_summaries, availableIds, conflictIds)
    )
      return "報告呈現的原始版本發生衝突或不在匯入範圍。";
  }

  const requestId = typeof row.request_id === "string" ? row.request_id : undefined;
  const requestTable = table === "report_summaries" ? "report_synthesis_requests" : "knowledge_candidate_requests";
  if (requestId && (table === "report_summaries" || table === "knowledge_candidates")) {
    if (!isAvailable(requestTable, requestId, selectedIds[requestTable], availableIds, conflictIds)) {
      return "關聯的請求發生衝突或不存在。";
    }
  }

  if (table === "void_audit") {
    const targetTable = row.target_type === "session" ? "sessions" : "evidence";
    if (!isAvailable(targetTable, String(row.target_id), selectedIds[targetTable], availableIds, conflictIds)) {
      return "作廢紀錄的目標發生衝突或不存在。";
    }
  }
  return undefined;
}

/** Each item after the one it replaces. Every row is walked once, without recursion: a file can hold a chain of any length. */
function orderKnowledgeRows(rows: ProjectDataRow[]): ProjectDataRow[] {
  const rowsById = new Map(rows.map((row) => [String(row.id), row]));
  const depths = new Map<string, number>();
  for (const start of rowsById.keys()) {
    const path = new Set<string>();
    let id: string | undefined = start;
    while (id !== undefined && !depths.has(id) && !path.has(id)) {
      path.add(id);
      const replaced: ProjectDataValue | undefined = rowsById.get(id)!.supersedes_id;
      id = typeof replaced === "string" && rowsById.has(replaced) ? replaced : undefined;
    }
    let depth = id === undefined ? -1 : (depths.get(id) ?? 0);
    for (const member of [...path].reverse()) depths.set(member, (depth += 1));
  }
  return [...rows].sort((left, right) => depths.get(String(left.id))! - depths.get(String(right.id))!);
}

type AddPlan = (
  table: ProjectDataTable,
  row: ProjectDataRow,
  disposition: PlannedRow["disposition"],
  reason?: string,
  category?: ProjectDataImportConflictCategory,
) => void;

/** An update must never move a row, so such a row is a conflict whatever its timestamps say. */
function belongsToAnotherOwner(table: ProjectDataTable, current: ProjectDataRow, row: ProjectDataRow): boolean {
  const columns = ["project_id", ...(IMMUTABLE_PARENT_COLUMNS[table] ?? [])];
  return columns.some(
    (column) =>
      (projectDataExportTableColumns[table] as readonly string[]).includes(column) &&
      (projectDataColumnValue(table, current, column) ?? null) !== (projectDataColumnValue(table, row, column) ?? null),
  );
}

/**
 * A written page's position as this version stores it: a file written before positions were stored leaves it empty, and
 * means the page's save time (migration 72 does the same to stored rows). No input row is changed.
 */
function normalizePagePositions(rows: readonly ProjectDataRow[]): ProjectDataRow[] {
  return rows.map((row) =>
    Number(row.version) > 0 && (row.covered_through_completed_at ?? null) === null
      ? { ...row, covered_through_completed_at: row.sourced_through ?? "", covered_through_session_id: null }
      : row,
  );
}

interface PageVersionEntry {
  id: string;
  version: number;
  createdAt: string;
  author: () => string | undefined;
  content: () => string;
  row?: ProjectDataRow;
}

interface PageHistory {
  local: PageVersionEntry[];
  added: PageVersionEntry[];
}

type OrderedPageVersion = PageVersionEntry & { next: number };

function versionTime(value: ProjectDataValue | undefined): number {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : 0;
}

/** Colliding numbers are reassigned by creation time; without a collision every version keeps its number. */
function orderPageVersions(versions: readonly PageVersionEntry[]): {
  ordered: OrderedPageVersion[];
  collides: boolean;
} {
  const collides = new Set(versions.map((version) => version.version)).size < versions.length;
  const sorted = [...versions].sort(
    collides
      ? (left, right) => versionTime(left.createdAt) - versionTime(right.createdAt) || left.id.localeCompare(right.id)
      : (left, right) => left.version - right.version,
  );
  return {
    ordered: sorted.map((version, index) => ({ ...version, next: collides ? index + 1 : version.version })),
    collides,
  };
}

function importedVersionEntry(row: ProjectDataRow): PageVersionEntry {
  return {
    id: String(row.id),
    version: Number(row.version),
    createdAt: String(row.created_at),
    author: () => String(hydrateRow(row).author),
    content: () => {
      const full = hydrateRow(row);
      return JSON.stringify([full.title, full.question, sectionsText(String(full.sections_json))]);
    },
    row,
  };
}

function pageHistoryOf(db: DatabaseSync, pageId: string, importedRows: readonly ProjectDataRow[]): PageHistory {
  const stored = db
    .prepare(
      `SELECT id, version, created_at, author, idempotency_key, title, question, sections_json
       FROM knowledge_page_versions WHERE page_id = ?`,
    )
    .all(pageId) as Array<{
    id: string;
    version: number;
    created_at: string;
    author: string;
    idempotency_key: string | null;
    title: string;
    question: string;
    sections_json: string;
  }>;
  const takenIds = new Set(stored.map((version) => version.id));
  const takenKeys = new Set(
    stored.flatMap((version) => (version.idempotency_key === null ? [] : [version.idempotency_key])),
  );
  const added: PageVersionEntry[] = [];
  for (const row of importedRows) {
    const key = typeof row.idempotency_key === "string" ? row.idempotency_key : undefined;
    if (takenIds.has(String(row.id)) || (key !== undefined && takenKeys.has(key))) continue;
    if (key !== undefined) takenKeys.add(key);
    added.push(importedVersionEntry(row));
  }
  return {
    local: stored.map((version) => ({
      id: version.id,
      version: version.version,
      createdAt: version.created_at,
      author: () => version.author,
      content: () => JSON.stringify([version.title, version.question, sectionsText(version.sections_json)]),
    })),
    added,
  };
}

/** Undefined when the order of the newest versions cannot be proven from their creation times. */
function newestPageVersion(history: PageHistory): OrderedPageVersion | undefined {
  const { ordered, collides } = orderPageVersions([...history.local, ...history.added]);
  const newest = ordered.at(-1);
  if (!newest || !collides) return newest;
  if (ordered.some((version) => !Number.isFinite(Date.parse(version.createdAt)))) return undefined;
  const previous = ordered.at(-2);
  const tied = previous !== undefined && versionTime(previous.createdAt) === versionTime(newest.createdAt);
  return tied && previous.content() !== newest.content() ? undefined : newest;
}

/** The imported body is a version this machine already holds and has since moved past, so there is nothing to take. */
function importedBodyIsSettledHistory(
  history: PageHistory,
  imported: ProjectDataRow,
  importedVersions: readonly ProjectDataRow[],
): boolean {
  const source = importedVersions.find((version) => Number(version.version) === Number(imported.version));
  const newest = orderPageVersions(history.local).ordered.at(-1);
  return (
    source !== undefined &&
    newest !== undefined &&
    newest.id !== String(source.id) &&
    history.local.some((version) => version.id === String(source.id))
  );
}

function laterTimestamp(local: ProjectDataValue | undefined, imported: ProjectDataValue | undefined): boolean {
  return typeof imported === "string" && (typeof local !== "string" || versionTime(imported) > versionTime(local));
}

/** The later pending request survives, unless a web save made after it answered it. */
function mergedUpdateRequest(
  current: ProjectDataRow,
  imported: ProjectDataRow,
  newest: OrderedPageVersion | undefined,
): ProjectDataValue {
  const requests = [current.update_requested_at, imported.update_requested_at].filter(
    (value): value is string => typeof value === "string" && value !== "",
  );
  if (requests.length === 0) return null;
  const latest = requests.reduce((best, value) => (versionTime(value) > versionTime(best) ? value : best));
  const answered = newest?.author() === "web" && versionTime(newest.createdAt) >= versionTime(latest);
  return answered ? null : latest;
}

const PAGE_UNPROVABLE_ORDER_REASON = "無法判斷兩台電腦的版本先後，保留本機正文。";

/** A page row without the check time of each section. */
function withoutCheckTimes(row: ProjectDataRow): ProjectDataRow {
  const sections = parseStoredSections(String(row.sections_json));
  return { ...row, sections_json: JSON.stringify(sections.map(({ sourcedThrough: _time, ...section }) => section)) };
}

/** Whether the file's current version of a page is the one current here; import may have numbered it differently. */
function sharesCurrentVersion(
  db: DatabaseSync,
  current: ProjectDataRow,
  imported: ProjectDataRow,
  importedVersions: readonly ProjectDataRow[],
): boolean {
  const local = db
    .prepare("SELECT id FROM knowledge_page_versions WHERE page_id = ? AND version = ?")
    .get(String(current.id), Number(current.version)) as { id: string } | undefined;
  const theirs = importedVersions.find((version) => Number(version.version) === Number(imported.version));
  return local !== undefined && theirs !== undefined && local.id === String(theirs.id);
}

/**
 * The body (sections, sources, version number) follows the newest history version and the pending update request merges
 * on its own, so a later request never makes an older body win. The review progress never takes the further of two
 * positions: what it does is decided by `PageImport` and written after the planned rows.
 */
function planKnowledgePage(
  db: DatabaseSync,
  current: ProjectDataRow,
  row: ProjectDataRow,
  strategy: ProjectDataImportStrategy,
  addPlan: AddPlan,
  importedVersions: readonly ProjectDataRow[],
  pages: PagePlan,
): boolean {
  const imported = hydrateRow(row);
  const sameIdentity = PAGE_IDENTITY_COLUMNS.every(
    (column) => (projectDataColumnValue("knowledge_pages", current, column) ?? null) === (imported[column] ?? null),
  );
  if (!sameIdentity) return false;
  const identical = equalRows("knowledge_pages", current, row);
  let sameBody = equalRows("knowledge_pages", current, row, PAGE_NON_BODY_COLUMNS);
  let importedBody = false;
  let newest: OrderedPageVersion | undefined;
  if (!sameBody) {
    const history = pageHistoryOf(db, String(current.id), importedVersions);
    if (history.added.length > 0) {
      newest = newestPageVersion(history);
      if (!newest) {
        addPlan("knowledge_pages", row, "conflict", PAGE_UNPROVABLE_ORDER_REASON, "content");
        return true;
      }
      importedBody = newest.row !== undefined;
    } else if (
      sharesCurrentVersion(db, current, imported, importedVersions) &&
      equalRows("knowledge_pages", withoutCheckTimes(current), withoutCheckTimes(imported), PAGE_NON_BODY_COLUMNS)
    ) {
      // A file carries an earlier check time for a source its computer still names (`exportedPageRow`). Under the same
      // version that is the same content, and the times held here stay.
      sameBody = true;
    } else if (Number(imported.version) !== 0 && !importedBodyIsSettledHistory(history, imported, importedVersions)) {
      const localRank = versionRank("knowledge_pages", current);
      const importedRank = versionRank("knowledge_pages", row);
      if (localRank === undefined || importedRank === undefined || localRank === importedRank) {
        addPlan("knowledge_pages", row, "conflict", CONTENT_DIFFERS_REASON, "content");
        return true;
      }
      importedBody = importedRank > localRank;
    }
  }
  // A page never written has no body, however late its update was asked for.
  if (Number(imported.version) === 0) importedBody = false;
  // The same text under another current version is the content of whichever version ends up current.
  let adopted = importedBody;
  let sameVersion = false;
  if (sameBody) {
    const theirs = importedVersions.find((version) => Number(version.version) === Number(imported.version));
    sameVersion = sharesCurrentVersion(db, current, imported, importedVersions);
    if (!sameVersion && theirs !== undefined) {
      const history = pageHistoryOf(db, String(current.id), importedVersions);
      adopted = history.added.length > 0 && newestPageVersion(history)?.row !== undefined;
    }
  }
  if (importedBody && strategy !== "newer-wins") {
    addPlan("knowledge_pages", row, "conflict", NEWER_CONTENT_REASON, "newer_content");
    return true;
  }
  const merged: ProjectDataRow = { ...row };
  const same =
    sameVersion && strategy === "newer-wins" ? pages.imports.sameContent(String(current.id), imported) : undefined;
  const moved = same?.position;
  const importedRowIsNewer = laterTimestamp(current.updated_at, imported.updated_at);
  for (const column of projectDataExportTableColumns.knowledge_pages) {
    if (column === "id" || column === "project_id") continue;
    const local = projectDataColumnValue("knowledge_pages", current, column) ?? null;
    if (PAGE_BODY_COLUMNS.includes(column)) {
      if (!importedBody) merged[column] = local;
    } else if (column === "version") {
      merged[column] = importedBody
        ? (imported.version ?? null)
        : sameBody
          ? Math.max(Number(local), Number(imported.version))
          : local;
    } else if (column === "title" || column === "question" || column === "updated_at") {
      merged[column] = importedRowIsNewer ? (imported[column] ?? null) : local;
    } else if (column === "update_requested_at") {
      merged[column] = mergedUpdateRequest(current, imported, newest);
    } else if (column === "checked_through_session_id") {
      // The label names a Session somebody listed: the file's, when it names the position. A position moved to a Session
      // that was only confirmed unrelated has none.
      const at = moved
        ? (moved.id ?? null)
        : (projectDataColumnValue("knowledge_pages", current, "covered_through_session_id") ?? null);
      merged[column] = same && (imported[column] ?? null) === at ? at : moved ? null : local;
    } else if (column === "covered_through_completed_at") {
      merged[column] = moved ? moved.completedAt : local;
    } else if (column === "covered_through_session_id") {
      merged[column] = moved ? (moved.id ?? null) : local;
    } else {
      merged[column] = importedBody ? (imported[column] ?? null) : local;
    }
  }
  const takes = adopted && strategy === "newer-wins";
  if (!takes && !same?.writes && equalRows("knowledge_pages", current, merged)) {
    if (same) pages.transfers.push(same.transfer);
    addPlan("knowledge_pages", row, identical ? "skip" : "keep");
    return true;
  }
  if (strategy !== "newer-wins") {
    addPlan("knowledge_pages", row, "skip");
    return true;
  }
  if (belongsToAnotherOwner("knowledge_pages", current, row)) {
    addPlan("knowledge_pages", row, "conflict", OTHER_OWNER_REASON, "dependency");
    return true;
  }
  if (same) pages.transfers.push(same.transfer);
  if (takes) pages.transfers.push(pages.imports.adopted(imported));
  addPlan("knowledge_pages", merged, "update");
  return true;
}

/** The review progress the tail settles, gathered while the pages are planned. */
interface PagePlan {
  imports: PageImport;
  transfers: PageTransfer[];
}

interface EvidenceVoidEvent {
  occurredAt: string;
  action: string;
}

function latestEvidenceVoidEvents(auditRows: readonly ProjectDataRow[]): Map<string, EvidenceVoidEvent> {
  const latest = new Map<string, EvidenceVoidEvent>();
  for (const audit of auditRows) {
    if (audit.target_type !== "evidence" || typeof audit.target_id !== "string") continue;
    if (typeof audit.occurred_at !== "string" || typeof audit.action !== "string") continue;
    const known = latest.get(audit.target_id);
    if (!known || audit.occurred_at >= known.occurredAt) {
      latest.set(audit.target_id, { occurredAt: audit.occurred_at, action: audit.action });
    }
  }
  return latest;
}

/** The same rule as migration 44, so a file written before the column existed compares equal to a migrated database. */
function effectiveStateChangedAt(
  table: "evidence" | "session_diagrams",
  row: ProjectDataRow,
  voidEvents: ReadonlyMap<string, EvidenceVoidEvent>,
): string | null {
  const voided = Boolean(row.voided_at);
  if (table === "session_diagrams") {
    return typeof row.voided_at === "string" && voided ? row.voided_at : null;
  }
  const event = voidEvents.get(String(row.id));
  if (!event) {
    return typeof row.captured_at === "string" ? row.captured_at : null;
  }
  return (event.action === "voided") === voided ? event.occurredAt : null;
}

function fillStateChangedAt(
  table: ProjectDataTable,
  row: ProjectDataRow,
  voidEvents: ReadonlyMap<string, EvidenceVoidEvent>,
): void {
  if ((table === "evidence" || table === "session_diagrams") && !Object.hasOwn(row, "state_changed_at")) {
    row.state_changed_at = effectiveStateChangedAt(table, row, voidEvents);
  }
}

/** The same rules as migrations 47 and 89: a decided candidate, and a decided link, always have a decision time. */
function fillDecidedAt(table: ProjectDataTable, row: ProjectDataRow): void {
  if (table === "knowledge_candidates" && row.status !== "proposed" && (row.decided_at ?? null) === null) {
    row.decided_at = row.created_at ?? null;
  }
  if (table === "session_links") row.changed_at = linkDecidedAt(row);
}

/** Per item kind and ID, its latest overturn in the file. */
function latestOverturns(rows: readonly ProjectDataRow[]): ReadonlyMap<string, string> {
  const latest = new Map<string, string>();
  for (const row of rows) {
    const { item_kind: kind, item_id: id, overturned_at: at } = hydrateRow(row);
    if (typeof at !== "string") continue;
    const key = `${String(kind)} ${String(id)}`;
    if (at > (latest.get(key) ?? "")) latest.set(key, at);
  }
  return latest;
}

/** The same rule as migration 75: an empty verdict time of an item with an overturn takes the latest one. */
function fillOverturnedTime(table: ProjectDataTable, row: ProjectDataRow, overturns: ReadonlyMap<string, string>) {
  const [kind, column] =
    table === "session_decisions"
      ? ["decision", "reviewed_at"]
      : table === "knowledge_candidates"
        ? ["candidate", "decided_at"]
        : [undefined, ""];
  if (kind === undefined || (row[column] ?? null) !== null) return;
  const at = overturns.get(`${kind} ${String(row.id)}`);
  if (at !== undefined) row[column] = at;
}

type VoidStateOrder = "unprovable" | "keep" | "update";

/** Undefined means the void state does not decide the outcome and the version rank does. */
function compareVoidState(
  table: ProjectDataTable,
  current: ProjectDataRow,
  row: ProjectDataRow,
): VoidStateOrder | undefined {
  if (table !== "evidence" && table !== "session_diagrams") return undefined;
  const localAt = typeof current.state_changed_at === "string" ? current.state_changed_at : undefined;
  const importedAt = typeof row.state_changed_at === "string" ? row.state_changed_at : undefined;
  if (Boolean(current.voided_at) !== Boolean(row.voided_at)) {
    return localAt === undefined || importedAt === undefined ? "unprovable" : undefined;
  }
  if (!equalRows(table, current, row, ["state_changed_at"])) return undefined;
  if (importedAt === undefined) return "keep";
  return localAt === undefined || versionTime(importedAt) > versionTime(localAt) ? "update" : "keep";
}

const DECISION_REVIEW_COLUMNS = [
  "review_status",
  "reviewed_at",
  "knowledge_id",
  "reviewed_by",
  "review_reason",
  "review_request_id",
] as const;

/** An imported pending copy never clears a verdict this machine holds. */
/** Two copies of one report are joined, whatever id the file gave it: only a change to the local row is written. */
function planSameReport(local: ProjectDataRow, row: ProjectDataRow, addPlan: AddPlan): void {
  const joined = joinReports(local, row);
  const changed = ["occurred_at", "reversed_at", "seen_json"].some(
    (column) => (local[column] ?? null) !== joined[column],
  );
  addPlan("knowledge_feedback", joined, changed ? "update" : "skip");
}

/** One row per pair: the larger of the two is kept, whichever ID it has (`compareLinks`). */
function planLink(
  stored: ProjectDataRow,
  row: ProjectDataRow,
  strategy: ProjectDataImportStrategy,
  addPlan: AddPlan,
): void {
  const [here, file] = [linkRowOf(stored), linkRowOf(row)];
  if (linkPairKey(here) !== linkPairKey(file)) {
    addPlan("session_links", row, "conflict", OTHER_OWNER_REASON, "dependency");
    return;
  }
  const disposition = linkDisposition(here, file, strategy);
  if (disposition === "newer") addPlan("session_links", row, "conflict", NEWER_CONTENT_REASON, "newer_content");
  else addPlan("session_links", row, disposition);
}

/** A file's link stands against the row its pair has here, whatever ID that has. O(log n) per link. */
function addPairLinks(db: DatabaseSync, links: readonly ProjectDataRow[], storedById: Map<string, ProjectDataRow>) {
  for (const { id, session_id, related_session_id } of links) {
    if (storedById.has(String(id))) continue;
    const paired = readPairLink(db, String(session_id), String(related_session_id));
    if (paired) storedById.set(String(id), paired);
  }
}

/** The verdict definition is `DECISION_VERDICT_SQL`: the local row is read through it, the imported row through its twin. */
function keepLocalVerdict(db: DatabaseSync, current: ProjectDataRow, row: ProjectDataRow): void {
  const local = db
    .prepare(`SELECT ${DECISION_VERDICT_SQL("d")} AS verdict FROM session_decisions d WHERE d.id = ?`)
    .get(String(current.id)) as { verdict: number } | undefined;
  const value = (column: (typeof DECISION_REVIEW_COLUMNS)[number] | "origin") =>
    projectDataColumnValue("session_decisions", row, column) as string | number | null | undefined;
  const importedVerdict = rowCarriesVerdict({
    reviewed_at: value("reviewed_at"),
    knowledge_id: value("knowledge_id"),
    review_request_id: value("review_request_id"),
    origin: value("origin"),
    review_status: value("review_status"),
  });
  if (!local?.verdict || importedVerdict) return;
  for (const column of DECISION_REVIEW_COLUMNS) row[column] = current[column] ?? null;
}

const correctionKey = (evidenceId: unknown, summary: unknown): string => JSON.stringify([evidenceId, summary ?? null]);

/** What the file's notes say each evidence was corrected to. A file carries no origin, so the field tells a note. */
function correctionsInFile(events: readonly ProjectDataRow[]): Set<string> {
  const corrections = new Set<string>();
  for (const event of events) {
    const text = String(hydrateRow(event).details_json ?? "");
    if (!text.includes(EVIDENCE_SUMMARY_FIELD)) continue;
    try {
      const details = JSON.parse(text) as { field?: unknown; evidenceId?: unknown; next?: unknown } | null;
      if (details?.field === EVIDENCE_SUMMARY_FIELD) corrections.add(correctionKey(details.evidenceId, details.next));
    } catch {
      // Unreadable details name no correction.
    }
  }
  return corrections;
}

/**
 * The conflict of evidence this computer still holds voided says so when the file holds it in effect, with another
 * summary that one of the file's notes says it was corrected to.
 */
function namingCorrectionNotTaken(
  table: ProjectDataTable,
  current: ProjectDataRow,
  row: ProjectDataRow,
  addPlan: AddPlan,
  corrections: () => ReadonlySet<string>,
): AddPlan {
  if (table !== "evidence" || !current.voided_at || row.voided_at) return addPlan;
  const { summary } = hydrateRow(row);
  if ((current.summary ?? null) === (summary ?? null) || !corrections().has(correctionKey(row.id, summary))) {
    return addPlan;
  }
  return (planned, plannedRow, disposition, reason, category) =>
    addPlan(
      planned,
      plannedRow,
      disposition,
      disposition === "conflict" ? `${reason}${CORRECTION_NOT_TAKEN_NOTE}` : reason,
      category,
    );
}

/** `full` is hydrated: a streamed file keeps some columns out of the planner row. */
function onlyPathsDiffer(table: ProjectDataTable, current: ProjectDataRow, full: ProjectDataRow): boolean {
  const pathColumns: readonly string[] = PATH_COLUMNS[table] ?? [];
  return (
    pathColumns.length > 0 &&
    projectDataExportTableColumns[table].every(
      (column) =>
        pathColumns.includes(column) ||
        sameColumnValue(
          table,
          column,
          projectDataColumnValue(table, current, column),
          projectDataColumnValue(table, full, column),
        ),
    )
  );
}

/** Which side the versions put first; a row without a version of its own goes with its Session. */
function versionStanding(
  order: ReturnType<typeof compareVersions>,
  followsSession: boolean,
): "newer" | "older" | undefined {
  if (order) return order > 0 ? "newer" : "older";
  return followsSession ? "newer" : undefined;
}

/** What the stored row keeps when the file's newer copy replaces it. */
function keepLocalValues(table: ProjectDataTable, current: ProjectDataRow, row: ProjectDataRow): void {
  for (const field of keptLocalFields(table)) {
    row[field] = projectDataColumnValue(table, current, field) ?? null;
  }
  // Either side may have masked values the other never saw; the count only grows, so the larger one never says fewer.
  if (table === "sessions") {
    row.redaction_count = Math.max(Number(current.redaction_count ?? 0), Number(row.redaction_count ?? 0));
    // `updated_at` does not go back past a write made beside the Session here. A copy without a content time that got
    // this far is later than that, so this never changes its version.
    if (laterTimestamp(row.updated_at, current.updated_at)) row.updated_at = current.updated_at!;
  }
}

function planExistingRow(
  db: DatabaseSync,
  table: ProjectDataTable,
  current: ProjectDataRow,
  row: ProjectDataRow,
  strategy: ProjectDataImportStrategy,
  addPlan: AddPlan,
  onConventionWithdrawn: (id: string, projectId: string) => void,
  releasedIds: ReadonlySet<string> = NO_IDS,
  followsSession = false,
  importedPageVersions: ReadonlyMap<string, readonly ProjectDataRow[]> = new Map(),
  pages?: PagePlan,
  citations: readonly string[] = [],
  corrections: () => ReadonlySet<string> = () => new Set(),
  decisionsAlike: () => boolean = () => false,
): void {
  addPlan = namingCorrectionNotTaken(table, current, row, addPlan, corrections);
  // Before the identical-row skip: a page both machines store alike can still have progress to take from the file.
  if (table === "knowledge_pages") {
    const versions = importedPageVersions.get(String(row.id)) ?? [];
    if (planKnowledgePage(db, current, row, strategy, addPlan, versions, pages!)) return;
  }
  const order = compareVersions(table, row, current);
  // A Session that reads alike in a later version still takes that version, and its decision rows follow. They are content
  // too: an earlier copy that differs in them alone is kept, not alike; where the versions tie they are compared as rows.
  const laterAlike = table === "sessions" && order! > 0;
  const alike = !laterAlike && equalRows(table, current, row, citations);
  if (alike && (table !== "sessions" || !order || decisionsAlike())) {
    addPlan(table, row, "skip");
    return;
  }
  const full = hydrateRow(row);
  if (onlyPathsDiffer(table, current, full)) {
    addPlan(table, row, "conflict", "只有路徑不同；請確認路徑前綴轉換。", "path");
    return;
  }
  const voidOrder = compareVoidState(table, current, row);
  if (voidOrder === "unprovable") {
    addPlan(table, row, "conflict", UNPROVABLE_VOID_ORDER_REASON, "content");
    return;
  }
  if (voidOrder === "keep") {
    addPlan(table, row, "keep");
    return;
  }
  // A request that is not open on both sides is the larger of its two copies: a finished one stays finished.
  const merged = isRequestTable(table) ? mergeOutcome(table, importedForm(table, current).row, full) : undefined;
  if (merged === "keep") {
    addPlan(table, row, "keep");
    return;
  }
  const standing = voidOrder === "update" || merged === "newer" ? "newer" : versionStanding(order, followsSession);
  if (standing === "older" || (voidOrder === "update" && strategy !== "newer-wins")) {
    addPlan(table, row, "keep");
    return;
  }
  if (standing === "newer") {
    // A merge takes no newer content, but a version of the very same content is no conflict: only the time moves. A last
    // touch alone does not say that the content is the same version, so without a content time it is reported, as 1.7.x did.
    if (strategy !== "newer-wins" && !followsSession) {
      const timeOnly =
        laterAlike &&
        hasContentTime(row) &&
        equalRows(table, current, row, [...citations, "content_updated_at"]) &&
        decisionsAlike();
      if (timeOnly) addPlan(table, { ...current, content_updated_at: row.content_updated_at! }, "update");
      else addPlan(table, row, "conflict", NEWER_CONTENT_REASON, "newer_content");
      return;
    }
    if (belongsToAnotherOwner(table, current, row)) {
      addPlan(table, row, "conflict", OTHER_OWNER_REASON, "dependency");
      return;
    }
    if (existingUniqueRow(db, table, row, String(row.id), releasedIds)) {
      addPlan(table, row, "conflict", UNIQUE_TAKEN_REASON, "unique");
      return;
    }
    keepLocalValues(table, current, row);
    if (table === "knowledge" && withdrawConventionOnUpdate(current, full, row)) {
      onConventionWithdrawn(String(row.id), String(current.project_id));
    }
    addPlan(table, row, "update");
    return;
  }
  addPlan(table, row, "conflict", CONTENT_DIFFERS_REASON, "content");
}

/** `full` carries the columns a streamed file keeps out of the planner row; the result is written to `row`. */
function withdrawImportedConvention(row: ProjectDataRow, reason: "archived" | "import_cap"): void {
  row.convention_confirmed_at = null;
  row.convention_withdrawal_json = JSON.stringify({ at: nowIso(), by: "system", reason });
}

function withdrawConventionOnUpdate(current: ProjectDataRow, full: ProjectDataRow, row: ProjectDataRow): boolean {
  if (typeof current.convention_confirmed_at !== "string" || current.convention_confirmed_at === "") return false;
  const reason =
    full.status !== "active"
      ? "archived"
      : full.title !== current.title || full.body !== current.body
        ? "import_changed"
        : undefined;
  if (!reason) return false;
  row.convention_confirmed_at = null;
  row.convention_withdrawal_json = JSON.stringify({ at: nowIso(), by: "system", reason });
  return true;
}

function planPageVersionNumbers(
  db: DatabaseSync,
  plannedVersions: PlannedRow[],
): { localRenumbers: Array<{ id: string; version: number }>; count: number } {
  const addedByPage = new Map<string, ProjectDataRow[]>();
  for (const entry of plannedVersions) {
    if (entry.disposition !== "add") continue;
    const pageId = String(entry.row.page_id);
    const list = addedByPage.get(pageId);
    if (list) list.push(entry.row);
    else addedByPage.set(pageId, [entry.row]);
  }
  const localRenumbers: Array<{ id: string; version: number }> = [];
  if (addedByPage.size === 0) {
    return { localRenumbers, count: 0 };
  }
  const localByPage = new Map<string, PageVersionEntry[]>();
  const localRows = db
    .prepare(
      `SELECT id, page_id, version, created_at FROM knowledge_page_versions
       WHERE page_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify([...addedByPage.keys()])) as Array<{
    id: string;
    page_id: string;
    version: number;
    created_at: string;
  }>;
  for (const local of localRows) {
    const entry: PageVersionEntry = {
      id: local.id,
      version: local.version,
      createdAt: local.created_at,
      author: () => undefined,
      content: () => "",
    };
    const list = localByPage.get(local.page_id);
    if (list) list.push(entry);
    else localByPage.set(local.page_id, [entry]);
  }
  let count = 0;
  for (const [pageId, added] of addedByPage) {
    const { ordered } = orderPageVersions([...(localByPage.get(pageId) ?? []), ...added.map(importedVersionEntry)]);
    for (const version of ordered) {
      if (version.version === version.next) continue;
      count += 1;
      if (version.row) version.row.version = version.next;
      else localRenumbers.push({ id: version.id, version: version.next });
    }
  }
  return { localRenumbers, count };
}

/** Schema 43 applies cleanup verdicts directly: an older file's unapplied proposals and review state are closed as the migration does. */
function normalizeLegacyCleanupRows(tables: ProjectDataExport["tables"]): void {
  tables.outstanding_cleanup_requests = tables.outstanding_cleanup_requests.map((row) =>
    row.status === "awaiting_review"
      ? { ...row, status: "completed", completed_at: row.completed_at ?? row.requested_at ?? null }
      : row,
  );
  // Review reminders for these requests no longer exist, and the attention kind was removed with them.
  tables.attention_preferences = tables.attention_preferences.filter((row) => row.kind !== "cleanup");
  tables.outstanding_cleanup_proposals = tables.outstanding_cleanup_proposals.map((row) =>
    row.review_status === "pending" ? { ...row, review_status: "rejected" } : row,
  );
}

/**
 * Whether writing a file's Knowledge row takes a citation away here, given the columns whose citation the rule removed
 * from it (`emptied`, undefined when none): a row added brings one the file had; a row updated takes one only if the
 * row here cites a Session in an emptied column. A row skipped, kept or refused changes nothing (graph red team r10 L4).
 */
function takesCitation(
  emptied: readonly string[] | undefined,
  disposition: PlannedRow["disposition"],
  local: ProjectDataRow | undefined,
): boolean {
  if (!emptied) return false;
  if (disposition === "add") return true;
  return disposition === "update" && emptied.some((column) => local?.[column] != null);
}

/** What an import leaves out whole: the held groups of rules, and what was deleted for good here. */
interface LeftOutWhole {
  held: ReadonlySet<string>;
  pages: ReadonlySet<string>;
  sessions: ReadonlySet<string>;
  decisions: ReadonlySet<string>;
}

/** The Knowledge a row is, or is the history of. */
function knowledgeItemOf(table: ProjectDataTable, row: ProjectDataRow): string | undefined {
  if (table === "knowledge") return String(row.id);
  if (table === "knowledge_audit" || table === "knowledge_feedback") return String(row.knowledge_id);
  return undefined;
}

/** The verdict on a row of something the import leaves out whole; undefined when it belongs to none. */
function leftOutVerdict(
  table: ProjectDataTable,
  row: ProjectDataRow,
  current: ProjectDataRow | undefined,
  columns: readonly string[],
  { held, pages, sessions, decisions }: LeftOutWhole,
): [PlannedRow["disposition"], string?, ProjectDataImportConflictCategory?] | undefined {
  const item = knowledgeItemOf(table, row);
  if (item !== undefined && held.has(item)) {
    if (table === "knowledge") return ["conflict", OPPOSED_REASON, "content"];
    // Not available to the rows that cite it unless it is stored: a new row of a held group is never written.
    if (!current) return ["conflict", UNAVAILABLE_KNOWLEDGE_REASON, "dependency"];
    return [equalRows(table, current, row, columns) ? "skip" : "keep"];
  }
  if (current) return undefined;
  const page = knowledgePageIdOf(table, row);
  if (page !== undefined && pages.has(page)) return ["conflict", DELETED_PAGE_REASON, "deleted"];
  const ofDeletedSession = isDeletedSessionRow(table, row, String(row.id), sessions, decisions);
  return ofDeletedSession ? ["conflict", DELETED_SESSION_REASON, "deleted"] : undefined;
}

/** `held` are the items of the groups this plan leaves as they are here, with their history (`importForks`). */
function makePlan(
  db: DatabaseSync,
  validated: ValidatedProjectDataImport,
  held: ReadonlySet<string> = NO_IDS,
): TransferPlan {
  const { input } = validated;
  const strategy: ProjectDataImportStrategy = input.strategy ?? "merge";
  const { bundle: selectedBundle, missingParents } = bundleForScope(
    normalizeReportRows(db, input.bundle),
    input.projectId,
  );
  const sourceRootPaths = new Map(
    selectedBundle.tables.projects.map((project) => [String(project.id), String(project.root_path)]),
  );
  // Before anything is planned, digested or written from a Session row.
  if (input.bundle.schemaVersion < CONTENT_TIME_SCHEMA_VERSION)
    selectedBundle.tables.sessions = selectedBundle.tables.sessions.map((row) => ({
      ...row,
      content_updated_at: null,
    }));
  normalizeLegacyCleanupRows(selectedBundle.tables);
  completeFileRequests(selectedBundle.tables);
  // Before anything read from this database, so the count is the same for every machine that reads the file.
  const openRequestsNotCarried = dropOpenRequests(db, TABLE_ORDER, selectedBundle.tables);
  selectedBundle.tables.knowledge_pages = normalizePagePositions(selectedBundle.tables.knowledge_pages);
  // A file of 1.4 through 1.7.x keeps what migration 61 removes on upgrade, so the file's rows lose it by the same query,
  // judged by the file's own Sessions. A Session this database gives another project is a clash, refused below.
  const citationsEmptied = new Map(
    clearFileForeignSessionCitations(db, selectedBundle.tables.knowledge, input.bundle.tables.sessions).map(
      ({ item, emptied }) => [String(item.id), emptied],
    ),
  );
  const deletedSessions = applyDeletedSessions(db, selectedBundle.tables);
  // After the citations of deleted and foreign Sessions are gone, so no report is made from one.
  convertFileReports(selectedBundle.tables, hydrateRow);
  dropDeletedSeen(db, selectedBundle.tables.knowledge_feedback);
  const deletedDecisionIds = new Set(
    selectedBundle.tables.session_decisions.flatMap((row) =>
      deletedSessions.has(String(row.session_id)) ? [String(row.id)] : [],
    ),
  );
  const remappedPaths = applyPathRemaps(selectedBundle.tables, input.remap ?? []);
  // A repository link from another machine is kept only if it is still a safe https URL.
  for (const row of selectedBundle.tables.projects) {
    if (typeof row.repository_url === "string" && !isSafeRepositoryUrl(row.repository_url)) {
      row.repository_url = null;
    }
  }
  const importedVoidEvents = latestEvidenceVoidEvents(input.bundle.tables.void_audit);
  // Read only when a conflict asks, and once: the details of a streamed file are read back from its spill.
  let fileCorrections: Set<string> | undefined;
  const importedCorrections = () => (fileCorrections ??= correctionsInFile(input.bundle.tables.work_events));
  for (const table of ["evidence", "session_diagrams"] as const) {
    for (const row of selectedBundle.tables[table]) fillStateChangedAt(table, row, importedVoidEvents);
  }
  const overturns = latestOverturns(input.bundle.tables.agent_review_request_items);
  for (const table of ["session_decisions", "knowledge_candidates"] as const) {
    for (const row of selectedBundle.tables[table]) {
      fillOverturnedTime(table, row, overturns);
      fillDecidedAt(table, row);
    }
  }
  selectedBundle.tables.session_links = settleLinks(selectedBundle.tables.session_links.map(linkRowOf));
  const rows = emptyRows();
  const conflictIds = Object.fromEntries(PROJECT_DATA_TABLES.map((table) => [table, new Set<string>()])) as Record<
    ProjectDataTable,
    Set<string>
  >;
  const plannedUniqueKeys = Object.fromEntries(
    PROJECT_DATA_TABLES.map((table) => [table, new Set<string>()]),
  ) as Record<ProjectDataTable, Set<string>>;
  const existingIds = Object.fromEntries(PROJECT_DATA_TABLES.map((table) => [table, getRows(db, table)])) as Record<
    ProjectDataTable,
    Set<string>
  >;
  const existingRowsById = Object.fromEntries(
    PROJECT_DATA_TABLES.map((table) => [
      table,
      new Map(
        rowsByIds(
          db,
          table,
          "id",
          selectedBundle.tables[table].map((row) => String(row.id)),
        ).map((row) => [String(row.id), row]),
      ),
    ]),
  ) as Record<ProjectDataTable, Map<string, ProjectDataRow>>;
  addPairLinks(db, selectedBundle.tables.session_links, existingRowsById.session_links);
  const references = requestReferences(db);
  // The citations this plan writes differently from the file, for the digest.
  const chosenCitations: Array<[ProjectDataTable, string, string | null]> = [];
  const reported: Array<{ table: ProjectDataTable; entry: PlannedRow }> = [];
  let onProposalStored: (row: ProjectDataRow) => void = () => undefined;
  const addPlan = (
    table: ProjectDataTable,
    row: ProjectDataRow,
    disposition: PlannedRow["disposition"],
    reason?: string,
    category: ProjectDataImportConflictCategory = "dependency",
  ) => {
    const entry: PlannedRow =
      disposition === "conflict" ? { row, disposition, reason, category } : { row, disposition };
    rows[table].push(entry);
    if (table === "outstanding_cleanup_proposals" && (disposition === "add" || disposition === "update")) {
      onProposalStored(row);
    }
    if (disposition === "conflict") {
      reported.push({ table, entry });
      // A page whose content conflicts keeps blocking its versions, so history never runs ahead of the page.
      if (!NON_BLOCKING_CONFLICTS.has(category) || table === "knowledge_pages") {
        conflictIds[table].add(String(row.id));
      }
    } else if (disposition === "add" || disposition === "update") {
      // Only a row the import writes takes its keys; the database holds those of the rows it leaves.
      for (const key of plannedUniqueKeysForRow(table, row)) {
        plannedUniqueKeys[table].add(key);
      }
    }
  };

  const selectedIds = Object.fromEntries(
    PROJECT_DATA_TABLES.map((table) => [table, new Set(selectedBundle.tables[table].map((row) => String(row.id)))]),
  ) as Record<ProjectDataTable, Set<string>>;
  const projectIds = new Map<string, string>();
  const existingProjects = db.prepare("SELECT id, root_path FROM projects ORDER BY id").all() as Array<{
    id: string;
    root_path: string;
  }>;
  const existingProjectsById = new Map(existingProjects.map((project) => [project.id, project]));
  const existingProjectsByRoot = new Map<string, (typeof existingProjects)[number]>();
  for (const project of existingProjects) {
    const rootKey = projectRootKey(project.root_path);
    if (!existingProjectsByRoot.has(rootKey)) {
      existingProjectsByRoot.set(rootKey, project);
    }
  }
  const plannedProjectsByRoot = new Map<string, { rootPath: string; projectId: string }>();
  const plannedProjectIds = new Set<string>();
  const selectedProjects: ProjectDataImportPreview["selectedProjects"] = [];
  const autoRemaps: ProjectDataAutoRemap[] = [];

  for (const original of selectedBundle.tables.projects) {
    const row = { ...original };
    const sourceId = String(row.id);
    const rootPath = String(row.root_path);
    const sourceRootPath = sourceRootPaths.get(sourceId) ?? rootPath;
    const rootKey = projectRootKey(storedProjectRoot(rootPath));
    const byId = existingProjectsById.get(sourceId);
    const byRoot = existingProjectsByRoot.get(rootKey);
    const plannedByRoot = plannedProjectsByRoot.get(rootKey);

    if (byId) {
      // The same project ID is the same project: its data follows the root this machine already uses.
      let effectiveRoot = rootPath;
      if (!equalProjectRoot(byId.root_path, rootPath)) {
        const mapping = { from: rootPath, to: byId.root_path };
        let snapshots = 0;
        for (const snapshot of selectedBundle.tables.raw_snapshots) {
          if (snapshot.project_id !== sourceId || typeof snapshot.source_path !== "string") {
            continue;
          }
          const moved = remapPathPrefix(snapshot.source_path, mapping);
          if (moved !== snapshot.source_path) {
            snapshot.source_path = moved;
            snapshots += 1;
          }
        }
        effectiveRoot = byId.root_path;
        row.root_path = effectiveRoot;
        autoRemaps.push({ projectId: sourceId, from: rootPath, to: effectiveRoot, snapshots });
      }
      projectIds.set(sourceId, byId.id);
      existingIds.projects.add(byId.id);
      addPlan("projects", row, "skip");
      selectedProjects.push({
        id: sourceId,
        name: String(row.name),
        sourceRootPath,
        rootPath: effectiveRoot,
        resolution: "existing",
      });
      continue;
    }
    const matchedProject = byRoot ?? plannedByRoot;
    if (matchedProject) {
      const targetId = "projectId" in matchedProject ? matchedProject.projectId : matchedProject.id;
      projectIds.set(sourceId, targetId);
      existingIds.projects.add(targetId);
      addPlan("projects", row, "skip");
      selectedProjects.push({
        id: sourceId,
        name: String(row.name),
        sourceRootPath,
        rootPath,
        resolution: byRoot ? "existing" : "new",
      });
      continue;
    }
    if (plannedProjectIds.has(sourceId)) {
      addPlan("projects", row, "conflict", "匯入檔中有重複的專案 ID。", "unique");
      selectedProjects.push({ id: sourceId, name: String(row.name), sourceRootPath, rootPath, resolution: "conflict" });
      continue;
    }
    projectIds.set(sourceId, sourceId);
    row.status = "paused";
    row.root_path = storedProjectRoot(rootPath);
    plannedProjectsByRoot.set(rootKey, { rootPath, projectId: sourceId });
    plannedProjectIds.add(sourceId);
    existingIds.projects.add(sourceId);
    addPlan("projects", row, "add");
    selectedProjects.push({ id: sourceId, name: String(row.name), sourceRootPath, rootPath, resolution: "new" });
  }

  const checkedCursorIds = selectedBundle.tables.knowledge_pages.flatMap((row) =>
    typeof row.checked_through_session_id === "string" ? [row.checked_through_session_id] : [],
  );
  const cleanupReferencedSessionIds = [
    ...selectedBundle.tables.outstanding_cleanup_request_items.map((row) => String(row.source_session_id)),
    ...selectedBundle.tables.outstanding_cleanup_proposal_evidence.map((row) => String(row.session_id)),
    ...selectedBundle.tables.outstanding_item_events.flatMap((row) =>
      typeof row.actor_session_id === "string" ? [row.actor_session_id] : [],
    ),
  ];
  const referencedSessionIds = [...new Set([...checkedCursorIds, ...cleanupReferencedSessionIds])];
  const sessionProjectIds = new Map<string, string>();
  if (referencedSessionIds.length > 0) {
    const existingSessionRows = db
      .prepare("SELECT id, project_id FROM sessions WHERE id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(referencedSessionIds)) as Array<{ id: string; project_id: string }>;
    for (const session of existingSessionRows) sessionProjectIds.set(session.id, session.project_id);
  }
  for (const session of selectedBundle.tables.sessions) {
    if (deletedSessions.has(String(session.id))) continue;
    const projectId = String(session.project_id);
    sessionProjectIds.set(String(session.id), projectIds.get(projectId) ?? projectId);
  }
  const referencedOutstandingItemIds = [
    ...selectedBundle.tables.outstanding_cleanup_request_items.map((row) => String(row.item_id)),
    ...selectedBundle.tables.outstanding_item_events.map((row) => String(row.item_id)),
  ];
  const outstandingItemProjectIds = new Map<string, string>();
  const outstandingItemSourceSessionIds = new Map<string, string>();
  if (referencedOutstandingItemIds.length > 0) {
    const existingItemRows = db
      .prepare(
        "SELECT id, project_id, source_session_id FROM outstanding_items WHERE id IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify([...new Set(referencedOutstandingItemIds)])) as Array<{
      id: string;
      project_id: string;
      source_session_id: string;
    }>;
    for (const item of existingItemRows) {
      outstandingItemProjectIds.set(item.id, item.project_id);
      outstandingItemSourceSessionIds.set(item.id, item.source_session_id);
    }
  }
  for (const item of selectedBundle.tables.outstanding_items) {
    const projectId = String(item.project_id);
    outstandingItemProjectIds.set(String(item.id), projectIds.get(projectId) ?? projectId);
    outstandingItemSourceSessionIds.set(String(item.id), String(item.source_session_id));
  }

  const cleanupRequestReferences = new Map<string, CleanupRequestReference>(
    (
      db.prepare("SELECT id, project_id FROM outstanding_cleanup_requests").all() as Array<{
        id: string;
        project_id: string;
      }>
    ).map((row) => [row.id, { projectId: row.project_id }]),
  );
  for (const row of selectedBundle.tables.outstanding_cleanup_requests) {
    const sourceProjectId = String(row.project_id);
    cleanupRequestReferences.set(String(row.id), {
      projectId: projectIds.get(sourceProjectId) ?? sourceProjectId,
    });
  }

  const cleanupSubmissionReferences = new Map<string, CleanupSubmissionReference>(
    (
      db.prepare("SELECT id, request_id, project_id FROM outstanding_cleanup_submissions").all() as Array<{
        id: string;
        request_id: string;
        project_id: string;
      }>
    ).map((row) => [row.id, { requestId: row.request_id, projectId: row.project_id }]),
  );
  for (const row of selectedBundle.tables.outstanding_cleanup_submissions) {
    const sourceProjectId = String(row.project_id);
    cleanupSubmissionReferences.set(String(row.id), {
      requestId: String(row.request_id),
      projectId: projectIds.get(sourceProjectId) ?? sourceProjectId,
    });
  }

  const cleanupRequestItemReferences = new Map<string, CleanupRequestItemReference>(
    (
      db
        .prepare(
          `SELECT id, request_id, project_id, item_id, source_session_id, examined_submission_id
         FROM outstanding_cleanup_request_items`,
        )
        .all() as Array<{
        id: string;
        request_id: string;
        project_id: string;
        item_id: string;
        source_session_id: string;
        examined_submission_id: string | null;
      }>
    ).map((row) => [
      row.id,
      {
        requestId: row.request_id,
        projectId: row.project_id,
        itemId: row.item_id,
        sourceSessionId: row.source_session_id,
        examinedSubmissionId: row.examined_submission_id,
      },
    ]),
  );
  for (const row of selectedBundle.tables.outstanding_cleanup_request_items) {
    const sourceProjectId = String(row.project_id);
    cleanupRequestItemReferences.set(String(row.id), {
      requestId: String(row.request_id),
      projectId: projectIds.get(sourceProjectId) ?? sourceProjectId,
      itemId: String(row.item_id),
      sourceSessionId: String(row.source_session_id),
      examinedSubmissionId: typeof row.examined_submission_id === "string" ? row.examined_submission_id : null,
    });
  }

  const cleanupProposalReferences = new Map<string, CleanupProposalReference>(
    (
      db
        .prepare(
          `SELECT id, request_id, project_id, request_item_id, submission_id, target_status, review_status
         FROM outstanding_cleanup_proposals`,
        )
        .all() as Array<{
        id: string;
        request_id: string;
        project_id: string;
        request_item_id: string;
        submission_id: string;
        target_status: string;
        review_status: string;
      }>
    ).map((row) => [
      row.id,
      {
        requestId: row.request_id,
        projectId: row.project_id,
        requestItemId: row.request_item_id,
        submissionId: row.submission_id,
        targetStatus: row.target_status,
        reviewStatus: row.review_status,
      },
    ]),
  );

  const conventionCounts = new Map(
    (
      db
        .prepare(
          `SELECT project_id, COUNT(*) AS total FROM knowledge WHERE convention_confirmed_at IS NOT NULL AND convention_confirmed_at <> '' AND status = 'active' AND NOT ${IN_DOUBT_SQL("knowledge")} GROUP BY project_id`,
        )
        .all() as Array<{ project_id: string; total: number }>
    ).map((entry) => [entry.project_id, entry.total]),
  );
  const conventionsWithdrawn: string[] = [];
  const pendingConventionAdds: Array<{ row: ProjectDataRow; projectId: string }> = [];
  const parentOwners = collectParentOwners(db, selectedBundle.tables, projectIds);
  const leftOutWhole: LeftOutWhole = {
    held,
    pages: deletedKnowledgePageIds(db, selectedBundle.tables),
    sessions: deletedSessions,
    decisions: deletedDecisionIds,
  };
  // An audit event depends on the proposal as it will be stored, so a kept local proposal keeps its local state.
  onProposalStored = (row) => {
    const sourceProjectId = String(row.project_id);
    cleanupProposalReferences.set(String(row.id), {
      requestId: String(row.request_id),
      projectId: projectIds.get(sourceProjectId) ?? sourceProjectId,
      requestItemId: String(row.request_item_id),
      submissionId: String(row.submission_id),
      targetStatus: String(row.target_status),
      reviewStatus: String(row.review_status),
    });
  };
  const issueOf = (table: ProjectDataTable, row: ProjectDataRow) =>
    dependencyIssue(
      table,
      row,
      projectIds,
      selectedIds,
      existingIds,
      conflictIds,
      sessionProjectIds,
      outstandingItemProjectIds,
      outstandingItemSourceSessionIds,
      cleanupRequestReferences,
      cleanupSubmissionReferences,
      cleanupRequestItemReferences,
      cleanupProposalReferences,
      parentOwners,
    );
  const importedPageVersions = new Map<string, ProjectDataRow[]>();
  for (const version of selectedBundle.tables.knowledge_page_versions) {
    const pageId = String(version.page_id);
    const list = importedPageVersions.get(pageId);
    if (list) list.push(version);
    else importedPageVersions.set(pageId, [version]);
  }
  let fileDecisions: Map<string, ProjectDataRow[]> | undefined;
  let decisionSets = emptyDecisionSets();
  let itemSets = emptyItemSets();
  // The Session as the import leaves it: the file's row where it is written, else the one stored here.
  let writtenSessions: Map<string, ProjectDataRow> | undefined;
  const leavesInProgress = (sessionId: string): boolean => {
    writtenSessions ??= new Map(
      rows.sessions.flatMap(({ row, disposition }) =>
        disposition === "add" || disposition === "update" ? [[String(row.id), row]] : [],
      ),
    );
    const session =
      writtenSessions.get(sessionId) ??
      existingRowsById.sessions.get(sessionId) ??
      rowsByIds(db, "sessions", "id", [sessionId])[0];
    return session !== undefined && !isInProgressRow(hydrateRow(session));
  };

  // The rows of the two tables a page is judged by are all planned before the pages (`TABLE_ORDER`).
  const pages: PagePlan = {
    imports: new PageImport(db, rows.sessions, rows.session_links, input.bundle.schemaVersion, (row) =>
      sessionContentDiffers(db, row),
    ),
    transfers: [],
  };
  for (const table of TABLE_ORDER) {
    if (table === "projects") {
      continue;
    }
    if (table === "session_decisions") {
      decisionSets = planDecisionSets(
        db,
        selectedBundle.tables.session_decisions,
        rows.sessions,
        validated.lists,
        (row) => issueOf(table, row),
        new Set(
          selectedBundle.tables.attention_preferences.flatMap((preference) =>
            preference.kind === "decision" ? [String(preference.source_id)] : [],
          ),
        ),
      );
    }
    if (table === "outstanding_items") {
      itemSets = planItemSets(db, selectedBundle.tables.outstanding_items, rows.sessions, validated.lists, (row) =>
        issueOf(table, row),
      );
      for (const item of itemSets.create) {
        outstandingItemProjectIds.set(
          String(item.row.id),
          projectIds.get(String(item.row.project_id)) ?? String(item.row.project_id),
        );
        outstandingItemSourceSessionIds.set(String(item.row.id), String(item.row.source_session_id));
      }
      selectedBundle.tables.outstanding_items = [
        ...selectedBundle.tables.outstanding_items,
        ...itemSets.create.map((item) => item.row),
      ];
      selectedBundle.tables.outstanding_item_events = [
        ...selectedBundle.tables.outstanding_item_events,
        ...itemSets.create.map((item) => item.event),
      ];
    }
    const sourceRows =
      table === "knowledge" ? orderKnowledgeRows(selectedBundle.tables.knowledge) : selectedBundle.tables[table];
    for (const sourceRow of sourceRows) {
      const sets = table === "session_decisions" ? decisionSets : table === "outstanding_items" ? itemSets : undefined;
      const placement = sets?.place.get(String(sourceRow.id));
      const theirLeft = table === "outstanding_items" ? itemSets.leftInFile.get(String(sourceRow.id)) : undefined;
      const row = placement
        ? placedRow(hydrateRow(sourceRow), theirLeft ? { ...placement, retiredAt: theirLeft } : placement)
        : { ...sourceRow };
      const dependencyError = issueOf(table, row);
      const id = String(row.id);
      const stored = existingRowsById[table].get(id);
      // Both sides of an item take its place; each copy that left keeps the time it left (`settleShared`).
      const current = stored && placement ? placedRow(stored, placement) : stored;
      // A local decision that stays listed and moves is written even where the two copies now agree.
      const moved =
        table === "session_decisions" &&
        placement?.retiredAt === null &&
        stored !== undefined &&
        (stored.position !== placement.position || stored.retired_at !== null || stored.text !== placement.text);
      // ref' = available(ref) ? ref : (one verdict here and there ? the citation here : NULL)
      const citations = references.get(table) ?? [];
      const columns = citations.map(({ column }) => column);
      for (const { column, requests } of citations) {
        const cited = row[column];
        if (typeof cited === "string" && existingIds[requests].has(cited)) continue;
        const same =
          current !== undefined &&
          VERDICT_COLUMNS.every(
            (name) =>
              (projectDataColumnValue(table, current, name) ?? null) ===
              (projectDataColumnValue(table, row, name) ?? null),
          );
        const chosen = same ? ((current[column] as string | null | undefined) ?? null) : null;
        if ((cited ?? null) === chosen) continue;
        row[column] = chosen;
        chosenCitations.push([table, id, chosen]);
      }
      // A row that differs only in a citation it lacks here takes it, under either strategy.
      const plan: AddPlan = (planned, plannedRow, disposition, reason, category) => {
        if (
          disposition === "skip" &&
          current &&
          columns.some((column) => (current[column] ?? null) !== (plannedRow[column] ?? null))
        ) {
          const filled = { ...current };
          for (const column of columns) filled[column] = plannedRow[column] ?? null;
          addPlan(planned, filled, "update");
          return;
        }
        addPlan(planned, plannedRow, disposition, reason, category);
      };
      // A Session the import cannot write keeps its items as they are.
      if (table === "outstanding_items" && itemSets.unplanned.has(String(row.source_session_id))) {
        if (current && equalRows(table, current, row, columns)) plan(table, row, "skip");
        else if (current) plan(table, row, "keep");
        else plan(table, row, "conflict", dependencyError ?? "所屬的工作紀錄沒有匯入。", "dependency");
        continue;
      }
      if (table === "session_decisions" && decisionSets.keepIds.has(id)) {
        plan(table, row, "keep");
        continue;
      }
      if (
        table === "session_decisions" &&
        current &&
        decisionSets.followKeepIds.has(id) &&
        versionRank(table, current) === versionRank(table, row)
      ) {
        plan(table, row, !equalRows(table, current, row, columns) ? "keep" : moved ? "update" : "skip");
        continue;
      }
      const leftOut = leftOutVerdict(table, row, current, columns, leftOutWhole);
      if (leftOut) {
        plan(table, row, ...leftOut);
        continue;
      }
      if (dependencyError) {
        if (current && equalRows(table, current, row, columns)) {
          plan(table, row, "skip");
        } else {
          plan(table, row, "conflict", dependencyError, "dependency");
        }
        continue;
      }
      // A choice made here is about what was seen here, so this computer's row stays whole.
      if (table === "attention_preferences" && (current || existingUniqueRow(db, table, row))) {
        addPlan(table, row, "skip");
        continue;
      }
      if (table === "knowledge_feedback") {
        const full = hydrateRow(row);
        const local = current ? (sameReportRow(current, full) ? current : undefined) : storedSameReport(db, full);
        if (local) {
          planSameReport(local, full, addPlan);
          continue;
        }
      }
      if (current && table === "session_links") {
        planLink(current, row, strategy, addPlan);
        continue;
      }
      if (current) {
        // A copy closed by leaving a list that lost has no say: both sides are read with the other copy's status.
        const overruled = table === "outstanding_items" ? itemSets.overruled.get(id) : undefined;
        const read: ProjectDataRow = { ...current };
        if (overruled !== undefined) {
          const [from, to] = overruled ? [row, read] : [read, row];
          to.status = from.status ?? null;
          to.updated_at = from.updated_at ?? null;
          to.retired_at = from.retired_at ?? null;
        }
        // Two copies of one write can record different leaving times: the local one then changes with nothing taken.
        const restamped = typeof read.retired_at === "string" && typeof stored?.retired_at === "string";
        const changed = moved || overruled === true || (restamped && stored.retired_at !== read.retired_at);
        planExistingRow(
          db,
          table,
          read,
          row,
          strategy,
          (rowTable, plannedRow, disposition, reason, category) => {
            // An update that would put a reviewed decision back to pending keeps the local review fields.
            if (rowTable === "session_decisions" && disposition === "update") keepLocalVerdict(db, current, plannedRow);
            // Alike after the above, yet one side of what was compared is not what is stored or what was sent.
            const unwritten = changed ? "update" : overruled === false ? "keep" : "skip";
            plan(rowTable, plannedRow, disposition === "skip" ? unwritten : disposition, reason, category);
          },
          (itemId, projectId) => {
            conventionsWithdrawn.push(itemId);
            const taken = conventionCounts.get(projectId) ?? 0;
            if (taken > 0) conventionCounts.set(projectId, taken - 1);
          },
          decisionSets.released,
          table === "session_decisions" && decisionSets.followUpdateIds.has(id),
          importedPageVersions,
          pages,
          columns,
          importedCorrections,
          () => {
            if (!fileDecisions) {
              fileDecisions = new Map();
              for (const entry of selectedBundle.tables.session_decisions) {
                const key = String(entry.session_id);
                const rows = fileDecisions.get(key);
                if (rows) rows.push(entry);
                else fileDecisions.set(key, [entry]);
              }
            }
            return sameDecisions(db, id, (fileDecisions.get(id) ?? []).map(hydrateRow));
          },
        );
        continue;
      }

      const unique = existingUniqueRow(db, table, row, undefined, decisionSets.released);
      if (unique) {
        addPlan(table, row, "conflict", UNIQUE_TAKEN_REASON, "unique");
        continue;
      }
      if (plannedUniqueKeysForRow(table, row).some((key) => plannedUniqueKeys[table].has(key))) {
        addPlan(table, row, "conflict", DUPLICATE_IN_FILE_REASON, "unique");
        continue;
      }
      existingIds[table].add(id);
      if (table === "knowledge" && row.convention_confirmed_at !== null && row.convention_confirmed_at !== undefined) {
        if (typeof row.convention_confirmed_at !== "string" || row.convention_confirmed_at === "") {
          row.convention_confirmed_at = null;
        } else {
          const full = hydrateRow(row);
          if (full.status !== "active") {
            withdrawImportedConvention(row, "archived");
            conventionsWithdrawn.push(id);
          } else {
            pendingConventionAdds.push({
              row,
              projectId: projectIds.get(String(row.project_id)) ?? String(row.project_id),
            });
          }
        }
      }
      // A file made while the record was in progress must not give a finished one its identity back (#706 A4 N2).
      if (table === "work_events" && isLocalFactEvent(hydrateRow(row)) && leavesInProgress(String(row.session_id))) {
        addPlan(table, row, "skip");
        continue;
      }
      if (table === "knowledge_pages") pages.transfers.push(pages.imports.adopted(row));
      addPlan(table, row, "add");
    }
  }

  // Before the convention limit: a mark the tail withdraws gives its place back, or takes none.
  const tail = planKnowledgeTail(db, rows, existingRowsById.knowledge, held.size === 0);
  // The groups are apart, so leaving these out opposes no other: the second plan is the last.
  if (tail.held.size > 0) return makePlan(db, validated, tail.held);
  const takesNoPlace = new Set<string>();
  for (const effect of tail.effects) {
    if (effect.archived || effect.conventionWithdrawn) takesNoPlace.add(effect.id);
    if (!effect.conventionWithdrawn) continue;
    conventionsWithdrawn.push(effect.id);
    if (effect.releases !== undefined) {
      conventionCounts.set(effect.releases, conventionCounts.get(effect.releases)! - 1);
    }
  }

  pendingConventionAdds.sort(
    (left, right) =>
      String(left.row.convention_confirmed_at).localeCompare(String(right.row.convention_confirmed_at)) ||
      String(left.row.id).localeCompare(String(right.row.id)),
  );
  for (const { row, projectId } of pendingConventionAdds) {
    if (takesNoPlace.has(String(row.id))) continue;
    const taken = conventionCounts.get(projectId) ?? 0;
    if (taken >= KNOWLEDGE_CONVENTION_LIMIT) {
      withdrawImportedConvention(row, "import_cap");
      conventionsWithdrawn.push(String(row.id));
    } else {
      conventionCounts.set(projectId, taken + 1);
    }
  }

  const missingByTable = new Map<ProjectDataTable, MissingParentRow[]>();
  for (const missing of missingParents) {
    const list = missingByTable.get(missing.table);
    if (list) list.push(missing);
    else missingByTable.set(missing.table, [missing]);
  }
  for (const [table, entries] of missingByTable) {
    const localRows = new Map(
      rowsByIds(
        db,
        table,
        "id",
        entries.map((entry) => String(entry.row.id)),
      ).map((row) => [String(row.id), row]),
    );
    for (const { row, reason } of entries) {
      const current = localRows.get(String(row.id));
      const comparable = { ...row };
      fillStateChangedAt(table, comparable, importedVoidEvents);
      fillOverturnedTime(table, comparable, overturns);
      fillDecidedAt(table, comparable);
      const columns = (references.get(table) ?? []).map(({ column }) => column);
      if (current && equalRows(table, current, comparable, columns)) addPlan(table, row, "skip");
      else addPlan(table, row, "conflict", reason, "missing_parent");
    }
  }

  const forks = tail.forks;
  for (const entry of rows.knowledge) {
    if (entry.disposition !== "conflict" || !NON_BLOCKING_CONFLICTS.has(entry.category!)) continue;
    if (forks.has(String(entry.row.id))) entry.reason = `${entry.reason}${FORK_REASON}`;
  }

  const requestEffects = planRequestEffects(db, (table) =>
    rows[table].filter(({ disposition }) => disposition === "add" || disposition === "update").map(({ row }) => row),
  );
  const renumbering = planPageVersionNumbers(db, rows.knowledge_page_versions);
  const digest = computePlanDigest({
    source: validated.planSource(),
    entries: planDigestEntries(rows, existingRowsById),
    extra: {
      projectIds: [...projectIds].sort(),
      selectedProjects,
      autoRemaps,
      pageVersionRenumbers: renumbering.localRenumbers,
      removedDecisions: [...decisionSets.removeIds].sort(),
      decisionPlacements: itemSetsDigest(decisionSets),
      knowledgeTail: tail.effects.map((e) => [e.id, e.archived, e.conventionWithdrawn, e.localVersion]),
      // Conventions never move a version, so only the names of the withdrawn ones make a preview stale.
      conventionsWithdrawn: [...conventionsWithdrawn].sort(),
      itemPlacements: itemSetsDigest(itemSets),
      ...(chosenCitations.length > 0 ? { citations: chosenCitations.sort() } : {}),
      ...(requestEffects.length > 0
        ? {
            requestEffects: requestEffects.map((effect) => [
              effect.table,
              effect.id,
              effect.completedAt ?? null,
              effect.count ?? null,
              localVersion(effect.table, effect.stored) ?? null,
            ]),
          }
        : {}),
      // A Session the file does not carry has no entry of its own: its version is what says its list was rewritten.
      ...(itemSets.unfiled.size > 0
        ? {
            unfiledSessions: rowsByIds(db, "sessions", "id", [...itemSets.unfiled].sort()).map((row) => [
              row.id,
              localVersion("sessions", row),
            ]),
          }
        : {}),
    },
  });
  return {
    digest,
    strategy,
    rows,
    projectIds,
    selectedProjects,
    remappedPaths,
    autoRemaps,
    ...conflictReport(reported),
    pageVersionRenumbers: renumbering.localRenumbers,
    requestEffects,
    renumbered: renumbering.count > 0 ? { knowledge_page_versions: renumbering.count } : {},
    decisionSets,
    itemSets,
    supersededKnowledge: tail.superseded,
    doubtedConventions: tail.doubted,
    knowledgeForks: forks.size,
    replacedLocal: replacedLocalCounts(decisionSets, itemSets),
    conventionsWithdrawn: conventionsWithdrawn.length,
    instantsRewritten: validated.instantsRewritten,
    knowledgeSessionCleared: rows.knowledge.filter(({ row, disposition }) =>
      takesCitation(citationsEmptied.get(String(row.id)), disposition, existingRowsById.knowledge.get(String(row.id))),
    ).length,
    openRequestsNotCarried,
    pages,
  };
}

const hasMark = (row: ProjectDataRow | undefined): boolean =>
  typeof row?.convention_confirmed_at === "string" && row.convention_confirmed_at !== "";

/**
 * The records with a convention mark that the planned rows leave in doubt, by the rule over the reports and Sessions as
 * they will be: the records written, those a written report names and those a written Session reported.
 */
function plannedDoubts(
  db: DatabaseSync,
  written: ReadonlyMap<string, ProjectDataRow>,
  feedback: ReadonlyMap<string, ProjectDataRow>,
  sessions: ReadonlyMap<string, ProjectDataRow>,
): Set<string> {
  const affected = [
    ...new Set([
      ...written.keys(),
      ...[...feedback.values()].map((row) => String(row.knowledge_id)),
      ...reportedKnowledgeIds(db, [...sessions.keys()]),
    ]),
  ].sort();
  const stored = new Map(rowsByIds(db, "knowledge", "id", affected).map((row) => [String(row.id), row]));
  const marked = affected.filter((id) => hasMark(written.get(id) ?? stored.get(id)));
  const reports = new Map(
    rowsByIds(db, "knowledge_feedback", "knowledge_id", marked).map((row) => [String(row.id), row]),
  );
  for (const [id, row] of feedback) reports.set(id, row);
  const byKnowledge = new Map<string, ProjectDataRow[]>();
  for (const row of reports.values()) {
    const list = byKnowledge.get(String(row.knowledge_id));
    if (list) list.push(row);
    else byKnowledge.set(String(row.knowledge_id), [row]);
  }
  const storedSession = db.prepare("SELECT completed_at, voided_at FROM sessions WHERE id = ?");
  const sessionOf = (id: string) => sessions.get(id) ?? (storedSession.get(id) as ProjectDataRow | undefined);
  return new Set(marked.filter((id) => standsInDoubt(byKnowledge.get(id) ?? [], sessionOf)));
}

function conflictReport(
  reported: ReadonlyArray<{ table: ProjectDataTable; entry: PlannedRow }>,
): Pick<TransferPlan, "conflicts" | "conflictDetailsTruncated" | "conflictGroups"> {
  const conflicts: ProjectDataImportConflict[] = [];
  const groups = new Map<string, ProjectDataImportConflictGroup>();
  for (const { table, entry } of reported) {
    const id = sliceWholeCharacters(String(entry.row.id), 0, MAX_CONFLICT_ID_LENGTH);
    const reason = entry.reason ?? "資料衝突。";
    const category = entry.category!;
    if (conflicts.length < CONFLICT_DETAIL_LIMIT) conflicts.push({ table, id, reason, category });
    const groupKey = JSON.stringify([table, category, reason]);
    const group = groups.get(groupKey);
    if (group) {
      group.count += 1;
      if (group.sampleIds.length < CONFLICT_GROUP_SAMPLE_LIMIT) group.sampleIds.push(id);
    } else {
      groups.set(groupKey, { category, table, reason, count: 1, sampleIds: [id] });
    }
  }
  return {
    conflicts,
    conflictDetailsTruncated: reported.length > CONFLICT_DETAIL_LIMIT,
    conflictGroups: [...groups.values()].sort(
      (left, right) => right.count - left.count || left.table.localeCompare(right.table),
    ),
  };
}

/**
 * What the import's tail does to Knowledge beyond the planned rows, by the rules it shares with the other writes:
 * convention marks of records the file puts in doubt (`plannedDoubts`) and superseded items (`supersededKnowledge`),
 * both over the plan. `releases` names the project whose live convention that frees, and `localVersion` puts a stored
 * row in the digest.
 */
function planKnowledgeTail(
  db: DatabaseSync,
  rows: TransferPlan["rows"],
  storedKnowledge: ReadonlyMap<string, ProjectDataRow>,
  judge: boolean,
) {
  const writtenRows = (table: ProjectDataTable) =>
    rows[table].filter(({ disposition }) => disposition === "add" || disposition === "update").map(({ row }) => row);
  const hydrated = (table: ProjectDataTable) =>
    new Map(writtenRows(table).map((row) => [String(row.id), hydrateRow(row)]));
  const written = hydrated("knowledge");
  const chainRow = (row: ProjectDataRow) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    status: String(row.status),
    supersedesId: typeof row.supersedes_id === "string" ? row.supersedes_id : null,
  });
  const planned = new Map([...written].map(([id, row]) => [id, chainRow(row)]));
  const superseded = supersededKnowledge(db, [...written.keys()], planned);
  const doubts = plannedDoubts(db, written, hydrated("knowledge_feedback"), hydrated("sessions"));
  const { held, opened: forks } = importForks(
    db,
    {
      planned,
      archived: superseded,
      // A row the import refuses is not the file's to give, unless this computer has the item all the same.
      file: rows.knowledge.flatMap(({ row, disposition, category }) =>
        disposition === "conflict" && !NON_BLOCKING_CONFLICTS.has(category!) && !storedKnowledge.has(String(row.id))
          ? []
          : [chainRow(row)],
      ),
      storedStatus: (id) => storedKnowledge.get(id)?.status as string | undefined,
      history: rows.knowledge_audit.map(({ row }) => row),
      added: new Set(hydrated("knowledge_audit").keys()),
    },
    judge,
  );

  const ids = [...new Set([...superseded, ...doubts])].sort();
  const stored = new Map(rowsByIds(db, "knowledge", "id", ids).map((row) => [String(row.id), row]));
  const storedDoubts = new Set(markedInDoubtIds(db, ids));
  const supersededIds = new Set(superseded);
  const effects = ids.map((id) => {
    const current = stored.get(id);
    const after = written.get(id) ?? current!;
    const conventionWithdrawn = hasMark(after) && (supersededIds.has(id) || doubts.has(id));
    const live = hasMark(current) && current!.status === "active" && !storedDoubts.has(id);
    return {
      id,
      archived: supersededIds.has(id),
      conventionWithdrawn,
      releases: conventionWithdrawn && live ? String(current!.project_id) : undefined,
      localVersion: localVersion("knowledge", current) ?? null,
    };
  });
  return { superseded, doubted: [...doubts].sort(), effects, forks, held };
}

function localVersion(table: ProjectDataTable, row: ProjectDataRow | undefined): string | undefined {
  if (!row) return undefined;
  const fields = VERSION_TIME_FIELDS[table] ?? [];
  const extra = table === "outstanding_cleanup_request_items" ? ["examined_submission_id"] : [];
  return JSON.stringify([...fields, ...extra].map((field) => row[field] ?? null));
}

function planDigestEntries(
  rows: TransferPlan["rows"],
  localRows: Record<ProjectDataTable, ReadonlyMap<string, ProjectDataRow>>,
): PlanDigestEntry[] {
  return TABLE_ORDER.flatMap((table) =>
    rows[table].map(({ row, disposition }) => {
      const id = String(row.id);
      const version = disposition === "add" ? undefined : localVersion(table, localRows[table].get(id));
      return { table, id, action: disposition, ...(version === undefined ? {} : { localVersion: version }) };
    }),
  );
}

/** Local rows that stop being part of their Session's summary. */
function replacedLocalCounts(decisionSets: DecisionSetPlan, itemSets: ItemSetPlan): ProjectDataCounts {
  const decisions = decisionSets.removeIds.length + decisionSets.retiredIds.length;
  return {
    ...(decisions > 0 ? { session_decisions: decisions } : {}),
    ...(itemSets.retired > 0 ? { outstanding_items: itemSets.retired } : {}),
  };
}

function placedRow(row: ProjectDataRow, placement: Placement): ProjectDataRow {
  return { ...row, position: placement.position, retired_at: placement.retiredAt, text: placement.text };
}

function planWritesData(plan: TransferPlan): boolean {
  return (
    plan.pageVersionRenumbers.length > 0 ||
    plan.requestEffects.length > 0 ||
    plan.decisionSets.writes > 0 ||
    plan.itemSets.writes > 0 ||
    TABLE_ORDER.some((table) =>
      plan.rows[table].some((entry) => entry.disposition === "add" || entry.disposition === "update"),
    )
  );
}

function previewFromPlan(plan: TransferPlan): ProjectDataImportPreview {
  const counts = countPlan(plan);
  // The tail writes stored rows the file may have left alone, so each counts as updated; a conflict stays reported too.
  const countWritten = (table: ProjectDataTable, ids: Iterable<string>) => {
    const fromFile = new Map(plan.rows[table].map(({ row, disposition }) => [String(row.id), disposition]));
    for (const id of new Set(ids)) {
      const disposition = fromFile.get(id);
      if (disposition === "add" || disposition === "update") continue;
      if (disposition === "skip" || disposition === "keep") counts[disposition][table]! -= 1;
      counts.update[table] = (counts.update[table] ?? 0) + 1;
    }
  };
  countWritten("knowledge", [...plan.supersededKnowledge, ...plan.doubtedConventions]);
  for (const table of ["knowledge_candidate_requests", "report_synthesis_requests"] as const) {
    countWritten(
      table,
      plan.requestEffects.flatMap((effect) => (effect.table === table ? [effect.id] : [])),
    );
  }
  return {
    outcome: "project_data_import_preview",
    planDigest: plan.digest,
    strategy: plan.strategy,
    additions: counts.add,
    skipped: counts.skip,
    conflicts: counts.conflict,
    updates: counts.update,
    keptLocal: counts.keep,
    renumbered: plan.renumbered,
    replacedLocal: plan.replacedLocal,
    writesData: planWritesData(plan),
    selectedProjects: plan.selectedProjects,
    remappedPaths: plan.remappedPaths,
    autoRemaps: plan.autoRemaps,
    conflictDetails: plan.conflicts,
    conflictDetailsTruncated: plan.conflictDetailsTruncated,
    conflictGroups: plan.conflictGroups,
    ...(plan.conventionsWithdrawn > 0 ? { conventionsWithdrawn: plan.conventionsWithdrawn } : {}),
    ...(plan.knowledgeForks > 0 ? { knowledgeForks: plan.knowledgeForks } : {}),
    ...(plan.instantsRewritten > 0 ? { instantsRewritten: plan.instantsRewritten } : {}),
    ...(plan.knowledgeSessionCleared > 0 ? { knowledgeSessionCleared: plan.knowledgeSessionCleared } : {}),
    ...(Object.keys(plan.openRequestsNotCarried).length > 0
      ? { openRequestsNotCarried: plan.openRequestsNotCarried }
      : {}),
  };
}

function rowValues(table: ProjectDataTable, row: ProjectDataRow, columns: readonly string[]): ProjectDataValue[] {
  return columns.map((column) => {
    const value = projectDataColumnValue(table, row, column);
    if (value === undefined) {
      throw new ProjectDataTransferError("invalid_bundle", `匯入的 ${table} 資料缺少 ${column} 欄位。`);
    }
    return value;
  });
}

function insertRow(table: ProjectDataTable, row: ProjectDataRow, statement: InsertStatement): void {
  statement.run(...rowValues(table, hydrateRow(row), projectDataExportTableColumns[table]));
}

function updatableColumns(table: ProjectDataTable): string[] {
  // The planner puts this machine's convention (or its withdrawal) into the row, so an update writes it back unchanged.
  const derived = table === "knowledge" ? [] : keptLocalFields(table);
  // project_id is never rewritten: an update must not be able to move a row to another project.
  return projectDataExportTableColumns[table].filter(
    (column) => column !== "id" && column !== "project_id" && !derived.includes(column),
  );
}

/**
 * `sessions.checkout` is where this machine saw the commit and the branch, so it stays only while the file leaves both as
 * they are: `checkout' = checkout if commit' = commit and branch' = branch, else NULL`. One expression in the same
 * `UPDATE` (it reads the row as it was), O(1) per row, no read of the row first.
 */
const CHECKOUT_KEPT_ASSIGNMENT = "checkout = CASE WHEN commit_sha IS ? AND git_branch IS ? THEN checkout ELSE NULL END";

/** An updated Session moves its receipt revision by the one rule; the new values are what the file says. */
const IMPORTED_REVISION_ASSIGNMENT = receiptRevisionAssignment("? IS NULL AND ?", "?", {
  json: "?",
  confirmed: "?",
});

/** Whether the stored verification of a Session row says it is still in progress; unreadable JSON does not. */
function isInProgressRow(row: ProjectDataRow): boolean {
  try {
    const verification = JSON.parse(String(row.verification_json ?? "null")) as { status?: unknown } | null;
    return verification?.status === "in_progress";
  } catch {
    return false;
  }
}

/** A work event of K_local (`LOCAL_FACT_KEYS`): a file carries no origin, so the field alone tells it. */
function isLocalFactEvent(row: ProjectDataRow): boolean {
  try {
    const details = JSON.parse(String(row.details_json ?? "null")) as { field?: unknown } | null;
    return LOCAL_FACT_KEYS.has(details?.field);
  } catch {
    return false;
  }
}

function updateRow(table: ProjectDataTable, row: ProjectDataRow, statement: InsertStatement): void {
  const full = hydrateRow(row);
  const checkoutGuards =
    table === "sessions"
      ? [
          projectDataColumnValue(table, full, "commit_sha") ?? null,
          projectDataColumnValue(table, full, "git_branch") ?? null,
        ]
      : [];
  const revisionValues =
    table === "sessions"
      ? [
          projectDataColumnValue(table, full, "voided_at") ?? null,
          isInProgressRow(full) ? 0 : 1,
          projectDataColumnValue(table, full, "completed_at") ?? null,
          projectDataColumnValue(table, full, "changed_files_json") ?? null,
          projectDataColumnValue(table, full, "changed_files_confirmed") ?? null,
        ]
      : [];
  statement.run(
    ...rowValues(table, full, updatableColumns(table)),
    ...checkoutGuards,
    ...revisionValues,
    String(row.id),
  );
}

/** Two steps, so no step reuses a number still in use. */
function applyPageVersionRenumbers(db: DatabaseSync, renumbers: TransferPlan["pageVersionRenumbers"]): void {
  if (renumbers.length === 0) return;
  const ids = JSON.stringify(renumbers.map((entry) => entry.id));
  db.prepare(
    `UPDATE knowledge_page_versions SET version = version + ${PAGE_VERSION_OFFSET}
     WHERE id IN (SELECT value FROM json_each(?))`,
  ).run(ids);
  const statement = db.prepare("UPDATE knowledge_page_versions SET version = ? WHERE id = ?");
  for (const entry of renumbers) statement.run(entry.version, entry.id);
}

function syncPageVersionCounters(db: DatabaseSync, pageIds: readonly string[]): void {
  if (pageIds.length === 0) return;
  db.prepare(
    `UPDATE knowledge_pages
     SET version = MAX(version, COALESCE((SELECT MAX(v.version) FROM knowledge_page_versions v
                                          WHERE v.page_id = knowledge_pages.id), 0))
     WHERE id IN (SELECT value FROM json_each(?))`,
  ).run(JSON.stringify(pageIds));
}

function assertExpectedPlan(validated: ValidatedProjectDataImport, plan: TransferPlan): void {
  const expected = validated.input.expectedPlanDigest;
  if (expected !== undefined && expected !== plan.digest) {
    throw new ProjectDataTransferError("import_plan_changed", IMPORT_PLAN_CHANGED_MESSAGE);
  }
}

export class ProjectDataTransferService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly databasePath: string,
    private readonly backupOptions: BackupRetentionOptions,
  ) {}

  public export(scope: ProjectDataExportScope): ProjectDataExport {
    return buildProjectDataExport(readProjectDataRows(this.db, scope), scope, redactArchitectureDiagramSource);
  }

  public writeExport(scope: ProjectDataExportScope, target: string, maxBytes?: number): { bytes: number } {
    return writeProjectDataExport(this.db, scope, redactArchitectureDiagramSource, target, maxBytes);
  }

  public preview(validated: ValidatedProjectDataImport): ProjectDataImportPreview {
    return runReadTransaction(this.db, () => previewFromPlan(makePlan(this.db, validated)));
  }

  /**
   * Planned first in a read transaction; under the write lock an unchanged data_revision proves the plan is current and
   * a changed one replans. A plan that writes data is backed up, named there after the write gate and before the first
   * row, from the state it was planned on, so restoring the snapshot undoes the import (`runImmediateTransactionWithBackup`).
   */
  public import(validated: ValidatedProjectDataImport): ProjectDataImportResult {
    const sourceDigest = validated.sourceDigest();
    const planned = runReadTransaction(this.db, () => ({
      revision: readDataRevision(this.db),
      plan: makePlan(this.db, validated),
    }));
    assertExpectedPlan(validated, planned.plan);
    return this.writePlanned(validated, planned, sourceDigest);
  }

  private writePlanned(
    validated: ValidatedProjectDataImport,
    planned: PlannedImport,
    sourceDigest: string,
  ): ProjectDataImportResult {
    const backup = {
      kind: "import" as const,
      options: this.backupOptions,
      failed: () =>
        new ProjectDataTransferError("project_backup_failed", "匯入前無法建立並檢查安全備份，資料沒有變更。"),
      expected: planWritesData(planned.plan),
    };
    return runImmediateTransactionWithBackup(this.db, this.databasePath, backup, (backUp) => {
      const plan = readDataRevision(this.db) === planned.revision ? planned.plan : makePlan(this.db, validated);
      assertExpectedPlan(validated, plan);
      const changed = planWritesData(plan);
      const backupFileName = changed ? backUp() : undefined;
      const before = sessionsBeforeImport(
        this.db,
        plan.rows.sessions.filter((entry) => entry.disposition === "update").map(({ row }) => String(row.id)),
      );
      applyPageVersionRenumbers(this.db, plan.pageVersionRenumbers);
      applyDecisionSets(this.db, plan.decisionSets);
      applyItemSets(this.db, plan.itemSets);
      const insertStatements = new Map<ProjectDataTable, InsertStatement>();
      const updateStatements = new Map<ProjectDataTable, InsertStatement>();
      for (const table of TABLE_ORDER) {
        for (const entry of plan.rows[table]) {
          if (table === "session_links") {
            if (entry.disposition === "add" || entry.disposition === "update") writeLink(this.db, linkRowOf(entry.row));
          } else if (entry.disposition === "add") {
            let statement = insertStatements.get(table);
            if (!statement) {
              const columns = projectDataExportTableColumns[table];
              const placeholders = columns.map(() => "?");
              const local = LOCAL_RECEIPT_COLUMNS[table];
              statement = this.db.prepare(
                `INSERT INTO ${table} (${[...columns, ...(local ? [local.column] : [])].join(", ")})
                 VALUES (${[...placeholders, ...(local ? [local.value] : [])].join(", ")})`,
              );
              insertStatements.set(table, statement);
            }
            insertRow(table, entry.row, statement);
          } else if (entry.disposition === "update") {
            let statement = updateStatements.get(table);
            if (!statement) {
              const assignments = [
                ...updatableColumns(table).map((column) => `${column} = ?`),
                ...(table === "sessions" ? [CHECKOUT_KEPT_ASSIGNMENT, IMPORTED_REVISION_ASSIGNMENT] : []),
              ];
              statement = this.db.prepare(`UPDATE ${table} SET ${assignments.join(", ")} WHERE id = ?`);
              updateStatements.set(table, statement);
            }
            updateRow(table, entry.row, statement);
          }
        }
      }
      const written = (table: ProjectDataTable) =>
        plan.rows[table].filter((entry) => entry.disposition === "add" || entry.disposition === "update");
      hideInTitleHistory(this.db, [
        ...before.keys(),
        ...written("work_events").map(({ row }) => String(row.session_id)),
      ]);
      noteReplacedValues(this.db, before, nowIso());
      // A record the file takes out of progress keeps no identity of a checkout (the file never carries one).
      for (const { row, disposition } of plan.rows.sessions) {
        if (disposition === "update" && !isInProgressRow(hydrateRow(row))) deleteLocalFacts(this.db, String(row.id));
      }
      syncPageVersionCounters(this.db, [
        ...new Set([
          ...written("knowledge_page_versions").map((entry) => String(entry.row.page_id)),
          ...written("knowledge_pages").map((entry) => String(entry.row.id)),
        ]),
      ]);
      applyRequestEffects(this.db, plan.requestEffects);
      // A summary from the file was not read here, so what its request's Agent read on this database says nothing of it.
      this.db
        .prepare(
          `UPDATE report_synthesis_requests SET read_revision = NULL
           WHERE read_revision IS NOT NULL AND id IN (SELECT value FROM json_each(?))`,
        )
        .run(JSON.stringify(written("report_summaries").map(({ row }) => String(row.request_id))));
      withdrawConventionsInDoubt(this.db, plan.doubtedConventions, nowIso());
      // After every planned row is in place and before nothing else moves a receipt revision.
      const transferred = plan.pages.imports.settle(plan.pages.transfers);
      archiveKnowledge(this.db, plan.supersededKnowledge);
      const preview = previewFromPlan(plan);
      const importedAt = nowIso();
      // Counts only: the audit never stores paths or row contents.
      const remapCounts = JSON.stringify({
        explicit: plan.remappedPaths,
        automatic: plan.autoRemaps.map((entry) => ({ projects: 1, snapshots: entry.snapshots })),
        strategy: plan.strategy,
        updates: preview.updates,
        keptLocal: preview.keptLocal,
        renumbered: preview.renumbered,
        replacedLocal: preview.replacedLocal,
        changed,
      });
      this.db
        .prepare(
          `INSERT INTO project_data_import_audits
           (id, source_digest, imported_at, additions_json, skipped_json, conflicts_json, remapped_paths_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          sourceDigest,
          importedAt,
          JSON.stringify(preview.additions),
          JSON.stringify(preview.skipped),
          JSON.stringify(preview.conflicts),
          remapCounts,
        );
      return {
        ...preview,
        ...(transferred.knowledgePagesConfirmedUnrelated > 0
          ? { knowledgePagesConfirmedUnrelated: transferred.knowledgePagesConfirmedUnrelated }
          : {}),
        ...(transferred.knowledgePagesPartialEvidence > 0
          ? { knowledgePagesPartialEvidence: transferred.knowledgePagesPartialEvidence }
          : {}),
        outcome: "project_data_imported",
        importedAt,
        changed,
        redactions: validated.redactions,
        ...(backupFileName ? { backupFileName } : {}),
      };
    });
  }
}
