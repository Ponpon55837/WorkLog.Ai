import {
  MAX_STORED_APPLIES_TO_ENTRIES,
  MAX_STORED_APPLIES_TO_ENTRY_LENGTH,
  PROJECT_DATA_EXPORT_COLUMNS,
  type ProjectDataRow,
  type ProjectDataTable,
} from "@work-intelligence/core";
import {
  importedAgentReviewPagesSchema,
  importedAgentReviewResultsSchema,
  importedAppliesToSchema,
  importedChangedFileChangesSchema,
  importedChangedFilesProvenanceSchema,
  importedChangedFilesSchema,
  importedConventionWithdrawalSchema,
  importedKnowledgePageSectionsSchema,
  importedKnowledgeReviewSchema,
  importedKnowledgeSnapshotSchema,
  importedReportBlocksSchema,
  importedTextListSchema,
  importedUpdateLogCellSchema,
  importedVerificationSchema,
  importedWorkSummarySchema,
  reportPresentationStateSchema,
} from "@work-intelligence/schema";

interface ColumnShape {
  readonly schema: { safeParse(value: unknown): { success: boolean } };
  readonly expected: string;
}

/** A column whose shape `createProjectDataRowChecker` checks on the file's row; masking never changes its value. */
type CheckedWithRow = "row checker";

/** A column whose readers take any JSON value. */
type AnyJson = "any JSON";

type Shape = ColumnShape | CheckedWithRow | AnyJson;

type JsonColumn<Table extends ProjectDataTable> = Extract<
  (typeof PROJECT_DATA_EXPORT_COLUMNS)[Table][number],
  `${string}_json`
>;

/** Every exported JSON column has an entry, so a column added without one does not compile. */
type ImportedJsonShapes = {
  readonly [Table in ProjectDataTable as [JsonColumn<Table>] extends [never] ? never : Table]: {
    readonly [Column in JsonColumn<Table>]: Shape;
  };
};

export interface ColumnShapeIssue {
  column: string;
  expected: string;
}

const TEXT_LIST: ColumnShape = { schema: importedTextListSchema, expected: "必須是文字清單。" };
const APPLIES_TO: ColumnShape = {
  schema: importedAppliesToSchema,
  expected: `必須是最多 ${MAX_STORED_APPLIES_TO_ENTRIES} 筆、每筆最多 ${MAX_STORED_APPLIES_TO_ENTRY_LENGTH.toLocaleString("en-US")} 字元的文字清單（遮蔽憑證之後計算）。`,
};
const WORK_SUMMARY: ColumnShape = {
  schema: importedWorkSummarySchema,
  expected: "不是有效的工作摘要：必須是物件，outcomes、scope、decisions、verification、nextSteps 若有就是文字清單。",
};
const UPDATE_LOG_CELL: ColumnShape = { schema: importedUpdateLogCellSchema, expected: "必須是物件。" };
const VERIFICATION: ColumnShape = {
  schema: importedVerificationSchema,
  expected: "不是有效的驗證結果：必須是物件，有文字的 status，summary 若有就是文字，gaps 若有就是文字清單。",
};
const SNAPSHOT: ColumnShape = {
  schema: importedKnowledgeSnapshotSchema,
  expected: "不是有效的知識內容：必須是物件。",
};
const PAGE_SECTIONS: ColumnShape = {
  schema: importedKnowledgePageSectionsSchema,
  expected:
    "不是有效的知識頁章節：必須是清單，每個章節有文字的 heading 和 content，sourceSessionIds 若有就是文字清單。",
};
const REPORT_BLOCKS: ColumnShape = {
  schema: importedReportBlocksSchema,
  expected: "不是有效的報告段落：必須是清單，每段有文字的 title 和 detail，sourceSessionIds 是文字清單。",
};

/**
 * The shape an import needs of each JSON column it stores: a reader fails on any other, or takes it for empty.
 *
 * @internal test-only outside this module: the enumeration of boundary values is made from it.
 */
export const IMPORTED_JSON_SHAPES: ImportedJsonShapes = {
  sessions: {
    work_summary_json: WORK_SUMMARY,
    changed_files_json: { schema: importedChangedFilesSchema, expected: "必須是清單。" },
    changed_files_provenance_json: {
      schema: importedChangedFilesProvenanceSchema,
      expected: "不是有效的檔案來源：必須是清單，每筆有文字的 path，sources 是文字清單，references 若有就是清單。",
    },
    changed_file_changes_json: {
      schema: importedChangedFileChangesSchema,
      expected: "不是有效的檔案變更：必須是清單，每筆有文字的 path，previousPath 若有就是文字。",
    },
    verification_json: VERIFICATION,
  },
  // No reader looks for more than a field of it, and a value without one has none.
  work_events: { details_json: "any JSON" },
  session_verification_updates: { previous_json: VERIFICATION, resulting_json: VERIFICATION },
  session_work_summary_updates: {
    work_summary_json: UPDATE_LOG_CELL,
    previous_work_summary_json: UPDATE_LOG_CELL,
    resulting_work_summary_json: UPDATE_LOG_CELL,
  },
  knowledge: {
    tags_json: TEXT_LIST,
    references_json: TEXT_LIST,
    applies_to_json: APPLIES_TO,
    review_json: {
      schema: importedKnowledgeReviewSchema,
      expected: "不是有效的待確認紀錄：必須是物件，at、sessionId 若有就是文字。",
    },
    convention_withdrawal_json: {
      schema: importedConventionWithdrawalSchema,
      expected: "不是有效的慣例撤回紀錄：必須是物件，at 是時間，by 和 reason 是文字。",
    },
  },
  knowledge_pages: { sections_json: PAGE_SECTIONS },
  knowledge_page_versions: { sections_json: PAGE_SECTIONS },
  knowledge_audit: {
    before_json: SNAPSHOT,
    after_json: SNAPSHOT,
    changed_fields_json: TEXT_LIST,
  },
  knowledge_feedback: { seen_json: "row checker" },
  knowledge_candidate_requests: { source_session_ids_json: TEXT_LIST },
  knowledge_candidates: {
    tags_json: TEXT_LIST,
    references_json: TEXT_LIST,
    applies_to_json: APPLIES_TO,
    overlaps_json: "row checker",
  },
  report_synthesis_requests: { calendar_json: "row checker", source_session_ids_json: TEXT_LIST },
  report_presentations: {
    // The row checker accepts the file's value; masking may lengthen it past the schema's bounds.
    state_json: { schema: reportPresentationStateSchema, expected: "遮蔽憑證之後不是有效的報告排版設定。" },
  },
  report_summaries: {
    themes_json: REPORT_BLOCKS,
    highlights_json: REPORT_BLOCKS,
    verification_json: REPORT_BLOCKS,
    comparison_json: REPORT_BLOCKS,
    risks_json: REPORT_BLOCKS,
    decisions_json: REPORT_BLOCKS,
    next_steps_json: REPORT_BLOCKS,
    source_session_ids_json: TEXT_LIST,
  },
  metadata_backfill_requests: { source_session_ids_json: TEXT_LIST },
  agent_review_requests: {
    completion_pages_json: {
      schema: importedAgentReviewPagesSchema,
      expected: "不是有效的知識頁清單：每筆有文字的 slug 和 title，reasons 是清單。",
    },
  },
  agent_review_submissions: {
    results_json: {
      schema: importedAgentReviewResultsSchema,
      expected: "不是有效的審查結果：必須是清單，每筆有文字的 itemKind 和 itemId。",
    },
  },
};

/**
 * The columns that may be SQL NULL and whose JSON `null` an import stores as that: SQL readers ask `IS NULL`. The row
 * checker takes no JSON `null` in the other columns that may be NULL.
 */
const NULL_COLUMNS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  sessions: ["verification_json"],
  work_events: ["details_json"],
  session_verification_updates: ["previous_json"],
  knowledge: ["review_json", "convention_withdrawal_json"],
  knowledge_audit: ["before_json"],
  agent_review_requests: ["completion_pages_json"],
};

/** Per table, its exported JSON columns. */
const JSON_COLUMNS = new Map(
  Object.entries(PROJECT_DATA_EXPORT_COLUMNS).map(([table, columns]: [string, readonly string[]]) => [
    table,
    columns.filter((column) => column.endsWith("_json")),
  ]),
);

/** The same table by column, built once: the check runs for every row of a file. */
const TABLE_SHAPES = new Map(
  Object.entries(IMPORTED_JSON_SHAPES).map(([table, columns]: [string, Record<string, Shape>]) => [
    table,
    Object.entries(columns).flatMap(([column, shape]) => (typeof shape === "string" ? [] : [{ column, ...shape }])),
  ]),
);

function hasShape(value: string, { schema }: ColumnShape): boolean {
  try {
    return schema.safeParse(JSON.parse(value)).success;
  } catch {
    return false;
  }
}

/** `canon(v) = JSON.stringify(JSON.parse(v))`; text that does not parse stays for `jsonShapeIssue` to refuse. */
function canon(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value));
  } catch {
    return value;
  }
}

/**
 * The row with each JSON column as `canon` writes it, the one spelling in which SQLite and `JSON.parse` read a repeated
 * key alike. `canon(canon(v)) = canon(v)`, and a value the product wrote is its own. The same row when none changes.
 */
export function canonicalJsonColumns(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  let result = row;
  for (const column of JSON_COLUMNS.get(table) ?? []) {
    const value = row[column];
    if (typeof value !== "string") continue;
    const text = canon(value);
    if (text === value) continue;
    if (result === row) result = { ...row };
    result[column] = text;
  }
  return result;
}

function isJsonNull(value: ProjectDataRow[string] | undefined): boolean {
  return typeof value === "string" && value.trim() === "null";
}

/** The row with each JSON `null` of `NULL_COLUMNS` as SQL NULL; the same row when it has none. */
export function withoutJsonNulls(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  const columns = NULL_COLUMNS[table]?.filter((column) => isJsonNull(row[column])) ?? [];
  return columns.length === 0 ? row : { ...row, ...Object.fromEntries(columns.map((column) => [column, null])) };
}

/**
 * The first JSON column of a row to store that is not in its shape. A value that is not text (NULL, or a column an older
 * file does not have) is not a shape: the row checker says which columns may be without one.
 */
export function jsonShapeIssue(table: ProjectDataTable, row: ProjectDataRow): ColumnShapeIssue | undefined {
  return TABLE_SHAPES.get(table)?.find((shape) => {
    const value = row[shape.column];
    return typeof value === "string" && !hasShape(value, shape);
  });
}
