import { existsSync } from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  cutToItems,
  listTextOf,
  privateBlocksOf,
  PROJECT_DATA_EXPORT_COLUMNS,
  projectListRow,
  VERSION_COLUMN,
  type PrivateSelectionField,
  type ProjectDataTable,
  type RedactionSummary,
  type SensitiveDataKind,
} from "@work-intelligence/core";
import { inEachLanguage, LanguageError, type LanguageText } from "@work-intelligence/shared/language-error";
import type { BackupRetentionOptions } from "./backup.js";
import { backupDatabaseBeforeMaintenance } from "./backup.js";
import { openDatabaseConnection } from "./database-connection.js";
import { COMMAND_STOP, COMMAND_STOP_WITH, type TooLargeRow } from "./database-error-text.js";
import { acquireMaintenanceLock } from "./database-initialization.js";
import { oweFileRewrite } from "./file-rewrite.js";
import { clearDerived } from "./projector/derived-tables.js";
import { finishDeletion } from "./projector/maintenance.js";
import { redactStoredDiagramSource } from "./diagram-source-redaction.js";
import { REDACTABLE_FIELDS, redactStoredColumn } from "./project-data-export.js";
import { holdEveryDrawing } from "./finalize-drawings.js";
import { dropTextMarks } from "./replaced-text.js";
import { dropFirstCodes } from "./row-versions.js";
import { rewrittenItems } from "./outstanding-item-membership.js";
import { hiddenBlocks, type HiddenBlock } from "./session-text-writes.js";
import { ONE_MARKER, type CopiedBlocks, type RedactedText } from "./secret-redaction.js";
import { isDatabaseBusyError, isDiskIoError, isNotDatabaseError } from "./sqlite-errors.js";
import { grownExcess, mayExceedLimits, StoredValueTooLargeError } from "./stored-value-limits.js";

export type DatabaseRedactionErrorCode =
  | "DATABASE_MISSING"
  | "DATABASE_IN_USE"
  | "DATABASE_INVALID"
  | "DATABASE_BACKUP_FAILED"
  | "DATABASE_REDACTION_FAILED"
  | "PRIVATE_BLOCK_SCOPE_INVALID"
  | "PRIVATE_BLOCK_TOO_LARGE";

export class DatabaseRedactionError extends LanguageError {
  public constructor(
    public readonly code: DatabaseRedactionErrorCode,
    text: string | LanguageText,
    options?: ErrorOptions,
  ) {
    super(text, options);
    this.name = "DatabaseRedactionError";
  }
}

/**
 * Which stored fields the user authorises to be read for `<private>` blocks, whole, as a write that stored them
 * would have been read before 1.8. At least one member is required: no scope is no authorisation.
 *
 * Every masked row r of every table of `REDACTED_TEXT_FIELDS` has a Session σ(r) or none, a project π(r) or none,
 * and a time τ(r) (`ROW_SCOPE`): τ(r) is the completion time of σ(r) when the row belongs to a Session, and
 * otherwise the time the row's own text was last written. The rows a scope names are
 *
 *   { r : (P unset or π(r) = P) and (S unset or σ(r) = S) and (T unset or τ(r) < T) }
 *
 * and of those rows the fields F names (all of them when F is unset). A row of no Session is therefore named by a
 * project, a time, a field or `all`, and never by a Session.
 */
export interface PrivateBlockCleanupScope {
  /** Every masked field of the database. */
  all?: boolean;
  /** P: rows of this project. */
  projectId?: string;
  /** S: rows of this Session. */
  sessionId?: string;
  /** T: rows whose time is before this instant (ISO 8601). */
  completedBefore?: string;
  /** F: only these fields, each `table.column` of `REDACTED_TEXT_FIELDS`. */
  fields?: readonly string[];
}

/** One line of the preview: where blocks are, never what they hold. */
export interface PrivateBlockCleanupEntry {
  sessionId?: string;
  /** For a row of no Session: the row's own id. */
  recordId?: string;
  field: string;
  rows: number;
  blocks: number;
}

interface RedactedListCounts {
  /** Listed rows rewritten because their field's item was, though no field of their table was named. */
  followedRows?: number;
  /** Items of a stored list rewritten because their listed rows were, though the field was not named. */
  followedItems?: number;
  /** Listed rows that still hold a private block: only their field, when it is named, hides it. */
  listedBlocksKept?: number;
  /** Rows of a list table that keep a private tag pairing with nothing. */
  unpairedTags?: number;
}

export interface DatabaseRedactionResult {
  mode: "dry_run" | "applied";
  backupFileName?: string;
  /**
   * Present when applied: whether the file was rewritten after the commit. False leaves the rows masked, but space the
   * file had freed before may still hold earlier content.
   */
  fileRewritten?: boolean;
  affectedSessions: number;
  redactions: RedactionSummary;
  /** Present for a private block cleanup: the fields it changes (or would), by Session. */
  privateBlocks?: PrivateBlockCleanupEntry[];
  /** Counts only, each present when above zero: what the list rows and their fields did to each other. */
  lists?: RedactedListCounts;
}

/** @internal test-only */
export const REDACTED_TEXT_FIELDS = { ...REDACTABLE_FIELDS, agent_read_audit: ["agent_client"] } as const;

type DataTable = keyof typeof REDACTED_TEXT_FIELDS;

function redactCell(
  table: DataTable,
  field: string,
  value: string,
  row: Readonly<Record<string, unknown>>,
  blocks: boolean | CopiedBlocks,
): RedactedText {
  return redactStoredColumn(
    table,
    field,
    value,
    row,
    (source) => redactStoredDiagramSource(source, "architecture", blocks),
    blocks,
  );
}

interface RowScope {
  /** The column holding the row's Session, when it is not `session_id` or `source_session_id`. */
  session?: string;
  /** The column holding when the row's own text was last written; none for a table whose rows all have a Session. */
  time?: string;
  /** What the row takes from the row of another table whose id it holds. */
  parent?: { key: string; table: string; session?: string; project?: string; time?: string };
}

/**
 * σ, π and τ of `PrivateBlockCleanupScope` for every masked table. A table added to `REDACTED_TEXT_FIELDS` does
 * not compile until it is placed here. π(r) is the row's `project_id`, else its parent's, else its Session's.
 */
const ROW_SCOPE: { readonly [Table in DataTable]: RowScope } = {
  sessions: { session: "id", time: "completed_at" },
  work_events: { time: "occurred_at" },
  raw_snapshots: { time: "captured_at" },
  evidence: { time: "captured_at" },
  void_audit: { time: "occurred_at" },
  session_verification_updates: { time: "created_at" },
  session_summary_updates: { time: "created_at" },
  session_work_summary_updates: { time: "created_at" },
  knowledge: { time: "updated_at" },
  knowledge_audit: { time: "occurred_at" },
  knowledge_candidate_requests: { time: "requested_at" },
  knowledge_candidates: { time: "created_at" },
  report_synthesis_requests: { time: "requested_at" },
  report_presentations: {
    time: "created_at",
    parent: { key: "summary_id", table: "report_summaries", project: "project_id" },
  },
  report_summaries: { time: "created_at" },
  metadata_backfill_requests: { time: "requested_at" },
  session_decisions: {},
  outstanding_items: { time: "updated_at" },
  outstanding_cleanup_request_items: {
    parent: { key: "request_id", table: "outstanding_cleanup_requests", time: "requested_at" },
  },
  outstanding_cleanup_proposals: {
    time: "created_at",
    parent: { key: "request_item_id", table: "outstanding_cleanup_request_items", session: "source_session_id" },
  },
  agent_review_requests: { time: "requested_at" },
  agent_review_request_items: {
    parent: { key: "request_id", table: "agent_review_requests", time: "requested_at" },
  },
  agent_review_submissions: { time: "created_at" },
  knowledge_pages: { time: "updated_at" },
  knowledge_page_versions: { time: "created_at" },
  session_diagrams: { time: "created_at" },
  agent_read_audit: { time: "created_at" },
};

/**
 * C(s), the cells that can hold a copy of Session s's text: every column of `REDACTED_TEXT_FIELDS` in every row r
 * with σ(r) = s. σ is the one `ROW_SCOPE` gives, the same the cleanup's `--session` reads: the row's own Session
 * column, else `source_session_id`, else its parent's. @internal test-only (the tests pin it to the cleanup's scope). This is the condition σ(r) = ?1 for one table, written so each
 * column is sought by its index where it has one. Undefined for a table whose rows belong to no Session.
 */
export function sessionRowsCondition(table: DataTable, columns: ReadonlySet<string>): string | undefined {
  const place = ROW_SCOPE[table];
  const parent = place.parent;
  const holders = [
    ...[place.session ?? "session_id", "source_session_id"].filter((column) => columns.has(column)),
    ...(parent?.session && columns.has(parent.key)
      ? [`(SELECT ${parent.session} FROM ${parent.table} WHERE id = ${table}.${parent.key})`]
      : []),
  ];
  if (holders.length === 0) return undefined;
  // The first holder that is set names the Session, as `applyToDatabase` reads a row's owner.
  return holders
    .map((holder, index) => [...holders.slice(0, index).map((earlier) => `${earlier} IS NULL`), `${holder} = ?1`])
    .map((terms) => `(${terms.join(" AND ")})`)
    .join(" OR ");
}

/**
 * The tables whose rows are the items of a list a write stored, one item to a row in `text`, and the work summary
 * section the list is. A block hidden across items of that section is sought in these rows part by part (`rowStretches`).
 * A test pins the set to the masked tables with a `position`. @internal test-only (that test).
 */
export const LIST_ROW_SOURCES = {
  session_decisions: "workSummary.decisions",
  outstanding_items: "workSummary.nextSteps",
  outstanding_cleanup_request_items: "workSummary.nextSteps",
} as const satisfies { readonly [Table in DataTable]?: PrivateSelectionField };

interface SessionCopyRead {
  table: DataTable;
  fields: readonly string[];
  /** Under `LIST_ROW_SOURCES`: the section whose items the rows' `text` holds. */
  source?: PrivateSelectionField;
  /** The rows say whether they are listed (`retired_at`): a listed one's `text` is its field's item, not a copy. */
  recordsListing: boolean;
  select: StatementSync;
  update: Map<string, StatementSync>;
}

const copyReads = new WeakMap<DatabaseSync, SessionCopyRead[]>();

/** The read of C(s) in each table, prepared once per connection: a store's connection is at the latest schema for its life. */
function sessionCopyReads(database: DatabaseSync): SessionCopyRead[] {
  let reads = copyReads.get(database);
  if (reads) return reads;
  reads = [];
  for (const table of Object.keys(REDACTED_TEXT_FIELDS) as DataTable[]) {
    const columns = columnsFor(database, table);
    const condition = sessionRowsCondition(table, columns);
    const fields = REDACTED_TEXT_FIELDS[table].filter((field) => columns.has(field));
    if (!condition || fields.length === 0) continue;
    const source = (LIST_ROW_SOURCES as { readonly [Table in DataTable]?: PrivateSelectionField })[table];
    const kind = table === "session_diagrams" && columns.has("kind") ? ", kind" : "";
    const recordsListing = source !== undefined && columns.has("retired_at");
    const listing = recordsListing ? ", retired_at" : "";
    reads.push({
      table,
      fields,
      ...(source ? { source } : {}),
      recordsListing,
      select: database.prepare(
        `SELECT rowid AS __rowid__${kind}${listing}, ${fields.join(", ")} FROM ${table} WHERE ${condition}`,
      ),
      update: new Map(),
    });
  }
  copyReads.set(database, reads);
  return reads;
}

/** Overlapping ranges become one; ranges that only touch stay apart. Sorted in place: O(m log m) for m ranges. */
function unionOf(ranges: Array<[number, number]>): Array<[number, number]> {
  ranges.sort((left, right) => left[0] - right[0]);
  const union: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const last = union[union.length - 1];
    if (last && start < last[1]) last[1] = Math.max(last[1], end);
    else union.push([start, end]);
  }
  return union;
}

/** Every occurrence of every literal, sought by `indexOf`: O(k·n) for k literals in n characters, in practice a few. */
function occurrencesOf(text: string, literals: readonly string[]): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (const literal of literals) {
    for (let at = text.indexOf(literal); at !== -1; at = text.indexOf(literal, at + 1)) {
      found.push([at, at + literal.length]);
    }
  }
  return found;
}

/**
 * The stretches of `text` that lie in an occurrence of one of `literals`, apart and in order: the union of all
 * occurrences, so two that cross hide everything either holds and the order of the literals changes nothing.
 * @internal test-only (its unit tests; the product calls it through `hideSessionCopies`).
 */
export function blockStretches(text: string, literals: readonly string[]): Array<[number, number]> {
  return unionOf(occurrencesOf(text, literals));
}

/**
 * How the items of a list (a string is a list of one) are read for the blocks a write hid, and nothing else: the
 * list is its items joined by a line break, as the write counted it, the blocks are found in that text
 * (`blockStretches`), and each stretch is cut back into the items it covers by their offsets, so a block across items
 * leaves one marker in each item it touches, as the write left. Only the text of a list is read: a key or a name is in
 * no list (`redactJsonText`). A list whose text is one the Session's own fields hold now (`live`) is no copy: it is the
 * field's own text, which the writer saw and did not select. The `text` of a list table's row is judged by
 * `hideSessionCopies` instead.
 */
function copiedBlocksOf(literals: readonly string[], live: ReadonlySet<string>): CopiedBlocks {
  return (items) => {
    const text = listTextOf(items);
    return cutToItems(items, live.has(text) ? [] : blockStretches(text, literals));
  };
}

/**
 * The stretches of one row of a list table: a row holds one item, history among the rows in no order, so it is read
 * alone. Beside every whole literal, for a block across items with parts F_a … F_b of the row's section: the row's
 * end that is F_a, the row's start that is F_b, and the whole row where it is a middle F_j. A part that is only a
 * marker names no words and is not sought. O(k·n) for k literals and parts in a row of n characters.
 */
function rowStretches(
  text: string,
  literals: readonly string[],
  across: ReadonlyArray<readonly string[]>,
): Array<[number, number]> {
  const found = occurrencesOf(text, literals);
  const sought = (part: string) => !ONE_MARKER.test(part);
  for (const parts of across) {
    const [first, last] = [parts[0]!, parts[parts.length - 1]!];
    if (sought(first) && text.endsWith(first)) found.push([text.length - first.length, text.length]);
    if (sought(last) && text.startsWith(last)) found.push([0, last.length]);
    if (text !== "" && sought(text) && parts.slice(1, -1).includes(text)) found.push([0, text.length]);
  }
  return unionOf(found);
}

interface OwnFields {
  title: string | null;
  summary: string | null;
  work_summary_json: string | null;
  verification_json: string | null;
}

const ownFieldsOf = (database: DatabaseSync, sessionId: string): OwnFields | undefined =>
  database
    .prepare("SELECT title, summary, work_summary_json, verification_json FROM sessions WHERE id = ?")
    .get(sessionId) as OwnFields | undefined;

function parsedJson(document: string | null | undefined): unknown {
  try {
    return JSON.parse(document ?? "null");
  } catch {
    return null; // Not a document: it holds no list to compare with.
  }
}

/** The text of every list the Session's own four fields hold (a string alone, an array of strings joined). */
function liveTexts(own: OwnFields | undefined): Set<string> {
  const live = new Set<string>();
  const collect = (value: unknown): void => {
    if (typeof value === "string") live.add(value);
    else if (Array.isArray(value)) {
      live.add(value.filter((item) => typeof item === "string").join("\n"));
      value.forEach(collect);
    } else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  collect(own?.title);
  collect(own?.summary);
  collect(parsedJson(own?.work_summary_json));
  collect(parsedJson(own?.verification_json));
  return live;
}

const isExported = (table: DataTable): table is DataTable & ProjectDataTable => table in PROJECT_DATA_EXPORT_COLUMNS;

/** The read of one row of `table` as an export holds it. */
function exportedRowRead(database: DatabaseSync, table: ProjectDataTable): StatementSync {
  const stored = columnsFor(database, table);
  const columns = PROJECT_DATA_EXPORT_COLUMNS[table].filter((column) => stored.has(column));
  return database.prepare(`SELECT ${columns.join(", ")} FROM ${table} WHERE rowid = ?`);
}

/** Refuses the write when a marker longer than its block takes a copy over a limit. */
function refuseGrownCopy(
  database: DatabaseSync,
  table: DataTable,
  row: Readonly<Record<string, unknown>>,
  cells: ReadonlyMap<string, string>,
): void {
  const written = Object.fromEntries(cells);
  // The Session's own row is measured once, after the whole write (`refuseGrownSession`).
  if (table === "sessions" || !isExported(table) || !mayExceedLimits({ ...row, ...written })) return;
  const before = exportedRowRead(database, table).get(Number(row.__rowid__)) as Record<string, unknown>;
  const excess = grownExcess(table, before, { ...before, ...written });
  if (!excess) return;
  const held = excess.limit === "length" ? String(before[excess.column!]).length : undefined;
  throw new StoredValueTooLargeError(excess.column ? `${table}.${excess.column}` : table, excess, "copy", held);
}

/**
 * Inside the transaction of a write that hid blocks of Session s, after the write stored its fields: hides every copy
 * of those blocks in C(s), by the same masking as the write. With `hidden` the blocks as the written fields held them
 * and live(s) the lists the Session's own four fields now hold, for every hidden block b:
 *
 *   ∀ (r, f) ∈ C(s), ∀ list x of r.f other than the `text` of a list table: x ∈ live(s) or no occurrence of text(b)
 *   is left in join(x)
 *
 * and for every (r, "text") ∈ C(s) in a list table, with listed(r) = the table records listing ∧ r.retired_at IS NULL:
 * listed(r) or no occurrence of text(b) is left in r.text, and for every b across items with parts F_a … F_b of r's
 * section: listed(r) or r.text does not end with F_a, equal a middle F_j, or start with F_b, whatever the other rows
 * hold. A listed row is its field's item, which the sync of the same transaction has already written; a row behind
 * the list, and every snapshot row, is a copy whatever the list holds now. In each text the occurrences are taken
 * together (`unionOf`), one marker for each stretch they cover.
 *
 * A copy authorises nothing new: the stretches are exactly the occurrences of the blocks the writer selected, or of
 * their parts in the rows of their own section. Reads the rows of s by σ in each table (prepared once per
 * connection); writes only the cells that change. Throws `StoredValueTooLargeError` for a row the markers would take
 * over a limit of an import.
 */
export function hideSessionCopies(
  database: DatabaseSync,
  sessionId: string,
  hidden: readonly HiddenBlock[],
): { rows: number; cells: number } {
  const changed = { rows: 0, cells: 0 };
  if (hidden.length === 0) return changed;
  const literals = hidden.map((block) => block.literal);
  // What a cell must hold to hold a copy: what a block starts with, the opening tag as the write spelled it or the
  // marker of the rule that took it. A longer prefix could be spelled differently inside a JSON document.
  const signs = [
    ...new Set(literals.map((literal) => /^(?:<private>|\[REDACTED:[a-z_]+\])/i.exec(literal)?.[0] ?? literal)),
  ];
  const live = liveTexts(ownFieldsOf(database, sessionId));
  const copied = copiedBlocksOf(literals, live);
  const hide = (read: SessionCopyRead, rowid: number, field: string, value: string): void => {
    let statement = read.update.get(field);
    if (!statement) {
      statement = database.prepare(`UPDATE ${read.table} SET ${field} = ? WHERE rowid = ?`);
      read.update.set(field, statement);
    }
    statement.run(value, rowid);
    changed.cells += 1;
  };
  for (const read of sessionCopyReads(database)) {
    const { table, fields } = read;
    const rows = read.select.all(sessionId) as Array<Record<string, unknown>>;
    const holds = (row: Record<string, unknown>, field: string): boolean => {
      const value = row[field];
      return typeof value === "string" && signs.some((sign) => value.includes(sign));
    };
    const across = hidden.flatMap((block) => (block.field === read.source && block.parts ? [block.parts] : []));
    const masked = new Map<Record<string, unknown>, Map<string, string>>();
    const mask = (row: Record<string, unknown>, field: string, value: string): void => {
      if (value === row[field]) return;
      const cells = masked.get(row) ?? new Map<string, string>();
      cells.set(field, value);
      masked.set(row, cells);
    };
    for (const row of rows) {
      for (const field of fields) {
        const value = row[field];
        if (typeof value !== "string") continue;
        let blocks = copied;
        // The list is the field "text"; any other field of a list table's rows is read alone, as in every table.
        if (read.source && field === "text") {
          // One rule for a block in one item or across items: a listed row is that field's own text.
          const listed = read.recordsListing && row.retired_at === null;
          const found = listed ? [] : rowStretches(value, literals, across);
          if (found.length === 0) continue;
          blocks = () => [found];
        } else if (!holds(row, field)) continue;
        const result = redactCell(table, field, value, row, blocks);
        mask(row, field, result.value);
      }
    }
    for (const [row, cells] of masked) {
      refuseGrownCopy(database, table, row, cells);
      for (const [field, value] of cells) hide(read, Number(row.__rowid__), field, value);
      dropFirstCodes(database, table, { rowid: Number(row.__rowid__) });
      changed.rows += 1;
    }
  }
  // Also where only its own columns held the words: a file with what was hidden is then asked about, never known.
  dropFirstCodes(database, "sessions", { id: sessionId });
  dropTextMarks(database, sessionId);
  return changed;
}

function tableExists(database: DatabaseSync, table: string): boolean {
  return Boolean(database.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function columnsFor(database: DatabaseSync, table: string): Set<string> {
  return new Set(
    (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name),
  );
}

function inUseError(error: unknown): DatabaseRedactionError {
  return new DatabaseRedactionError("DATABASE_IN_USE", COMMAND_STOP.inUse, { cause: error });
}

function emptySummary(): RedactionSummary {
  return { total: 0, byKind: {} };
}

function addSummary(target: RedactionSummary, source: RedactionSummary): void {
  target.total += source.total;
  for (const [kind, count] of Object.entries(source.byKind) as Array<[SensitiveDataKind, number]>) {
    target.byKind[kind] = (target.byKind[kind] ?? 0) + count;
  }
}

function scopeError(text: LanguageText): DatabaseRedactionError {
  return new DatabaseRedactionError("PRIVATE_BLOCK_SCOPE_INVALID", text);
}

const MAX_NAMED_TOO_LARGE = 20;

/** The rows a cleanup's markers would take over a limit of an import. */
class RowsTooLarge {
  private readonly named: TooLargeRow[] = [];
  private readonly reads = new Map<DataTable, StatementSync>();
  private total = 0;

  public constructor(private readonly database: DatabaseSync) {}

  /** Judges one row before it is written, against what an export makes of it without the cleanup. */
  public judge(table: DataTable, rowid: number, owner: string, cells: Readonly<Record<string, unknown>>): void {
    if (!isExported(table)) return;
    const read = this.reads.get(table) ?? exportedRowRead(this.database, table);
    this.reads.set(table, read);
    const stored = read.get(rowid) as Record<string, unknown>;
    if (
      !Object.entries(cells).some(([field, value]) => String(value ?? "").length > String(stored[field] ?? "").length)
    )
      return;
    const masked = { ...stored };
    for (const field of REDACTED_TEXT_FIELDS[table]) {
      const value = stored[field];
      if (typeof value === "string") masked[field] = redactCell(table, field, value, stored, false).value;
    }
    const excess = grownExcess(table, masked, { ...masked, ...cells });
    if (!excess) return;
    this.total += 1;
    if (this.named.length === MAX_NAMED_TOO_LARGE) return;
    const number = (value: number) => value.toLocaleString("en-US");
    this.named.push({
      session: owner,
      id: String(stored.id ?? ""),
      column: `${table}${excess.column ? `.${excess.column}` : ""}`,
      size: number(excess.size),
      limit: excess.limit,
      max: number(excess.max),
    });
  }

  public refuse(): void {
    if (this.total === 0) return;
    throw new DatabaseRedactionError(
      "PRIVATE_BLOCK_TOO_LARGE",
      inEachLanguage((language) =>
        COMMAND_STOP_WITH.tooLarge[language](
          this.total,
          this.named.map((row) => COMMAND_STOP_WITH.tooLargeRow[language](row)),
        ),
      ),
    );
  }
}

/** The check of a cleanup's rows. The content rules alone never add to what an export already measures, so need none. */
function tooLargeCheck(database: DatabaseSync, scope: PrivateBlockCleanupScope | undefined): RowsTooLarge | undefined {
  return scope === undefined ? undefined : new RowsTooLarge(database);
}

interface RowPlace {
  session: string;
  project: string;
  time: string;
}

/** The rows a cleanup scope names, as a test of one row's place; `undefined` when the scope names every row. */
function scopedRows(database: DatabaseSync, scope: PrivateBlockCleanupScope): ((row: RowPlace) => boolean) | undefined {
  const fields = scope.fields ?? [];
  const known = new Set(
    Object.entries(REDACTED_TEXT_FIELDS).flatMap(([table, columns]) => columns.map((column) => `${table}.${column}`)),
  );
  const unknown = fields.filter((field) => !known.has(field));
  if (unknown.length > 0)
    throw scopeError(inEachLanguage((language) => COMMAND_STOP_WITH.scopeFieldsUnknown[language](unknown)));
  const before = scope.completedBefore === undefined ? undefined : Date.parse(scope.completedBefore);
  if (before !== undefined && Number.isNaN(before)) throw scopeError(COMMAND_STOP.scopeBeforeInvalid);
  const byRow = scope.projectId !== undefined || scope.sessionId !== undefined || before !== undefined;
  if (!scope.all && !byRow && fields.length === 0) {
    throw scopeError(COMMAND_STOP.scopeMissing);
  }
  if (scope.all && (byRow || fields.length > 0)) throw scopeError(COMMAND_STOP.scopeAllAlone);
  if (!byRow) return undefined;
  // One read of the Sessions: a row of a Session takes its project and its time from it.
  const sessions = new Map(
    (
      database.prepare("SELECT id, project_id AS project, completed_at AS time FROM sessions").all() as Array<{
        id: string;
        project: string | null;
        time: string | null;
      }>
    ).map((row) => [row.id, row]),
  );
  return (row) => {
    const session = row.session ? sessions.get(row.session) : undefined;
    if (scope.sessionId !== undefined && row.session !== scope.sessionId) return false;
    if (scope.projectId !== undefined && (row.project || session?.project || "") !== scope.projectId) return false;
    if (before === undefined) return true;
    // A time that cannot be read is not before anything: the row is left to a scope that names it another way.
    const time = Date.parse(session ? (session.time ?? "") : row.time);
    return !Number.isNaN(time) && time < before;
  };
}

type ListSection = "nextSteps" | "decisions";

/** One Session's list before and after the run masks its field, and whether the run names that field. */
interface SessionList {
  before: string[];
  after: string[];
  /** Each item's index in the stored array. */
  at: number[];
}

interface SessionListsRead {
  rowid: number;
  stored: string;
  fieldNamed: boolean;
  /** The field's scope: every list table's rows of it follow the field, named or not. */
  inScope: boolean;
  sections: Record<ListSection, SessionList>;
}

const LIST_SECTIONS: Record<keyof typeof LIST_ROW_SOURCES, ListSection> = {
  session_decisions: "decisions",
  outstanding_items: "nextSteps",
  outstanding_cleanup_request_items: "nextSteps",
};
const FIELD_COLUMN = "sessions.work_summary_json";

const markerCounts = (text: string): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const [, kind] of text.matchAll(/\[REDACTED:([a-z_]+)\]/g)) counts.set(kind!, (counts.get(kind!) ?? 0) + 1);
  return counts;
};

/** The markers `after` holds beyond those `before` did: what a rewrite composed of several readings hid in a cell. */
function hiddenIn(before: string, after: string): RedactionSummary {
  const held = markerCounts(before);
  const summary = emptySummary();
  for (const [kind, count] of markerCounts(after)) {
    const added = count - (held.get(kind) ?? 0);
    if (added <= 0) continue;
    summary.total += added;
    summary.byKind[kind as SensitiveDataKind] = added;
  }
  return summary;
}

/**
 * The items of a list, read as one list by the content rules alone, so words split across items are found. It reads
 * them as the field that holds such a list is read.
 */
function readAsList(texts: readonly string[]): string[] {
  const document = JSON.stringify({ nextSteps: texts });
  const read = redactCell("sessions", "work_summary_json", document, {}, false).value;
  return (JSON.parse(read) as { nextSteps: string[] }).nextSteps;
}

/** `document` with the strings at `changes`' indexes of its top-level array `key` rewritten, and nothing else. */
function replaceListItems(document: string, key: string, changes: ReadonlyMap<number, string>): string {
  const token = /"(?:[^"\\]|\\.)*"|[[\]{}:,]|[^"[\]{}:,]+/g;
  const open: string[] = [];
  let name: string | undefined;
  let last: string | undefined;
  let item = 0;
  /** The bounds of the strings to rewrite, by index; a repeated key is read as `JSON.parse` reads it, the last. */
  let found = new Map<number, [number, number]>();
  for (let match = token.exec(document); match; match = token.exec(document)) {
    const [text] = match;
    if (text === "[" || text === "{") {
      if (open.length === 1 && text === "[" && name === key) {
        found = new Map();
        item = 0;
      }
      open.push(text);
    } else if (text === "]" || text === "}") open.pop();
    else if (text === ":") {
      if (open.length === 1) name = JSON.parse(last!) as string;
    } else if (text === ",") {
      if (open.length === 2 && open[1] === "[" && name === key) item += 1;
    } else if (text.startsWith('"') && open.length === 2 && open[1] === "[" && name === key && changes.has(item)) {
      found.set(item, [match.index, match.index + text.length]);
    }
    if (text.startsWith('"')) last = text;
  }
  let output = "";
  let cursor = 0;
  for (const [index, [from, to]] of [...found].sort(([left], [right]) => left - right)) {
    output += document.slice(cursor, from) + JSON.stringify(changes.get(index));
    cursor = to;
  }
  return output + document.slice(cursor);
}

/** The lists of every Session that has list rows, read before anything is written. */
function readSessionLists(
  database: DatabaseSync,
  inScope: ((row: RowPlace) => boolean) | undefined,
  scopedFields: ReadonlySet<string> | undefined,
  blocks: boolean,
): Map<string, SessionListsRead> {
  const lists = new Map<string, SessionListsRead>();
  if (!columnsFor(database, "sessions").has("work_summary_json")) return lists;
  const owners = (Object.keys(LIST_ROW_SOURCES) as DataTable[])
    .filter((table) => tableExists(database, table))
    .map((table) => {
      const columns = columnsFor(database, table);
      const column = columns.has("source_session_id") ? "source_session_id" : "session_id";
      return `SELECT ${column} FROM ${table}`;
    });
  const named = ["sessions.work_summary_json", ...Object.keys(LIST_ROW_SOURCES).map((table) => `${table}.text`)];
  if (owners.length === 0 || (scopedFields && !named.some((field) => scopedFields.has(field)))) return lists;
  const columns = columnsFor(database, "sessions");
  const rows = database
    .prepare(
      `SELECT rowid AS rowid, id, work_summary_json AS stored,
         ${columns.has("project_id") ? "project_id" : "NULL"} AS project,
         ${columns.has("completed_at") ? "completed_at" : "NULL"} AS time
       FROM sessions WHERE id IN (${owners.join(" UNION ")})`,
    )
    .all() as Array<{ rowid: number; id: string; stored: unknown; project: string | null; time: string | null }>;
  const fieldNamed = !scopedFields || scopedFields.has(FIELD_COLUMN);
  for (const row of rows) {
    if (typeof row.stored !== "string") continue;
    const stored = row.stored;
    const within = !inScope || inScope({ session: row.id, project: row.project ?? "", time: row.time ?? "" });
    const masked = redactCell("sessions", "work_summary_json", stored, row, fieldNamed && within && blocks).value;
    lists.set(row.id, {
      rowid: row.rowid,
      stored,
      fieldNamed,
      inScope: within,
      sections: {
        nextSteps: rewrittenItems(stored, masked, "nextSteps"),
        decisions: rewrittenItems(stored, masked, "decisions"),
      },
    });
  }
  return lists;
}

const PRIVATE_TAG = /<\/?private>/i;

/** Whether the item at the row's place holds part of a whole block of its list. */
const inBlock = (items: readonly string[], { position }: { position: number }): boolean =>
  cutToItems(
    items,
    privateBlocksOf(listTextOf(items)).map(({ start, end }) => [start, end] as const),
  )[position]!.length > 0;

interface ListRow {
  rowid: number;
  owner: string;
  group: string;
  position: number;
  id: string;
  text: string;
}

interface ListTextPlan {
  /** The rows whose words change. */
  writes: Array<{ row: ListRow; text: string }>;
  /** Per Session, the items of its field that follow its listed rows: stored index to words. */
  items: Map<string, Map<number, string>>;
  counts: Required<RedactedListCounts>;
}

/**
 * The `text` of one list table. A listed row holding the item at its place takes that item as the run masks the field
 * (when the run names the field or the table). Every other row in scope is read with the unplaced rows of its Session
 * (a snapshot row with those of its request) as one list, takes the masked item where it holds the words of one the
 * run changes beyond the content rules, is matched against the parts of the blocks across items, and is then read by
 * itself. Masking only adds: each step reads what the one before left. O(m log m) for m rows beside the reading.
 */
function planListTexts(
  database: DatabaseSync,
  table: keyof typeof LIST_ROW_SOURCES,
  lists: ReadonlyMap<string, SessionListsRead>,
  rowInScope: (row: Record<string, unknown>) => boolean,
  named: boolean,
  blocks: boolean,
): ListTextPlan {
  const plan: ListTextPlan = {
    writes: [],
    items: new Map(),
    counts: { followedRows: 0, followedItems: 0, listedBlocksKept: 0, unpairedTags: 0 },
  };
  const columns = columnsFor(database, table);
  if (!columns.has("text")) return plan;
  const section = LIST_SECTIONS[table];
  const owner = columns.has("source_session_id") ? "source_session_id" : "session_id";
  const snapshot = columns.has("request_id");
  const listing = columns.has("retired_at") && !snapshot;
  const parent = ROW_SCOPE[table].parent;
  const selected = [
    "rowid AS rowid",
    "text",
    columns.has(owner) ? `${owner} AS owner` : "'' AS owner",
    columns.has("position") ? "position" : "0 AS position",
    columns.has("id") ? "id" : "'' AS id",
    snapshot ? "request_id AS request" : "'' AS request",
    listing ? "retired_at AS retired" : "1 AS retired",
    columns.has("project_id") ? "project_id AS __project__" : "NULL AS __project__",
    columns.has("updated_at") ? "updated_at AS __time__" : "NULL AS __time__",
    parent?.time && columns.has(parent.key) && tableExists(database, parent.table)
      ? `(SELECT ${parent.time} FROM ${parent.table} WHERE id = ${table}.${parent.key}) AS __parent_time__`
      : "NULL AS __parent_time__",
  ];
  const rows = database.prepare(`SELECT ${selected.join(", ")} FROM ${table}`).all() as Array<Record<string, unknown>>;
  const groups = new Map<string, ListRow[]>();
  const write = (row: ListRow, text: string) => {
    if (text !== row.text) plan.writes.push({ row, text });
  };
  /** A tag left in a row that no whole block of its own explains names no range. */
  const judge = (text: string) => {
    if (blocks && privateBlocksOf(text).length === 0 && PRIVATE_TAG.test(text)) plan.counts.unpairedTags += 1;
  };
  for (const found of rows) {
    if (typeof found.text !== "string") continue;
    const row: ListRow = {
      rowid: Number(found.rowid),
      owner: String(found.owner ?? ""),
      group: `${String(found.request ?? "")}\u0000${String(found.owner ?? "")}`,
      position: Number(found.position),
      id: String(found.id),
      text: found.text,
    };
    const list = lists.get(row.owner);
    const inScope = rowInScope(found);
    const projected =
      list && found.retired === null
        ? projectListRow(list.sections[section].before, list.sections[section].after, row)
        : undefined;
    if (projected === undefined) {
      if (named && inScope) {
        const group = groups.get(row.group);
        if (group) group.push(row);
        else groups.set(row.group, [row]);
      }
      continue;
    }
    const fieldWithin = list!.fieldNamed && list!.inScope;
    if (!fieldWithin && !(named && inScope)) continue;
    write(row, projected);
    if (!named && projected !== row.text) plan.counts.followedRows += 1;
    // With its field not named, a row keeps its block, whole or an end of one across items: only the field hides it.
    if (blocks && !list!.fieldNamed && PRIVATE_TAG.test(projected) && inBlock(list!.sections[section].before, row)) {
      plan.counts.listedBlocksKept += 1;
    } else judge(projected);
    if (!list!.fieldNamed) {
      if (projected !== row.text) {
        const items = plan.items.get(row.owner) ?? new Map<number, string>();
        items.set(list!.sections[section].at[row.position]!, projected);
        plan.items.set(row.owner, items);
        plan.counts.followedItems += 1;
      }
    }
  }
  for (const group of groups.values()) {
    group.sort((left, right) => left.position - right.position || (left.id < right.id ? -1 : 1));
    const list = lists.get(group[0]!.owner);
    const items = list?.sections[section];
    const read = readAsList(group.map((row) => row.text));
    /** The blocks across the items of the field as it stands, for the rows of an earlier list. */
    const across =
      blocks && list?.fieldNamed && items
        ? hiddenBlocks(
            `workSummary.${section}`,
            items.before,
            privateBlocksOf(listTextOf(items.before)).map(({ start, end }) => [start, end] as const),
          )
        : [];
    const literals = across.map((block) => block.literal);
    const parts = across.flatMap((block) => (block.parts ? [block.parts] : []));
    group.forEach((row, index) => {
      // A row holding the words of an item the run changes beyond the content rules takes the item's new words.
      const same = items?.before.findIndex(
        (words, k) => words === row.text && items.after[k] !== redactCell(table, "text", words, {}, false).value,
      );
      let text = same !== undefined && same >= 0 ? items!.after[same]! : read[index]!;
      const stretches = parts.length > 0 ? rowStretches(text, literals, parts) : [];
      if (stretches.length > 0) text = redactCell(table, "text", text, {}, () => [stretches]).value;
      text = redactCell(table, "text", text, {}, blocks).value;
      write(row, text);
      judge(text);
    });
  }
  return plan;
}

/** Writes the masked text of one row, which then keeps no code made from the text it had. */
function maskedWriter(database: DatabaseSync, table: string, fields: readonly string[]) {
  const update = database.prepare(
    `UPDATE ${table} SET ${fields.map((field) => `${field} = ?`).join(", ")} WHERE rowid = ?`,
  );
  const counted = columnsFor(database, table).has(VERSION_COLUMN);
  return (rowid: number, values: ReadonlyArray<string | null>): void => {
    update.run(...values, rowid);
    if (counted) dropFirstCodes(database, table, { rowid });
  };
}

function applyToDatabase(
  database: DatabaseSync,
  apply: boolean,
  scope?: PrivateBlockCleanupScope,
): DatabaseRedactionResult {
  const inScope = scope ? scopedRows(database, scope) : undefined;
  const scopedFields = scope?.fields?.length ? new Set(scope.fields) : undefined;
  const cleanup = new Map<string, PrivateBlockCleanupEntry>();
  const redactions = emptySummary();
  const sessionCounts = new Map<string, number>();
  const dirty = new Set<string>();
  const lists = readSessionLists(database, inScope, scopedFields, scope !== undefined);
  const listCounts: RedactedListCounts = {};
  const tooLarge = tooLargeCheck(database, scope);
  /** The items each Session's field takes from its listed rows. */
  const followed = new Map<string, Map<string, Map<number, string>>>();
  const count = (owner: string, table: string, record: string, field: string, hidden: RedactionSummary) => {
    addSummary(redactions, hidden);
    if (owner && hidden.total > 0) {
      sessionCounts.set(owner, (sessionCounts.get(owner) ?? 0) + hidden.total);
      dirty.add(owner);
    }
    const blocksHidden = hidden.byKind.private_block ?? 0;
    if (scope === undefined || blocksHidden === 0) return;
    const key = `${owner}\u0000${owner ? "" : record}\u0000${table}.${field}`;
    const entry = cleanup.get(key) ?? {
      ...(owner ? { sessionId: owner } : record ? { recordId: record } : {}),
      field: `${table}.${field}`,
      rows: 0,
      blocks: 0,
    };
    entry.rows += 1;
    entry.blocks += blocksHidden;
    cleanup.set(key, entry);
  };

  for (const table of Object.keys(REDACTED_TEXT_FIELDS) as DataTable[]) {
    if (!tableExists(database, table)) {
      continue;
    }
    const availableColumns = columnsFor(database, table);
    const listTable = Object.hasOwn(LIST_ROW_SOURCES, table) ? (table as keyof typeof LIST_ROW_SOURCES) : undefined;
    if (listTable) {
      // A list table's `text` is planned apart, and also follows its field when only the field is named.
      const plan = planListTexts(
        database,
        listTable,
        lists,
        (row) =>
          !inScope ||
          inScope({
            session: String(row.owner ?? ""),
            project: String(row.__project__ ?? ""),
            time: String(row.__time__ ?? row.__parent_time__ ?? ""),
          }),
        !scopedFields || scopedFields.has(`${table}.text`),
        scope !== undefined,
      );
      const write = apply && plan.writes.length > 0 ? maskedWriter(database, table, ["text"]) : undefined;
      for (const { row, text } of plan.writes) {
        count(row.owner, table, row.id, "text", hiddenIn(row.text, text));
        if (row.owner) dirty.add(row.owner);
        tooLarge?.judge(table, row.rowid, row.owner, { text });
        write?.(row.rowid, [text]);
      }
      for (const [owner, items] of plan.items) {
        const sections = followed.get(owner) ?? new Map<string, Map<number, string>>();
        sections.set(LIST_SECTIONS[listTable], items);
        followed.set(owner, sections);
      }
      for (const [name, value] of Object.entries(plan.counts) as Array<[keyof RedactedListCounts, number]>) {
        if (value > 0) listCounts[name] = (listCounts[name] ?? 0) + value;
      }
    }
    const textFields = REDACTED_TEXT_FIELDS[table].filter(
      (field) =>
        availableColumns.has(field) &&
        !(listTable && field === "text") &&
        (!scopedFields || scopedFields.has(`${table}.${field}`)),
    );
    if (textFields.length === 0) {
      continue;
    }
    const place = ROW_SCOPE[table];
    const parent = place.parent;
    const parentColumns =
      parent && availableColumns.has(parent.key) && tableExists(database, parent.table)
        ? columnsFor(database, parent.table)
        : new Set<string>();
    const fromParent = (column: string | undefined, name: string): string[] =>
      parent && column && parentColumns.has(column)
        ? [`(SELECT ${column} FROM ${parent.table} WHERE id = ${table}.${parent.key}) AS ${name}`]
        : [];
    const own = (column: string | undefined, name: string): string[] =>
      column && availableColumns.has(column) ? [`${column} AS ${name}`] : [];
    const selected = [
      "rowid AS __rowid__",
      ...own(place.session ?? "session_id", "__session__"),
      ...own("source_session_id", "__source_session__"),
      ...fromParent(parent?.session, "__parent_session__"),
      ...own("project_id", "__project__"),
      ...fromParent(parent?.project, "__parent_project__"),
      ...own(place.time, "__time__"),
      ...fromParent(parent?.time, "__parent_time__"),
      ...(availableColumns.has("id") ? ["id"] : []),
      ...(availableColumns.has("knowledge_id") ? ["knowledge_id"] : []),
      ...(table === "session_diagrams" && availableColumns.has("kind") ? ["kind"] : []),
      ...textFields,
    ].join(", ");
    const rows = database.prepare(`SELECT ${selected} FROM ${table}`).all() as Array<Record<string, unknown>>;
    const update = apply ? maskedWriter(database, table, textFields) : undefined;

    for (const row of rows) {
      const values: Array<string | null> = [];
      let rowRedactions = 0;
      const owner = String(row.__session__ ?? row.__source_session__ ?? row.__parent_session__ ?? "");
      if (
        inScope &&
        !inScope({
          session: owner,
          project: String(row.__project__ ?? row.__parent_project__ ?? ""),
          time: String(row.__time__ ?? row.__parent_time__ ?? ""),
        })
      ) {
        continue;
      }
      const blocks = scope !== undefined;
      for (const field of textFields) {
        const value = typeof row[field] === "string" ? String(row[field]) : row[field];
        if (typeof value !== "string") {
          values.push(value == null ? (value as null) : String(value));
          continue;
        }
        const sanitized = redactCell(table, field, value, row, blocks);
        values.push(sanitized.value);
        rowRedactions += sanitized.redactions.total;
        count(owner, table, String(row.id ?? ""), field, sanitized.redactions);
      }
      if (rowRedactions === 0) {
        continue;
      }
      if (owner) {
        dirty.add(owner);
      }
      tooLarge?.judge(
        table,
        Number(row.__rowid__),
        owner,
        Object.fromEntries(textFields.map((field, index) => [field, values[index]])),
      );
      update?.(Number(row.__rowid__), values);
    }
  }

  // The fields that were not named take the words of their listed rows, item by item.
  const writeField = apply && followed.size > 0 ? maskedWriter(database, "sessions", ["work_summary_json"]) : undefined;
  for (const [owner, sections] of followed) {
    const list = lists.get(owner)!;
    let document = list.stored;
    for (const [section, items] of sections) document = replaceListItems(document, section, items);
    count(owner, "sessions", owner, "work_summary_json", hiddenIn(list.stored, document));
    dirty.add(owner);
    tooLarge?.judge("sessions", list.rowid, owner, { work_summary_json: document });
    writeField?.(list.rowid, [document]);
  }
  tooLarge?.refuse();

  if (apply) {
    const sessionColumns = tableExists(database, "sessions") ? columnsFor(database, "sessions") : new Set<string>();
    const updateCount = sessionColumns.has("redaction_count")
      ? database.prepare("UPDATE sessions SET redaction_count = redaction_count + ? WHERE id = ?")
      : undefined;
    for (const [sessionId, added] of sessionCounts) {
      if (added > 0) updateCount?.run(added, sessionId);
      if (sessionColumns.has("request_fingerprint")) dropTextMarks(database, sessionId);
    }
  }

  return {
    mode: apply ? "applied" : "dry_run",
    affectedSessions: dirty.size,
    redactions,
    ...(Object.keys(listCounts).length > 0 ? { lists: listCounts } : {}),
    ...(scope
      ? {
          privateBlocks: [...cleanup.values()].sort(
            (a, b) =>
              (a.sessionId ?? "").localeCompare(b.sessionId ?? "") ||
              a.field.localeCompare(b.field) ||
              (a.recordId ?? "").localeCompare(b.recordId ?? ""),
          ),
        }
      : {}),
  };
}

/** A database from before changes were counted has nothing to count: its upgrade reads the masked rows. */
function applyCounted(database: DatabaseSync, scope: PrivateBlockCleanupScope | undefined): DatabaseRedactionResult {
  if (!columnsFor(database, "sessions").has(VERSION_COLUMN)) return applyToDatabase(database, true, scope);
  const drawingsChanged = holdEveryDrawing(database);
  const result = applyToDatabase(database, true, scope);
  for (const id of drawingsChanged()) dropFirstCodes(database, "sessions", { id });
  return result;
}

export function redactDatabase(options: {
  databasePath: string;
  apply?: boolean;
  backup?: BackupRetentionOptions;
  /**
   * Reads the fields this scope names for `<private>` blocks too. Without it a stored text is read by the content
   * rules alone: no write is being made, so no block is authorised (#675). Running with a scope is the authorisation.
   */
  privateBlocks?: PrivateBlockCleanupScope;
}): DatabaseRedactionResult {
  const apply = options.apply ?? false;
  if (options.databasePath === ":memory:" || !existsSync(options.databasePath)) {
    throw new DatabaseRedactionError("DATABASE_MISSING", COMMAND_STOP.redactMissing);
  }

  let database: DatabaseSync;
  try {
    // No wait: another process's exclusive lock is answered at once, as acquireMaintenanceLock answers it.
    database = openDatabaseConnection(options.databasePath, {
      readOnly: !apply,
      busyTimeoutMs: 0,
      backupDirectory: options.backup?.directory,
    });
  } catch (error) {
    if (isDatabaseBusyError(error)) throw inUseError(error);
    if (isNotDatabaseError(error)) {
      throw new DatabaseRedactionError("DATABASE_INVALID", COMMAND_STOP.redactUnreadable, { cause: error });
    }
    // Any other error is the factory's own answer (a file with an unfinished change, `DATABASE_NEEDS_RECOVERY`): unchanged.
    if (!isDiskIoError(error)) throw error;
    throw new DatabaseRedactionError("DATABASE_INVALID", COMMAND_STOP.redactNotOpened, { cause: error });
  }

  try {
    if (!tableExists(database, "sessions") || !tableExists(database, "projects")) {
      throw new DatabaseRedactionError("DATABASE_INVALID", COMMAND_STOP.redactOtherFile);
    }
    // A scope that names nothing valid is refused before the backup and before any row is read.
    if (options.privateBlocks) scopedRows(database, options.privateBlocks);
    if (!apply) {
      return applyToDatabase(database, false, options.privateBlocks);
    }

    acquireMaintenanceLock(database, inUseError);
    let backupFileName: string;
    try {
      backupFileName = backupDatabaseBeforeMaintenance(database, options.databasePath, options.backup).created.fileName;
    } catch (error) {
      throw new DatabaseRedactionError("DATABASE_BACKUP_FAILED", COMMAND_STOP.redactBackupFailed, {
        cause: error,
      });
    }

    let result: DatabaseRedactionResult;
    try {
      database.exec("BEGIN IMMEDIATE");
      result = applyCounted(database, options.privateBlocks);
      // Derived rows may copy text that was just masked; all of them go, whether or not they held any.
      clearDerived(database);
      oweFileRewrite(database);
      // Before migration 77 a search index is made again only for the documents marked, and that build may read this file.
      if (tableExists(database, "search_dirty")) {
        database.exec(`INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'session', id FROM sessions;
          INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'knowledge', id FROM knowledge;`);
      }
      database.exec("COMMIT");
    } catch (error) {
      try {
        database.exec("ROLLBACK");
      } catch {
        // Preserve the original maintenance failure if SQLite already rolled back.
      }
      if (error instanceof DatabaseRedactionError) throw error;
      throw new DatabaseRedactionError("DATABASE_REDACTION_FAILED", COMMAND_STOP.redactFailed, {
        cause: error,
      });
    }
    // Also after a cleanup that masked nothing, so running the command again finishes one that could not rewrite.
    return { ...result, backupFileName, fileRewritten: finishDeletion(database, []) };
  } finally {
    database.close();
  }
}
