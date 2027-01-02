import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  decode,
  conventionAnswer,
  isMissingProjectRoot,
  isSafeRepositoryUrl,
  countedVersion,
  isVersionedTable,
  joinVersions,
  parseVersionVector,
  standingOf,
  KNOWLEDGE_CONVENTION_LIMIT,
  MISSING_PROJECT_ROOT,
  PROJECT_DATA_CARRIED_TABLES,
  PROJECT_DATA_TABLES,
  PROJECT_DATA_TABLES_NOT_CARRIED,
  VERSION_COLUMN,
  VERSIONED_TABLES,
  type VersionedTable,
  type ImportDifferenceOrigin,
  type ImportDifferenceTie,
  type ImportDifferencesPage,
  type ImportDifferencesQuery,
  type ImportSide,
  type KnowledgeConventionAnswer,
  type KnowledgeConventionWithdrawal,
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
  type ProjectDataExportResult,
  type ProjectDataExportScope,
  type RedactionSummary,
} from "@work-intelligence/core";
import {
  projectDataImportInputSchema,
  projectDataImportOptionsSchema,
  projectDataColumnValue,
  projectDataExportTableColumns,
  PROJECT_DATA_LEGACY_COLUMNS,
} from "@work-intelligence/schema";
import { nowIso, sliceWholeCharacters } from "@work-intelligence/shared";
import { inEachLanguage } from "@work-intelligence/shared/language-error";
import type { BackupRetentionOptions } from "./backup.js";
import { IMPORT_REASON_ZH } from "./import-reason-text.js";
import { TRANSFER_REFUSAL, TRANSFER_REFUSAL_OF } from "./import-refusal-text.js";
import { hasUnreadableSections, parseStoredSections, sectionsText } from "./knowledge-page-row.js";
import { redactArchitectureDiagramSource } from "./diagram-source-redaction.js";
import { invalidFile, issueText } from "./project-data-file-issue.js";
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
import { applyDiagramSets, DiagramSets, noDiagramSets, type DiagramSetPlan } from "./project-data-diagram-sets.js";
import {
  countTaken,
  describeDifferences,
  differenceKey,
  newerSide,
  sidesTaken,
  type ImportDifference,
  type RowSide,
} from "./project-data-differences.js";
import { differenceName } from "./project-data-difference-fields.js";
import { identifyDifferences, markedTies } from "./project-data-difference-marks.js";
import { differenceRowsPath, readDifferenceRows, writeDifferenceRows } from "./project-data-difference-rows.js";
import { linksOfSelection } from "./project-data-import-links.js";
import { ImportParents, parentIssue } from "./project-data-import-parents.js";
import { computePlanDigest, type PlanDigestEntry } from "./plan-digest.js";
import {
  returnReferences,
  storableRows,
  type TakenBack,
  takeBackProjects,
  takeBlockedRows,
  withClearedReferences,
  writeOnceColumns,
  type BlockedRow,
} from "./deletion-record.js";
import {
  closedByLeaving,
  closedCopy,
  closedOnlyByList,
  keptClosedEvent,
  type Placement,
} from "./outstanding-item-membership.js";
import { newVersionAuthor, readVersionAuthor, writeVersionAuthor } from "./row-versions.js";
import {
  sameChoices,
  sameStates,
  staysReadable,
  uncomparedColumns,
  verdictOf,
  holdsChoices,
  joinedAlike,
  type RowVerdict,
} from "./project-data-row-verdict.js";
import { SameWords, type CopiesTaken } from "./project-data-same-words.js";
import {
  applyItemSets,
  emptyItemSets,
  itemSetsDigest,
  planItemSets,
  type ItemSetPlan,
} from "./project-data-item-sets.js";
import { jsonColumnNames, unreadableColumns } from "./project-data-json-shapes.js";
import { countFileRows, filePartsOf, maskedRowsOf, rowsBy } from "./project-data-file-versions.js";
import { finalizeDiagramKeys } from "./finalize-drawings.js";
import { hashProjectDataImportInput, hydrateRow, type ProjectDataSpill } from "./project-data-spill.js";
import { readDataRevision } from "./change-revisions.js";
import { importedForm, importedRow, type SessionLists } from "./project-data-stored-lists.js";
import { hideInTextHistory, noteReplacedValues, sessionsBeforeImport } from "./project-data-overwritten.js";
import {
  keepReplacedCells,
  filledByFile,
  replacedCells,
  settleCopies,
  tornReason,
  type ReplacedCell,
  type SettledCopies,
} from "./project-data-unreadable-cells.js";
import { moveImportedMarks } from "./replaced-text.js";
import { missingProjectName } from "./missing-parents.js";
import { remapPathPrefix, storedProjectRoot } from "./project-path-remap.js";
import { rebound } from "./prepared-statements.js";
import { NEXT_RECEIPT_REVISION_SQL, receiptRevisionAssignment } from "./session-receipt.js";
import { readEventDetails, readVerification, withoutWord } from "./stored-json.js";
import { deleteLocalFacts, LOCAL_FACT_KEYS, EVIDENCE_SUMMARY_FIELD } from "./server-facts.js";
import { runImmediateTransactionWithBackup } from "./pre-write-backup.js";
import {
  chosenLink,
  linkDecidedAt,
  linkDisposition,
  linkPairKey,
  linkRowOf,
  readVersionedPairLink,
  holdsLink,
  sameLink,
  settleLinks,
  writeLink,
} from "./session-link-merge.js";
import { keepKeyHere, giveKey } from "./import-keys.js";
import { importForks } from "./knowledge-forks.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import {
  convertFileReports,
  dropDeletedSeen,
  conventionsInDoubt,
  IN_DOUBT_SQL,
  joinReports,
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
import { withdrawConventionsInDoubt } from "./knowledge-conventions.js";
import { showSupersession, supersession, type Supersession } from "./knowledge-service.js";
import { SESSION_COLUMN_CLASSES } from "./schema-migrations.js";
import { rankSuccessor, SESSION_UNCOMPARED_COLUMNS, VERSION_TIME_FIELDS, versionColumns } from "./version-rank.js";
import { convertFilePageRequests } from "./page-request-import.js";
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
import { CELLS } from "./stored-cells.js";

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
  "knowledge_page_update_requests",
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

/**
 * Columns an import never compares: each side derives its own, or a rule of its own joins them.
 * Exported for tests: @internal test-only.
 */
export const LOCAL_DERIVED_FIELDS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  // An update takes the later updated_at, and the larger count.
  sessions: SESSION_UNCOMPARED_COLUMNS,
  // A copy without one (submitted before schema 33) is the same candidate.
  knowledge_candidates: ["overlaps_json"],
  // A person's word on the rule: the one given here stays, and `weighConventions` takes the file's where there is none.
  knowledge: ["convention_confirmed_at", "convention_withdrawal_json"],
  ...REQUEST_DERIVED_FIELDS,
};

/** What an update leaves as this machine has it, where somebody can read that. A Session's derived columns describe its text; see planExistingRow. */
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
  knowledge_page_update_requests: ["page_id"],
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
  // Read by `normalizePagePositions`.
  knowledge_pages: ["sourced_through", "covered_through_completed_at"],
  sessions: ["completed_at"],
  knowledge_page_versions: ["created_at"],
  knowledge_page_update_requests: ["requested_at", "answered_by"],
  session_decisions: ["origin", "left_json", "retired_at", "reviewed_at"],
  knowledge_candidates: ["decided_at"],
  outstanding_items: ["retired_at"],
  knowledge_feedback: ["reversed_at"],
  // The whole row: it is merged with the row its pair has here.
  session_links: projectDataExportTableColumns.session_links,
  outstanding_cleanup_proposals: ["evidence_count"],
  // Read and written by the rule that removes a citation of another project's Session, whatever else reads them.
  knowledge: KNOWLEDGE_CITATION_RULE_COLUMNS,
};
/**
 * The same row on two machines need not agree on these: import renumbers page versions, and an audit step number and an
 * Agent decision's sequence were backfilled per machine from its local row order (or are 0 from a format-1 file).
 */
const REASSIGNED_COLUMNS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  // The reading start belongs to the machine that made the version; the same version keeps the local one.
  knowledge_page_versions: ["version", "read_from_completed_at", "read_from_session_id"],
  knowledge_audit: ["sequence"],
  agent_review_request_items: MERGED_CHILDREN.agent_review_request_items.reassigned,
  // `takingEvidenceCount` joins it.
  outstanding_cleanup_proposals: MERGED_CHILDREN.outstanding_cleanup_proposals.reassigned,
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
const NO_SIDES: ReadonlyMap<string, RowSide> = new Map();
const CONFLICT_GROUP_SAMPLE_LIMIT = 5;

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
      inEachLanguage((language) => TRANSFER_REFUSAL_OF.newerSchema[language](version, LATEST_SCHEMA_VERSION)),
    );
  }
  if (version < OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION) {
    throw new ProjectDataTransferError(
      "unsupported_schema",
      inEachLanguage((language) =>
        TRANSFER_REFUSAL_OF.olderSchema[language](
          version,
          OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION,
          LATEST_SCHEMA_VERSION,
        ),
      ),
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
      ...(PROJECT_DATA_LEGACY_COLUMNS[table] ?? []),
    ];
    // A retired column is read when the file is converted, before anything is planned.
    columns = new Set(
      [...projectDataExportTableColumns[table], ...(PROJECT_DATA_LEGACY_COLUMNS[table] ?? [])].filter(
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
  /** Of each row that has some (`rowKey`), the columns nobody can read. */
  unread: ReadonlyMap<string, readonly string[]>;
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
      throw new ProjectDataTransferError("invalid_input", TRANSFER_REFUSAL.tooComplex);
    }
  }

  private static validateUnchecked(value: unknown): ValidatedProjectDataImport {
    assertImportableSchemaVersion(value);
    const parsed = projectDataImportInputSchema.safeParse(value);
    if (!parsed.success) {
      throw invalidFile(parsed.error.issues[0]);
    }
    const input = parsed.data.bundle.tables;
    // Each row through the one row pipeline the streamed import runs, so both store and digest the same text.
    const tally = new SessionRedactionTally();
    let instantsRewritten = 0;
    const lists: SessionLists = new Map();
    const masked = new Set<string>();
    const unread = new Map<string, readonly string[]>();
    const tables = Object.fromEntries(
      PROJECT_DATA_TABLES.map((table) => [
        table,
        input[table].map((row, index) => {
          const imported = importedRow(table, row, index);
          if (imported.issue) throw invalidFile(imported.issue);
          tally.add(table, row, imported.row, imported.redactions);
          instantsRewritten += imported.instantsRewritten;
          if (imported.lists) lists.set(String(imported.row.id), imported.lists);
          if (imported.redactions.total > 0) masked.add(rowKey(table, imported.row));
          if (imported.unread) unread.set(rowKey(table, imported.row), imported.unread);
          return imported.row;
        }),
      ]),
    ) as unknown as Record<ProjectDataTable, ProjectDataRow[]>;
    tables.sessions = tables.sessions.map((session) => tally.session(session));
    return new ValidatedProjectDataImport(
      { ...parsed.data, bundle: { ...parsed.data.bundle, tables } },
      tally.total,
      instantsRewritten,
      { lists, masked, unread },
    );
  }

  public static from(value: ProjectDataImportInput | ValidatedProjectDataImport): ValidatedProjectDataImport {
    return value instanceof ValidatedProjectDataImport ? value : ValidatedProjectDataImport.validate(value);
  }

  public withOptions(options: unknown): ValidatedProjectDataImport {
    const parsed = projectDataImportOptionsSchema.safeParse(options);
    if (!parsed.success) {
      const issue = issueText(parsed.error.issues[0]);
      throw new ProjectDataTransferError(
        "invalid_input",
        inEachLanguage((language) => TRANSFER_REFUSAL_OF.invalidOptions[language](issue)),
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

  /** The file's own content, whatever is chosen about it. */
  public contentDigest(): string {
    if (this.content.digest === undefined) {
      const hash = createHash("sha256");
      hashProjectDataImportInput(hash, { bundle: this.input.bundle });
      this.content.digest = hash.digest("hex");
    }
    return this.content.digest;
  }

  /**
   * What a plan is made from: the file's content and the options that change the plan, however the request spelled
   * them, so a confirmation matches its preview even when one omits an option the other sends with its default.
   */
  public planSource(): string {
    const remap = (this.input.remap ?? []).map((entry) => [entry.from, entry.to]);
    const takeBack = [...new Set(this.input.takeBack)].sort();
    return JSON.stringify([this.contentDigest(), this.input.strategy ?? "merge", remap, takeBack]);
  }

  public dispose(): void {
    this.spill?.dispose();
  }
}

interface PlannedRow {
  row: ProjectDataRow;
  /** `undecided`: a difference nobody chose a side of, left as it is here and listed again by the next import. */
  disposition: "add" | "skip" | "conflict" | "update" | "keep" | "undecided";
  reason?: string;
  category?: ProjectDataImportConflictCategory;
  /** The row is one of the differences, which are counted by themselves (`countTaken`). */
  asked?: boolean;
  /** The copy a person took. */
  taken?: ImportSide;
  /** Where a cell nobody can read in one copy is read in the other. */
  copies?: CopiesTaken;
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
  takenBack: TakenBack;
  deletedAlone: ProjectDataCounts;
  selectedProjects: ProjectDataImportPreview["selectedProjects"];
  remappedPaths: ProjectDataImportPreview["remappedPaths"];
  autoRemaps: ProjectDataAutoRemap[];
  /** The rows a person decides, with what each takes. */
  differences: readonly ImportDifference[];
  ties: readonly ImportDifferenceTie[];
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
  sameWords: SameWords;
  replacedLocal: ProjectDataCounts;
  /** The Knowledge the tail changes beyond the planned rows; the write phase decides nothing of its own. */
  supersession: Supersession;
  doubtedConventions: string[];
  /** Items this import leaves with several active replacements that the user has not seen together. */
  knowledgeForks: number;
  conventionsWithdrawn: number;
  conventionsBrought: ReadonlyArray<Pick<ConventionToPlace, "row" | "stored">>;
  conventionsKeptLocal: number;
  instantsRewritten: number;
  knowledgeSessionCleared: number;
  unreadableCells: number;
  /** The texts here nobody can read that the import replaces. */
  replacedCells: readonly ReplacedCell[];
  notCarried: ProjectDataCounts;
  pages: PagePlan;
  /** By ID, the joined vectors of rows both sides have alike, where the file's counts say more. */
  joinedVersions: Record<VersionedTable, Map<string, string>>;
  /** Stored before the first row, so that whatever the import changes besides counts under it too. */
  newAuthor: string | undefined;
  digest: string;
}

type SelectedProject = Omit<TransferPlan["selectedProjects"][number], "resolution">;
type KnowledgeTail = ReturnType<typeof planKnowledgeTail>;

/** A mark of the file that takes a place if there is one. */
interface ConventionToPlace {
  /** The file's row. */
  row: ProjectDataRow;
  projectId: string;
  /** The rule is here already, so without a place nothing of it is written. */
  stored: boolean;
}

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
    throw new ProjectDataTransferError("invalid_bundle", TRANSFER_REFUSAL.noProjectInFile);
  }
  const selectedProjects = bundle.tables.projects.filter((project) => selectedIds.has(String(project.id)));
  if (selectedProjects.length !== selectedIds.size) {
    throw new ProjectDataTransferError("invalid_bundle", TRANSFER_REFUSAL.projectNotInFile);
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
      if (!unselectedProject(row.project_id)) reportMissing(table, row, IMPORT_REASON_ZH.projectNotInFile);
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
      if (!unselectedSession(row.session_id)) reportMissing(table, row, IMPORT_REASON_ZH.sessionNotInFile);
      return false;
    });
  const filterSessionChildrenByScope = selectedIds.size < fileProjectIds.size;
  const sessionChildren = (table: ProjectDataCarriedTable): ProjectDataRow[] =>
    filterSessionChildrenByScope ? bySession(table, bundle.tables[table]) : bundle.tables[table];
  const links = linksOfSelection(db, bundle.tables.session_links, {
    selected: sessionIds,
    unselected: unselectedSession,
  });
  for (const row of links.missing) reportMissing("session_links", row, IMPORT_REASON_ZH.sessionNotInFile);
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
    knowledge_page_update_requests: byProject("knowledge_page_update_requests"),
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
    (leftValue === PRUNED_REPLAY_VALUE || rightValue === PRUNED_REPLAY_VALUE) &&
    // A text nobody can read is not the same as a cleared one, which takes its place.
    ![{ [column]: leftValue }, { [column]: rightValue }].some(
      (row) => unreadableColumns(table, row as ProjectDataRow).length > 0,
    )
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
    redactableFields(table).length + jsonColumnNames(table).length > 0 &&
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
  if (existingUniqueRow(db, table, row, undefined, releasedIds)) return IMPORT_REASON_ZH.uniqueTaken;
  return plannedUniqueKeysForRow(table, row).some((key) => planned.has(key))
    ? IMPORT_REASON_ZH.duplicateInFile
    : undefined;
}

function countPlan(plan: TransferPlan): Record<Exclude<PlannedRow["disposition"], "undecided">, ProjectDataCounts> {
  const counts = {
    add: emptyCounts(),
    skip: emptyCounts(),
    conflict: emptyCounts(),
    update: emptyCounts(),
    keep: emptyCounts(),
  };
  for (const table of TABLE_ORDER) {
    for (const { disposition, asked } of plan.rows[table]) {
      if (disposition !== "undecided" && !asked) counts[disposition][table] += 1;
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
  sections: () => string;
  row?: ProjectDataRow;
}

interface PageHistory {
  local: PageVersionEntry[];
  file: PageVersionEntry[];
}

type OrderedPageVersion = PageVersionEntry & { next: number };

function versionTime(value: ProjectDataValue | undefined): number {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : 0;
}

const byCreation = (left: PageVersionEntry, right: PageVersionEntry): number =>
  versionTime(left.createdAt) - versionTime(right.createdAt) || (left.id < right.id ? -1 : 1);

/**
 * `current` comes last and the others by (creation time, id). A save is made later than every version its page held, so
 * that is the version latest in this order, unless an older release left a time that went back. Without a collision every
 * version keeps its number.
 */
function orderPageVersions(versions: readonly PageVersionEntry[], current: string | undefined): OrderedPageVersion[] {
  const numbered = [...versions].sort((left, right) => left.version - right.version);
  const collides = new Set(versions.map((version) => version.version)).size < versions.length;
  if (!collides && (current === undefined || numbered.at(-1)?.id === current)) {
    return numbered.map((version) => ({ ...version, next: version.version }));
  }
  return numbered
    .sort((left, right) => Number(left.id === current) - Number(right.id === current) || byCreation(left, right))
    .map((version, index) => ({ ...version, next: index + 1 }));
}

function importedVersionEntry(row: ProjectDataRow): PageVersionEntry {
  return {
    id: String(row.id),
    version: Number(row.version),
    createdAt: String(row.created_at),
    sections: () => String(hydrateRow(row).sections_json),
    row,
  };
}

function pageHistoryOf(db: DatabaseSync, pageId: string, importedRows: readonly ProjectDataRow[]): PageHistory {
  const stored = db
    .prepare("SELECT id, version, created_at FROM knowledge_page_versions WHERE page_id = ?")
    .all(pageId) as Array<{
    id: string;
    version: number;
    created_at: string;
  }>;
  const sections = db.prepare("SELECT sections_json FROM knowledge_page_versions WHERE id = ?");
  return {
    local: stored.map((version) => ({
      id: version.id,
      version: version.version,
      createdAt: version.created_at,
      sections: () => (sections.get(version.id) as { sections_json: string }).sections_json,
    })),
    file: importedRows.map(importedVersionEntry),
  };
}

/** What a page says, without the check time of each section, which only the page row carries. */
function pageText(sectionsJson: string): string {
  const read = parseStoredSections(sectionsJson);
  return read.kind === "value"
    ? JSON.stringify(read.value.map(({ sourcedThrough: _time, ...section }) => section))
    : read.text;
}

const latestFirst = (versions: readonly PageVersionEntry[]): PageVersionEntry[] =>
  [...versions].sort((left, right) => byCreation(right, left));

/**
 * The latest version with the text `page` shows. An import of 1.7 could number another version last than the one whose
 * text it kept, so the number does not tell; nor do the title and the question, which a request changes on its own.
 */
function shownVersion(page: ProjectDataRow, versions: readonly PageVersionEntry[]): PageVersionEntry | undefined {
  const sections = String(page.sections_json);
  const text = pageText(sections);
  const shown = latestFirst(versions).find((version) => pageText(version.sections()) === text);
  if (shown) return shown;
  // A text nobody can read tells no version, so the number does.
  const numbered = versions.find((version) => version.version === page.version);
  return numbered && (hasUnreadableSections(sections) || hasUnreadableSections(numbered.sections()))
    ? numbered
    : undefined;
}

/** Whether a page shows the latest of its own history; one never written has nothing out of order. */
const inOrder = (shown: PageVersionEntry | undefined, versions: readonly PageVersionEntry[]): boolean =>
  versions.length === 0 || (shown !== undefined && latestFirst(versions)[0]?.id === shown.id);

interface PageOrder {
  here?: PageVersionEntry | undefined;
  theirs?: PageVersionEntry | undefined;
  /** The version current after the import; `here` or `theirs`. */
  current?: PageVersionEntry | undefined;
  /** Why it cannot be told. */
  unknown?: string;
}

/**
 * The version current after the import, the later by (creation time, id) where each side shows the latest of its own
 * history. A release before 1.8 could date a save before the text it replaced, and take versions into a history without
 * showing them: a text that is not its history's latest proves nothing, and a history that has a version may never have
 * shown it. Then it is a question, unless both show one text, or the file brings nothing to a text it does not know.
 */
function orderOfPage({ local, file }: PageHistory, current: ProjectDataRow, imported: ProjectDataRow): PageOrder {
  const [here, theirs] = [shownVersion(current, local), shownVersion(imported, file)];
  const later = here && theirs && byCreation(here, theirs) < 0 ? theirs : (here ?? theirs);
  if (pageText(String(current.sections_json)) === pageText(String(imported.sections_json)))
    return { here, theirs, current: later };
  const [hereInOrder, theirsInOrder] = [inOrder(here, local), inOrder(theirs, file)];
  // A page never written has nothing to lose.
  if ((hereInOrder && theirsInOrder) || (local.length === 0 && theirs)) return { here, theirs, current: later };
  const held = new Set(local.map(({ id }) => id));
  if (here && file.every(({ id }) => held.has(id) && id !== here.id)) return { here, theirs, current: here };
  const unknown = hereInOrder ? "pageOrderThere" : theirsInOrder ? "pageOrderHere" : "pageOrderBoth";
  return { here, theirs, unknown: IMPORT_REASON_ZH[unknown] };
}

function laterTimestamp(local: ProjectDataValue | undefined, imported: ProjectDataValue | undefined): boolean {
  return typeof imported === "string" && (typeof local !== "string" || versionTime(imported) > versionTime(local));
}

function samePage(current: ProjectDataRow, imported: ProjectDataRow): boolean {
  return PAGE_IDENTITY_COLUMNS.every(
    (column) => (projectDataColumnValue("knowledge_pages", current, column) ?? null) === (imported[column] ?? null),
  );
}

/** Which text a page that is here ends up with, by the order of its versions. */
interface PageBody extends PageOrder {
  /** Both sides hold the same text. */
  same: boolean;
  /** Both sides show one version. */
  oneVersion: boolean;
  /** The file's version becomes the current one, also where both show one text under versions of their own. */
  adopted: boolean;
  /** The file's text is the one to take. */
  imported: boolean;
  /** The file has the text of the version here that nobody can read here. */
  filled: boolean;
}

function pageBodyOf(order: PageOrder, current: ProjectDataRow, imported: ProjectDataRow): PageBody {
  const oneVersion = order.here?.id === order.theirs?.id;
  // A file carries an earlier check time for a source its computer still names (`exportedPageRow`). Under the same
  // version that is the same content, and the times held here stay.
  const filled =
    oneVersion &&
    order.here !== undefined &&
    hasUnreadableSections(String(current.sections_json)) &&
    !hasUnreadableSections(String(imported.sections_json));
  const same =
    (oneVersion && order.here !== undefined && !filled) ||
    equalRows("knowledge_pages", current, imported, PAGE_NON_BODY_COLUMNS);
  const adopted = order.current?.id !== order.here?.id;
  return { ...order, same, oneVersion, adopted, filled, imported: (adopted || filled) && !same };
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
function pageNamesOf(current: ProjectDataRow, imported: ProjectDataRow, rules: RowRules): Settled {
  const alike = equalRows("knowledge_pages", current, imported, uncomparedColumns("knowledge_pages"));
  return alike ? { take: false } : settled(verdictOf(imported, current, rules), rules);
}

/** Which body the page ends with, or why nothing of the file's page is taken. */
function pageBodyTaken(
  db: DatabaseSync,
  { current, row, imported }: Record<"current" | "row" | "imported", ProjectDataRow>,
  versions: readonly ProjectDataRow[],
  strategy: ProjectDataImportStrategy,
): PageBody | { refused: [string, ProjectDataImportConflictCategory] } {
  if (!samePage(current, imported)) {
    const elsewhere = belongsToAnotherOwner("knowledge_pages", current, row);
    return {
      refused: elsewhere ? [IMPORT_REASON_ZH.otherOwner, "dependency"] : [IMPORT_REASON_ZH.contentDiffers, "content"],
    };
  }
  const order = orderOfPage(pageHistoryOf(db, String(current.id), versions), current, imported);
  if (order.unknown !== undefined) return { refused: [order.unknown, "content"] };
  const body = pageBodyOf(order, current, imported);
  if (body.imported && hasUnreadableSections(String(imported.sections_json)))
    return { refused: [tornReason(["sections_json"]), "blocked"] };
  if (body.imported && strategy !== "newer-wins")
    return { refused: [IMPORT_REASON_ZH[body.filled ? "fillable" : "newerContent"], "newer_content"] };
  return body;
}

/**
 * The body (sections, sources, version number) follows the newest history version, whatever the page's times say. The
 * review progress never takes the further of two positions: what it does is decided by `PageImport` and written after
 * the planned rows.
 */
function planKnowledgePage(db: DatabaseSync, current: ProjectDataRow, row: ProjectDataRow, rules: RowRules): void {
  const { strategy, addPlan, pages, pageVersions } = rules;
  const versions = pageVersions.get(String(row.id)) ?? [];
  const imported = hydrateRow(row);
  // Before the names: nobody can answer for a page that stays as it is here.
  const body = pageBodyTaken(db, { current, row, imported }, versions, strategy);
  if ("refused" in body) {
    addPlan("knowledge_pages", row, "conflict", ...body.refused);
    return;
  }
  const names = pageNamesOf(current, imported, rules);
  if (names === "undecided") {
    addPlan("knowledge_pages", row, "undecided");
    return;
  }
  if (!names.take && names.category) {
    addPlan("knowledge_pages", row, "conflict", names.reason, names.category);
    return;
  }
  const { here, oneVersion, adopted } = body;
  const sameVersion = body.same && oneVersion;
  const same =
    sameVersion && strategy === "newer-wins" ? pages.imports.sameContent(String(current.id), imported) : undefined;
  const merged = mergedPage(row, { current, imported, body, named: names.take, same });
  const takes = adopted && strategy === "newer-wins";
  const last = takes ? body.current : here;
  if (last) pages.last.set(String(current.id), last.id);
  if (!takes && !same?.writes && equalRows("knowledge_pages", current, merged)) {
    if (same) pages.transfers.push(same.transfer);
    addPlan("knowledge_pages", row, equalRows("knowledge_pages", current, row) ? "skip" : "keep");
    return;
  }
  // Under a merge the names are the file's only where a person took them.
  if (strategy !== "newer-wins" && !names.take) {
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
  /** Per page the ID of the version that is current after the import: it is numbered last. */
  last: Map<string, string>;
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
  { strategy, addPlan, ask }: Pick<RowRules, "strategy" | "addPlan" | "ask">,
): void {
  const [here, file] = [linkRowOf(stored), linkRowOf(row)];
  if (linkPairKey(here) !== linkPairKey(file)) {
    addPlan("session_links", row, "conflict", IMPORT_REASON_ZH.otherOwner, "dependency");
    return;
  }
  const standing = standingOf(String(row.vv ?? ""), String(stored.vv ?? ""));
  const disposition = linkDisposition(here, file, standing, strategy);
  if (disposition === "both_changed" || disposition === "order_unknown") {
    const side = ask(disposition);
    if (side === "undecided") addPlan("session_links", row, "undecided");
    else {
      const [chosen, other] = side === "file" ? [file, here] : [here, file];
      addPlan("session_links", { ...chosenLink(chosen, other, nowIso()), vv: row.vv ?? null }, "update");
    }
  } else if (disposition === "newer") {
    addPlan("session_links", row, "conflict", IMPORT_REASON_ZH.newerContent, "newer_content");
  } else addPlan("session_links", row, disposition);
}

/** A file's link stands against the row its pair has here, whatever ID that has; either ID finds it. O(log n) per link. */
function addPairLinks(db: DatabaseSync, links: readonly ProjectDataRow[], storedById: Map<string, ProjectDataRow>) {
  for (const { id, session_id, related_session_id } of links) {
    if (storedById.has(String(id))) continue;
    const paired = readVersionedPairLink(db, String(session_id), String(related_session_id));
    if (paired) for (const key of [String(id), paired.id]) storedById.set(key, paired);
  }
}

const correctionKey = (evidenceId: unknown, summary: unknown): string => JSON.stringify([evidenceId, summary ?? null]);

/** What the file's notes say each evidence was corrected to. A file carries no origin, so the field tells a note. */
function correctionsInFile(events: readonly ProjectDataRow[]): Set<string> {
  const corrections = new Set<string>();
  for (const event of events) {
    const text = String(hydrateRow(event).details_json ?? "");
    if (!text.includes(EVIDENCE_SUMMARY_FIELD)) continue;
    const details = withoutWord(readEventDetails(text), "again");
    if (details?.field === EVIDENCE_SUMMARY_FIELD) corrections.add(correctionKey(details.evidenceId, details.next));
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
      disposition === "conflict" ? `${reason}${IMPORT_REASON_ZH.correctionNotTaken}` : reason,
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
  const kept = keptLocalFields(table);
  const filled = filledByFile(table, current, row, kept);
  for (const field of kept) {
    if (filled.includes(field)) continue;
    row[field] = projectDataColumnValue(table, current, field) ?? null;
  }
  // Either side may have masked values the other never saw; the count only grows, so the larger one never says fewer.
  if (table === "sessions") {
    row.redaction_count = Math.max(Number(current.redaction_count ?? 0), Number(row.redaction_count ?? 0));
    // `updated_at` does not go back past a write made beside the Session here. A copy without a content time that got
    // this far is later than that, so this never changes its version.
    if (laterTimestamp(row.updated_at, current.updated_at)) row.updated_at = current.updated_at!;
  }
  if (table === "outstanding_cleanup_proposals") {
    row.evidence_count = Math.max(Number(current.evidence_count), Number(row.evidence_count));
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
  /** Whether the Session is a question for the words both sides list (`SameWords`). */
  asks: boolean;
  /** Whether the file's copy of the Session says of a decision what nobody can read. */
  hasTornLeft: boolean;
  /** The side whose copy comes with its Session, whatever its own counts say. */
  taken: ImportSide | undefined;
  mergeRequest: RequestMerge;
  /** Says that a row both sides hold is settled from cells of both copies. */
  joins: (copies: Pick<CopiesTaken, "base" | "list">) => void;
  /** Lists the row as a difference and says what a person chose for it. */
  ask: (origin: ImportDifferenceOrigin) => RowSide;
}

/** A verdict with its question answered. */
type Settled = Exclude<RowVerdict, { ask: unknown }> | "undecided";

const otherSide = (side: ImportSide): ImportSide => (side === "file" ? "local" : "file");

const sideTaken = (side: ImportSide): Exclude<RowVerdict, { ask: unknown }> => ({ take: side === "file" });

const askedVerdict = (verdict: RowVerdict, asks: boolean): RowVerdict =>
  asks && !("ask" in verdict) ? { ask: "both_changed" } : verdict;

function settled(verdict: RowVerdict, { ask }: Pick<RowRules, "ask">): Settled {
  if (!("ask" in verdict)) return verdict;
  const side = ask(verdict.ask);
  return side === "undecided" ? side : sideTaken(side);
}

/** Why the file's copy can never replace the stored row; undefined when it can. */
function irreplaceable(
  db: DatabaseSync,
  table: ProjectDataTable,
  { current, row }: Record<"current" | "row", ProjectDataRow>,
  releasedIds: ReadonlySet<string>,
): [string, ProjectDataImportConflictCategory] | undefined {
  if (belongsToAnotherOwner(table, current, row)) return [IMPORT_REASON_ZH.otherOwner, "dependency"];
  if (existingUniqueRow(db, table, row, String(row.id), releasedIds)) return [IMPORT_REASON_ZH.uniqueTaken, "unique"];
  return undefined;
}

const hasMark = (row: ProjectDataRow | undefined): boolean =>
  typeof row?.convention_confirmed_at === "string" && row.convention_confirmed_at !== "";

/** Replaces the stored row by its newer copy, unless that would move the row or take the key of another. */
function planNewerRow(
  db: DatabaseSync,
  table: ProjectDataTable,
  { current, row, full }: Record<"current" | "row" | "full", ProjectDataRow>,
  { addPlan, onConventionWithdrawn, releasedIds }: RowRules,
): void {
  const refused = irreplaceable(db, table, { current, row }, releasedIds);
  if (refused) {
    addPlan(table, row, "conflict", ...refused);
    return;
  }
  const markedThere = hasMark(row);
  keepLocalValues(table, current, row);
  if (table === "knowledge" && withdrawConventionOnUpdate(current, full, row, markedThere)) {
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

/**
 * For a row that stays, unasked, beside an alike copy: vv' = vv(here) ∨ vv(file) if D(file) ⊆ D(here), else vv(here),
 * where D is what a copy says beyond the compared content: that somebody decided a link or closed an item that the
 * other copy's list closed, and its choices.
 * Only the file has something: not joined, or the row here would pass for a copy made knowing it.
 * Only the row here has something: joined, as nothing of the file is lost.
 * Each has something the other lacks: not joined, as D(file) ⊄ D(here).
 */
function holdsAll(table: ProjectDataTable, here: ProjectDataRow, row: ProjectDataRow): boolean {
  if (table === "session_links") return holdsLink(linkRowOf(here), linkRowOf(row));
  if (table === "outstanding_items" && closedOnlyByList(closedCopy(here), closedCopy(row))) return false;
  return !isVersionedTable(table) || holdsChoices(table, here, row);
}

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

/** Whether the file, no older than the row here, says what this has in a column that is not compared and cannot be read. */
function fillsUncompared(table: VersionedTable, current: ProjectDataRow, full: ProjectDataRow): boolean {
  const standing = standingOf(String(full.vv), String(current.vv));
  if (standing !== "same" && standing !== "newer") return false;
  return filledByFile(table, current, full, keptLocalFields(table)).length > 0;
}

/** Reads one copy of an item with the status of the other. */
function takeStatus(from: ProjectDataRow, to: ProjectDataRow): void {
  for (const column of ["status", "updated_at", "retired_at"]) to[column] = from[column] ?? null;
}

/**
 * Two copies that say the same are no question, whatever was counted: the row here takes the later times. `read` is the
 * row here with the cells of it nobody can read as the file has them.
 */
function planSameContent(
  table: VersionedTable,
  current: ProjectDataRow,
  row: ProjectDataRow,
  { strategy, followsSession, citations, addPlan }: RowRules,
  read: ProjectDataRow = current,
): void {
  // A copy the row here was made knowing adds nothing, its times included.
  const known = standingOf(String(row.vv), String(current.vv)) === "older";
  const next = known ? { ...read, vv: row.vv! } : joinedAlike(table, read, row);
  // An item closed by leaving its list says so by both of its times, which therefore come from one copy: the one that
  // somebody gave its status, before one that only left.
  if (table === "outstanding_items" && !known) {
    const [mine, sent] = [closedCopy(current), closedCopy(row)];
    const later = laterTimestamp(current.updated_at, row.updated_at) && !closedOnlyByList(sent, mine);
    const theirs = later || closedOnlyByList(mine, sent);
    takeStatus(theirs ? row : current, next);
  }
  for (const column of [...citations, ...(followsSession ? PLACE_COLUMNS : [])]) next[column] = row[column] ?? null;
  const differs = Object.keys(next).some(
    (column) => column !== VERSION_COLUMN && !citations.includes(column) && next[column] !== current[column],
  );
  addPlan(table, next, differs && strategy === "newer-wins" ? "update" : "skip");
}

/** Which copy each part of a Session is from, where `settled` is its row with cells of the other copy. */
const sessionCopies = (base: ImportSide, settled: ProjectDataRow, own: ProjectDataRow) => ({
  base,
  list: settled.work_summary_json === own.work_summary_json ? base : otherSide(base),
});

/** The parts of a newer copy nobody can read, a Session's drawings and what is left of its decisions included. */
function tornParts(table: VersionedTable, id: string, { torn }: SettledCopies, rules: RowRules): readonly string[] {
  if (table !== "sessions") return torn;
  return [...torn, ...(rules.drawings.isTorn(id) ? ["source"] : []), ...(rules.hasTornLeft ? ["left_json"] : [])];
}

/** One version of a row on both sides, alike once each cell nobody can read in one copy is read in the other. */
function planSameVersion(
  table: VersionedTable,
  current: ProjectDataRow,
  full: ProjectDataRow,
  { mine, theirs }: SettledCopies,
  rules: RowRules,
): boolean {
  if (rules.asks || rules.taken || standingOf(String(full.vv), String(current.vv)) !== "same") return false;
  if (!sameContent(table, mine, theirs, rules.citations)) return false;
  if (table === "sessions" && !rules.drawings.alikeWhereRead(String(full.id))) return false;
  if (mine !== current && rules.strategy !== "newer-wins") {
    rules.addPlan(table, full, "conflict", IMPORT_REASON_ZH.fillable, "newer_content");
    return true;
  }
  rules.joins(sessionCopies("local", mine, current));
  planSameContent(table, current, theirs, rules, mine);
  return true;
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
  const alike = !rules.asks && drawnAlike && sameContent(table, current, full, rules.citations);
  if (alike && !fillsUncompared(table, current, full)) {
    planSameContent(table, current, full, rules);
    return;
  }
  const copies = settleCopies(table, current, full);
  if (planSameVersion(table, current, full, copies, rules)) return;
  const torn = tornParts(table, String(row.id), copies, rules);
  if (torn.length > 0 && !rules.taken && standingOf(String(row.vv), String(current.vv)) === "newer") {
    rules.addPlan(table, row, "conflict", tornReason(torn), "blocked");
    return;
  }
  const verdict = rules.taken ? sideTaken(rules.taken) : askedVerdict(verdictOf(row, current, rules), rules.asks);
  // Nobody can choose a copy that cannot be written, so it is no question.
  const refused = "ask" in verdict ? irreplaceable(db, table, { current, row }, rules.releasedIds) : undefined;
  if (refused) {
    rules.addPlan(table, row, "conflict", ...refused);
    return;
  }
  planAnswer(db, table, { current, row, full, copies }, verdict, rules);
}

/** Plans the side that the counts or a person chose. */
function planAnswer(
  db: DatabaseSync,
  table: VersionedTable,
  { current, row, full, copies }: Record<"current" | "row" | "full", ProjectDataRow> & { copies: SettledCopies },
  verdict: RowVerdict,
  rules: RowRules,
): void {
  const answer = settled(verdict, rules);
  if (answer === "undecided") rules.addPlan(table, row, answer);
  else if (answer.take) {
    const { theirs } = copies;
    if (theirs !== full) rules.joins(sessionCopies("file", theirs, full));
    planNewerRow(db, table, { current, row: theirs === full ? row : theirs, full: theirs }, rules);
  } else if (answer.category) rules.addPlan(table, row, "conflict", answer.reason, answer.category);
  else if (copies.mine !== current && ("ask" in verdict || rules.taken)) {
    rules.joins(sessionCopies("local", copies.mine, current));
    rules.addPlan(table, { ...copies.mine, vv: row.vv! }, "update");
  } else rules.addPlan(table, row, "keep");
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
  const { mine, theirs } = settleCopies(table, current, full);
  // A row of these tables never changes once it is written, so two copies of one ID are one version.
  if ((mine !== current || theirs !== full) && equalRows(table, mine, theirs)) {
    if (mine === current) addPlan(table, row, "skip");
    else if (rules.strategy === "newer-wins") addPlan(table, mine, "update");
    else addPlan(table, row, "conflict", IMPORT_REASON_ZH.fillable, "newer_content");
    return;
  }
  if (onlyPathsDiffer(table, current, full)) {
    addPlan(table, row, "conflict", IMPORT_REASON_ZH.onlyPathsDiffer, "path");
    return;
  }
  // The larger copy of a request or of its row is the answer under either strategy, so it is never a conflict.
  const merged = given.mergeRequest(table, current, full);
  if (merged === "keep") addPlan(table, row, "keep");
  else if (merged) planNewerRow(db, table, { current, row: theirs === full ? row : theirs, full: theirs }, rules);
  else addPlan(table, row, "conflict", IMPORT_REASON_ZH.contentDiffers, "content");
}

/** `full` carries the columns a streamed file keeps out of the planner row; the result is written to `row`. */
function withdrawImportedConvention(row: ProjectDataRow, reason: "archived" | "import_cap"): void {
  row.convention_confirmed_at = null;
  row.convention_withdrawal_json = JSON.stringify({ at: nowIso(), by: "system", reason });
}

/** A mark here stays on another text where the file has the rule marked too: a person gave it to that text as well. */
function withdrawConventionOnUpdate(
  current: ProjectDataRow,
  full: ProjectDataRow,
  row: ProjectDataRow,
  markedThere: boolean,
): boolean {
  if (!hasMark(current)) return false;
  const reason =
    full.status !== "active"
      ? "archived"
      : !markedThere && (full.title !== current.title || full.body !== current.body)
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
  last: ReadonlyMap<string, string>,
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
      sections: () => "[]",
    };
    const list = localByPage.get(local.page_id);
    if (list) list.push(entry);
    else localByPage.set(local.page_id, [entry]);
  }
  let count = 0;
  for (const [pageId, added] of addedByPage) {
    const versions = [...(localByPage.get(pageId) ?? []), ...added.map(importedVersionEntry)];
    const ordered = orderPageVersions(versions, last.get(pageId));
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

/** Counts, as migration 99 does, the evidence of a verdict in a file from before its count, rows left out here included. */
function countFileEvidence(proposals: ProjectDataRow[], evidence: readonly ProjectDataRow[]): ProjectDataRow[] {
  const counts = new Map<string, number>();
  for (const { proposal_id } of evidence) counts.set(String(proposal_id), (counts.get(String(proposal_id)) ?? 0) + 1);
  return proposals.map((row) => ({ ...row, evidence_count: row.evidence_count ?? counts.get(String(row.id)) ?? 0 }));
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
  if (table === "knowledge") return ["conflict", IMPORT_REASON_ZH.opposed, "content"];
  // Not available to the rows that cite it unless it is stored: a new row of a held group is never written.
  if (!current) return ["conflict", IMPORT_REASON_ZH.knowledgeUnavailable, "dependency"];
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

/**
 * count(verdict) = max(here, file): both copies are of one submission, and one upgraded after a deletion counted fewer.
 * The row here takes the larger count also where nothing else of the file's copy is written; an update joins it itself.
 */
function takingEvidenceCount(
  table: ProjectDataTable,
  current: ProjectDataRow | undefined,
  row: ProjectDataRow,
  addPlan: AddPlan,
): AddPlan {
  if (table !== "outstanding_cleanup_proposals" || !current) return addPlan;
  if (Number(row.evidence_count) <= Number(current.evidence_count)) return addPlan;
  return (planned, plannedRow, disposition, reason, category) => {
    if (disposition === "skip" || disposition === "keep")
      addPlan(planned, { ...current, evidence_count: row.evidence_count! }, "update");
    else addPlan(planned, plannedRow, disposition, reason, category);
  };
}

/** Whether a row is of a table whose changes are counted. */
const hasVersion = (row: ProjectDataRow): row is ProjectDataRow & { vv: string } => typeof row.vv === "string";

/** `conventionAnswer` of a row; none for one that never lost a mark, and "unreadable" where nobody can tell. */
function withdrawalAnswer(row: ProjectDataRow): KnowledgeConventionAnswer | "unreadable" | undefined {
  const json = row.convention_withdrawal_json ?? null;
  if (json === null) return undefined;
  const read = decode(CELLS.knowledge.convention_withdrawal_json, String(json));
  return read.kind === "value" ? conventionAnswer(read.value as Partial<KnowledgeConventionWithdrawal>) : "unreadable";
}

/**
 * Whether nobody answered here for the mark of a rule: it never had one, or lost it with something else. Where nobody
 * can read how it was lost, a person may have answered.
 */
const opensToMark = (row: ProjectDataRow): boolean =>
  !hasMark(row) && (withdrawalAnswer(row) ?? "consequence") === "consequence";

/** Those of `ids` that are archived here only while a newer version is active. */
const hiddenByNewer = (db: DatabaseSync, ids: readonly string[]): string[] =>
  (
    db
      .prepare(
        `SELECT k.id FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         WHERE k.status_overridden = 1`,
      )
      .all(idListJson(ids)) as Array<{ id: string }>
  ).map(({ id }) => id);

const RULE_TEXT_COLUMNS: readonly string[] = ["title", "body"];
const BESIDE_RULE_TEXT = projectDataExportTableColumns.knowledge.filter(
  (column) => !RULE_TEXT_COLUMNS.includes(column),
);

const sameRule = (here: ProjectDataRow, row: ProjectDataRow): boolean =>
  equalRows("knowledge", hydrateRow(here), row, BESIDE_RULE_TEXT);

/** A file's rows as the planner reads them, with what the steps before it took out or changed. */
interface FileContents {
  rows: FileRows;
  /** The file's projects before the rows deleted here were taken out. */
  projects: readonly ProjectDataRow[];
  sourceRootPaths: ReadonlyMap<string, string>;
  missingParents: readonly MissingParentRow[];
  /** What the deletions here keep out of the import: the rows, and their counts per project and by themselves. */
  blocked: readonly BlockedRow[];
  takenBack: TakenBack;
  withProject: ReadonlyMap<string, ProjectDataCounts>;
  alone: ProjectDataCounts;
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
  /** The file's project, which may be another one here; a link has that of the Session it starts from. */
  projectId: string;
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
  rows.outstanding_cleanup_proposals = countFileEvidence(
    rows.outstanding_cleanup_proposals,
    input.bundle.tables.outstanding_cleanup_proposal_evidence,
  );
  completeFileRequests(rows);
  // After the completions: an open request whose items are all concluded is a finished one, not work elsewhere.
  projectFileRequests(rows);
  rows.knowledge_pages = normalizePagePositions(rows.knowledge_pages);
  // Before the blocked rows: the requests of a page deleted here go with it.
  convertFilePageRequests(input.bundle.schemaVersion, rows);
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
  const { blocked, takenBack, withProject, alone } = takeBlockedRows(db, rows, input.takeBack);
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
    withProject,
    alone,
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
  private readonly pendingConventionAdds: ConventionToPlace[] = [];
  private readonly conventionsBrought: ConventionToPlace[] = [];
  private conventionsKeptLocal = 0;

  private readonly joinedVersions = perTable(() => new Map<string, string>());
  /** By the row here, which a link's file row has under another id. */
  private readonly differences = new Map<string, ImportDifference>();
  /** The rows settled from cells of both copies, by `differenceKey`. */
  private readonly copies = new Map<string, CopiesTaken>();

  private decisionSets = emptyDecisionSets();
  private readonly sameWords: SameWords;
  private readonly drawings: DiagramSets;
  private diagramSets: DiagramSetPlan = noDiagramSets();
  private itemSets = emptyItemSets();
  /** Local rows of the table being planned that give their place up. */
  private released = NO_IDS;

  private author: string | undefined;
  /** The author this database counts under from this import on, where its own may give a count it already gave. */
  private newAuthor: string | undefined;
  private fileCorrections: ReadonlySet<string> | undefined;
  private sessionProjects: ReadonlyMap<string, string> | undefined;
  private writtenSessions: ReadonlyMap<string, ProjectDataRow> | undefined;

  /**
   * `sides` is what a person chose per difference; none is chosen where it is empty. `held` are the items of the
   * groups this plan leaves as they are here, with their history (`importForks`).
   */
  public constructor(
    private readonly db: DatabaseSync,
    private readonly validated: ValidatedProjectDataImport,
    private readonly sides: ReadonlyMap<string, RowSide>,
    private readonly held: ReadonlySet<string>,
    /** Sessions left as they are here, with why a part the file has of theirs is not taken in (`cutSessions`). */
    private readonly heldSessions: ReadonlyMap<string, string>,
  ) {
    const { input } = validated;
    this.strategy = input.strategy ?? "merge";
    this.file = fileContents(db, validated);
    // The rows of a project put back are as the file has them (`takeBackProjects`).
    if (this.file.takenBack.projects.size > 0) this.author = this.newAuthor = newVersionAuthor();
    this.existingIds = perTable((table) => getRows(db, table));
    this.existingRowsById = perTable((table) => storedRowsById(db, table, this.file.rows[table]));
    addPairLinks(db, this.file.rows.session_links, this.existingRowsById.session_links);
    this.sameWords = new SameWords(db, this.file.rows, {
      stored: this.existingRowsById.sessions,
      lists: validated.rewritten.lists,
      sides,
      takesNewer: (table, row) => this.strategy === "newer-wins" && !this.file.isMasked(table, row),
      verdictOf: (here, row) =>
        verdictOf(row, here, { masked: this.file.isMasked("session_decisions", row), strategy: this.strategy }),
    });
    this.drawings = new DiagramSets(db, this.file.rows.sessions, this.file.rows.session_diagrams, {
      partsOf: filePartsOf(input.bundle.tables, (decisions) => this.sameWords.withLeft(decisions)),
      originsOf: (sessionId) => this.sameWords.originsHere(sessionId),
      asImported: (row) => importedForm("session_diagrams", row).row,
    });
    this.mergeRequest = requestMerge(this.existingRowsById, this.file.rows);
    this.parents = new ImportParents(db, this.file.rows, this.projectIds);
    this.conventionCounts = liveConventionCounts(db);
    this.pageVersions = rowsBy(this.file.rows.knowledge_page_versions, "page_id");
    // The rows of the two tables a page is judged by are all planned before the pages (`TABLE_ORDER`).
    this.pages = {
      imports: new PageImport(
        db,
        this.rows.sessions,
        this.rows.session_links,
        { schemaVersion: input.bundle.schemaVersion, projectIds: this.projectIds, blocked: this.file.blocked },
        (row) => sessionContentDiffers(db, row),
      ),
      transfers: [],
      last: new Map(),
    };
  }

  public plan(): TransferPlan {
    this.planProjects();
    for (const table of TABLE_ORDER) if (table !== "projects") this.planTable(table);
    // Each plan holds more Sessions than the one before, and a held one is not written, so this ends.
    const cut = this.cutSessions();
    if (cut.length > 0) {
      return makePlan(this.db, this.validated, this.sides, this.held, new Map([...this.heldSessions, ...cut]));
    }

    // Before the convention limit: a mark the tail withdraws gives its place back, or takes none.
    const tail = planKnowledgeTail(this.db, this.rows, this.existingRowsById.knowledge, this.held.size === 0);
    // The groups are apart, so leaving these out opposes no other: the second plan is the last.
    if (tail.held.size > 0) return makePlan(this.db, this.validated, this.sides, tail.held, this.heldSessions);
    this.weighConventions(tail);
    this.limitConventions(tail.effects);
    this.planMissingParents();
    for (const entry of this.rows.knowledge) {
      if (entry.disposition !== "conflict" || !staysReadable(entry)) continue;
      if (tail.forks.has(String(entry.row.id))) entry.reason = `${entry.reason}${IMPORT_REASON_ZH.fork}`;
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
    const entry = this.plannedRow(table, row, disposition);
    if (disposition === "conflict") Object.assign(entry, { reason, category });
    this.rows[table].push(entry);
    this.settleVersion(table, entry);
    if (disposition === "conflict" || disposition === "undecided") {
      if (disposition === "conflict") this.reported.push({ table, entry });
      // A page whose content conflicts keeps blocking its versions, so history never runs ahead of the page.
      if (!staysReadable(entry) || table === "knowledge_pages") this.conflictIds[table].add(String(row.id));
    } else if (disposition === "add" || disposition === "update") {
      this.parents.write(table, row);
      // Only a row the import writes takes its keys; the database holds those of the rows it leaves.
      for (const key of plannedUniqueKeysForRow(table, row)) {
        this.plannedUniqueKeys[table].add(key);
      }
    }
  };

  private plannedRow(table: ProjectDataTable, row: ProjectDataRow, disposition: PlannedRow["disposition"]): PlannedRow {
    const difference = this.differences.get(differenceKey(table, String((this.stored(table, row) ?? row).id)));
    const chosen = this.sameWords.chosenOf(table, String(row.id));
    const copies = this.copies.get(differenceKey(table, String(row.id)));
    const planned = { row, disposition, ...(copies && { copies }) };
    if (!difference) return { ...planned, ...(chosen && { taken: chosen }) };
    const { side } = difference;
    return { ...planned, asked: true, ...(side === "undecided" ? {} : { taken: side }) };
  }

  /**
   * What a row that both sides hold counts once the file is merged: every change either side has seen, and one more
   * where neither copy was made knowing the other and one was chosen, by a person or by a rule (`countsChoice`). So the
   * other computer takes the chosen copy instead of asking again. A row the rules here masked is no computer's version:
   * it adds nothing to the one here, unless a person chose between the two.
   */
  private settleVersion(table: ProjectDataTable, planned: PlannedRow): void {
    const { row, disposition, taken, copies } = planned;
    const here = this.stored(table, row);
    if (disposition === "add" && taken && hasVersion(row)) row.vv = this.countedHere(row.vv);
    if (!this.isSettled(table, planned) || !here || !isVersionedTable(table) || !hasVersion(row)) return;
    if (taken && table === "outstanding_items") this.settleChosenItem(here, row, disposition);
    const version = this.mergedVersion(table, { here: this.countable(here), row, taken, disposition, copies });
    if (disposition === "update") row.vv = version;
    else if (version !== here.vv) this.joinedVersions[table].set(String(here.id), version);
  }

  /** Settles what the Sessions list, now that they are planned; one left open counts nothing of the file's. */
  private settleLists(): void {
    this.sameWords.settle(this.rows.sessions);
    for (const { row, disposition } of this.rows.sessions) {
      if (!this.sameWords.isOpen("sessions", String(row.id))) {
        if (this.sameWords.isRemade(String(row.id))) row.vv = this.countedHere(String(row.vv));
        continue;
      }
      this.joinedVersions.sessions.delete(String(row.id));
      if (disposition === "update") row.vv = this.countable(this.stored("sessions", row)!).vv;
    }
  }

  private isSettled(table: ProjectDataTable, { row, disposition, taken }: PlannedRow): boolean {
    if (disposition === "keep") return taken !== undefined || this.isKeptByRule(table, row);
    return disposition === "update" || disposition === "skip";
  }

  private mergedVersion(
    table: ProjectDataTable,
    {
      here,
      row,
      taken,
      disposition,
      copies,
    }: Record<"here" | "row", ProjectDataRow & { vv: string }> & Pick<PlannedRow, "taken" | "disposition" | "copies">,
  ): string {
    const answered = taken ?? this.sameWords.answerOf(table, String(row.id));
    const leftOut = disposition === "skip" && !answered && !holdsAll(table, here, row);
    if (leftOut || this.sameWords.isOpen(table, String(row.id))) return here.vv;
    const joined = this.file.isMasked(table, row) && !answered ? here.vv : joinVersions(here.vv, row.vv);
    const read = { ...this.asMade(table, here), vv: here.vv };
    // A cell read in the other copy of one version is no choice between the two.
    return taken || (!copies && countsChoice(table, read, row)) ? this.countedHere(joined) : joined;
  }

  /**
   * An item somebody chose to keep closed is closed by them from now on, not by the list it left. Its time moves by the
   * least there is and from the row alone, not to now: where both computers choose this copy, both write the same row.
   * Only a choice against an open copy says that they keep it closed; between two closed ones it says nothing of that.
   */
  private settleChosenItem(here: ProjectDataRow, row: ProjectDataRow, disposition: PlannedRow["disposition"]): void {
    const [chosen, other] = disposition === "update" ? [row, here] : [here, row];
    if (!closedByLeaving(closedCopy(chosen))) return;
    const at = rankSuccessor("outstanding_items", chosen);
    if (other.status === "pending") this.itemSets.choices.push(keptClosedEvent(chosen, at));
    if (disposition === "update") chosen.updated_at = at;
    else this.itemSets.keptClosed.set(String(chosen.id), at);
  }

  /** Whether a row that stays has answered the file's copy though its own counts did not say so. */
  private isKeptByRule(table: ProjectDataTable, row: ProjectDataRow): boolean {
    const id = String(row.id);
    return (
      table === "session_links" || this.diagramSets.answered.has(id) || this.sameWords.answerOf(table, id) !== undefined
    );
  }

  private asMade(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
    return table === "session_decisions" ? this.sameWords.withMaker(row) : row;
  }

  private stored(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow | undefined {
    return this.existingRowsById[table].get(String(row.id));
  }

  /**
   * A row here with the vector it goes on from: unreadable(vv) => the database takes a new author, and vv = {author: 1}.
   * The code is made with the plan and stored by the write (`writePlanned`); a row repaired before the plan would make
   * every preview out of date.
   */
  private countable(here: ProjectDataRow): ProjectDataRow & { vv: string } {
    if (hasVersion(here) && parseVersionVector(here.vv)) return here;
    this.author = this.newAuthor ??= newVersionAuthor();
    return { ...here, vv: countedVersion("", this.author) };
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
    for (const original of this.file.projects) {
      const row = { ...original };
      const id = String(row.id);
      const rootPath = String(row.root_path);
      const deletedHere = this.file.withProject.get(id);
      const selected: SelectedProject = {
        id,
        name: String(row.name),
        sourceRootPath: this.file.sourceRootPaths.get(id) ?? rootPath,
        rootPath,
        ...(deletedHere ? { deletedHere } : {}),
      };
      if (deletedHere?.projects) this.selectedProjects.push({ ...selected, resolution: "conflict" });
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
      this.addPlan("projects", row, "conflict", IMPORT_REASON_ZH.duplicateProject, "unique");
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
      if (!projectId || !this.available("projects", projectId)) return IMPORT_REASON_ZH.projectUnavailable;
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
    if (table === "sessions") this.settleLists();
    if (table === "outstanding_item_events") this.planChoices();
    for (const here of this.sameWords.chosenHere(table)) {
      this.joinedVersions[table].set(String(here.id), this.countedHere(this.countable(here).vv));
    }
  }

  /** Adds the events of the items kept closed; one is here or in the file where the same choice was made before. */
  private planChoices(): void {
    const table = "outstanding_item_events";
    for (const event of this.itemSets.choices) {
      if (!this.existingIds[table].has(String(event.id))) this.addPlan(table, event, "add");
    }
  }

  /**
   * The Sessions the import would write, or ask about by their decisions, without one of the drawings, decisions or
   * items the file has for them, with why it is refused. Their counts would say that this computer has seen what was
   * refused.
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
    // Who made the decisions of an open one is settled for all of them, or for none.
    return [...cut].filter(([id]) => written.has(id) || this.sameWords.asksByDecisions(id));
  }

  /** What the file has of a Session and the import refuses; what was deleted here is no part of the plan. */
  private refusedParts(): MissingParentRow[] {
    const tables = ["session_diagrams", "session_decisions", "outstanding_items"] as const;
    return [
      ...this.file.missingParents.filter(({ table }) => tables.some((part) => part === table)),
      ...tables.flatMap((table) =>
        this.rows[table].flatMap((entry) =>
          entry.disposition === "conflict" && !staysReadable(entry)
            ? [{ table, row: entry.row, reason: entry.reason ?? "" }]
            : [],
        ),
      ),
    ];
  }

  /** The rows that stand for a list or set of their Session are placed together before any is planned by itself. */
  private planSets(table: ProjectDataTable): void {
    const { db, rows, validated } = this;
    const { lists } = validated.rewritten;
    const { swaps } = this.sameWords;
    const fileRows = this.file.rows;
    const issueOf = (row: ProjectDataRow) => this.issueOf(table, row);
    if (table === "session_decisions") {
      this.decisionSets = planDecisionSets(db, fileRows[table], rows.sessions, lists, swaps, issueOf);
      this.released = this.decisionSets.released;
    } else if (table === "session_diagrams") {
      this.diagramSets = this.drawings.plan(rows.sessions, issueOf);
      this.released = this.diagramSets.removed;
    } else if (table === "outstanding_items") {
      this.itemSets = planItemSets(db, fileRows[table], rows.sessions, lists, swaps, issueOf);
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
    const row = this.asMade(table, inFile ? placedRow(hydrateRow(sourceRow), inFile) : { ...sourceRow });
    const dependencyError = this.issueOf(table, row);
    const stored = this.existingRowsById[table].get(String(row.id));
    keepKeyHere(row, stored);
    // Both sides of an item take its place; each copy that left keeps the time it left (`settleShared`).
    const current = stored && this.asMade(table, here ? placedRow(stored, here) : stored);
    // A local decision that stays listed and moves, or of which the Session that stays says something else, is written
    // even where the copies now agree.
    const moved =
      table === "session_decisions" &&
      stored !== undefined &&
      (stored.origin !== current?.origin ||
        stored.left_json !== current?.left_json ||
        (here?.retiredAt === null &&
          (stored.position !== here.position || stored.retired_at !== null || stored.text !== here.text)));
    const writeOnce = writeOnceColumns(table);
    for (const column of writeOnce) row[column] ??= current?.[column] ?? null;
    return {
      table,
      row,
      projectId: this.fileProjectOf(sourceRow),
      current,
      stored,
      moved,
      writeOnce,
      dependencyError,
      plan: takingReferences(current, writeOnce, takingEvidenceCount(table, current, row, this.addPlan)),
    };
  }

  private fileProjectOf(row: ProjectDataRow): string {
    if (typeof row.project_id === "string") return row.project_id;
    this.sessionProjects ??= new Map(
      this.file.rows.sessions.map((session) => [String(session.id), String(session.project_id)]),
    );
    const { sessionProjects } = this;
    return sessionProjects.get(String(row.session_id)) ?? sessionProjects.get(String(row.related_session_id)) ?? "";
  }

  /** Why the import leaves a row out whatever it says: a value of it here nobody can read, or a part of a Session. */
  private refusalOf(
    table: ProjectDataTable,
    id: string,
  ): [reason: string, cause: "blocked" | "dependency"] | undefined {
    if (table === "session_decisions" && this.sameWords.hasUnreadableLeft(id))
      return [IMPORT_REASON_ZH.leftUnreadable, "blocked"];
    const part = table === "sessions" ? this.heldSessions.get(id) : undefined;
    return part === undefined ? undefined : [`${IMPORT_REASON_ZH.partRefused}${part}`, "dependency"];
  }

  private planRow(entry: FileEntry): void {
    const { table, row, current, writeOnce, dependencyError, plan } = entry;
    const refusal = this.refusalOf(table, String(row.id));
    if (refusal) {
      plan(table, row, "conflict", ...refusal);
      return;
    }
    // A Session the import cannot write keeps its items as they are.
    if (table === "outstanding_items" && this.itemSets.unplanned.has(String(row.source_session_id))) {
      if (current) plan(table, row, equalRows(table, current, row, writeOnce) ? "skip" : "keep");
      else plan(table, row, "conflict", dependencyError ?? IMPORT_REASON_ZH.sessionNotImported, "dependency");
      return;
    }
    if (this.decisionSets.keepIds.has(String(row.id)) || this.diagramSets.keepIds.has(String(row.id))) {
      plan(table, row, "keep");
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
    else if (table === "session_links") {
      const ask = (origin: ImportDifferenceOrigin) => this.ask(entry, current, origin);
      planLink(current, row, { strategy: this.strategy, addPlan: this.addPlan, ask });
    } else this.planStored(entry, current);
  }

  private planStored(entry: FileEntry, current: ProjectDataRow): void {
    const { table, row, stored, moved, writeOnce, plan } = entry;
    const id = String(row.id);
    const { db, sides } = this;
    const key = differenceKey(table, id);
    if (this.sameWords.answerOf(table, id) === "undecided") {
      plan(table, row, "undecided");
      return;
    }
    const refusal = this.sameWords.refusalOf(table, id);
    if (refusal) {
      plan(table, row, "conflict", refusal.reason, refusal.category);
      return;
    }
    // A copy closed by leaving a list that lost has no say: both sides are read with the other copy's status. Except
    // where a person was shown both copies as they are.
    const overruled = table === "outstanding_items" && !sides.has(key) ? this.itemSets.overruled.get(id) : undefined;
    const read: ProjectDataRow = { ...current };
    if (overruled !== undefined) takeStatus(...(overruled ? ([row, read] as const) : ([read, row] as const)));
    // Two copies of one write can record different leaving times: the local one then changes with nothing taken.
    const restamped = typeof read.retired_at === "string" && typeof stored?.retired_at === "string";
    const changed = moved || overruled === true || (restamped && stored.retired_at !== read.retired_at);
    planExistingRow(db, table, read, row, {
      strategy: this.strategy,
      addPlan: (rowTable, plannedRow, disposition, reason, category) => {
        // Alike after the above, yet one side of what was compared is not what is stored or what was sent.
        const unwritten = changed ? "update" : overruled === false ? "keep" : "skip";
        const settled = disposition === "skip" ? unwritten : disposition;
        const waits = settled === "update" && this.sameWords.isOpen(table, id);
        plan(rowTable, plannedRow, waits ? "undecided" : settled, reason, category);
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
      asks: table === "sessions" && this.sameWords.asks(id),
      hasTornLeft: table === "sessions" && this.sameWords.hasTornLeft(id),
      joins: (copies) => this.copies.set(key, { ...copies, sent: row }),
      taken: this.diagramSets.taken.has(id) ? "file" : this.sameWords.chosenOf(table, id),
      mergeRequest: this.mergeRequest,
      ask: (origin) => {
        return this.sameWords.answerOf(table, id) ?? this.ask(entry, current, origin);
      },
    });
  }

  private ask({ table, row, projectId }: FileEntry, local: ProjectDataRow, origin: ImportDifferenceOrigin): RowSide {
    if (!isVersionedTable(table)) throw new Error(`${table} has no differences.`);
    const id = String(row.id);
    const given = this.sides.get(differenceKey(table, id)) ?? "undecided";
    const side = this.sameWords.isOpen(table, id) ? "undecided" : given;
    const newer = newerSide(table, local, row);
    this.differences.set(differenceKey(table, String(local.id)), {
      projectId,
      table,
      id,
      origin,
      newer,
      local,
      file: row,
      side,
      // Its Session says who made a decision and what is left of it, so that is no part of this question.
      ...(table === "session_decisions" && {
        beside: () => ({
          origin: { local: String(local.origin), file: String(row.origin) },
          left: this.sameWords.leftTexts(local, row),
        }),
      }),
      ...(table === "sessions" && {
        beside: () => ({ drawings: this.drawings.differing(id), ...this.sameWords.differing(id) }),
      }),
    });
    return side;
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
      this.pendingConventionAdds.push({ row, projectId: this.projectIds.get(projectId) ?? projectId, stored: false });
    }
  }

  /**
   * A mark is a person's word on one text of a rule. The file's is brought to a rule that is here where nobody answered
   * for it on this computer (`opensToMark`) and that the import leaves active, out of doubt and with the text it was
   * given to. No version or time says which came first: no answer is never the later one.
   */
  private weighConventions({ supersession: { superseded, released } }: KnowledgeTail): void {
    const { db, rows, existingRowsById, projectIds } = this;
    const said = this.file.rows.knowledge.filter((row) => {
      const here = existingRowsById.knowledge.get(String(row.id));
      if (!here || here.project_id !== projectIds.get(String(row.project_id))) return false;
      return hasMark(row) || withdrawalAnswer(row) === "person";
    });
    if (said.length === 0) return;
    const ids = new Set(said.map(({ id }) => String(id)));
    const planned = new Map(rows.knowledge.map((entry) => [String(entry.row.id), entry]));
    const doubted = inDoubtAfter(
      db,
      [...ids],
      writtenById(rows, "knowledge_feedback", hydrateRow),
      writtenById(rows, "sessions"),
    );
    const hidden = new Set([...superseded, ...hiddenByNewer(db, [...ids])]);
    for (const id of released) hidden.delete(id);
    for (const row of said) {
      const id = String(row.id);
      const here = existingRowsById.knowledge.get(id)!;
      const entry = planned.get(id);
      const after = entry?.disposition === "update" ? entry.row : here;
      if (hasMark(row) === hasMark(here)) continue;
      // `status` is the rule's own; it is shown unless a newer version hides it.
      const eligible = after.status === "active" && !hidden.has(id) && !doubted.has(id);
      if (!hasMark(row)) {
        if (eligible && hasMark(after)) this.conventionsKeptLocal += 1;
      } else if (eligible && opensToMark(here) && !this.held.has(id) && sameRule(after, row)) {
        this.pendingConventionAdds.push({ row, projectId: String(here.project_id), stored: true });
      } else this.conventionsKeptLocal += 1;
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
    for (const place of this.pendingConventionAdds) {
      const { row, projectId, stored } = place;
      if (takesNoPlace.has(String(row.id))) continue;
      const taken = conventionCounts.get(projectId) ?? 0;
      if (taken < KNOWLEDGE_CONVENTION_LIMIT) {
        conventionCounts.set(projectId, taken + 1);
        this.conventionsBrought.push(place);
      } else if (stored) {
        this.conventionsKeptLocal += 1;
      } else {
        withdrawImportedConvention(row, "import_cap");
        conventionsWithdrawn.push(String(row.id));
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
    const renumbering = planPageVersionNumbers(this.db, rows.knowledge_page_versions, this.pages.last);
    return {
      digest: this.digest(tail, requestEffects, renumbering.localRenumbers),
      strategy: this.strategy,
      rows,
      projectIds: this.projectIds,
      takenBack: this.file.takenBack,
      deletedAlone: this.file.alone,
      selectedProjects: this.selectedProjects,
      remappedPaths: this.file.remappedPaths,
      autoRemaps: this.autoRemaps,
      differences: this.listedDifferences(),
      ties: this.sameWords.ties((table, id) => {
        const difference = this.differences.get(differenceKey(table, id));
        if (!difference) return [];
        const { projectId, newer, local } = difference;
        return [{ projectId, table, id, newer, name: differenceName(table, hydrateRow(local)) }];
      }),
      ...conflictReport(this.reported),
      pageVersionRenumbers: renumbering.localRenumbers,
      requestEffects,
      renumbered: renumbering.count > 0 ? { knowledge_page_versions: renumbering.count } : {},
      decisionSets,
      diagramSets,
      itemSets,
      sameWords: this.sameWords,
      supersession: tail.supersession,
      doubtedConventions: tail.doubted,
      knowledgeForks: tail.forks.size,
      replacedLocal: replacedLocalCounts(decisionSets, itemSets, diagramSets),
      conventionsWithdrawn: this.conventionsWithdrawn.length,
      conventionsBrought: this.conventionsBrought,
      conventionsKeptLocal: this.conventionsKeptLocal,
      instantsRewritten: this.validated.instantsRewritten,
      knowledgeSessionCleared: rows.knowledge.filter(({ row, disposition }) =>
        takesCitation(
          // A write-once citation the row keeps here (`writeOnceColumns`) is not taken away.
          this.file.citationsEmptied.get(String(row.id))?.filter((column) => (row[column] ?? null) === null),
          disposition,
          this.existingRowsById.knowledge.get(String(row.id)),
        ),
      ).length,
      unreadableCells: this.writtenUnread(),
      replacedCells: PROJECT_DATA_CARRIED_TABLES.flatMap((table) =>
        rows[table].flatMap(({ row, disposition }) => {
          const here = disposition === "update" && this.stored(table, row);
          return here ? replacedCells(table, here, hydrateRow(row)) : [];
        }),
      ),
      notCarried: countNotCarried(this.validated.input.bundle.tables),
      pages: this.pages,
      joinedVersions: this.joinedVersions,
      newAuthor: this.newAuthor,
    };
  }

  /** How many cells nobody can read the import writes. */
  private writtenUnread(): number {
    const { unread } = this.validated.rewritten;
    if (unread.size === 0) return 0;
    return PROJECT_DATA_CARRIED_TABLES.flatMap((table) =>
      this.rows[table].flatMap(({ row, disposition }) =>
        (disposition === "add" || disposition === "update") && unread.has(rowKey(table, row))
          ? unreadableColumns(table, hydrateRow(row)).filter(({ derived }) => !derived)
          : [],
      ),
    ).length;
  }

  /** By project, table and place in the file, which is the order they are paged in. */
  private listedDifferences(): ImportDifference[] {
    const projects = new Map(this.file.projects.map(({ id }, index) => [String(id), index]));
    const order = ({ projectId, table }: ImportDifference) =>
      (projects.get(projectId) ?? 0) * TABLE_ORDER.length + TABLE_ORDER.indexOf(table);
    return [...this.differences.values()].sort((left, right) => order(left) - order(right));
  }

  private digest(
    tail: KnowledgeTail,
    requestEffects: readonly RequestEffect[],
    pageVersionRenumbers: TransferPlan["pageVersionRenumbers"],
  ): string {
    const { itemSets, decisionSets } = this;
    const sameWords = this.sameWords.digest();
    return computePlanDigest({
      source: this.validated.planSource(),
      entries: planDigestEntries(this.rows, this.existingRowsById),
      extra: {
        projectIds: [...this.projectIds].sort(),
        selectedProjects: this.selectedProjects,
        deletedAlone: this.file.alone,
        autoRemaps: this.autoRemaps,
        pageVersionRenumbers,
        removedDecisions: [...decisionSets.removeIds].sort(),
        removedDiagrams: [...this.diagramSets.removed].sort(),
        drawings: this.drawings.digest(),
        decisionPlacements: itemSetsDigest(decisionSets),
        ...(sameWords.length > 0 ? { sameWords } : {}),
        knowledgeTail: [
          ...tail.effects.map((e) => [e.id, e.archived, e.conventionWithdrawn, e.localVersion]),
          ...tail.supersession.released.map((id) => [id, "released"]),
        ],
        // Conventions never move a version, so only the names of the rules they come to or leave make a preview stale.
        conventionsWithdrawn: [...this.conventionsWithdrawn].sort(),
        ...(this.conventionsBrought.length > 0
          ? { conventionsBrought: this.conventionsBrought.map(({ row }) => String(row.id)).sort() }
          : {}),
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
  sides: ReadonlyMap<string, RowSide> = NO_SIDES,
  held: ReadonlySet<string> = NO_IDS,
  heldSessions: ReadonlyMap<string, string> = new Map(),
): TransferPlan {
  return new ImportPlanner(db, validated, sides, held, heldSessions).plan();
}

/**
 * The plan of an import with its choices applied. What the request was made on is the plan nobody chose anything in,
 * the one a preview shows: it is made first and both digests are held against it, then the choices are planned with
 * everything that follows from them (a Session's lists, its diagrams, superseded Knowledge).
 */
function planChosen(db: DatabaseSync, validated: ValidatedProjectDataImport): TransferPlan {
  const { expectedPlanDigest, choices } = validated.input;
  const previewed = makePlan(db, validated);
  if (expectedPlanDigest !== undefined && expectedPlanDigest !== previewed.digest) {
    throw new ProjectDataTransferError("import_plan_changed", TRANSFER_REFUSAL.planChanged);
  }
  const differences = describeDifferences(previewed.differences, validated.contentDigest(), previewed.strategy);
  if (differences && !choices) {
    throw new ProjectDataTransferError("import_choices_required", TRANSFER_REFUSAL.choicesRequired);
  }
  if (choices && choices.digest !== differences?.digest) {
    throw new ProjectDataTransferError("import_plan_changed", TRANSFER_REFUSAL.planChanged);
  }
  if (!choices) return previewed;
  const sides = sidesTaken(previewed.differences, choices);
  return [...sides.values()].every((side) => side === "undecided") ? previewed : makePlan(db, validated, sides);
}

/**
 * The records with a convention mark, or that lost one with nobody's answer, that the planned rows leave in doubt, by
 * the rule over the reports and Sessions as they will be: the records written, those a written report names and those a
 * written Session reported.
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
  const losing = affected.filter((id) => {
    const row = written.get(id) ?? stored.get(id);
    return hasMark(row) || (row && withdrawalAnswer(row) === "consequence");
  });
  return inDoubtAfter(db, losing, feedback, sessions);
}

/** Those of `knowledgeIds` in doubt by the reports and Sessions here with the written ones over them. */
function inDoubtAfter(
  db: DatabaseSync,
  knowledgeIds: readonly string[],
  feedback: ReadonlyMap<string, ProjectDataRow>,
  sessions: ReadonlyMap<string, ProjectDataRow>,
): Set<string> {
  const reports = new Map(
    rowsByIds(db, "knowledge_feedback", "knowledge_id", knowledgeIds).map((row) => [String(row.id), row]),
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
  return new Set(knowledgeIds.filter((id) => standsInDoubt(byKnowledge.get(id) ?? [], sessionOf)));
}

function conflictReport(
  reported: ReadonlyArray<{ table: ProjectDataTable; entry: PlannedRow }>,
): Pick<TransferPlan, "conflicts" | "conflictDetailsTruncated" | "conflictGroups"> {
  const conflicts: ProjectDataImportConflict[] = [];
  const groups = new Map<string, ProjectDataImportConflictGroup>();
  for (const { table, entry } of reported) {
    const id = sliceWholeCharacters(String(entry.row.id), 0, MAX_CONFLICT_ID_LENGTH);
    const reason = entry.reason ?? IMPORT_REASON_ZH.unnamed;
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

/** The rows of a table that the import writes. */
function writtenById(
  rows: TransferPlan["rows"],
  table: ProjectDataTable,
  read = (row: ProjectDataRow) => row,
): Map<string, ProjectDataRow> {
  return new Map(
    rows[table]
      .filter(({ disposition }) => disposition === "add" || disposition === "update")
      .map(({ row }) => [String(row.id), read(row)]),
  );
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
  // The rules read only columns the plan keeps (`plannerColumns`): a whole row back in memory for each written one is
  // the file's text a second time. Only a report is judged by a column that is not kept.
  const written = writtenById(rows, "knowledge");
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
  const doubts = plannedDoubts(
    db,
    written,
    writtenById(rows, "knowledge_feedback", hydrateRow),
    writtenById(rows, "sessions"),
  );
  const { held, opened: forks } = importForks(
    db,
    {
      planned,
      archived: superseded,
      released,
      // A row the import refuses is not the file's to give, unless this computer has the item all the same.
      file: rows.knowledge.flatMap((entry) =>
        entry.disposition === "conflict" && !staysReadable(entry) && !storedKnowledge.has(String(entry.row.id))
          ? []
          : [chainRow(entry.row)],
      ),
      storedStatus: (id) => storedKnowledge.get(id)?.status as string | undefined,
      history: rows.knowledge_audit.map(({ row }) => row),
      added: new Set(writtenById(rows, "knowledge_audit").keys()),
    },
    judge,
  );

  const ids = [...new Set([...superseded, ...doubts])].sort();
  const stored = new Map(rowsByIds(db, "knowledge", "id", ids).map((row) => [String(row.id), row]));
  const storedDoubts = new Set(conventionsInDoubt(db, ids));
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
    plan.sameWords.remade().length > 0 ||
    plan.diagramSets.removed.size > 0 ||
    plan.itemSets.writes > 0 ||
    plan.conventionsBrought.some(({ stored }) => stored) ||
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
    const fromFile = new Map(plan.rows[table].map((entry) => [String(entry.row.id), entry]));
    for (const id of new Set(ids)) {
      const { disposition, asked } = fromFile.get(id) ?? {};
      if (disposition === "add" || disposition === "update") continue;
      if (!asked && (disposition === "skip" || disposition === "keep")) counts[disposition][table]! -= 1;
      counts.update[table] = (counts.update[table] ?? 0) + 1;
    }
  };
  const { superseded, released } = plan.supersession;
  countWritten("knowledge", [
    ...superseded,
    ...released,
    ...plan.doubtedConventions,
    ...plan.conventionsBrought.map(({ row }) => String(row.id)),
  ]);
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
    deletedAlone: plan.deletedAlone,
    remappedPaths: plan.remappedPaths,
    autoRemaps: plan.autoRemaps,
    conflictDetails: plan.conflicts,
    conflictDetailsTruncated: plan.conflictDetailsTruncated,
    conflictGroups: plan.conflictGroups,
    ...(plan.conventionsWithdrawn > 0 ? { conventionsWithdrawn: plan.conventionsWithdrawn } : {}),
    ...(plan.conventionsBrought.length > 0 ? { conventionsBrought: plan.conventionsBrought.length } : {}),
    ...(plan.conventionsKeptLocal > 0 ? { conventionsKeptLocal: plan.conventionsKeptLocal } : {}),
    ...(plan.knowledgeForks > 0 ? { knowledgeForks: plan.knowledgeForks } : {}),
    ...(plan.instantsRewritten > 0 ? { instantsRewritten: plan.instantsRewritten } : {}),
    ...(plan.knowledgeSessionCleared > 0 ? { knowledgeSessionCleared: plan.knowledgeSessionCleared } : {}),
    ...(plan.unreadableCells > 0 ? { unreadableCells: plan.unreadableCells } : {}),
    ...(plan.replacedCells.length > 0 ? { unreadableReplaced: plan.replacedCells.length } : {}),
    ...(Object.keys(plan.notCarried).length > 0 ? { notCarried: plan.notCarried } : {}),
  };
}

/** The rows left out with the projects deleted here, by table over all of them. */
function deletedWithProjects(projects: ProjectDataImportPreview["selectedProjects"]): ProjectDataCounts {
  const total: ProjectDataCounts = {};
  for (const { deletedHere = {} } of projects) {
    for (const table of PROJECT_DATA_TABLES) {
      if (deletedHere[table]) total[table] = (total[table] ?? 0) + deletedHere[table];
    }
  }
  return total;
}

function rowValues(table: ProjectDataTable, row: ProjectDataRow, columns: readonly string[]): ProjectDataValue[] {
  return columns.map((column) => {
    const value = projectDataColumnValue(table, row, column);
    if (value === undefined) {
      throw new ProjectDataTransferError(
        "invalid_bundle",
        inEachLanguage((language) => TRANSFER_REFUSAL_OF.columnMissing[language](table, column)),
      );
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
  // The planner puts what this machine has of its own into the row of a versioned table, so an update writes it back
  // unchanged, or as the file says it where nobody can read it here.
  const derived = isVersionedTable(table) ? [] : keptLocalFields(table);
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

/** Whether the stored verification of a Session row says it is still in progress; one nobody can read does not. */
function isInProgressRow(row: ProjectDataRow): boolean {
  return withoutWord(readVerification(row.verification_json as string | null), "running")?.status === "in_progress";
}

/** Whether a Session row is out of progress; one whose verification nobody can read may still be in it. */
const isFinishedRow = (row: ProjectDataRow): boolean =>
  !isInProgressRow(row) && readVerification(row.verification_json as string | null).kind !== "unreadable";

/** A work event of K_local (`LOCAL_FACT_KEYS`): a file carries no origin, so the field alone tells it. */
function isLocalFactEvent(row: ProjectDataRow): boolean {
  return LOCAL_FACT_KEYS.has(withoutWord(readEventDetails(row.details_json as string | null), "again")?.field);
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

/** The file's marks on the rules that were here, with their own times; a rule new here has its own in its row. */
function bringConventions(db: DatabaseSync, brought: TransferPlan["conventionsBrought"]): void {
  const write = db.prepare(
    "UPDATE knowledge SET convention_confirmed_at = ?, convention_withdrawal_json = NULL WHERE id = ?",
  );
  for (const { row, stored } of brought) if (stored) write.run(row.convention_confirmed_at!, row.id!);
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

  public writeExport(scope: ProjectDataExportScope, target: string, maxBytes?: number): ProjectDataExportResult {
    return writeProjectDataExport(this.db, scope, redactArchitectureDiagramSource, target, maxBytes);
  }

  /** `rowsDirectory`: where the rows of its differences are put for `differences` to page through. */
  public preview(validated: ValidatedProjectDataImport, rowsDirectory?: string): ProjectDataImportPreview {
    const { revision, plan, identities } = runReadTransaction(this.db, () => {
      const revision = readDataRevision(this.db);
      const plan = makePlan(this.db, validated);
      return { revision, plan, identities: identifyDifferences(this.db, plan.differences) };
    });
    if (rowsDirectory !== undefined && plan.differences.length > 0) {
      writeDifferenceRows(differenceRowsPath(rowsDirectory, plan.digest, revision), plan.differences, identities);
    }
    const differences = describeDifferences(plan.differences, validated.contentDigest(), plan.strategy);
    const ties = plan.ties.length > 0 ? { ties: markedTies(plan.ties, plan.differences, identities) } : {};
    return { ...previewFromPlan(plan), ...(differences ? { differences: { ...differences, ...ties } } : {}) };
  }

  /** One page of the rows a preview put in the directory; undefined when it was made on other data than is here now. */
  public differences(rowsDirectory: string, query: ImportDifferencesQuery): ImportDifferencesPage | undefined {
    return runReadTransaction(this.db, () => {
      const digest = query.options.expectedPlanDigest;
      if (digest === undefined) return undefined;
      return readDifferenceRows(this.db, differenceRowsPath(rowsDirectory, digest, readDataRevision(this.db)), query);
    });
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
      plan: planChosen(this.db, validated),
    }));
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
      failed: () => new ProjectDataTransferError("project_backup_failed", TRANSFER_REFUSAL.backupFailed),
      expected: planWritesData(planned.plan),
    };
    return runImmediateTransactionWithBackup(this.db, this.databasePath, backup, (backUp) => {
      const plan = readDataRevision(this.db) === planned.revision ? planned.plan : planChosen(this.db, validated);
      const changed = planWritesData(plan);
      const backupFileName = changed ? backUp() : undefined;
      const before = sessionsBeforeImport(
        this.db,
        plan.rows.sessions.filter((entry) => entry.disposition === "update").map(({ row }) => String(row.id)),
      );
      const writtenAt = nowIso();
      const replacedUnreadable = keepReplacedCells(this.db, plan.replacedCells, writtenAt);
      if (plan.newAuthor) writeVersionAuthor(this.db, plan.newAuthor);
      takeBackProjects(this.db, plan.takenBack);
      applyPageVersionRenumbers(this.db, plan.pageVersionRenumbers);
      applyDecisionSets(this.db, plan.decisionSets, plan.sameWords, plan.replacedCells, writtenAt);
      applyDiagramSets(this.db, plan.diagramSets);
      applyItemSets(this.db, plan.itemSets);
      for (const table of TABLE_ORDER) writeRows(this.db, table, plan.rows[table]);
      const written = (table: ProjectDataTable) =>
        plan.rows[table].filter((entry) => entry.disposition === "add" || entry.disposition === "update");
      hideInTextHistory(this.db, [
        ...before.keys(),
        ...written("work_events").map(({ row }) => String(row.session_id)),
      ]);
      noteReplacedValues(this.db, before, nowIso());
      moveImportedMarks(this.db, before.keys());
      // A record the file takes out of progress keeps no identity of a checkout (the file never carries one).
      for (const { row, disposition } of plan.rows.sessions) {
        if (disposition === "update" && isFinishedRow(hydrateRow(row))) deleteLocalFacts(this.db, String(row.id));
      }
      syncPageVersionCounters(this.db, [
        ...new Set([
          ...written("knowledge_page_versions").map((entry) => String(entry.row.page_id)),
          ...written("knowledge_pages").map((entry) => String(entry.row.id)),
        ]),
      ]);
      applyRequestEffects(this.db, plan.requestEffects);
      bringConventions(this.db, plan.conventionsBrought);
      withdrawConventionsInDoubt(this.db, plan.doubtedConventions, nowIso());
      // After every planned row is in place and before nothing else moves a receipt revision.
      const transferred = plan.pages.imports.settle(plan.pages.transfers);
      returnReferences(this.db);
      showSupersession(this.db, plan.supersession, nowIso());
      writeVersions(this.db, plan);
      const preview = previewFromPlan(plan);
      const importedAt = nowIso();
      const taken = plan.differences.length > 0 ? countTaken(plan.differences) : undefined;
      // Counts only, and no path: of row contents, just the texts nobody could read that have no other history.
      const remapCounts = JSON.stringify({
        explicit: plan.remappedPaths,
        automatic: plan.autoRemaps.map((entry) => ({ projects: 1, snapshots: entry.snapshots })),
        strategy: plan.strategy,
        updates: preview.updates,
        keptLocal: preview.keptLocal,
        renumbered: preview.renumbered,
        replacedLocal: preview.replacedLocal,
        changed,
        taken,
        deletedHere: deletedWithProjects(preview.selectedProjects),
        deletedAlone: preview.deletedAlone,
        ...(replacedUnreadable.length > 0 ? { replacedUnreadable } : {}),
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
        ...(taken ? { taken } : {}),
        ...(backupFileName ? { backupFileName } : {}),
      };
    });
  }
}
