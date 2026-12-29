import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  isMissingProjectRoot,
  isSafeRepositoryUrl,
  countedVersion,
  isVersionedTable,
  joinVersions,
  standingOf,
  KNOWLEDGE_CONVENTION_LIMIT,
  MISSING_PROJECT_ROOT,
  PROJECT_DATA_CARRIED_TABLES,
  PROJECT_DATA_TABLES,
  PROJECT_DATA_TABLES_NOT_CARRIED,
  VERSION_COLUMN,
  VERSIONED_TABLES,
  type VersionedTable,
  type ProjectDataCarriedTable,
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
import { applyDiagramSets, NO_DIAGRAM_SETS, DiagramSets, type DiagramSetPlan } from "./project-data-diagram-sets.js";
import { linksOfSelection } from "./project-data-import-links.js";
import { ImportParents, parentIssue } from "./project-data-import-parents.js";
import { UNAVAILABLE_KNOWLEDGE_REASON } from "./project-data-references.js";
import { computePlanDigest, type PlanDigestEntry } from "./plan-digest.js";
import {
  projectsDeletedHere,
  returnReferences,
  storableRows,
  takeBackProject,
  takeBlockedRows,
  withClearedReferences,
  writeOnceColumns,
  type BlockedRow,
} from "./deletion-record.js";
import type { Placement } from "./outstanding-item-membership.js";
import { readVersionAuthor } from "./row-versions.js";
import {
  DECIDED_BY_PERSON,
  UNPROVED_REASONS,
  NEWER_CONTENT_REASON,
  NON_BLOCKING_CONFLICTS,
  sameChoices,
  sameStates,
  uncomparedColumns,
  verdictOf,
  joinedAlike,
  type RowVerdict,
} from "./project-data-row-verdict.js";
import {
  applyItemSets,
  emptyItemSets,
  itemSetsDigest,
  planItemSets,
  type ItemSetPlan,
} from "./project-data-item-sets.js";
import { countFileRows, filePartsOf, maskedRowsOf, rowsBy } from "./project-data-file-versions.js";
import { finalizeDiagramKeys } from "./finalize-drawings.js";
import { listedOrigins } from "./session-content.js";
import { hashProjectDataImportInput, hydrateRow, type ProjectDataSpill } from "./project-data-spill.js";
import { readDataRevision } from "./change-revisions.js";
import { importedForm, importedRow, type SessionLists } from "./project-data-stored-lists.js";
import { hideInTitleHistory, noteReplacedValues, sessionsBeforeImport } from "./project-data-overwritten.js";
import { missingProjectName } from "./missing-parents.js";
import { remapPathPrefix, storedProjectRoot } from "./project-path-remap.js";
import { rebound } from "./prepared-statements.js";
import { NEXT_RECEIPT_REVISION_SQL, receiptRevisionAssignment } from "./session-receipt.js";
import { deleteLocalFacts, LOCAL_FACT_KEYS, EVIDENCE_SUMMARY_FIELD } from "./server-facts.js";
import { runImmediateTransactionWithBackup } from "./pre-write-backup.js";
import {
  linkDecidedAt,
  linkDisposition,
  linkPairKey,
  linkRowOf,
  readVersionedPairLink,
  sameLink,
  settleLinks,
  writeLink,
} from "./session-link-merge.js";
import { keepKeyHere, giveKey } from "./import-keys.js";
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
import {
  clearFileForeignConfirmations,
  clearFileForeignSessionCitations,
  KNOWLEDGE_CITATION_RULE_COLUMNS,
} from "./knowledge-own-session.js";
import { showSupersession, supersession, withdrawConventionsInDoubt, type Supersession } from "./knowledge-service.js";
import { SESSION_COLUMN_CLASSES } from "./schema-migrations.js";
import { SESSION_UNCOMPARED_COLUMNS, VERSION_TIME_FIELDS, versionColumns, versionRank } from "./version-rank.js";
import {
  applyRequestEffects,
  CARRIED_REQUESTS,
  completeFileRequests,
  planRequestEffects,
  projectFileRequests,
  REQUEST_DERIVED_FIELDS,
  requestMerge,
  type RequestMerge,
  MERGED_CHILDREN,
  type RequestEffect,
} from "./request-merge.js";
import { DELETION_RECORD_VERSION, LATEST_SCHEMA_VERSION } from "./schema-migrations.js";

export { ProjectDataTransferError, type ProjectDataTransferErrorCode };

/** @internal test-only */
export const TABLE_ORDER: readonly ProjectDataCarriedTable[] = [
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
  outstanding_items: ["source_session_id"],
  outstanding_cleanup_request_items: ["request_id", "item_id", "source_session_id"],
  outstanding_cleanup_proposals: ["request_id", "request_item_id"],
  agent_review_submissions: ["request_id"],
  agent_review_request_items: ["request_id", "item_kind", "item_id"],
};
/** Where a decision stands in the list of its Session. */
const PLACE_COLUMNS = ["position", "text", "retired_at"] as const;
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
  session_decisions: ["origin", "retired_at", "reviewed_at"],
  knowledge_candidates: ["decided_at"],
  outstanding_items: ["retired_at"],
  knowledge_feedback: ["reversed_at"],
  // The whole row: it is merged with the row its pair has here.
  session_links: projectDataExportTableColumns.session_links,
  // Read and written by the rule that removes a citation of another project's Session, whatever else reads them.
  knowledge: KNOWLEDGE_CITATION_RULE_COLUMNS,
};
const IMPORT_PLAN_CHANGED_MESSAGE =
  "確認前資料已變動，匯入計畫與你看到的預覽不同，資料沒有變更。請重新檢視預覽後再確認。";
const CONTENT_DIFFERS_REASON = "相同 ID 的既有資料內容不同。";
const PART_REFUSED_REASON = "這筆工作紀錄有一張圖、一個決策或一個未結項無法匯入，整筆不匯入：";
const OTHER_OWNER_REASON = "相同 ID 的既有資料屬於另一個專案或上層資料，不會被覆寫。";
/**
 * The same row on two machines need not agree on these: import renumbers page versions, and an audit step number and an
 * Agent decision's sequence were backfilled per machine from its local row order (or are 0 from a format-1 file).
 */
const REASSIGNED_COLUMNS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  // The reading start belongs to the machine that made the version; the same version keeps the local one.
  knowledge_page_versions: ["version", "read_from_completed_at", "read_from_session_id"],
  knowledge_audit: ["sequence"],
  agent_review_request_items: MERGED_CHILDREN.agent_review_request_items.reassigned,
};
/** A page's body travels with its history; every other page column is maintenance state or the row's identity. */
const PAGE_BODY_COLUMNS: readonly string[] = ["sections_json", "sourced_through", "last_author"];
const PAGE_IDENTITY_COLUMNS: readonly string[] = ["project_id", "slug", "created_at"];
const PAGE_NON_BODY_COLUMNS: readonly string[] = projectDataExportTableColumns.knowledge_pages.filter(
  (column) => !PAGE_BODY_COLUMNS.includes(column) && column !== VERSION_COLUMN,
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
  "redaction_count",
  "source",
  VERSION_COLUMN,
]);
const plannerColumnCache = new Map<ProjectDataTable, ReadonlySet<string>>();
const PAGE_VERSION_OFFSET = 1_000_000;
const VERSIONS_PER_WRITE = 1_000;
const NO_IDS: ReadonlySet<string> = new Set();
const CONFLICT_GROUP_SAMPLE_LIMIT = 5;
/** Added to what a conflict says of an item that more than one other replaces once the file is in. */
const FORK_REASON = "匯入後會有多條規則取代這一筆，它們都保留有效，請到待處理清單決定。";
const OPPOSED_REASON =
  "兩台電腦對這組規則的決定相反，這一組這次不匯入。請在其中一台封存或恢復後再匯入。 The two computers decided opposite things about this group of rules, so it was not imported. Archive or restore one of them on either computer, then import again.";
const MISSING_PROJECT_REASON = "所屬專案不在匯入檔中。";
const MISSING_SESSION_REASON = "所屬 Session 不在匯入檔中。";
const DELETED_PAGE_REASON = "知識頁已在本機刪除，匯入不會把它加回。";
const DELETED_SESSION_REASON = "Session 已在本機永久刪除，匯入不會把它加回。";
/** Why a row of the file is not imported, by the deleted row it is or belonged to. */
const DELETED_REASONS: Partial<Record<ProjectDataTable, string>> = {
  projects: "專案已在本機永久刪除，匯入不會把它加回。",
  sessions: DELETED_SESSION_REASON,
  knowledge_pages: DELETED_PAGE_REASON,
};
const DELETED_REASON = "資料已在本機刪除，匯入不會把它加回。";
const CORRECTION_NOT_TAKEN_NOTE = "歷程說已更正，這台的證據仍是作廢。";
const UNIQUE_TAKEN_REASON = "唯一識別值已被另一筆資料使用。";
const DUPLICATE_IN_FILE_REASON = "匯入檔內有重複的唯一識別值。";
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

/** What reading the file changed of its rows, for the planner. */
export interface RewrittenRows {
  /** The Session lists masking changed, to place item rows by (`planItemSets`). */
  lists: SessionLists;
  /** The rows with text the rules here masked (`rowKey`): what is stored of them is no version the file has. */
  masked: ReadonlySet<string>;
}

export const rowKey = (table: ProjectDataTable, { id }: ProjectDataRow): string => `${table} ${String(id)}`;

/** Only `validate` creates one and the planner accepts nothing else, so an unchecked bundle cannot reach it. */
export class ValidatedProjectDataImport {
  private constructor(
    public readonly input: ProjectDataImportInput,
    public readonly redactions: RedactionSummary,
    /** Stored times the file wrote another way, counted over the whole file as `redactions` are (`importedRow`). */
    public readonly instantsRewritten: number,
    public readonly rewritten: RewrittenRows,
    private readonly spill?: ProjectDataSpill,
    private readonly content: { digest?: string } = {},
  ) {}

  /** Not exported from the package: only the streaming reader may vouch for an input this way. */
  public static fromStream(
    input: ProjectDataImportInput,
    redactions: RedactionSummary,
    instantsRewritten: number,
    rewritten: RewrittenRows,
    spill: ProjectDataSpill,
  ): ValidatedProjectDataImport {
    return new ValidatedProjectDataImport(input, redactions, instantsRewritten, rewritten, spill);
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
    const masked = new Set<string>();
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
          if (imported.redactions.total > 0) masked.add(rowKey(table, imported.row));
          return imported.row;
        }),
      ]),
    ) as unknown as Record<ProjectDataTable, ProjectDataRow[]>;
    tables.sessions = tables.sessions.map((session) => tally.session(session));
    return new ValidatedProjectDataImport(
      { ...parsed.data, bundle: { ...parsed.data.bundle, tables } },
      tally.total,
      instantsRewritten,
      { lists, masked },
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
      this.rewritten,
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
    const takeBack = [...new Set(this.input.takeBack)].sort();
    return JSON.stringify([this.content.digest, this.input.strategy ?? "merge", remap, takeBack]);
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
  /** The side whose copy has the later time, for a conflict a person decides. */
  newer?: ProjectDataImportConflict["newer"];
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
  /** Projects deleted here that the import puts back; their records go before the rows are written. */
  takenBack: ReadonlySet<string>;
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
  diagramSets: DiagramSetPlan;
  itemSets: ItemSetPlan;
  replacedLocal: ProjectDataCounts;
  /** The Knowledge the tail changes beyond the planned rows; the write phase decides nothing of its own. */
  supersession: Supersession;
  doubtedConventions: string[];
  /** Items this import leaves with several active replacements that the user has not seen together. */
  knowledgeForks: number;
  conventionsWithdrawn: number;
  instantsRewritten: number;
  knowledgeSessionCleared: number;
  notCarried: ProjectDataCounts;
  pages: PagePlan;
  /** By ID, the joined vectors of rows both sides have alike, where the file's counts say more. */
  joinedVersions: Record<VersionedTable, Map<string, string>>;
  digest: string;
}

type SelectedProject = Omit<TransferPlan["selectedProjects"][number], "resolution">;
type KnowledgeTail = ReturnType<typeof planKnowledgeTail>;

interface PlannedImport {
  revision: number;
  plan: TransferPlan;
}

function emptyCounts(): Record<ProjectDataTable, number> {
  return Object.fromEntries(PROJECT_DATA_TABLES.map((table) => [table, 0])) as Record<ProjectDataTable, number>;
}

function emptyTables<Row>(): Record<ProjectDataTable, Row[]> {
  return Object.fromEntries(PROJECT_DATA_TABLES.map((table) => [table, []])) as unknown as Record<
    ProjectDataTable,
    Row[]
  >;
}

function getRows(db: DatabaseSync, table: ProjectDataTable): Set<string> {
  const ids = db.prepare(`SELECT id FROM ${table}`).all() as Array<{ id: string }>;
  return new Set(ids.map((row) => row.id));
}

/** The stored rows of a table by id, their emptied references with the value they had. */
function storedRowsById(
  db: DatabaseSync,
  table: ProjectDataTable,
  entries: readonly ProjectDataRow[],
): Map<string, ProjectDataRow> {
  const ids = entries.map(({ id }) => String(id));
  const stored = withClearedReferences(db, table, rowsByIds(db, table, "id", ids));
  return new Map([...stored].map((row) => [String(row.id), row]));
}

/** A last confirmation is no reference: it goes with its Session, and with its time, as the deletion does here. */
function dropDeletedConfirmations(
  tables: Record<ProjectDataTable, ProjectDataRow[]>,
  blocked: readonly BlockedRow[],
): void {
  const sessions = new Set(blocked.flatMap(({ table, row }) => (table === "sessions" ? [String(row.id)] : [])));
  if (sessions.size === 0) return;
  tables.knowledge = tables.knowledge.map((row) =>
    sessions.has(String(row.last_confirmed_session_id))
      ? { ...row, last_confirmed_session_id: null, last_confirmed_at: null }
      : row,
  );
}

/** How many rows of the kinds no import takes the file holds. */
function countNotCarried(tables: ProjectDataExport["tables"]): ProjectDataCounts {
  return Object.fromEntries(
    PROJECT_DATA_TABLES_NOT_CARRIED.flatMap((table) => {
      const count = tables[table]?.length ?? 0;
      return count > 0 ? [[table, count]] : [];
    }),
  );
}

type FileRows = Record<ProjectDataTable, ProjectDataRow[]>;

function bundleForScope(
  db: DatabaseSync,
  bundle: ProjectDataExport,
  projectId?: string,
): { tables: FileRows; missingParents: MissingParentRow[] } {
  const selectedIds = new Set(
    (projectId ? [projectId] : bundle.tables.projects.map((project) => String(project.id))).filter(
      (id) => id.length > 0,
    ),
  );
  if (selectedIds.size === 0) {
    throw new ProjectDataTransferError("invalid_bundle", "匯入檔中沒有可匯入的專案。");
  }
  const selectedProjects = bundle.tables.projects.filter((project) => selectedIds.has(String(project.id)));
  if (selectedProjects.length !== selectedIds.size) {
    throw new ProjectDataTransferError("invalid_bundle", "所選專案不在匯入檔中。");
  }

  const missingParents: MissingParentRow[] = [];
  const reportMissing = (table: ProjectDataTable, row: ProjectDataRow, reason: string): void => {
    missingParents.push({ table, row, reason });
  };
  const fileProjectIds = new Set(bundle.tables.projects.map((project) => String(project.id)));
  const unselectedProject = (id: ProjectDataValue | undefined) =>
    fileProjectIds.has(String(id)) && !selectedIds.has(String(id));
  const byProject = (table: ProjectDataCarriedTable): ProjectDataRow[] =>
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
  const filterSessionChildrenByScope = selectedIds.size < fileProjectIds.size;
  const sessionChildren = (table: ProjectDataCarriedTable): ProjectDataRow[] =>
    filterSessionChildrenByScope ? bySession(table, bundle.tables[table]) : bundle.tables[table];
  const links = linksOfSelection(db, bundle.tables.session_links, {
    selected: sessionIds,
    unselected: unselectedSession,
  });
  for (const row of links.missing) reportMissing("session_links", row, MISSING_SESSION_REASON);
  const carried: Record<ProjectDataCarriedTable, ProjectDataRow[]> = {
    projects: selectedProjects,
    sessions,
    work_events: sessionChildren("work_events"),
    raw_snapshots: byProject("raw_snapshots"),
    evidence: byProject("evidence"),
    void_audit: byProject("void_audit"),
    session_verification_updates: sessionChildren("session_verification_updates"),
    session_links: links.taken,
    knowledge: byProject("knowledge"),
    session_decisions: byProject("session_decisions"),
    knowledge_pages: byProject("knowledge_pages"),
    knowledge_page_versions: byProject("knowledge_page_versions"),
    knowledge_audit: byProject("knowledge_audit"),
    knowledge_feedback: byProject("knowledge_feedback"),
    session_diagrams: byProject("session_diagrams"),
    knowledge_candidate_requests: byProject("knowledge_candidate_requests"),
    knowledge_candidates: byProject("knowledge_candidates"),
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

  const tables = emptyTables<ProjectDataRow>();
  for (const table of PROJECT_DATA_CARRIED_TABLES) tables[table] = carried[table].map((row) => ({ ...row }));
  return { tables, missingParents };
}

/** Moves the source paths of `snapshots` under a mapping and answers how many moved. */
function moveSnapshotPaths(snapshots: readonly ProjectDataRow[], mapping: ProjectPathRemap): number {
  let count = 0;
  for (const row of snapshots) {
    if (typeof row.source_path !== "string") {
      continue;
    }
    const moved = remapPathPrefix(row.source_path, mapping);
    if (moved !== row.source_path) {
      row.source_path = moved;
      count += 1;
    }
  }
  return count;
}

function applyPathRemaps(
  tables: Record<ProjectDataTable, ProjectDataRow[]>,
  mappings: readonly ProjectPathRemap[],
): ProjectDataImportPreview["remappedPaths"] {
  return mappings.map((mapping) => {
    let projects = 0;
    for (const row of tables.projects) {
      const path = String(row.root_path);
      const moved = remapPathPrefix(path, mapping);
      if (moved !== path) {
        row.root_path = moved;
        projects += 1;
      }
    }
    return { projects, snapshots: moveSnapshotPaths(tables.raw_snapshots, mapping) };
  });
}

/**
 * The row of a placeholder (#736) once a file brings the project it stands for: each column that still holds what the
 * upgrade made up takes the file's value, every other column keeps this database's. The root stays the placeholder's
 * while `rootTaken`: another project has that folder. A folder nobody chose here is not read from, so a placeholder
 * that was tracked is paused when it gets one. O(1); applying it twice changes nothing.
 */
function completedPlaceholder(local: ProjectDataRow, file: ProjectDataRow, rootTaken: boolean): ProjectDataRow {
  return {
    ...local,
    name: local.name === missingProjectName(String(local.id)) ? file.name! : local.name!,
    root_path: rootTaken ? local.root_path! : storedProjectRoot(String(file.root_path)),
    status: local.status === "tracked" && !rootTaken ? "paused" : local.status!,
    created_at: file.created_at!,
    updated_at: versionTime(file.updated_at) > versionTime(local.updated_at) ? file.updated_at! : local.updated_at!,
    last_ingested_at: local.last_ingested_at ?? file.last_ingested_at ?? null,
    repository_url: local.repository_url ?? file.repository_url ?? null,
  };
}

function equalProjectRoot(left: string, right: string): boolean {
  return projectRootKey(left) === projectRootKey(right);
}

function projectRootKey(value: string): string {
  const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  const windowsPath = /^[A-Za-z]:\//.test(normalized) || normalized.startsWith("//");
  return windowsPath ? normalized.toLowerCase() : normalized;
}

const rootKeyOf = (rootPath: string): string => projectRootKey(storedProjectRoot(rootPath));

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
    if (column === VERSION_COLUMN || ignored.includes(column)) continue;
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
  (column) => SESSION_COLUMN_CLASSES[column as keyof typeof SESSION_COLUMN_CLASSES] === "value",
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
    const where = fields.map((field) => `${field} = ${rebound()}`).join(" AND ");
    const columns = projectDataExportTableColumns[table].join(", ");
    const found = cachedStatement(db, `SELECT ${columns} FROM ${table} WHERE ${where}`).get(...values) as
      ProjectDataRow | undefined;
    if (found && String(found.id) !== exceptId && !ignoreIds.has(String(found.id))) {
      return found;
    }
  }
  return undefined;
}

/** Why a new row's unique values are taken, by a row here or by one the import writes; undefined when they are free. */
function takenValueReason(
  db: DatabaseSync,
  table: ProjectDataTable,
  row: ProjectDataRow,
  planned: ReadonlySet<string>,
  releasedIds: ReadonlySet<string>,
): string | undefined {
  if (existingUniqueRow(db, table, row, undefined, releasedIds)) return UNIQUE_TAKEN_REASON;
  return plannedUniqueKeysForRow(table, row).some((key) => planned.has(key)) ? DUPLICATE_IN_FILE_REASON : undefined;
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
      `SELECT id, version, created_at, author, title, question, sections_json
       FROM knowledge_page_versions WHERE page_id = ?`,
    )
    .all(pageId) as Array<{
    id: string;
    version: number;
    created_at: string;
    author: string;
    title: string;
    question: string;
    sections_json: string;
  }>;
  const takenIds = new Set(stored.map((version) => version.id));
  return {
    local: stored.map((version) => ({
      id: version.id,
      version: version.version,
      createdAt: version.created_at,
      author: () => version.author,
      content: () => JSON.stringify([version.title, version.question, sectionsText(version.sections_json)]),
    })),
    added: importedRows.filter((row) => !takenIds.has(String(row.id))).map(importedVersionEntry),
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

function samePage(current: ProjectDataRow, imported: ProjectDataRow): boolean {
  return PAGE_IDENTITY_COLUMNS.every(
    (column) => (projectDataColumnValue("knowledge_pages", current, column) ?? null) === (imported[column] ?? null),
  );
}

/** Which body a page that is here ends up with. */
interface PageBody {
  /** Both sides hold the same body. */
  same: boolean;
  /** The file's body is the one to take. */
  imported: boolean;
  newest?: OrderedPageVersion | undefined;
}

/** Whether the file's body is the one to take, or why that cannot be told. */
function pageBodyOf(
  db: DatabaseSync,
  current: ProjectDataRow,
  imported: ProjectDataRow,
  versions: readonly ProjectDataRow[],
): PageBody | { unknown: string } {
  if (equalRows("knowledge_pages", current, imported, PAGE_NON_BODY_COLUMNS)) return { same: true, imported: false };
  const history = pageHistoryOf(db, String(current.id), versions);
  // A page never written has no body, however late its update was asked for.
  const written = Number(imported.version) !== 0;
  if (history.added.length > 0) {
    const newest = newestPageVersion(history);
    if (!newest) return { unknown: PAGE_UNPROVABLE_ORDER_REASON };
    return { same: false, imported: written && newest.row !== undefined, newest };
  }
  if (
    sharesCurrentVersion(db, current, imported, versions) &&
    equalRows("knowledge_pages", withoutCheckTimes(current), withoutCheckTimes(imported), PAGE_NON_BODY_COLUMNS)
  ) {
    // A file carries an earlier check time for a source its computer still names (`exportedPageRow`). Under the same
    // version that is the same content, and the times held here stay.
    return { same: true, imported: false };
  }
  if (!written || importedBodyIsSettledHistory(history, imported, versions)) return { same: false, imported: false };
  return { unknown: CONTENT_DIFFERS_REASON };
}

/** Whether the version that ends up current is the file's, where both sides hold its text under a version of their own. */
function adoptsFileVersion(
  db: DatabaseSync,
  current: ProjectDataRow,
  imported: ProjectDataRow,
  versions: readonly ProjectDataRow[],
): boolean {
  if (!versions.some((version) => Number(version.version) === Number(imported.version))) return false;
  const history = pageHistoryOf(db, String(current.id), versions);
  return history.added.length > 0 && newestPageVersion(history)?.row !== undefined;
}

interface PageCopies {
  current: ProjectDataRow;
  imported: ProjectDataRow;
  body: PageBody;
  /** Whether the title and the question are the file's (`verdictOf`). */
  named: boolean;
  /** How far the file moves the review progress here, where both hold the same version. */
  same: ReturnType<PageImport["sameContent"]>;
}

/** The columns that say how far the page's Sessions were reviewed: this computer's, or the position the file moves it to. */
function mergedProgressColumn(
  column: string,
  local: ProjectDataValue,
  { current, imported, same }: PageCopies,
): ProjectDataValue {
  const moved = same?.position;
  if (column === "covered_through_completed_at") return moved ? moved.completedAt : local;
  if (column === "covered_through_session_id") return moved ? (moved.id ?? null) : local;
  // The label names a Session somebody listed: the file's, when it names the position. A position moved to a Session
  // that was only confirmed unrelated has none.
  const at = moved
    ? (moved.id ?? null)
    : (projectDataColumnValue("knowledge_pages", current, "covered_through_session_id") ?? null);
  if (same && (imported[column] ?? null) === at) return at;
  return moved ? null : local;
}

/** What a page column takes from the two copies. */
function mergedPageColumn(column: string, local: ProjectDataValue, copies: PageCopies): ProjectDataValue {
  const { current, imported, body } = copies;
  const theirs = imported[column] ?? null;
  switch (column) {
    case "version":
      if (body.imported) return theirs;
      return body.same ? Math.max(Number(local), Number(imported.version)) : local;
    case "title":
    case "question":
      return copies.named ? theirs : local;
    case "updated_at":
      return laterTimestamp(current.updated_at, imported.updated_at) ? theirs : local;
    case "update_requested_at":
      return mergedUpdateRequest(current, imported, body.newest);
    case "checked_through_session_id":
    case "covered_through_completed_at":
    case "covered_through_session_id":
      return mergedProgressColumn(column, local, copies);
    default:
      return body.imported ? theirs : local;
  }
}

function mergedPage(row: ProjectDataRow, copies: PageCopies): ProjectDataRow {
  const merged: ProjectDataRow = { ...row };
  for (const column of projectDataExportTableColumns.knowledge_pages) {
    if (column === "id" || column === "project_id" || column === VERSION_COLUMN) continue;
    const local = projectDataColumnValue("knowledge_pages", copies.current, column) ?? null;
    // The planner row lacks the body of a streamed file; the write reads it back.
    if (copies.body.imported && PAGE_BODY_COLUMNS.includes(column)) continue;
    merged[column] = mergedPageColumn(column, local, copies);
  }
  return merged;
}

/** What becomes of the title and the question: a change of theirs is counted, a new body is not. */
function pageNamesOf(current: ProjectDataRow, imported: ProjectDataRow, rules: RowRules): RowVerdict {
  const alike = equalRows("knowledge_pages", current, imported, uncomparedColumns("knowledge_pages"));
  return alike ? { take: false } : verdictOf(imported, current, rules);
}

/**
 * The body (sections, sources, version number) follows the newest history version and the pending update request merges
 * on its own, so a later request never makes an older body win. The review progress never takes the further of two
 * positions: what it does is decided by `PageImport` and written after the planned rows.
 */
function planKnowledgePage(db: DatabaseSync, current: ProjectDataRow, row: ProjectDataRow, rules: RowRules): void {
  const { strategy, addPlan, pages, pageVersions } = rules;
  const versions = pageVersions.get(String(row.id)) ?? [];
  const imported = hydrateRow(row);
  if (!samePage(current, imported)) {
    if (belongsToAnotherOwner("knowledge_pages", current, row)) {
      addPlan("knowledge_pages", row, "conflict", OTHER_OWNER_REASON, "dependency");
    } else addPlan("knowledge_pages", row, "conflict", CONTENT_DIFFERS_REASON, "content");
    return;
  }
  const identical = equalRows("knowledge_pages", current, row);
  const body = pageBodyOf(db, current, imported, versions);
  if ("unknown" in body) {
    addPlan("knowledge_pages", row, "conflict", body.unknown, "content");
    return;
  }
  const names = pageNamesOf(current, imported, rules);
  if (!names.take && names.category) {
    addPlan("knowledge_pages", row, "conflict", names.reason, names.category);
    return;
  }
  // The same text under another current version is the content of whichever version ends up current.
  const sameVersion = body.same && sharesCurrentVersion(db, current, imported, versions);
  const adopted = body.same && !sameVersion ? adoptsFileVersion(db, current, imported, versions) : body.imported;
  if (body.imported && strategy !== "newer-wins") {
    addPlan("knowledge_pages", row, "conflict", NEWER_CONTENT_REASON, "newer_content");
    return;
  }
  const same =
    sameVersion && strategy === "newer-wins" ? pages.imports.sameContent(String(current.id), imported) : undefined;
  const merged = mergedPage(row, { current, imported, body, named: names.take, same });
  const takes = adopted && strategy === "newer-wins";
  if (!takes && !same?.writes && equalRows("knowledge_pages", current, merged)) {
    if (same) pages.transfers.push(same.transfer);
    addPlan("knowledge_pages", row, identical ? "skip" : "keep");
    return;
  }
  if (strategy !== "newer-wins") {
    addPlan("knowledge_pages", row, "skip");
    return;
  }
  if (same) pages.transfers.push(same.transfer);
  if (takes) pages.transfers.push(pages.imports.adopted(imported));
  addPlan("knowledge_pages", merged, "update");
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

/** Two copies of one report are joined, whatever id the file gave it: only a change to the local row is written. */
function planSameReport(local: ProjectDataRow, row: ProjectDataRow, addPlan: AddPlan): void {
  const joined = joinReports(local, row);
  const changed = ["occurred_at", "reversed_at", "seen_json"].some(
    (column) => (local[column] ?? null) !== joined[column],
  );
  addPlan("knowledge_feedback", joined, changed ? "update" : "skip");
}

/** One row per pair, whichever ID it has (`linkDisposition`). */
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
  const standing = standingOf(String(row.vv ?? ""), String(stored.vv ?? ""));
  const disposition = linkDisposition(here, file, standing, strategy);
  if (disposition === "both_changed" || disposition === "order_unknown") {
    addPlan("session_links", row, "conflict", UNPROVED_REASONS[disposition], disposition);
  } else if (disposition === "newer") {
    addPlan("session_links", row, "conflict", NEWER_CONTENT_REASON, "newer_content");
  } else addPlan("session_links", row, disposition);
}

/** A file's link stands against the row its pair has here, whatever ID that has. O(log n) per link. */
function addPairLinks(db: DatabaseSync, links: readonly ProjectDataRow[], storedById: Map<string, ProjectDataRow>) {
  for (const { id, session_id, related_session_id } of links) {
    if (storedById.has(String(id))) continue;
    const paired = readVersionedPairLink(db, String(session_id), String(related_session_id));
    if (paired) storedById.set(String(id), paired);
  }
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

/** What decides a row that is here beside the row itself. */
interface RowRules {
  strategy: ProjectDataImportStrategy;
  addPlan: AddPlan;
  onConventionWithdrawn: (id: string, projectId: string) => void;
  releasedIds: ReadonlySet<string>;
  /** Whether the row stands where the file has it: its Session is the file's. */
  followsSession: boolean;
  /** The file's versions of each page. */
  pageVersions: ReadonlyMap<string, readonly ProjectDataRow[]>;
  pages: PagePlan;
  citations: readonly string[];
  corrections: () => ReadonlySet<string>;
  /** Whether the rules here masked text of the file's row, a drawing of its Session included. */
  masked: boolean;
  /** The drawings the Sessions were finalized with, which are part of what they say. */
  drawings: DiagramSets;
  /** Whether the row comes with its Session, whatever its own counts say. */
  taken: boolean;
  mergeRequest: RequestMerge;
}

/** Replaces the stored row by its newer copy, unless that would move the row or take the key of another. */
function planNewerRow(
  db: DatabaseSync,
  table: ProjectDataTable,
  { current, row, full }: Record<"current" | "row" | "full", ProjectDataRow>,
  { addPlan, onConventionWithdrawn, releasedIds }: RowRules,
): void {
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
}

/** The columns two copies of a row may differ in and still say the same. */
const sameContent = (
  table: VersionedTable,
  current: ProjectDataRow,
  full: ProjectDataRow,
  citations: readonly string[],
) =>
  sameStates(table, current, full) &&
  sameChoices(table, current, full) &&
  equalRows(table, current, full, [...uncomparedColumns(table), ...citations]);

/** Whether an import that settles two copies of a row makes a choice between them that no count tells yet. */
function countsChoice(
  table: ProjectDataTable,
  here: ProjectDataRow & { vv: string },
  row: ProjectDataRow & { vv: string },
): boolean {
  // A drawing goes with its Session, whose counts tell the choice.
  if (!isVersionedTable(table) || table === "session_diagrams") return false;
  const standing = standingOf(row.vv, here.vv);
  if (standing === "newer" || standing === "older") return false;
  if (table === "session_links") return !sameLink(linkRowOf(here), linkRowOf(row));
  return !sameContent(table, here, hydrateRow(row), []);
}

/** Reads one copy of an item with the status of the other. */
function takeStatus(from: ProjectDataRow, to: ProjectDataRow): void {
  for (const column of ["status", "updated_at", "retired_at"]) to[column] = from[column] ?? null;
}

/** Two copies that say the same are no question, whatever was counted: the row here takes the later times. */
function planSameContent(
  table: VersionedTable,
  current: ProjectDataRow,
  row: ProjectDataRow,
  { strategy, followsSession, citations, addPlan }: RowRules,
): void {
  const next = joinedAlike(table, current, row);
  // An item closed by leaving its list says so by both of its times, which therefore come from one copy.
  if (table === "outstanding_items" && laterTimestamp(current.updated_at, row.updated_at)) takeStatus(row, next);
  for (const column of [...citations, ...(followsSession ? PLACE_COLUMNS : [])]) next[column] = row[column] ?? null;
  const differs = Object.keys(next).some(
    (column) => column !== VERSION_COLUMN && !citations.includes(column) && next[column] !== current[column],
  );
  addPlan(table, next, differs && strategy === "newer-wins" ? "update" : "skip");
}

/** A row that several computers change stands by its counts alone (`verdictOf`), whatever its times say. */
function planVersionedRow(
  db: DatabaseSync,
  table: VersionedTable,
  current: ProjectDataRow,
  row: ProjectDataRow,
  rules: RowRules,
): void {
  if (table === "knowledge_pages") {
    planKnowledgePage(db, current, row, rules);
    return;
  }
  const full = hydrateRow(row);
  const drawnAlike = table !== "sessions" || rules.drawings.alike(String(row.id));
  if (drawnAlike && sameContent(table, current, full, rules.citations)) {
    planSameContent(table, current, full, rules);
    return;
  }
  const verdict = rules.taken ? { take: true as const } : verdictOf(row, current, rules);
  if (verdict.take) planNewerRow(db, table, { current, row, full }, rules);
  else if (!verdict.category) rules.addPlan(table, row, "keep");
  else if (DECIDED_BY_PERSON.has(verdict.category) && belongsToAnotherOwner(table, current, row)) {
    // Nobody can choose the file's copy, so it is no question.
    rules.addPlan(table, row, "conflict", OTHER_OWNER_REASON, "dependency");
  } else rules.addPlan(table, row, "conflict", verdict.reason, verdict.category);
}

function planExistingRow(
  db: DatabaseSync,
  table: ProjectDataTable,
  current: ProjectDataRow,
  row: ProjectDataRow,
  given: RowRules,
): void {
  const rules = { ...given, addPlan: namingCorrectionNotTaken(table, current, row, given.addPlan, given.corrections) };
  const { addPlan } = rules;
  if (isVersionedTable(table)) {
    planVersionedRow(db, table, current, row, rules);
    return;
  }
  if (equalRows(table, current, row)) {
    addPlan(table, row, "skip");
    return;
  }
  const full = hydrateRow(row);
  if (onlyPathsDiffer(table, current, full)) {
    addPlan(table, row, "conflict", "只有路徑不同；請確認路徑前綴轉換。", "path");
    return;
  }
  // The larger copy of a request or of its row is the answer under either strategy, so it is never a conflict.
  const merged = given.mergeRequest(table, current, full);
  if (merged === "keep") addPlan(table, row, "keep");
  else if (merged) planNewerRow(db, table, { current, row, full }, rules);
  else addPlan(table, row, "conflict", CONTENT_DIFFERS_REASON, "content");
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
function normalizeLegacyCleanupRows(tables: FileRows): void {
  tables.outstanding_cleanup_requests = tables.outstanding_cleanup_requests.map((row) =>
    row.status === "awaiting_review"
      ? { ...row, status: "completed", completed_at: row.completed_at ?? row.requested_at ?? null }
      : row,
  );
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

/** The Knowledge a row is, or is the history of. */
function knowledgeItemOf(table: ProjectDataTable, row: ProjectDataRow): string | undefined {
  if (table === "knowledge") return String(row.id);
  if (table === "knowledge_audit" || table === "knowledge_feedback") return String(row.knowledge_id);
  return undefined;
}

/** The verdict on a row of a held group of rules, which the import leaves out whole; undefined for any other row. */
function heldVerdict(
  table: ProjectDataTable,
  row: ProjectDataRow,
  current: ProjectDataRow | undefined,
  columns: readonly string[],
  held: ReadonlySet<string>,
): [PlannedRow["disposition"], string?, ProjectDataImportConflictCategory?] | undefined {
  const item = knowledgeItemOf(table, row);
  if (item === undefined || !held.has(item)) return undefined;
  if (table === "knowledge") return ["conflict", OPPOSED_REASON, "content"];
  // Not available to the rows that cite it unless it is stored: a new row of a held group is never written.
  if (!current) return ["conflict", UNAVAILABLE_KNOWLEDGE_REASON, "dependency"];
  return [equalRows(table, current, row, columns) ? "skip" : "keep"];
}

/** A row that differs only in a write-once reference it lacks here takes it, under either strategy. */
function takingReferences(current: ProjectDataRow | undefined, columns: readonly string[], addPlan: AddPlan): AddPlan {
  if (!current || columns.length === 0) return addPlan;
  return (table, row, disposition, reason, category) => {
    if (disposition !== "skip" || columns.every((column) => (current[column] ?? null) === (row[column] ?? null))) {
      addPlan(table, row, disposition, reason, category);
      return;
    }
    const filled: ProjectDataRow = { ...current, ...(row.vv === undefined ? {} : { vv: row.vv }) };
    for (const column of columns) filled[column] = row[column] ?? null;
    addPlan(table, filled, "update");
  };
}

/** Whether a row is of a table whose changes are counted. */
const hasVersion = (row: ProjectDataRow): row is ProjectDataRow & { vv: string } => typeof row.vv === "string";

const hasMark = (row: ProjectDataRow | undefined): boolean =>
  typeof row?.convention_confirmed_at === "string" && row.convention_confirmed_at !== "";

/** A file's rows as the planner reads them, with what the steps before it took out or changed. */
interface FileContents {
  rows: FileRows;
  /** The file's projects before the rows deleted here were taken out. */
  projects: readonly ProjectDataRow[];
  sourceRootPaths: ReadonlyMap<string, string>;
  missingParents: readonly MissingParentRow[];
  blocked: readonly BlockedRow[];
  takenBack: ReadonlySet<string>;
  deletedHere: ReadonlySet<string>;
  /** Per Knowledge item, the columns whose citation the rule for foreign Sessions removed. */
  citationsEmptied: ReadonlyMap<string, readonly string[]>;
  remappedPaths: ProjectDataImportPreview["remappedPaths"];
  /** Fills what an older file leaves out of a row, from the file's own history. */
  fillDerived: (table: ProjectDataTable, row: ProjectDataRow) => void;
  /** Whether the rules here masked text of a row, a drawing its Session was finalized with included. */
  isMasked: (table: ProjectDataTable, row: ProjectDataRow) => boolean;
}

/** One row of the file with what it stands against here. */
interface FileEntry {
  table: ProjectDataTable;
  row: ProjectDataRow;
  /** The row here, read in the place both sides take; undefined when there is none. */
  current: ProjectDataRow | undefined;
  stored: ProjectDataRow | undefined;
  /** A local decision that stays listed and moves. */
  moved: boolean;
  writeOnce: readonly string[];
  dependencyError: string | undefined;
  /** `addPlan`, except that a row differing only in a write-once reference it lacks here takes it. */
  plan: AddPlan;
}

const NOT_IMPORTED_SESSION_REASON = "所屬的工作紀錄沒有匯入。";

function fileContents(db: DatabaseSync, { input, rewritten }: ValidatedProjectDataImport): FileContents {
  const { tables: rows, missingParents } = bundleForScope(db, input.bundle, input.projectId);
  const sourceRootPaths = new Map(rows.projects.map((project) => [String(project.id), String(project.root_path)]));
  // Before anything is planned, digested or written from a Session row.
  if (input.bundle.schemaVersion < CONTENT_TIME_SCHEMA_VERSION)
    rows.sessions = rows.sessions.map((row) => ({
      ...row,
      content_updated_at: null,
    }));
  normalizeLegacyCleanupRows(rows);
  completeFileRequests(rows);
  // After the completions: an open request whose items are all concluded is a finished one, not work elsewhere.
  projectFileRequests(rows);
  rows.knowledge_pages = normalizePagePositions(rows.knowledge_pages);
  // A file of 1.4 through 1.7.x keeps what migration 61 removes on upgrade, so the file's rows lose it by the same query,
  // judged by the file's own Sessions. A Session this database gives another project is a clash, refused below.
  // A file with the deletion record's version keeps the Session an item came from after its deletion, on purpose; a
  // confirmation goes with its Session, so no version keeps one of a Session that is not there.
  const citationsEmptied = new Map(
    (input.bundle.schemaVersion >= DELETION_RECORD_VERSION
      ? clearFileForeignConfirmations(rows.knowledge, input.bundle.tables.sessions)
      : clearFileForeignSessionCitations(db, rows.knowledge, input.bundle.tables.sessions)
    ).map(({ item, emptied }) => [String(item.id), emptied]),
  );
  const projects = rows.projects;
  const { blocked, takenBack } = takeBlockedRows(db, rows, input.takeBack);
  const deletedHere = projectsDeletedHere(blocked);
  dropDeletedConfirmations(rows, blocked);
  // After the citations of deleted and foreign Sessions are gone, so no report is made from one.
  convertFileReports(rows, hydrateRow);
  dropDeletedSeen(db, rows.knowledge_feedback);
  const remappedPaths = applyPathRemaps(rows, input.remap ?? []);
  // A repository link from another machine is kept only if it is still a safe https URL.
  for (const row of rows.projects) {
    if (typeof row.repository_url === "string" && !isSafeRepositoryUrl(row.repository_url)) {
      row.repository_url = null;
    }
  }
  const voidEvents = latestEvidenceVoidEvents(input.bundle.tables.void_audit);
  const overturns = latestOverturns(input.bundle.tables.agent_review_request_items);
  const fillDerived = (table: ProjectDataTable, row: ProjectDataRow) => {
    fillStateChangedAt(table, row, voidEvents);
    fillOverturnedTime(table, row, overturns);
    fillDecidedAt(table, row);
  };
  for (const table of ["evidence", "session_diagrams", "session_decisions", "knowledge_candidates"] as const) {
    for (const row of rows[table]) fillDerived(table, row);
  }
  rows.session_links = settleLinks(
    rows.session_links.map((row) => ({ ...linkRowOf(row), ...(hasVersion(row) ? { vv: row.vv } : {}) })),
  );
  const isMasked = maskedRowsOf(input.bundle.tables, (table, row) => rewritten.masked.has(rowKey(table, row)));
  // Last, when each row is as its computer has it after the upgrade.
  countFileRows(rows, input.bundle.tables, isMasked);
  return {
    rows,
    projects,
    sourceRootPaths,
    missingParents,
    blocked,
    takenBack,
    deletedHere,
    citationsEmptied,
    remappedPaths,
    fillDerived,
    isMasked,
  };
}

function perTable<Value>(value: (table: ProjectDataTable) => Value): Record<ProjectDataTable, Value> {
  return Object.fromEntries(PROJECT_DATA_TABLES.map((table) => [table, value(table)])) as Record<
    ProjectDataTable,
    Value
  >;
}

/** The live conventions each project has here. */
function liveConventionCounts(db: DatabaseSync): Map<string, number> {
  const counts = db
    .prepare(
      `SELECT project_id, COUNT(*) AS total FROM knowledge WHERE convention_confirmed_at IS NOT NULL AND convention_confirmed_at <> '' AND status = 'active' AND NOT ${IN_DOUBT_SQL("knowledge")} GROUP BY project_id`,
    )
    .all() as Array<{ project_id: string; total: number }>;
  return new Map(counts.map((entry) => [entry.project_id, entry.total]));
}

/** Plans one file against this database: every row's disposition first, then what the import's tail does. */
class ImportPlanner {
  private readonly strategy: ProjectDataImportStrategy;
  private readonly file: FileContents;
  private readonly rows = emptyTables<PlannedRow>();
  private readonly reported: Array<{ table: ProjectDataTable; entry: PlannedRow }> = [];
  private readonly conflictIds = perTable(() => new Set<string>());
  private readonly plannedUniqueKeys = perTable(() => new Set<string>());
  private readonly existingIds: Record<ProjectDataTable, Set<string>>;
  private readonly existingRowsById: Record<ProjectDataTable, Map<string, ProjectDataRow>>;
  private readonly mergeRequest: RequestMerge;
  private readonly projectIds = new Map<string, string>();
  private readonly parents: ImportParents;
  private readonly pages: PagePlan;
  private readonly pageVersions: ReadonlyMap<string, readonly ProjectDataRow[]>;

  private readonly plannedProjectsByRoot = new Map<string, { rootPath: string; projectId: string }>();
  private readonly plannedProjectIds = new Set<string>();
  private readonly selectedProjects: ProjectDataImportPreview["selectedProjects"] = [];
  private readonly autoRemaps: ProjectDataAutoRemap[] = [];

  private readonly conventionCounts: Map<string, number>;
  private readonly conventionsWithdrawn: string[] = [];
  private readonly pendingConventionAdds: Array<{ row: ProjectDataRow; projectId: string }> = [];

  private readonly joinedVersions = perTable(() => new Map<string, string>());

  private decisionSets = emptyDecisionSets();
  private readonly drawings: DiagramSets;
  private diagramSets = NO_DIAGRAM_SETS;
  private itemSets = emptyItemSets();
  /** Local rows of the table being planned that give their place up. */
  private released = NO_IDS;

  private author: string | undefined;
  private fileCorrections: ReadonlySet<string> | undefined;
  private decisionsHere: ReadonlyMap<string, readonly ProjectDataRow[]> | undefined;
  private decisionsInFile: ReadonlyMap<string, ProjectDataRow> | undefined;
  private writtenSessions: ReadonlyMap<string, ProjectDataRow> | undefined;

  /** `held` are the items of the groups this plan leaves as they are here, with their history (`importForks`). */
  public constructor(
    private readonly db: DatabaseSync,
    private readonly validated: ValidatedProjectDataImport,
    private readonly held: ReadonlySet<string>,
    /** Sessions left as they are here, with why a part the file has of theirs is not taken in (`cutSessions`). */
    private readonly heldSessions: ReadonlyMap<string, string>,
  ) {
    const { input } = validated;
    this.strategy = input.strategy ?? "merge";
    this.file = fileContents(db, validated);
    this.existingIds = perTable((table) => getRows(db, table));
    this.existingRowsById = perTable((table) => storedRowsById(db, table, this.file.rows[table]));
    addPairLinks(db, this.file.rows.session_links, this.existingRowsById.session_links);
    this.drawings = new DiagramSets(db, this.file.rows.sessions, this.file.rows.session_diagrams, {
      partsOf: filePartsOf(input.bundle.tables),
      decisionsOf: (sessionId) => this.decisionsAfter(sessionId),
      asImported: (row) => importedForm("session_diagrams", row).row,
    });
    this.mergeRequest = requestMerge(this.existingRowsById, this.file.rows);
    this.parents = new ImportParents(db, this.file.rows, this.projectIds);
    this.conventionCounts = liveConventionCounts(db);
    this.pageVersions = rowsBy(this.file.rows.knowledge_page_versions, "page_id");
    // The rows of the two tables a page is judged by are all planned before the pages (`TABLE_ORDER`).
    this.pages = {
      imports: new PageImport(db, this.rows.sessions, this.rows.session_links, input.bundle.schemaVersion, (row) =>
        sessionContentDiffers(db, row),
      ),
      transfers: [],
    };
  }

  public plan(): TransferPlan {
    for (const { table, row, by } of this.file.blocked) {
      this.addPlan(table, row, "conflict", DELETED_REASONS[by.tbl] ?? DELETED_REASON, "deleted");
    }
    this.planProjects();
    for (const table of TABLE_ORDER) if (table !== "projects") this.planTable(table);
    // Each plan holds more Sessions than the one before, and a held one is not written, so this ends.
    const cut = this.cutSessions();
    if (cut.length > 0) return makePlan(this.db, this.validated, this.held, new Map([...this.heldSessions, ...cut]));

    // Before the convention limit: a mark the tail withdraws gives its place back, or takes none.
    const tail = planKnowledgeTail(this.db, this.rows, this.existingRowsById.knowledge, this.held.size === 0);
    // The groups are apart, so leaving these out opposes no other: the second plan is the last.
    if (tail.held.size > 0) return makePlan(this.db, this.validated, tail.held, this.heldSessions);
    this.limitConventions(tail.effects);
    this.planMissingParents();
    for (const entry of this.rows.knowledge) {
      if (entry.disposition !== "conflict" || !NON_BLOCKING_CONFLICTS.has(entry.category!)) continue;
      if (tail.forks.has(String(entry.row.id))) entry.reason = `${entry.reason}${FORK_REASON}`;
    }
    return this.finished(tail);
  }

  private readonly addPlan = (
    table: ProjectDataTable,
    row: ProjectDataRow,
    disposition: PlannedRow["disposition"],
    reason?: string,
    category: ProjectDataImportConflictCategory = "dependency",
  ): void => {
    const entry: PlannedRow =
      disposition === "conflict" ? { row, disposition, reason, category } : { row, disposition };
    this.rows[table].push(entry);
    this.settleVersion(table, entry);
    if (disposition === "conflict") {
      if (DECIDED_BY_PERSON.has(category)) entry.newer = laterSide(table, row, this.stored(table, row));
      this.reported.push({ table, entry });
      // A page whose content conflicts keeps blocking its versions, so history never runs ahead of the page.
      if (!NON_BLOCKING_CONFLICTS.has(category) || table === "knowledge_pages") {
        this.conflictIds[table].add(String(row.id));
      }
    } else if (disposition === "add" || disposition === "update") {
      this.parents.write(table, row);
      // Only a row the import writes takes its keys; the database holds those of the rows it leaves.
      for (const key of plannedUniqueKeysForRow(table, row)) {
        this.plannedUniqueKeys[table].add(key);
      }
    }
  };

  /**
   * What a row that both sides hold counts once the file is merged: every change either side has seen, and one more
   * where neither copy was made knowing the other and one was chosen (`countsChoice`). A row the rules here masked is
   * no computer's version, so it adds nothing to the one here.
   */
  private settleVersion(table: ProjectDataTable, { row, disposition }: PlannedRow): void {
    const here = this.stored(table, row);
    // A link kept by its rule rather than by the counts has answered the file's copy too.
    const settled =
      disposition === "update" || disposition === "skip" || (disposition === "keep" && table === "session_links");
    if (!settled || !here || !hasVersion(here) || !hasVersion(row)) return;
    const joined = this.file.isMasked(table, row) ? here.vv : joinVersions(here.vv, row.vv);
    const version = countsChoice(table, here, row) ? this.countedHere(joined) : joined;
    if (disposition === "update") row.vv = version;
    else if (version !== here.vv) this.joinedVersions[table].set(String(here.id), version);
  }

  private stored(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow | undefined {
    return this.existingRowsById[table].get(String(row.id));
  }

  private countedHere(version: string): string {
    this.author ??= readVersionAuthor(this.db);
    return countedVersion(version, this.author);
  }

  private planProjects(): void {
    const existing = this.db.prepare("SELECT id, root_path FROM projects ORDER BY id").all() as Array<{
      id: string;
      root_path: string;
    }>;
    const byId = new Map(existing.map((project) => [project.id, project]));
    const byRoot = new Map<string, (typeof existing)[number]>();
    for (const project of existing) {
      const rootKey = projectRootKey(project.root_path);
      if (!byRoot.has(rootKey)) byRoot.set(rootKey, project);
    }
    const deleted = new Set(
      this.file.blocked.flatMap(({ table, row }) => (table === "projects" ? [String(row.id)] : [])),
    );
    for (const original of this.file.projects) {
      const row = { ...original };
      const id = String(row.id);
      const rootPath = String(row.root_path);
      const selected: SelectedProject = {
        id,
        name: String(row.name),
        sourceRootPath: this.file.sourceRootPaths.get(id) ?? rootPath,
        rootPath,
        ...(this.file.deletedHere.has(id) ? { deletedHere: true as const } : {}),
      };
      if (deleted.has(id)) this.selectedProjects.push({ ...selected, resolution: "conflict" });
      else this.planProject(row, selected, { byId: byId.get(id), byRoot: byRoot.get(rootKeyOf(rootPath)) });
    }
  }

  private planProject(
    row: ProjectDataRow,
    selected: SelectedProject,
    here: Record<"byId" | "byRoot", { id: string; root_path: string } | undefined>,
  ): void {
    const { id, rootPath } = selected;
    const rootKey = rootKeyOf(rootPath);
    const matched = here.byRoot?.id ?? this.plannedProjectsByRoot.get(rootKey)?.projectId;
    // Before the branch for the same ID: that one keeps this database's row, which here holds nothing of the project.
    if (here.byId?.root_path === MISSING_PROJECT_ROOT + id && !isMissingProjectRoot(rootPath)) {
      this.planPlaceholder(row, selected, { rootKey, rootTaken: matched !== undefined });
    } else if (here.byId) {
      this.planSameProject(row, selected, here.byId.root_path);
    } else if (matched !== undefined) {
      this.projectIds.set(id, matched);
      this.existingIds.projects.add(matched);
      this.addPlan("projects", row, "skip");
      this.selectedProjects.push({ ...selected, resolution: here.byRoot ? "existing" : "new" });
    } else if (this.plannedProjectIds.has(id)) {
      this.addPlan("projects", row, "conflict", "匯入檔中有重複的專案 ID。", "unique");
      this.selectedProjects.push({ ...selected, resolution: "conflict" });
    } else {
      this.projectIds.set(id, id);
      row.status = "paused";
      row.root_path = storedProjectRoot(rootPath);
      this.plannedProjectsByRoot.set(rootKey, { rootPath, projectId: id });
      this.plannedProjectIds.add(id);
      this.existingIds.projects.add(id);
      this.addPlan("projects", row, "add");
      this.selectedProjects.push({ ...selected, resolution: "new" });
    }
  }

  /** The same project ID is the same project: its data follows the root this machine already uses. */
  private planSameProject(row: ProjectDataRow, selected: SelectedProject, localRoot: string): void {
    const { id, rootPath } = selected;
    let effectiveRoot = rootPath;
    if (!equalProjectRoot(localRoot, rootPath)) {
      const ownSnapshots = this.file.rows.raw_snapshots.filter((snapshot) => snapshot.project_id === id);
      const snapshots = moveSnapshotPaths(ownSnapshots, { from: rootPath, to: localRoot });
      effectiveRoot = localRoot;
      row.root_path = effectiveRoot;
      this.autoRemaps.push({ projectId: id, from: rootPath, to: effectiveRoot, snapshots });
    }
    this.projectIds.set(id, id);
    this.existingIds.projects.add(id);
    this.addPlan("projects", row, "skip");
    this.selectedProjects.push({ ...selected, rootPath: effectiveRoot, resolution: "existing" });
  }

  /** Plans the project a placeholder here stands for: the placeholder's row takes the values the file has. */
  private planPlaceholder(
    row: ProjectDataRow,
    selected: SelectedProject,
    { rootKey, rootTaken }: { rootKey: string; rootTaken: boolean },
  ): void {
    const { id } = selected;
    const local = this.existingRowsById.projects.get(id)!;
    const completed = completedPlaceholder(local, hydrateRow(row), rootTaken);
    const rootPath = String(completed.root_path);
    this.projectIds.set(id, id);
    if (!isMissingProjectRoot(rootPath)) {
      this.plannedProjectsByRoot.set(rootKey, { rootPath, projectId: id });
    }
    const changed = projectDataExportTableColumns.projects.some((column) => completed[column] !== local[column]);
    this.addPlan("projects", completed, changed ? "update" : "skip");
    this.selectedProjects.push({ ...selected, name: String(completed.name), rootPath, resolution: "existing" });
  }

  private readonly available = (table: ProjectDataTable, id: string): boolean =>
    this.existingIds[table].has(id) && !this.conflictIds[table].has(id);

  /** Why a row cannot be written for a row it belongs to or names; gives it the project it has here. */
  private issueOf(table: ProjectDataTable, row: ProjectDataRow): string | undefined {
    if (typeof row.project_id === "string") {
      const projectId = this.projectIds.get(row.project_id);
      if (!projectId || !this.available("projects", projectId)) return "所屬專案發生衝突或不存在。";
      row.project_id = projectId;
    }
    return parentIssue(table, row, this.parents, this.available);
  }

  private planTable(table: ProjectDataTable): void {
    this.planSets(table);
    const fileRows = this.file.rows[table];
    for (const row of table === "knowledge" ? orderKnowledgeRows(fileRows) : fileRows) {
      this.planRow(this.entryOf(table, row));
    }
    if (table === "session_decisions") this.settleOrigins();
  }

  /**
   * The Sessions the import would write without one of the drawings, decisions or items the file has for them, with why
   * it is refused. Their counts would say that this computer has seen what was refused.
   */
  private cutSessions(): Array<[string, string]> {
    const { file, rows } = this;
    const inFile = new Map(file.rows.sessions.map((row) => [String(row.id), String(row.idempotency_key)]));
    const cut = new Map<string, string>();
    // A part may name no Session of the file: a drawing has the key of its finalize, an item leaves a place to fill.
    const [keys, words] = [new Map<string, string>(), new Map<unknown, string>()];
    for (const { table, row, reason } of this.refusedParts()) {
      const owner = String(row[table === "outstanding_items" ? "source_session_id" : "session_id"]);
      if (inFile.has(owner)) cut.set(owner, reason);
      else if (table === "session_diagrams") keys.set(String(row.idempotency_key), reason);
      else if (table === "outstanding_items") words.set(hydrateRow(row).text, reason);
    }
    for (const { row } of this.itemSets.create) {
      const reason = words.get(row.text);
      if (reason !== undefined) cut.set(String(row.source_session_id), reason);
    }
    for (const [id, madeUnder] of keys.size > 0 ? inFile : []) {
      const key = finalizeDiagramKeys(madeUnder).find((place) => keys.has(place));
      if (key !== undefined) cut.set(id, keys.get(key)!);
    }
    const written = new Set(
      rows.sessions.flatMap(({ row, disposition }) =>
        disposition === "add" || disposition === "update" ? [String(row.id)] : [],
      ),
    );
    return [...cut].filter(([id]) => written.has(id));
  }

  /** What the file has of a Session and the import refuses, but for what was deleted here with its own Session. */
  private refusedParts(): MissingParentRow[] {
    const tables = ["session_diagrams", "session_decisions", "outstanding_items"] as const;
    return [
      ...this.file.missingParents.filter(({ table }) => tables.some((part) => part === table)),
      ...tables.flatMap((table) =>
        this.rows[table].flatMap(({ row, disposition, category, reason }) =>
          disposition === "conflict" && category !== "deleted" && !NON_BLOCKING_CONFLICTS.has(category!)
            ? [{ table, row, reason: reason ?? "" }]
            : [],
        ),
      ),
    ];
  }

  private localDecisions(): ReadonlyMap<string, readonly ProjectDataRow[]> {
    this.decisionsHere ??= rowsBy(
      this.db
        .prepare(
          `SELECT id, session_id, position, origin, retired_at, vv FROM session_decisions
            WHERE session_id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(this.file.rows.sessions.map(({ id }) => id))) as ProjectDataRow[],
      "session_id",
    );
    return this.decisionsHere;
  }

  /** The decisions of a Session here, each made by whom the file says where its copy is newer (`verdictOf`). */
  private decisionsAfter(sessionId: string): ProjectDataRow[] {
    const inFile = (this.decisionsInFile ??= new Map(
      this.file.rows.session_decisions.map((row) => [String(row.id), row]),
    ));
    return (this.localDecisions().get(sessionId) ?? []).map((here) => {
      const row = inFile.get(String(here.id));
      const taken =
        row &&
        this.strategy === "newer-wins" &&
        !this.file.isMasked("session_decisions", row) &&
        standingOf(String(row.vv), String(here.vv)) === "newer";
      return taken ? { ...here, origin: row.origin! } : here;
    });
  }

  /**
   * Who made the decisions a Session lists is part of what it says, and each decision is merged by its own counts. Where
   * that leaves another list than the Session has that stays or comes, the Session was changed here once more.
   */
  private settleOrigins(): void {
    const { rows, file, decisionSets } = this;
    const writes = ({ disposition }: PlannedRow) => disposition === "add" || disposition === "update";
    const written = rowsBy(
      rows.session_decisions.filter(writes).map(({ row }) => row),
      "session_id",
    );
    const inFile = rowsBy(file.rows.session_decisions, "session_id");
    const removed = new Set(decisionSets.removeIds);
    for (const { row: session, disposition } of rows.sessions) {
      const id = String(session.id);
      const [stored, comes] = [this.stored("sessions", session), written.get(id) ?? []];
      const local = this.localDecisions().get(id) ?? [];
      if (!stored || !hasVersion(stored) || local.length + comes.length === 0) continue;
      const taken = disposition === "update";
      const after = new Map(
        [...local, ...comes]
          .filter((row) => !removed.has(String(row.id)))
          .map((row) => {
            const place = decisionSets.place.get(String(row.id));
            return [String(row.id), place ? { ...row, position: place.position, retired_at: place.retiredAt } : row];
          }),
      );
      const expected = listedOrigins(taken ? (inFile.get(id) ?? []) : local);
      if (JSON.stringify(listedOrigins([...after.values()])) === JSON.stringify(expected)) continue;
      if (taken) session.vv = this.countedHere(String(session.vv));
      else this.joinedVersions.sessions.set(id, this.countedHere(this.joinedVersions.sessions.get(id) ?? stored.vv));
    }
  }

  /** The rows that stand for a list or set of their Session are placed together before any is planned by itself. */
  private planSets(table: ProjectDataTable): void {
    const { db, rows, validated } = this;
    const fileRows = this.file.rows;
    const issueOf = (row: ProjectDataRow) => this.issueOf(table, row);
    if (table === "session_decisions") {
      this.decisionSets = planDecisionSets(db, fileRows[table], rows.sessions, validated.rewritten.lists, issueOf);
      this.released = this.decisionSets.released;
    } else if (table === "session_diagrams") {
      this.diagramSets = this.drawings.plan(rows.sessions, issueOf);
      this.released = this.diagramSets.removed;
    } else if (table === "outstanding_items") {
      this.itemSets = planItemSets(db, fileRows[table], rows.sessions, validated.rewritten.lists, issueOf);
      const { create } = this.itemSets;
      fileRows.outstanding_items = [...fileRows.outstanding_items, ...create.map((item) => item.row)];
      fileRows.outstanding_item_events = [...fileRows.outstanding_item_events, ...create.map((item) => item.event)];
    }
  }

  /** Where the set of its Session puts a row, and when the file's copy left, where that is another time. */
  private placementOf(table: ProjectDataTable, id: string): { here?: Placement; inFile?: Placement } {
    if (table === "session_decisions") {
      const place = this.decisionSets.place.get(id);
      return { here: place, inFile: place };
    }
    if (table !== "outstanding_items") return {};
    const here = this.itemSets.place.get(id);
    const retiredAt = this.itemSets.leftInFile.get(id);
    return { here, inFile: here && retiredAt ? { ...here, retiredAt } : here };
  }

  private entryOf(table: ProjectDataTable, sourceRow: ProjectDataRow): FileEntry {
    const { here, inFile } = this.placementOf(table, String(sourceRow.id));
    const row = inFile ? placedRow(hydrateRow(sourceRow), inFile) : { ...sourceRow };
    const dependencyError = this.issueOf(table, row);
    const stored = this.existingRowsById[table].get(String(row.id));
    keepKeyHere(row, stored);
    // Both sides of an item take its place; each copy that left keeps the time it left (`settleShared`).
    const current = stored && here ? placedRow(stored, here) : stored;
    // A local decision that stays listed and moves is written even where the two copies now agree.
    const moved =
      table === "session_decisions" &&
      here?.retiredAt === null &&
      stored !== undefined &&
      (stored.position !== here.position || stored.retired_at !== null || stored.text !== here.text);
    const writeOnce = writeOnceColumns(table);
    for (const column of writeOnce) row[column] ??= current?.[column] ?? null;
    return {
      table,
      row,
      current,
      stored,
      moved,
      writeOnce,
      dependencyError,
      plan: takingReferences(current, writeOnce, this.addPlan),
    };
  }

  private planRow(entry: FileEntry): void {
    const { table, row, current, writeOnce, dependencyError, plan } = entry;
    // A Session the import cannot write keeps its items as they are.
    if (table === "outstanding_items" && this.itemSets.unplanned.has(String(row.source_session_id))) {
      if (current) plan(table, row, equalRows(table, current, row, writeOnce) ? "skip" : "keep");
      else plan(table, row, "conflict", dependencyError ?? NOT_IMPORTED_SESSION_REASON, "dependency");
      return;
    }
    if (this.decisionSets.keepIds.has(String(row.id)) || this.diagramSets.keepIds.has(String(row.id))) {
      plan(table, row, "keep");
      return;
    }
    const partRefused = table === "sessions" ? this.heldSessions.get(String(row.id)) : undefined;
    if (partRefused !== undefined) {
      plan(table, row, "conflict", `${PART_REFUSED_REASON}${partRefused}`, "dependency");
      return;
    }
    const leftOut = heldVerdict(table, row, current, writeOnce, this.held);
    if (leftOut) plan(table, row, ...leftOut);
    else if (dependencyError) {
      if (current && equalRows(table, current, row, writeOnce)) plan(table, row, "skip");
      else plan(table, row, "conflict", dependencyError, "dependency");
    } else this.planWritable(entry);
  }

  private planWritable(entry: FileEntry): void {
    const { table, row, current } = entry;
    if (table === "knowledge_feedback") {
      const full = hydrateRow(row);
      const local = current ? (sameReportRow(current, full) ? current : undefined) : storedSameReport(this.db, full);
      if (local) {
        planSameReport(local, full, this.addPlan);
        return;
      }
    }
    if (!current) this.planNew(table, row);
    else if (table === "session_links") planLink(current, row, this.strategy, this.addPlan);
    else this.planStored(entry, current);
  }

  private planStored({ table, row, stored, moved, writeOnce, plan }: FileEntry, current: ProjectDataRow): void {
    const id = String(row.id);
    // A copy closed by leaving a list that lost has no say: both sides are read with the other copy's status.
    const overruled = table === "outstanding_items" ? this.itemSets.overruled.get(id) : undefined;
    const read: ProjectDataRow = { ...current };
    if (overruled !== undefined) takeStatus(...(overruled ? ([row, read] as const) : ([read, row] as const)));
    // Two copies of one write can record different leaving times: the local one then changes with nothing taken.
    const restamped = typeof read.retired_at === "string" && typeof stored?.retired_at === "string";
    const changed = moved || overruled === true || (restamped && stored.retired_at !== read.retired_at);
    planExistingRow(this.db, table, read, row, {
      strategy: this.strategy,
      addPlan: (rowTable, plannedRow, disposition, reason, category) => {
        // Alike after the above, yet one side of what was compared is not what is stored or what was sent.
        const unwritten = changed ? "update" : overruled === false ? "keep" : "skip";
        plan(rowTable, plannedRow, disposition === "skip" ? unwritten : disposition, reason, category);
      },
      onConventionWithdrawn: (itemId, projectId) => {
        this.conventionsWithdrawn.push(itemId);
        const taken = this.conventionCounts.get(projectId) ?? 0;
        if (taken > 0) this.conventionCounts.set(projectId, taken - 1);
      },
      releasedIds: this.released,
      followsSession: table === "session_decisions" && this.decisionSets.followUpdateIds.has(id),
      pageVersions: this.pageVersions,
      pages: this.pages,
      citations: writeOnce,
      corrections: () => (this.fileCorrections ??= correctionsInFile(this.validated.input.bundle.tables.work_events)),
      masked: this.file.isMasked(table, row),
      drawings: this.drawings,
      taken: this.diagramSets.taken.has(id),
      mergeRequest: this.mergeRequest,
    });
  }

  private planNew(table: ProjectDataTable, row: ProjectDataRow): void {
    const taken = giveKey(table, row, (keyed) =>
      takenValueReason(this.db, table, keyed, this.plannedUniqueKeys[table], this.released),
    );
    if (taken) {
      this.addPlan(table, row, "conflict", taken, "unique");
      return;
    }
    this.existingIds[table].add(String(row.id));
    if (table === "knowledge") this.planNewConvention(row);
    // A file made while the record was in progress must not give a finished one its identity back (#706 A4 N2).
    if (table === "work_events" && isLocalFactEvent(hydrateRow(row)) && this.leavesInProgress(String(row.session_id))) {
      this.addPlan(table, row, "skip");
      return;
    }
    if (table === "knowledge_pages") this.pages.transfers.push(this.pages.imports.adopted(row));
    this.addPlan(table, row, "add");
  }

  private planNewConvention(row: ProjectDataRow): void {
    if (row.convention_confirmed_at === null || row.convention_confirmed_at === undefined) return;
    if (!hasMark(row)) {
      row.convention_confirmed_at = null;
    } else if (hydrateRow(row).status !== "active") {
      withdrawImportedConvention(row, "archived");
      this.conventionsWithdrawn.push(String(row.id));
    } else {
      const projectId = String(row.project_id);
      this.pendingConventionAdds.push({ row, projectId: this.projectIds.get(projectId) ?? projectId });
    }
  }

  /** Whether the Session as the import leaves it (the file's row where it is written, else the one here) is finished. */
  private leavesInProgress(sessionId: string): boolean {
    this.writtenSessions ??= new Map(
      this.rows.sessions.flatMap(({ row, disposition }) =>
        disposition === "add" || disposition === "update" ? [[String(row.id), row]] : [],
      ),
    );
    const session =
      this.writtenSessions.get(sessionId) ??
      this.existingRowsById.sessions.get(sessionId) ??
      rowsByIds(this.db, "sessions", "id", [sessionId])[0];
    return session !== undefined && !isInProgressRow(hydrateRow(session));
  }

  /** The marks the tail withdraws give their places back; the file's then take what is left, oldest first. */
  private limitConventions(effects: KnowledgeTail["effects"]): void {
    const { conventionCounts, conventionsWithdrawn } = this;
    const takesNoPlace = new Set<string>();
    for (const effect of effects) {
      if (effect.archived || effect.conventionWithdrawn) takesNoPlace.add(effect.id);
      if (!effect.conventionWithdrawn) continue;
      conventionsWithdrawn.push(effect.id);
      if (effect.releases !== undefined) {
        conventionCounts.set(effect.releases, conventionCounts.get(effect.releases)! - 1);
      }
    }
    this.pendingConventionAdds.sort(
      (left, right) =>
        String(left.row.convention_confirmed_at).localeCompare(String(right.row.convention_confirmed_at)) ||
        String(left.row.id).localeCompare(String(right.row.id)),
    );
    for (const { row, projectId } of this.pendingConventionAdds) {
      if (takesNoPlace.has(String(row.id))) continue;
      const taken = conventionCounts.get(projectId) ?? 0;
      if (taken >= KNOWLEDGE_CONVENTION_LIMIT) {
        withdrawImportedConvention(row, "import_cap");
        conventionsWithdrawn.push(String(row.id));
      } else {
        conventionCounts.set(projectId, taken + 1);
      }
    }
  }

  private planMissingParents(): void {
    const byTable = new Map<ProjectDataTable, MissingParentRow[]>();
    for (const missing of this.file.missingParents) {
      const list = byTable.get(missing.table);
      if (list) list.push(missing);
      else byTable.set(missing.table, [missing]);
    }
    for (const [table, entries] of byTable) {
      const localRows = storedRowsById(
        this.db,
        table,
        entries.map(({ row }) => row),
      );
      for (const { row, reason } of entries) {
        const current = localRows.get(String(row.id));
        const comparable = { ...row };
        keepKeyHere(comparable, current);
        this.file.fillDerived(table, comparable);
        const alike = current && equalRows(table, current, comparable, writeOnceColumns(table));
        if (alike) this.addPlan(table, row, "skip");
        else this.addPlan(table, row, "conflict", reason, "missing_parent");
      }
    }
  }

  private finished(tail: KnowledgeTail): TransferPlan {
    const { rows, decisionSets, diagramSets, itemSets } = this;
    const requestEffects = planRequestEffects(this.db, (table) =>
      rows[table].filter(({ disposition }) => disposition === "add" || disposition === "update").map(({ row }) => row),
    );
    const renumbering = planPageVersionNumbers(this.db, rows.knowledge_page_versions);
    return {
      digest: this.digest(tail, requestEffects, renumbering.localRenumbers),
      strategy: this.strategy,
      rows,
      projectIds: this.projectIds,
      takenBack: this.file.takenBack,
      selectedProjects: this.selectedProjects,
      remappedPaths: this.file.remappedPaths,
      autoRemaps: this.autoRemaps,
      ...conflictReport(this.reported),
      pageVersionRenumbers: renumbering.localRenumbers,
      requestEffects,
      renumbered: renumbering.count > 0 ? { knowledge_page_versions: renumbering.count } : {},
      decisionSets,
      diagramSets,
      itemSets,
      supersession: tail.supersession,
      doubtedConventions: tail.doubted,
      knowledgeForks: tail.forks.size,
      replacedLocal: replacedLocalCounts(decisionSets, itemSets, diagramSets),
      conventionsWithdrawn: this.conventionsWithdrawn.length,
      instantsRewritten: this.validated.instantsRewritten,
      knowledgeSessionCleared: rows.knowledge.filter(({ row, disposition }) =>
        takesCitation(
          // A write-once citation the row keeps here (`writeOnceColumns`) is not taken away.
          this.file.citationsEmptied.get(String(row.id))?.filter((column) => (row[column] ?? null) === null),
          disposition,
          this.existingRowsById.knowledge.get(String(row.id)),
        ),
      ).length,
      notCarried: countNotCarried(this.validated.input.bundle.tables),
      pages: this.pages,
      joinedVersions: this.joinedVersions,
    };
  }

  private digest(
    tail: KnowledgeTail,
    requestEffects: readonly RequestEffect[],
    pageVersionRenumbers: TransferPlan["pageVersionRenumbers"],
  ): string {
    const { itemSets, decisionSets } = this;
    return computePlanDigest({
      source: this.validated.planSource(),
      entries: planDigestEntries(this.rows, this.existingRowsById),
      extra: {
        projectIds: [...this.projectIds].sort(),
        selectedProjects: this.selectedProjects,
        autoRemaps: this.autoRemaps,
        pageVersionRenumbers,
        removedDecisions: [...decisionSets.removeIds].sort(),
        removedDiagrams: [...this.diagramSets.removed].sort(),
        drawings: this.drawings.digest(),
        decisionPlacements: itemSetsDigest(decisionSets),
        knowledgeTail: [
          ...tail.effects.map((e) => [e.id, e.archived, e.conventionWithdrawn, e.localVersion]),
          ...tail.supersession.released.map((id) => [id, "released"]),
        ],
        // Conventions never move a version, so only the names of the withdrawn ones make a preview stale.
        conventionsWithdrawn: [...this.conventionsWithdrawn].sort(),
        itemPlacements: itemSetsDigest(itemSets),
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
              unfiledSessions: rowsByIds(this.db, "sessions", "id", [...itemSets.unfiled].sort()).map((row) => [
                row.id,
                localVersion("sessions", row),
              ]),
            }
          : {}),
      },
    });
  }
}

function makePlan(
  db: DatabaseSync,
  validated: ValidatedProjectDataImport,
  held: ReadonlySet<string> = NO_IDS,
  heldSessions: ReadonlyMap<string, string> = new Map(),
): TransferPlan {
  return new ImportPlanner(db, validated, held, heldSessions).plan();
}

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

/** The side whose copy was dated later: which one a person is offered first. */
function laterSide(
  table: ProjectDataTable,
  file: ProjectDataRow,
  here: ProjectDataRow | undefined,
): ProjectDataImportConflict["newer"] {
  const [local, imported] = [here, file].map((row) => (row && versionRank(table, row)) ?? Number.NaN);
  if (!Number.isFinite(local) || !Number.isFinite(imported) || local === imported) return null;
  return imported! > local! ? "file" : "local";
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
    if (conflicts.length < CONFLICT_DETAIL_LIMIT)
      conflicts.push({ table, id, reason, category, ...(entry.newer !== undefined ? { newer: entry.newer } : {}) });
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
 * convention marks of records the file puts in doubt (`plannedDoubts`) and superseded items (`supersession`),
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
  // The rules read only columns the plan keeps (`plannerColumns`): a whole row back in memory for each written one is
  // the file's text a second time. Only a report is judged by a column that is not kept.
  const byId = (table: ProjectDataTable, read = (row: ProjectDataRow) => row) =>
    new Map(writtenRows(table).map((row) => [String(row.id), read(row)]));
  const written = byId("knowledge");
  const chainRow = (row: ProjectDataRow) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    status: String(row.status),
    supersedesId: typeof row.supersedes_id === "string" ? row.supersedes_id : null,
  });
  const planned = new Map([...written].map(([id, row]) => [id, chainRow(row)]));
  // A row that names another earlier version than it did may have been the one that hid the first.
  const left = [...planned].flatMap(([id, row]) => {
    const earlier = storedKnowledge.get(id)?.supersedes_id;
    return typeof earlier === "string" && earlier !== row.supersedesId ? [earlier] : [];
  });
  const around = supersession(db, [...planned.keys(), ...left], planned);
  const { superseded, released } = around;
  const doubts = plannedDoubts(db, written, byId("knowledge_feedback", hydrateRow), byId("sessions"));
  const { held, opened: forks } = importForks(
    db,
    {
      planned,
      archived: superseded,
      released,
      // A row the import refuses is not the file's to give, unless this computer has the item all the same.
      file: rows.knowledge.flatMap(({ row, disposition, category }) =>
        disposition === "conflict" && !NON_BLOCKING_CONFLICTS.has(category!) && !storedKnowledge.has(String(row.id))
          ? []
          : [chainRow(row)],
      ),
      storedStatus: (id) => storedKnowledge.get(id)?.status as string | undefined,
      history: rows.knowledge_audit.map(({ row }) => row),
      added: new Set(byId("knowledge_audit").keys()),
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
  return { supersession: around, doubted: [...doubts].sort(), effects, forks, held };
}

function localVersion(table: ProjectDataTable, row: ProjectDataRow | undefined): string | undefined {
  if (!row) return undefined;
  if (isVersionedTable(table)) return String(row.vv);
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

/** Local rows that stop being part of what their Session was finalized with. */
function replacedLocalCounts(
  decisionSets: DecisionSetPlan,
  itemSets: ItemSetPlan,
  { removed }: DiagramSetPlan,
): ProjectDataCounts {
  const decisions = decisionSets.removeIds.length + decisionSets.retiredIds.length;
  return {
    ...(decisions > 0 ? { session_decisions: decisions } : {}),
    ...(itemSets.retired > 0 ? { outstanding_items: itemSets.retired } : {}),
    ...(removed.size > 0 ? { session_diagrams: removed.size } : {}),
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
    plan.diagramSets.removed.size > 0 ||
    plan.itemSets.writes > 0 ||
    // The counts of rows both sides hold alike. Without them the next change of one computer would look like two.
    Object.values(plan.joinedVersions).some((joined) => joined.size > 0) ||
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
  const { superseded, released } = plan.supersession;
  countWritten("knowledge", [...superseded, ...released, ...plan.doubtedConventions]);
  for (const table of CARRIED_REQUESTS) {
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
    ...(Object.keys(plan.notCarried).length > 0 ? { notCarried: plan.notCarried } : {}),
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

/** The columns an added row is given: those of a file, and the ones the planner makes for this computer. */
function insertedColumns(table: ProjectDataTable): readonly string[] {
  const columns = projectDataExportTableColumns[table].filter((column) => column !== VERSION_COLUMN);
  return table === "sessions" ? [...columns, "first_idempotency_key"] : columns;
}

function insertRow(table: ProjectDataTable, row: ProjectDataRow, statement: InsertStatement): void {
  statement.run(...rowValues(table, hydrateRow(row), insertedColumns(table)));
}

function updatableColumns(table: ProjectDataTable): string[] {
  // The planner puts this machine's convention (or its withdrawal) into the row, so an update writes it back unchanged.
  const derived = table === "knowledge" ? [] : keptLocalFields(table);
  // project_id is never rewritten: an update must not be able to move a row to another project.
  return projectDataExportTableColumns[table].filter(
    (column) => !["id", "project_id", VERSION_COLUMN].includes(column) && !derived.includes(column),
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

function insertStatement(db: DatabaseSync, table: ProjectDataTable): InsertStatement {
  const columns = insertedColumns(table);
  const placeholders = columns.map(() => "?");
  const local = LOCAL_RECEIPT_COLUMNS[table];
  return db.prepare(
    `INSERT INTO ${table} (${[...columns, ...(local ? [local.column] : [])].join(", ")})
     VALUES (${[...placeholders, ...(local ? [local.value] : [])].join(", ")})`,
  );
}

function updateStatement(db: DatabaseSync, table: ProjectDataTable): InsertStatement {
  const assignments = [
    ...updatableColumns(table).map((column) => `${column} = ?`),
    ...(table === "sessions" ? [CHECKOUT_KEPT_ASSIGNMENT, IMPORTED_REVISION_ASSIGNMENT] : []),
    // The file's status is the item's own; the tail then says what is shown over it.
    ...(table === "knowledge" ? ["status_overridden = 0"] : []),
  ];
  return db.prepare(`UPDATE ${table} SET ${assignments.join(", ")} WHERE id = ?`);
}

/**
 * The vectors of the rows as the import leaves them, after every other write of theirs: a trigger refuses a stamp
 * written with anything else, and has counted those writes as changes made here.
 */
function writeVersions(db: DatabaseSync, { rows, joinedVersions }: TransferPlan): void {
  for (const table of VERSIONED_TABLES) {
    const write = db.prepare(
      `UPDATE ${table} SET vv = given.value FROM json_each(?) AS given WHERE ${table}.id = given.key`,
    );
    let batch: Array<readonly [string, string]> = [];
    const flush = () => {
      if (batch.length > 0) write.run(JSON.stringify(Object.fromEntries(batch)));
      batch = [];
    };
    const add = (id: string, version: string) => {
      if (batch.push([id, version]) === VERSIONS_PER_WRITE) flush();
    };
    for (const { row, disposition } of rows[table]) {
      if ((disposition === "add" || disposition === "update") && hasVersion(row)) {
        add(String(row.id), row.vv);
      }
    }
    for (const [id, version] of joinedVersions[table]) add(id, version);
    flush();
  }
}

/** Writes the planned rows of one table; a link takes the row its pair has, whatever ID that has. */
function writeRows(db: DatabaseSync, table: ProjectDataTable, entries: readonly PlannedRow[]): void {
  const planned = entries.filter(({ disposition }) => disposition === "add" || disposition === "update");
  if (table === "session_links") {
    for (const { row } of planned) writeLink(db, linkRowOf(row));
    return;
  }
  const storable = storableRows(
    db,
    table,
    planned.map(({ row }) => row),
  );
  let insert: InsertStatement | undefined;
  let update: InsertStatement | undefined;
  for (const entry of planned) {
    const { row, keep } = storable(entry.row);
    if (entry.disposition === "add") insertRow(table, row, (insert ??= insertStatement(db, table)));
    else updateRow(table, row, (update ??= updateStatement(db, table)));
    keep();
  }
}

export class ProjectDataTransferService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly databasePath: string,
    private readonly backupOptions: BackupRetentionOptions,
  ) {}

  public export(scope: ProjectDataExportScope): ProjectDataExport {
    return buildProjectDataExport(readProjectDataRows(this.db, scope), redactArchitectureDiagramSource);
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
      for (const projectId of plan.takenBack) takeBackProject(this.db, projectId);
      applyPageVersionRenumbers(this.db, plan.pageVersionRenumbers);
      applyDecisionSets(this.db, plan.decisionSets);
      applyDiagramSets(this.db, plan.diagramSets);
      applyItemSets(this.db, plan.itemSets);
      for (const table of TABLE_ORDER) writeRows(this.db, table, plan.rows[table]);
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
      withdrawConventionsInDoubt(this.db, plan.doubtedConventions, nowIso());
      // After every planned row is in place and before nothing else moves a receipt revision.
      const transferred = plan.pages.imports.settle(plan.pages.transfers);
      returnReferences(this.db);
      showSupersession(this.db, plan.supersession, nowIso());
      writeVersions(this.db, plan);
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
