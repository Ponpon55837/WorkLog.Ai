import type { DatabaseSync } from "node:sqlite";
import {
  boundedMessage,
  countedVersion,
  isVersionedTable,
  MAX_EXPORT_PROJECTS,
  parseVersionVector,
  PROJECT_DATA_CARRIED_TABLES,
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_FORMAT_VERSION,
  projectListRow,
  type ProjectDataCarriedTable,
  type ProjectDataExport,
  type ProjectDataExportScope,
  type ProjectDataRow,
  type ProjectDataTable,
  type ProjectDataValue,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { inEachLanguage, LanguageError, type LanguageText } from "@work-intelligence/shared/language-error";
import { withClearedReferences } from "./deletion-record.js";
import { TRANSFER_REFUSAL, TRANSFER_REFUSAL_OF } from "./import-refusal-text.js";
import { rewrittenItems } from "./outstanding-item-membership.js";
import { unreadableColumns } from "./project-data-json-shapes.js";
import { incompleteTables, type IncompleteExportTable } from "./project-data-completeness.js";
import { OversizeFindings, type ProjectDataOversize } from "./project-data-oversize.js";
import {
  countRows,
  JSON_IDS,
  rowsOfProjects,
  withExportSessions,
  type ExportRowSource,
} from "./project-data-export-rows.js";
import { exportedPageRow } from "./knowledge-page-export.js";
import { ownStatusSql } from "./knowledge-own-status.js";
import { newVersionAuthor } from "./row-versions.js";
import { LATEST_SCHEMA_VERSION } from "./schema-migrations.js";
import { rowsAsMarked } from "./stalled-requests.js";
import {
  combineRedactionSummaries,
  redactJsonText,
  redactStoredText,
  type CopiedBlocks,
  type RedactedText,
} from "./secret-redaction.js";
import { redactChangedFilesProvenanceJson, storedShape } from "./stored-json-shapes.js";

// Nothing here may import `@work-intelligence/schema` (zod): the backup worker loads this module on its own.
export type ArchitectureDiagramRedactor = (source: string) => RedactedText;

export type ProjectDataTransferErrorCode =
  | "invalid_input"
  | "invalid_bundle"
  | "unsupported_schema"
  | "project_not_found"
  | "project_backup_failed"
  | "import_plan_changed"
  | "import_choices_required"
  | "export_too_large"
  | "export_incomplete";

export class ProjectDataTransferError extends LanguageError {
  public readonly incomplete?: IncompleteExportTable[];
  public readonly oversize?: ProjectDataOversize;
  /** The refusal with everything the file made it leave out, for a terminal: its size follows the file's. */
  public readonly wholeText?: () => LanguageText;

  public constructor(
    public readonly code: ProjectDataTransferErrorCode,
    text: string | LanguageText,
    /** Which import limit an `export_too_large` export passed. */
    public readonly limit?: "rows" | "bytes" | "values",
    /** The rows an `export_incomplete` export stopped at, the values an `export_too_large` one did, or `wholeText`. */
    found: {
      incomplete?: IncompleteExportTable[];
      oversize?: ProjectDataOversize;
      wholeText?: () => LanguageText;
    } = {},
  ) {
    // The one source of every import and export refusal: whatever worded the sentence, it does not follow the file's size.
    super(
      typeof text === "string" ? boundedMessage(text) : inEachLanguage((language) => boundedMessage(text[language])),
    );
    this.name = "ProjectDataTransferError";
    if (found.incomplete) this.incomplete = found.incomplete;
    if (found.oversize) this.oversize = found.oversize;
    if (found.wholeText) this.wholeText = found.wholeText;
  }
}

/** The one list of masked columns: export, both imports and `db:redact` read it. */
export const REDACTABLE_FIELDS = {
  sessions: [
    "title",
    "summary",
    "work_summary_json",
    "verification_json",
    "void_reason",
    "changed_files_provenance_json",
    "agent_client",
    "agent_model",
  ],
  session_decisions: ["text", "review_reason"],
  knowledge_pages: ["title", "question", "sections_json"],
  knowledge_page_versions: ["title", "question", "sections_json"],
  session_diagrams: ["title", "source", "void_reason"],
  work_events: ["summary", "details_json"],
  raw_snapshots: ["content"],
  evidence: ["kind", "reference", "summary", "void_reason"],
  void_audit: ["reason"],
  session_verification_updates: ["previous_json", "resulting_json"],
  session_summary_updates: ["summary", "previous_summary", "resulting_summary"],
  session_work_summary_updates: ["work_summary_json", "previous_work_summary_json", "resulting_work_summary_json"],
  outstanding_items: ["text"],
  outstanding_cleanup_request_items: ["text"],
  outstanding_cleanup_proposals: ["reason"],
  agent_review_request_items: ["reason"],
  agent_review_requests: ["completion_pages_json"],
  agent_review_submissions: ["results_json"],
  knowledge: ["title", "body", "tags_json", "references_json", "applies_to_json", "review_json"],
  knowledge_audit: ["before_json", "after_json", "changed_fields_json"],
  knowledge_candidate_requests: ["failure_reason"],
  knowledge_candidates: [
    "title",
    "body",
    "tags_json",
    "references_json",
    "applies_to_json",
    "rationale",
    "review_reason",
  ],
  report_synthesis_requests: ["failure_reason"],
  report_presentations: ["state_json"],
  report_summaries: [
    "title",
    "executive_summary",
    "themes_json",
    "highlights_json",
    "verification_json",
    "comparison_json",
    "risks_json",
    "decisions_json",
    "next_steps_json",
    "generated_by_agent",
    "generated_by_model",
    "prompt_version",
  ],
  metadata_backfill_requests: ["failure_reason"],
} as const satisfies Partial<Record<ProjectDataTable, readonly string[]>>;

export function redactableFields(table: ProjectDataTable): readonly string[] {
  return (REDACTABLE_FIELDS as Partial<Record<ProjectDataTable, readonly string[]>>)[table] ?? [];
}

/** Follows the host's default locale, as it always has; changing it would change the exported bytes. */
const EXPORT_ORDER_COLLATOR = new Intl.Collator();

/** How one stored column is masked when it is read back: export, both imports and `db:redact` all call this. */
export function redactStoredColumn(
  table: string,
  field: string,
  value: string,
  row: Readonly<Record<string, unknown>>,
  redactArchitectureDiagram: ArchitectureDiagramRedactor,
  blocks: boolean | CopiedBlocks = false,
): RedactedText {
  if (table === "session_diagrams" && field === "source" && row.kind === "architecture") {
    return redactArchitectureDiagram(value);
  }
  if (table === "sessions" && field === "changed_files_provenance_json") {
    return redactChangedFilesProvenanceJson(value, blocks);
  }
  return field.endsWith("_json")
    ? redactJsonText(value, storedShape(table, field), blocks)
    : redactStoredText(value, undefined, blocks);
}

export function redactRow(
  table: ProjectDataTable,
  row: ProjectDataRow,
  redactArchitectureDiagram: ArchitectureDiagramRedactor,
): { row: ProjectDataRow; redactions: ReturnType<typeof combineRedactionSummaries>; unreadable: number } {
  let output: Record<string, ProjectDataValue> | undefined;
  const redactions = combineRedactionSummaries();
  const fields = redactableFields(table);
  // A column that holds names and paths only is kept as it is, but a text nobody can read may hold anything.
  const unread = unreadableColumns(table, row).map(({ column }) => column);
  for (const field of new Set([...fields, ...unread])) {
    const value = row[field];
    if (typeof value !== "string") {
      continue;
    }
    const result = redactStoredColumn(table, field, value, row, redactArchitectureDiagram);
    if (result.value !== value) {
      output ??= { ...row } as Record<string, ProjectDataValue>;
      output[field] = result.value;
    }
    if (result.redactions.total === 0) continue;
    redactions.total += result.redactions.total;
    for (const [kind, count] of Object.entries(result.redactions.byKind)) {
      const key = kind as keyof typeof redactions.byKind;
      redactions.byKind[key] = (redactions.byKind[key] ?? 0) + (count ?? 0);
    }
  }
  return { row: (output ?? row) as ProjectDataRow, redactions, unreadable: unread.length };
}

/** A Session's rows come later in the bundle than the Session, so the counts are read once every later table is masked. */
export class SessionRedactionTally {
  public readonly total = combineRedactionSummaries();
  private readonly counts = new Map<string, number>();
  private readonly itemSourceSessionIds = new Map<string, string>();

  public add(
    table: ProjectDataTable,
    input: ProjectDataRow,
    output: ProjectDataRow,
    redactions: ReturnType<typeof combineRedactionSummaries>,
  ): void {
    if (table === "outstanding_cleanup_request_items") {
      this.itemSourceSessionIds.set(String(input.id), String(input.source_session_id));
    }
    const rowCount = redactions.total;
    if (rowCount === 0) return;
    this.total.total += rowCount;
    for (const [kind, count] of Object.entries(redactions.byKind)) {
      const key = kind as keyof typeof this.total.byKind;
      this.total.byKind[key] = (this.total.byKind[key] ?? 0) + (count ?? 0);
    }
    const sessionId =
      table === "sessions"
        ? String(output.id)
        : String(
            output.session_id ??
              output.source_session_id ??
              (table === "outstanding_cleanup_proposals"
                ? this.itemSourceSessionIds.get(String(output.request_item_id)) || undefined
                : "") ??
              "",
          );
    if (sessionId) this.counts.set(sessionId, (this.counts.get(sessionId) ?? 0) + rowCount);
  }

  public session(session: ProjectDataRow): ProjectDataRow {
    const added = this.counts.get(String(session.id)) ?? 0;
    if (added === 0 && typeof session.redaction_count === "number") return session;
    return { ...session, redaction_count: Number(session.redaction_count ?? 0) + added };
  }
}

/**
 * A list is masked as one field and each item row by itself, which can hide less. A row holding the item at its own
 * place takes the words that item has in the masked list, so a file's rows and lists agree. The Sessions come first.
 */
class ListProjection {
  private readonly lists = new Map<string, { before: string[]; after: string[] }>();

  public session(input: ProjectDataRow, output: ProjectDataRow): void {
    const { work_summary_json: before } = input;
    const { work_summary_json: after } = output;
    if (typeof before !== "string" || typeof after !== "string" || before === after) return;
    this.lists.set(String(input.id), rewrittenItems(before, after));
  }

  public row(input: ProjectDataRow, output: ProjectDataRow): ProjectDataRow {
    const list = this.lists.get(String(input.source_session_id));
    if (!list) return output;
    const words = projectListRow(list.before, list.after, {
      position: Number(input.position),
      text: String(input.text),
    });
    return words === undefined || words === output.text ? output : { ...output, text: words };
  }
}

export function oversizeRefusal(oversize: ProjectDataOversize): ProjectDataTransferError {
  const message = "The export has values no import accepts.";
  return new ProjectDataTransferError("export_too_large", message, "values", { oversize });
}

/** Masks the rows of one export. The Sessions come first, and a Session's count is known once every table is masked. */
export class ExportMask {
  private readonly tally = new SessionRedactionTally();
  private readonly projection = new ListProjection();
  /** The cells nobody can read of the rows masked so far. */
  public unreadable = 0;

  public constructor(private readonly redactArchitectureDiagram: ArchitectureDiagramRedactor) {}

  public row(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
    const redacted = redactRow(table, row, this.redactArchitectureDiagram);
    this.tally.add(table, row, redacted.row, redacted.redactions);
    this.unreadable += redacted.unreadable;
    if (table === "sessions") this.projection.session(row, redacted.row);
    return table === "outstanding_items" ? this.projection.row(row, redacted.row) : redacted.row;
  }

  public counted(session: ProjectDataRow): ProjectDataRow {
    return this.tally.session(session);
  }
}

function compareExportRows(table: ProjectDataTable, left: ProjectDataRow, right: ProjectDataRow): number {
  if (table === "outstanding_item_events") {
    const byCreatedAt = EXPORT_ORDER_COLLATOR.compare(String(left.created_at), String(right.created_at));
    if (byCreatedAt !== 0) return byCreatedAt;
  }
  return EXPORT_ORDER_COLLATOR.compare(String(left.id), String(right.id));
}

/** @internal test-only */
export function sortExportRows(table: ProjectDataTable, rows: ProjectDataRow[]): ProjectDataRow[] {
  let ordered = true;
  for (let index = 1; index < rows.length && ordered; index += 1) {
    ordered = compareExportRows(table, rows[index - 1]!, rows[index]!) <= 0;
  }
  return ordered ? rows : rows.sort((left, right) => compareExportRows(table, left, right));
}

function orderBy(table: ProjectDataTable): string {
  return table === "outstanding_item_events" ? "created_at, id" : "id";
}

function sourceSql(source: ExportRowSource, columns: string): string {
  return `SELECT ${columns} FROM ${source.table} WHERE ${source.where} ORDER BY ${orderBy(source.table)}`;
}

/** The ids an export was asked for, each once and in order, so the same choice always writes the same header. */
export function exportedProjects(db: DatabaseSync, scope: ProjectDataExportScope): string[] {
  const projectIds = [...new Set(scope.projectIds)].sort();
  if (projectIds.length === 0) throw new ProjectDataTransferError("invalid_input", TRANSFER_REFUSAL.noProjectChosen);
  if (projectIds.length > MAX_EXPORT_PROJECTS) {
    throw new ProjectDataTransferError(
      "invalid_input",
      inEachLanguage((language) =>
        TRANSFER_REFUSAL_OF.tooManyProjects[language](MAX_EXPORT_PROJECTS.toLocaleString("en-US")),
      ),
    );
  }
  const missing = (
    db
      .prepare("SELECT value AS id FROM json_each(?) WHERE value NOT IN (SELECT id FROM projects)")
      .all(JSON.stringify(projectIds)) as Array<{ id: string }>
  ).map(({ id }) => id);
  if (missing.length > 0) {
    throw new ProjectDataTransferError(
      "project_not_found",
      inEachLanguage((language) => TRANSFER_REFUSAL_OF.projectsNotFound[language](missing)),
    );
  }
  return projectIds;
}

/** Runs `read` on what an export was asked for, checked in the read transaction that reads it. */
export function readExport<T>(
  db: DatabaseSync,
  asked: ProjectDataExportScope,
  read: (scope: ProjectDataExportScope) => T,
): T {
  return runReadTransaction(db, () => {
    const projectIds = exportedProjects(db, asked);
    return withExportSessions(db, projectIds, () => {
      assertComplete(db, projectIds);
      return read({ projectIds });
    });
  });
}

function assertComplete(db: DatabaseSync, projectIds: readonly string[]): void {
  const incomplete = incompleteTables(db, projectIds);
  if (incomplete.length === 0) return;
  const tables = incomplete.map(({ table, count }) => `${table} ${count}`).join(", ");
  throw new ProjectDataTransferError(
    "export_incomplete",
    `The export would not hold every row of the projects: ${tables}.`,
    undefined,
    { incomplete },
  );
}

/** The condition was read once for the rows and is counted once more, so a row lost on the way stops the export. */
export function assertEveryRow(db: DatabaseSync, source: ExportRowSource, read: number): void {
  const expected = countRows(db, source);
  if (read !== expected) throw new Error(`The export read ${read} of the ${expected} rows of ${source.table}.`);
}

/** Columns read from another expression: what is over an item's own status is this database's, and no file carries it. */
const STORED_COLUMN_SQL: Partial<Record<ProjectDataTable, Readonly<Record<string, string>>>> = {
  knowledge: { status: `${ownStatusSql()} AS status` },
};
/** The same for a file, where a Session goes out under the key it was made under. */
const FILE_COLUMN_SQL: typeof STORED_COLUMN_SQL = {
  ...STORED_COLUMN_SQL,
  sessions: { idempotency_key: "COALESCE(first_idempotency_key, idempotency_key) AS idempotency_key" },
};

const columnsSql = (table: ProjectDataTable, expressions: typeof STORED_COLUMN_SQL): string =>
  PROJECT_DATA_EXPORT_COLUMNS[table].map((column) => expressions[table]?.[column] ?? column).join(", ");

function* exportRows(db: DatabaseSync, source: ExportRowSource, columns: string): Generator<ProjectDataRow> {
  const rows = db.prepare(sourceSql(source, columns));
  if (inCollatorOrder(db, source)) {
    yield* rows.iterate(...source.values) as IterableIterator<ProjectDataRow>;
  } else {
    yield* sortExportRows(source.table, rows.all(...source.values) as unknown as ProjectDataRow[]);
  }
}

function inCollatorOrder(db: DatabaseSync, source: ExportRowSource): boolean {
  const columns = source.table === "outstanding_item_events" ? "id, created_at" : "id";
  let previous: ProjectDataRow | undefined;
  for (const row of db
    .prepare(sourceSql(source, columns))
    .iterate(...source.values) as IterableIterator<ProjectDataRow>) {
    if (previous && compareExportRows(source.table, previous, row) > 0) return false;
    previous = row;
  }
  return true;
}

/** Rows as they are stored, a Knowledge item with its own status. */
export function rowsByIds(
  db: DatabaseSync,
  table: ProjectDataTable,
  column: string,
  ids: readonly string[],
): ProjectDataRow[] {
  const source = { table, where: `${column} IN ${JSON_IDS}`, values: [JSON.stringify(ids)] };
  return [...exportRows(db, source, columnsSql(table, STORED_COLUMN_SQL))];
}

/**
 * unreadable(vv) => the file says {a code of its own: 1}, which no other copy knows, so an import that meets one asks.
 * The author this database has now could be known elsewhere with a higher count. An export writes nothing, so the row
 * here keeps what it has.
 */
const withReadableVersion = (table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow =>
  !isVersionedTable(table) || parseVersionVector(row.vv) ? row : { ...row, vv: countedVersion("", newVersionAuthor()) };

/** A computed cell nobody can read goes out as one not computed yet: the rows it is made from go out beside it. */
function withReadableDerived(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  const derived = unreadableColumns(table, row).filter((cell) => cell.derived);
  return derived.length === 0 ? row : { ...row, ...Object.fromEntries(derived.map(({ column }) => [column, null])) };
}

/**
 * The rows of one table as a file carries them: emptied references with the value they had, a Knowledge page with its
 * position stopped (`exportedPageRow`), a version and computed cells that can be read, a stalled request as failed, a Session's key as
 * `FILE_COLUMN_SQL` has it.
 */
export function* fileRows(db: DatabaseSync, source: ExportRowSource): Generator<ProjectDataRow> {
  const asMarked = rowsAsMarked(db, source.table);
  for (const stored of withClearedReferences(
    db,
    source.table,
    exportRows(db, source, columnsSql(source.table, FILE_COLUMN_SQL)),
  )) {
    const row = withReadableDerived(source.table, withReadableVersion(source.table, stored));
    if (source.table === "knowledge_pages") yield exportedPageRow(db, row);
    else yield asMarked(row);
  }
}

export function runReadTransaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec("BEGIN");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) {
      db.exec("ROLLBACK");
    }
    throw error;
  }
}

type CarriedRows = Record<ProjectDataCarriedTable, ProjectDataRow[]>;

/** One export as read, before it is masked. */
export interface ReadProjectData {
  scope: ProjectDataExportScope;
  rows: CarriedRows;
}

function tablesOf(rowsOf: (table: ProjectDataCarriedTable) => ProjectDataRow[]): CarriedRows {
  return Object.fromEntries(PROJECT_DATA_CARRIED_TABLES.map((table) => [table, rowsOf(table)])) as CarriedRows;
}

export function readProjectDataRows(db: DatabaseSync, asked: ProjectDataExportScope): ReadProjectData {
  return readExport(db, asked, (scope) => {
    const rows = tablesOf((table) => {
      const source = rowsOfProjects(table, scope.projectIds);
      const read = [...fileRows(db, source)];
      assertEveryRow(db, source, read.length);
      return read;
    });
    return { scope, rows };
  });
}

function assertImportableValues(tables: CarriedRows): void {
  const titles = new Map(tables.sessions.map(({ id, title }) => [id, String(title)]));
  const findings = new OversizeFindings((sessionId) => titles.get(sessionId));
  for (const table of PROJECT_DATA_CARRIED_TABLES)
    tables[table].forEach((row, index) => findings.add(table, index, row));
  if (findings.oversize) throw oversizeRefusal(findings.oversize);
}

export function buildProjectDataExport(
  { scope, rows }: ReadProjectData,
  redactArchitectureDiagram: ArchitectureDiagramRedactor,
): ProjectDataExport {
  const mask = new ExportMask(redactArchitectureDiagram);
  const tables = tablesOf((table) => rows[table].map((row) => mask.row(table, row)));
  assertImportableValues(tables);
  tables.sessions = tables.sessions.map((session) => mask.counted(session));
  return {
    format: "work-intelligence-export",
    formatVersion: PROJECT_DATA_FORMAT_VERSION,
    schemaVersion: LATEST_SCHEMA_VERSION,
    exportedAt: nowIso(),
    scope,
    tables,
  };
}
