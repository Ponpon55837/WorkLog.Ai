import { existsSync } from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { RedactionSummary, SensitiveDataKind } from "@work-intelligence/core";
import type { BackupRetentionOptions } from "./backup.js";
import { backupDatabaseBeforeMaintenance } from "./backup.js";
import { openDatabaseConnection } from "./database-connection.js";
import { acquireMaintenanceLock } from "./database-initialization.js";
import { openFirst, pairSameWords } from "./outstanding-item-matching.js";
import { redactStoredDiagramSource } from "./diagram-source-redaction.js";
import { projectedDecisionIds } from "./session-decision-service.js";
import { LATEST_SCHEMA_VERSION } from "./schema-migrations.js";
import { SearchRepository } from "./search-repository.js";
import { redactJsonText, redactStoredList, redactStoredText, type CopiedBlocks } from "./secret-redaction.js";
import { storedShape } from "./stored-json-shapes.js";
import { resetLastInsertRowid, runFtsWrite } from "./sqlite-fts.js";
import { isDatabaseBusyError, isDiskIoError, isNotDatabaseError } from "./sqlite-errors.js";

export type DatabaseRedactionErrorCode =
  | "DATABASE_MISSING"
  | "DATABASE_IN_USE"
  | "DATABASE_INVALID"
  | "DATABASE_BACKUP_FAILED"
  | "DATABASE_REDACTION_FAILED"
  | "PRIVATE_BLOCK_SCOPE_INVALID";

export class DatabaseRedactionError extends Error {
  public constructor(
    public readonly code: DatabaseRedactionErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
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

export interface DatabaseRedactionResult {
  mode: "dry_run" | "applied";
  backupFileName?: string;
  affectedSessions: number;
  redactions: RedactionSummary;
  /** Present for a private block cleanup: the fields it changes (or would), by Session. */
  privateBlocks?: PrivateBlockCleanupEntry[];
}

/** @internal test-only */
export const REDACTED_TEXT_FIELDS = {
  sessions: [
    "title",
    "summary",
    "work_summary_json",
    "verification_json",
    "void_reason",
    "agent_client",
    "agent_model",
  ],
  work_events: ["summary", "details_json"],
  raw_snapshots: ["content"],
  evidence: ["kind", "reference", "summary", "void_reason"],
  void_audit: ["reason"],
  session_verification_updates: ["previous_json", "resulting_json"],
  session_summary_updates: ["summary", "previous_summary", "resulting_summary"],
  session_work_summary_updates: ["work_summary_json", "previous_work_summary_json", "resulting_work_summary_json"],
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
  session_decisions: ["text", "review_reason"],
  outstanding_items: ["text"],
  outstanding_cleanup_request_items: ["text"],
  outstanding_cleanup_proposals: ["reason"],
  agent_review_requests: ["completion_pages_json"],
  agent_review_request_items: ["reason"],
  knowledge_pages: ["title", "question", "sections_json"],
  knowledge_page_versions: ["title", "question", "sections_json"],
  session_diagrams: ["title", "source", "void_reason"],
  agent_read_audit: ["agent_client"],
} as const;

type DataTable = keyof typeof REDACTED_TEXT_FIELDS;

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
 * The tables whose rows are the items of a list a write stored, and the columns whose equal values make the rows of
 * one list; `position` orders it. A write reads such a list as its items joined by a line break (`listTextOf`), so a
 * copy of a block is sought in these rows the same way. A test pins the set to the masked tables with a `position`. @internal test-only (that test).
 */
export const LIST_ROW_KEYS = {
  session_decisions: ["session_id"],
  outstanding_items: ["source_session_id"],
  outstanding_cleanup_request_items: ["request_id", "source_session_id"],
} as const satisfies { readonly [Table in DataTable]?: readonly string[] };

/**
 * The list of the Session's own work summary each row table is the projection of: a write pairs the rows with it
 * (`pairSameWords`), so the rows it pairs are that field's own text, not copies of it.
 */
const PROJECTED_FROM = { outstanding_items: "nextSteps", session_decisions: "decisions" } as const;

interface SessionCopyRead {
  table: DataTable;
  fields: readonly string[];
  /** Under `LIST_ROW_KEYS`: the columns that tell the lists apart, in the order the rows are read. */
  list?: readonly string[];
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
    const list = (LIST_ROW_KEYS as { readonly [Table in DataTable]?: readonly string[] })[table];
    const kind = table === "session_diagrams" && columns.has("kind") ? ", kind" : "";
    const order = list ? ` ORDER BY ${[...list, "position", "rowid"].join(", ")}` : "";
    reads.push({
      table,
      fields,
      ...(list ? { list } : {}),
      select: database.prepare(
        `SELECT rowid AS __rowid__${kind}${list ? `, ${list.join(", ")}` : ""}${table === "outstanding_items" ? ", id, position, status" : table in PROJECTED_FROM ? ", id, position" : ""}, ${fields.join(", ")} FROM ${table} WHERE ${condition}${order}`,
      ),
      update: new Map(),
    });
  }
  copyReads.set(database, reads);
  return reads;
}

const HIDDEN_BLOCK_MARKER = "[REDACTED:private_block]";

/**
 * The blocks `literals` stand for found in `text`: leftmost-longest, not overlapping. Tags pair as brackets, so two
 * blocks of one text lie apart or one inside the other, and the longest at each place is the one that holds the other:
 * the set of stretches is the same whichever order the literals are tried in. Every occurrence of every literal is
 * sought by `indexOf` (O(k·n) for k literals in n characters, in practice a few), then one pass over them in order.
 * @internal test-only (its unit tests; the product calls it through `hideSessionCopies`).
 */
export function blockStretches(text: string, literals: readonly string[]): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (const literal of literals) {
    for (let at = text.indexOf(literal); at !== -1; at = text.indexOf(literal, at + 1)) {
      found.push([at, at + literal.length]);
    }
  }
  found.sort((left, right) => left[0] - right[0] || right[1] - left[1]);
  const apart: Array<[number, number]> = [];
  for (const stretch of found) if (apart.length === 0 || stretch[0] >= apart[apart.length - 1]![1]) apart.push(stretch);
  return apart;
}

/**
 * How the items of a list (a string is a list of one) are read for the blocks a write hid, and nothing else: the
 * list is its items joined by a line break, as the write counted it, the blocks are found in that text
 * (`blockStretches`), and each stretch is cut back into the items it covers by their offsets, so a block across items
 * leaves one marker in each item it touches, as the write left. Only the text of a list is read: a key or a name is in
 * no list (`redactJsonText`). A list whose text is one the Session's own fields hold now (`live`) is no copy: it is the
 * field's own text, which the writer saw and did not select.
 */
function copiedBlocksOf(literals: readonly string[], live: ReadonlySet<string>): CopiedBlocks {
  return (items) => {
    const text = items.join("\n");
    const apart = live.has(text) ? [] : blockStretches(text, literals);
    const stretches: Array<Array<[number, number, number]>> = items.map(() => []);
    let from = 0;
    let first = 0;
    items.forEach((item, index) => {
      const to = from + item.length;
      while (first < apart.length && apart[first]![1] <= from) first += 1;
      for (let at = first; at < apart.length && apart[at]![0] < to; at += 1) {
        const start = Math.max(apart[at]![0], from);
        const end = Math.min(apart[at]![1], to);
        if (start < end) stretches[index]!.push([start - from, end - from, at]);
      }
      from = to + 1;
    });
    return stretches;
  };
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

/** The rows of `table` that are the Session's own list `PROJECTED_FROM[table]` (`pairSameWords`, as the write that stores it). */
function projectedRows(
  database: DatabaseSync,
  sessionId: string,
  own: OwnFields | undefined,
  table: keyof typeof PROJECTED_FROM,
  rows: ReadonlyArray<Record<string, unknown>>,
): Set<unknown> {
  const field = (parsedJson(own?.work_summary_json) as Record<string, unknown> | null)?.[PROJECTED_FROM[table]];
  const texts = Array.isArray(field) ? field.filter((item): item is string => typeof item === "string") : [];
  const ids =
    table === "session_decisions"
      ? projectedDecisionIds(database, sessionId, texts)
      : new Set(
          pairSameWords(
            texts,
            rows.map((row) => ({
              id: String(row.id),
              position: Number(row.position),
              text: String(row.text),
              status: String(row.status),
            })),
            openFirst,
          ).flatMap((row) => (row ? [row.id] : [])),
        );
  return new Set(rows.filter((row) => ids.has(row.id as string)));
}

/**
 * Inside the transaction of a write that hid blocks of Session s, after the write stored its fields: hides every copy
 * of those blocks in C(s), by the same masking as the write. With `literals` the blocks as the written field held
 * them and live(s) the lists the Session's own four fields now hold, for every hidden block b:
 *
 *   ∀ (r, f) ∈ C(s), ∀ list x of r.f: x ∈ live(s) or text(b) is not in join(x)
 *
 * A copy authorises nothing new: the stretches are exactly the occurrences of the blocks the writer selected. Reads
 * the rows of s by σ in each table (prepared once per connection); writes only the cells that change.
 */
export function hideSessionCopies(
  database: DatabaseSync,
  sessionId: string,
  literals: readonly string[],
): { rows: number; cells: number } {
  const changed = { rows: 0, cells: 0 };
  if (literals.length === 0) return changed;
  // What a cell must hold to hold a copy: the opening tag a block starts with, as the write spelled it.
  const signs = [...new Set(literals.map((literal) => /^<private>/i.exec(literal)?.[0] ?? literal.split("\n")[0]!))];
  const own = ownFieldsOf(database, sessionId);
  const copied = copiedBlocksOf(literals, liveTexts(own));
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
    // The rows of one list, in order: one list per run of rows with equal keys.
    const lists: Array<Array<Record<string, unknown>>> = [];
    if (read.list) {
      for (const row of rows) {
        const last = lists[lists.length - 1]?.[0];
        if (last && read.list.every((key) => last[key] === row[key])) lists[lists.length - 1]!.push(row);
        else lists.push([row]);
      }
    }
    // The rows that are the Session's own list are what the writer saw and did not select, as to their `text` (r, text):
    // that is the cell the field projects. Any other cell of such a row (a decision's review_reason) is a copy like the rest.
    const projected =
      table in PROJECTED_FROM
        ? projectedRows(database, sessionId, own, table as keyof typeof PROJECTED_FROM, rows)
        : new Set();
    const masked = new Map<Record<string, unknown>, Map<string, string>>();
    const mask = (row: Record<string, unknown>, field: string, value: string): void => {
      if ((field === "text" && projected.has(row)) || value === row[field] || !value.includes(HIDDEN_BLOCK_MARKER))
        return;
      const cells = masked.get(row) ?? new Map<string, string>();
      cells.set(field, value);
      masked.set(row, cells);
    };
    for (const row of read.list ? [] : rows) {
      for (const field of fields) {
        if (!holds(row, field)) continue;
        const value = row[field] as string;
        const result =
          table === "session_diagrams" && field === "source"
            ? redactStoredDiagramSource(value, String(row.kind), copied)
            : field.endsWith("_json")
              ? redactJsonText(value, storedShape(table, field), copied)
              : redactStoredText(value, undefined, copied);
        mask(row, field, result.value);
      }
    }
    for (const list of lists) {
      // The list is the field "text"; any other field of the rows is read alone, as above.
      if (list.some((row) => holds(row, "text"))) {
        const values = redactStoredList(
          list.map((row) => row.text as string),
          copied,
        );
        list.forEach((row, index) => mask(row, "text", values[index]!));
      }
      for (const row of list) {
        for (const field of fields) {
          if (field !== "text" && holds(row, field)) {
            mask(row, field, redactStoredText(row[field] as string, undefined, copied).value);
          }
        }
      }
    }
    for (const [row, cells] of masked) {
      for (const [field, value] of cells) hide(read, Number(row.__rowid__), field, value);
      changed.rows += 1;
    }
  }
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
  return new DatabaseRedactionError(
    "DATABASE_IN_USE",
    "資料庫目前無法取得獨佔鎖。請先停止 Work Intelligence server，並關閉會啟動 MCP 的 Agent 對話後重試。",
    { cause: error },
  );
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

function scopeError(message: string): DatabaseRedactionError {
  return new DatabaseRedactionError("PRIVATE_BLOCK_SCOPE_INVALID", message);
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
  if (unknown.length > 0) throw scopeError(`不是可整理的欄位：${unknown.join("、")}。`);
  const before = scope.completedBefore === undefined ? undefined : Date.parse(scope.completedBefore);
  if (before !== undefined && Number.isNaN(before)) throw scopeError("--before 需要一個 ISO 8601 時間。");
  const byRow = scope.projectId !== undefined || scope.sessionId !== undefined || before !== undefined;
  if (!scope.all && !byRow && fields.length === 0) {
    throw scopeError("私密區塊整理需要範圍：--all、--project、--session、--before 或 --field 至少一項。");
  }
  if (scope.all && (byRow || fields.length > 0)) throw scopeError("--all 不可和其他範圍一起使用。");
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
  const dirtyKnowledge = new Set<string>();

  for (const table of Object.keys(REDACTED_TEXT_FIELDS) as DataTable[]) {
    if (!tableExists(database, table)) {
      continue;
    }
    const availableColumns = columnsFor(database, table);
    const textFields = REDACTED_TEXT_FIELDS[table].filter(
      (field) => availableColumns.has(field) && (!scopedFields || scopedFields.has(`${table}.${field}`)),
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
    const update = apply
      ? database.prepare(`UPDATE ${table} SET ${textFields.map((field) => `${field} = ?`).join(", ")} WHERE rowid = ?`)
      : undefined;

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
        const sanitized =
          table === "session_diagrams" && field === "source"
            ? redactStoredDiagramSource(value, String(row.kind), blocks)
            : field.endsWith("_json")
              ? redactJsonText(value, storedShape(table, field), blocks)
              : redactStoredText(value, undefined, blocks);
        const hidden = sanitized.redactions.byKind.private_block ?? 0;
        if (blocks && hidden > 0) {
          const record = owner ? "" : String(row.id ?? "");
          const key = `${owner}\u0000${record}\u0000${table}.${field}`;
          const entry = cleanup.get(key) ?? {
            ...(owner ? { sessionId: owner } : record ? { recordId: record } : {}),
            field: `${table}.${field}`,
            rows: 0,
            blocks: 0,
          };
          entry.rows += 1;
          entry.blocks += hidden;
          cleanup.set(key, entry);
        }
        values.push(sanitized.value);
        rowRedactions += sanitized.redactions.total;
        addSummary(redactions, sanitized.redactions);
      }
      if (rowRedactions === 0) {
        continue;
      }
      const sessionId = owner;
      if (sessionId) {
        sessionCounts.set(sessionId, (sessionCounts.get(sessionId) ?? 0) + rowRedactions);
        dirty.add(sessionId);
      }
      const knowledgeId = table === "knowledge" ? String(row.id ?? "") : String(row.knowledge_id ?? "");
      if (knowledgeId) {
        dirtyKnowledge.add(knowledgeId);
      }
      if (update) {
        update.run(...values, Number(row.__rowid__));
      }
    }
  }

  if (apply) {
    const sessionColumns = tableExists(database, "sessions") ? columnsFor(database, "sessions") : new Set<string>();
    const updateCount = sessionColumns.has("redaction_count")
      ? database.prepare("UPDATE sessions SET redaction_count = redaction_count + ? WHERE id = ?")
      : undefined;
    for (const [sessionId, count] of sessionCounts) {
      updateCount?.run(count, sessionId);
    }

    if (tableExists(database, "search_chunks") && tableExists(database, "search_fts")) {
      const removeFts = database.prepare("DELETE FROM search_fts WHERE rowid = ?");
      const removeChunks = database.prepare("DELETE FROM search_chunks WHERE doc_type = ? AND doc_id = ?");
      const removePaths = tableExists(database, "search_paths")
        ? database.prepare("DELETE FROM search_paths WHERE doc_type = ? AND doc_id = ?")
        : undefined;
      for (const sessionId of dirty) {
        const chunks = database
          .prepare("SELECT id FROM search_chunks WHERE doc_type = 'session' AND doc_id = ?")
          .all(sessionId) as Array<{ id: number }>;
        for (const chunk of chunks) {
          runFtsWrite(removeFts, chunk.id);
        }
        resetLastInsertRowid(database);
        removeChunks.run("session", sessionId);
        removePaths?.run("session", sessionId);
      }
      for (const knowledgeId of dirtyKnowledge) {
        const chunks = database
          .prepare("SELECT id FROM search_chunks WHERE doc_type = 'knowledge' AND doc_id = ?")
          .all(knowledgeId) as Array<{ id: number }>;
        for (const chunk of chunks) {
          runFtsWrite(removeFts, chunk.id);
        }
        resetLastInsertRowid(database);
        removeChunks.run("knowledge", knowledgeId);
        removePaths?.run("knowledge", knowledgeId);
      }
    }
    if (tableExists(database, "search_dirty")) {
      const markDirty = database.prepare("INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES (?, ?)");
      for (const sessionId of dirty) {
        markDirty.run("session", sessionId);
      }
      for (const knowledgeId of dirtyKnowledge) {
        markDirty.run("knowledge", knowledgeId);
      }
    }
  }

  return {
    mode: apply ? "applied" : "dry_run",
    affectedSessions: sessionCounts.size,
    redactions,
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

/**
 * Safe after the commit: the redaction already deleted the old index rows and marked the documents dirty in its
 * transaction. Only a database at the latest schema is re-indexed here; an older one keeps its dirty marks.
 */
function reindexRedactedDocuments(database: DatabaseSync): void {
  try {
    const row = database.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as
      { version: number | null } | undefined;
    if (row?.version === LATEST_SCHEMA_VERSION) {
      new SearchRepository(database).syncIndex();
    }
  } catch {
    // The next read re-indexes.
  }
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
    throw new DatabaseRedactionError("DATABASE_MISSING", "找不到已建立的資料庫；敏感資料整理沒有執行。");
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
      throw new DatabaseRedactionError(
        "DATABASE_INVALID",
        "無法讀取這個檔案；它不是 Work Intelligence 資料庫或已損壞。敏感資料整理沒有執行。",
        { cause: error },
      );
    }
    // Any other error is the factory's own answer (a file with an unfinished change, `DATABASE_NEEDS_RECOVERY`): unchanged.
    if (!isDiskIoError(error)) throw error;
    throw new DatabaseRedactionError("DATABASE_INVALID", "無法開啟資料庫；敏感資料整理沒有執行。", { cause: error });
  }

  try {
    if (!tableExists(database, "sessions") || !tableExists(database, "projects")) {
      throw new DatabaseRedactionError("DATABASE_INVALID", "指定檔案不是 Work Intelligence 資料庫。");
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
      throw new DatabaseRedactionError("DATABASE_BACKUP_FAILED", "整理前備份失敗；資料庫沒有變更。", {
        cause: error,
      });
    }

    let result: DatabaseRedactionResult;
    try {
      database.exec("BEGIN IMMEDIATE");
      result = applyToDatabase(database, true, options.privateBlocks);
      database.exec("COMMIT");
    } catch (error) {
      try {
        database.exec("ROLLBACK");
      } catch {
        // Preserve the original maintenance failure if SQLite already rolled back.
      }
      if (error instanceof DatabaseRedactionError) throw error;
      throw new DatabaseRedactionError("DATABASE_REDACTION_FAILED", "資料庫敏感資料整理失敗；變更已回復。", {
        cause: error,
      });
    }
    reindexRedactedDocuments(database);
    return { ...result, backupFileName };
  } finally {
    database.close();
  }
}
