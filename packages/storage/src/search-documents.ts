/*
 * What one Search document holds, read from the facts: nothing here writes or touches an index table. The search
 * projection (`projector/search.ts`) indexes what these return, and a hit is shown from what they return.
 */
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { decode, TIME_ORDERED_INDEX_SOURCES, type TimeOrderedIndexSource } from "@work-intelligence/core";
import type { RecallField } from "@work-intelligence/core";
import { throughIndex, type NamedReadIndex } from "./database-schema.js";
import { rebound, type PrepareOnce } from "./prepared-statements.js";
import { hasWord, normalizePath, normalizeReference, splitMarkdownSections, type PathContext } from "./search-text.js";
import { CELLS } from "./stored-cells.js";
import { isTexts, readChangedFiles, readVerification, withoutWord } from "./stored-json.js";

export type DocType = "session" | "knowledge";
export type ChunkField = Exclude<RecallField, "path">;

export interface SearchChunk {
  /** Its column's place in `SEARCH_INDEXED_COLUMNS`. */
  column: number;
  field: ChunkField;
  heading: string;
  content: string;
}

/** One document's chunks with a word and its paths, in the order they are written, and what all of them share. */
export interface SearchDocument {
  projectId: string;
  /** The `walk_seq` of its project's row, which the index names the project by. */
  project: number | null;
  /** Its row's `walk_seq`, which numbers its chunks. */
  walkSeq: number | null;
  date: string;
  /** What a match in its changed files, or on one of its paths, counts for: many files share one weight. */
  fileWeight: number;
  chunks: SearchChunk[];
  /** Each once. */
  paths: string[];
  /** Nobody can read one of its indexed columns, so words and paths of it may be missing here. */
  isUnreadable: boolean;
}

/** The columns of a record's project; NULL when it has none. */
interface ProjectColumns {
  project: number | null;
  project_name: string | null;
  root_path: string | null;
}

type StoredRecord<DateColumn extends string> = Record<string, string | null> &
  Record<"project_id" | DateColumn, string> & { walk_seq: number | null } & ProjectColumns;

export interface SearchFactReads {
  session: StatementSync;
  events: StatementSync;
  snapshots: StatementSync;
  knowledge: StatementSync;
}

/** A chunk of one column's text. */
interface Piece {
  heading?: string;
  content: string;
}

/** Chunks in order, each cut when it is asked for. */
type Chunks = Generator<SearchChunk, void>;

interface IndexedColumn {
  table: "sessions" | "work_events" | "raw_snapshots" | "knowledge";
  column: string;
  field: ChunkField;
  weight: number;
  /** The chunks of the column's stored values: one value of the document's own row, or one per row in their order. */
  pieces(values: Array<string | null>): Iterable<Piece>;
}
// Sessions listing more changed files than this are likely polluted by unrelated dirty worktrees.
export const CHANGED_FILES_NORMAL = 20;

function orderedSource(table: string): TimeOrderedIndexSource {
  const source = TIME_ORDERED_INDEX_SOURCES.find((entry) => entry.table === table);
  if (!source) throw new Error(`${table} is not a time-ordered index source`);
  return source;
}

/** A Session's rows in the order the document joins them: their time as stored, ties by rowid (F-1, B32). */
function orderedRowsSql(source: TimeOrderedIndexSource, column: string): string {
  return `SELECT ${column} FROM ${source.table} WHERE ${source.sessionKey} = ${rebound()} ORDER BY ${source.column} ASC, rowid ASC`;
}

const EVENT_ORDER = orderedSource("work_events");
const SNAPSHOT_ORDER = orderedSource("raw_snapshots");

function wholeText([value]: Array<string | null>): Piece[] {
  return value ? [{ content: value }] : [];
}

/** The sections in the order they are stored, which is that of their chunks. */
function workSummarySections([value]: Array<string | null>): Piece[] {
  const sections: object = withoutWord(decode(CELLS.sessions.work_summary_json, value), "search") ?? {};
  return Object.entries(sections).flatMap(([heading, items]: [string, unknown]) =>
    isTexts(items) && items.length > 0 ? [{ heading, content: items.join("\n") }] : [],
  );
}

/** The stored verification's `gaps`; nothing else of it is searched (#527). */
function verificationGaps([value]: Array<string | null>): Piece[] {
  const gaps = withoutWord(readVerification(value), "search")?.gaps ?? [];
  return gaps.length > 0 ? [{ content: gaps.join("\n") }] : [];
}

/** A Session listing more than `CHANGED_FILES_NORMAL` files shares that many files' weight among them. */
function changedFilesWeight(files: string[]): number {
  return Math.min(1, CHANGED_FILES_NORMAL / Math.max(files.length, 1));
}

const textList =
  (read: (stored: string | null | undefined) => readonly string[], separator: string): IndexedColumn["pieces"] =>
  ([value]) => {
    const items = read(value);
    return items.length > 0 ? [{ content: items.join(separator) }] : [];
  };
const listedFiles = (stored: string | null | undefined) => readChangedFiles(stored).files;
const tagsOf = (stored: string | null | undefined) =>
  withoutWord(decode(CELLS.knowledge.tags_json, stored), "search") ?? [];
const referencesOf = (stored: string | null | undefined) =>
  withoutWord(decode(CELLS.knowledge.references_json, stored), "search") ?? [];

function joinedRows(values: Array<string | null>): Piece[] {
  return values.length > 0 ? [{ content: values.join("\n") }] : [];
}

function* markdownSections(values: Array<string | null>): Generator<Piece> {
  for (const value of values) yield* splitMarkdownSections(value ?? "");
}

/**
 * The text each document indexes: the order of the entries is the order of its chunks, `weight` their ranking weight.
 * With `SEARCH_UNINDEXED_COLUMNS` this names every text column of the tables a document is read from
 * (tests/storage/search-columns.test.ts).
 * @internal test-only
 */
export const SEARCH_INDEXED_COLUMNS: Record<DocType, readonly IndexedColumn[]> = {
  session: [
    { table: "sessions", column: "title", field: "title", weight: 3, pieces: wholeText },
    { table: "sessions", column: "summary", field: "summary", weight: 1.5, pieces: wholeText },
    { table: "sessions", column: "work_summary_json", field: "workSummary", weight: 1.5, pieces: workSummarySections },
    {
      table: "sessions",
      column: "verification_json",
      field: "verificationGaps",
      // Below what a Session did or decided; the ranking also counts a word found only here half (#527).
      weight: 1,
      pieces: verificationGaps,
    },
    {
      table: "sessions",
      column: "changed_files_json",
      field: "changedFiles",
      weight: 1,
      pieces: textList(listedFiles, "\n"),
    },
    { table: "sessions", column: "git_branch", field: "branch", weight: 1, pieces: wholeText },
    { table: "work_events", column: "summary", field: "event", weight: 1, pieces: joinedRows },
    { table: "raw_snapshots", column: "content", field: "raw", weight: 0.3, pieces: markdownSections },
  ],
  knowledge: [
    { table: "knowledge", column: "title", field: "title", weight: 3, pieces: wholeText },
    { table: "knowledge", column: "body", field: "body", weight: 1.5, pieces: wholeText },
    { table: "knowledge", column: "tags_json", field: "tags", weight: 2, pieces: textList(tagsOf, " ") },
    {
      table: "knowledge",
      column: "references_json",
      field: "references",
      weight: 1,
      pieces: textList(referencesOf, "\n"),
    },
  ],
};

/**
 * The text columns of those tables, and of Knowledge pages, that the index leaves out, by why.
 * @internal test-only
 */
export const SEARCH_UNINDEXED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  "an id or key that names a row or a request, not words to search by": [
    "sessions.id",
    "sessions.project_id",
    "sessions.external_session_id",
    "sessions.idempotency_key",
    "sessions.first_idempotency_key",
    "sessions.request_fingerprint",
    "work_events.id",
    "work_events.session_id",
    "raw_snapshots.id",
    "raw_snapshots.session_id",
    "raw_snapshots.project_id",
    "knowledge.id",
    "knowledge.project_id",
    "knowledge.session_id",
    "knowledge.idempotency_key",
    "knowledge.last_confirmed_session_id",
    "knowledge.supersedes_id",
  ],
  "a time: a document's date is carried on its rows, not searched as words": [
    "sessions.completed_at",
    "sessions.created_at",
    "sessions.started_at",
    "sessions.updated_at",
    "sessions.content_updated_at",
    "sessions.voided_at",
    "work_events.occurred_at",
    "raw_snapshots.captured_at",
    "knowledge.created_at",
    "knowledge.updated_at",
    "knowledge.last_confirmed_at",
    "knowledge.convention_confirmed_at",
  ],
  "a code from a fixed set, filtered on rather than searched": [
    "sessions.status",
    "sessions.execution_status",
    "work_events.type",
    "work_events.origin",
    "raw_snapshots.kind",
    "knowledge.kind",
    "knowledge.status",
  ],
  "how often each computer changed the row, which only an import reads": [
    "sessions.vv",
    "knowledge.vv",
    "knowledge_pages.vv",
  ],
  "who wrote the record and where it was seen, not what it says": [
    "sessions.agent_client",
    "sessions.agent_model",
    "sessions.checkout",
    "sessions.commit_sha",
    "raw_snapshots.source_path",
  ],
  "detail behind a column that is indexed (the changed files' paths, an event's summary)": [
    "sessions.changed_files_provenance_json",
    "sessions.changed_file_changes_json",
    "work_events.details_json",
  ],
  "why a record was voided, reviewed or withdrawn, not what it says": [
    "sessions.void_reason",
    "knowledge.review_json",
    "knowledge.convention_withdrawal_json",
  ],
  "path patterns, matched against the queried paths when a search runs": ["knowledge.applies_to_json"],
  "a Knowledge page is not a document of this index; the page list searches its own text": [
    "knowledge_pages.id",
    "knowledge_pages.project_id",
    "knowledge_pages.slug",
    "knowledge_pages.title",
    "knowledge_pages.question",
    "knowledge_pages.sections_json",
    "knowledge_pages.sourced_through",
    "knowledge_pages.last_author",
    "knowledge_pages.created_at",
    "knowledge_pages.updated_at",
    "knowledge_pages.checked_through_session_id",
    "knowledge_pages.covered_through_completed_at",
    "knowledge_pages.covered_through_session_id",
    "knowledge_pages.review_basis_json",
    "knowledge_pages.source_marks_json",
  ],
};

function columnsOf(type: DocType, table: IndexedColumn["table"]): string[] {
  return SEARCH_INDEXED_COLUMNS[type].filter((entry) => entry.table === table).map((entry) => entry.column);
}

/** The text as SQLite would store it (a lone surrogate becomes U+FFFD), as its other readers get it. */
function wellFormed(text: string): string {
  return text.replace(/\p{Surrogate}/gu, "\ufffd");
}

/** One column's chunks, from its stored values. A chunk without a word is none: nothing could find it. */
function* columnChunks(type: DocType, column: number, values: Array<string | null>): Chunks {
  const { field, pieces } = SEARCH_INDEXED_COLUMNS[type][column]!;
  for (const { heading = "", content: written } of pieces(values)) {
    const content = wellFormed(written);
    if (hasWord(content)) yield { column, field, heading: wellFormed(heading), content };
  }
}

/** The document's chunks in the order of `SEARCH_INDEXED_COLUMNS`, from each column's stored values. */
function documentChunks(type: DocType, valuesOf: (entry: IndexedColumn) => Array<string | null>): SearchChunk[] {
  return SEARCH_INDEXED_COLUMNS[type].flatMap((entry, column) => [...columnChunks(type, column, valuesOf(entry))]);
}

/** The key is the text as stored, so it is made well-formed before repeats are merged. */
function storedPaths(paths: string[]): string[] {
  return [...new Set(paths.map(wellFormed))];
}

/** One record by its id, as `r`, with its project's row: `searchDocument` reads one record a call, so also one project. */
function recordSql(index: NamedReadIndex, columns: readonly string[]): string {
  return `SELECT r.project_id, r.walk_seq, ${columns.map((column) => `r.${column}`).join(", ")},
      p.walk_seq AS project, p.name AS project_name, p.root_path
    FROM ${throughIndex(index, "r")}
    LEFT JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = r.project_id
    WHERE r.id = ${rebound()}`;
}

export function prepareSearchFactReads(db: DatabaseSync): SearchFactReads {
  return {
    session: db.prepare(
      `${recordSql("sqlite_autoindex_sessions_1", ["completed_at", ...columnsOf("session", "sessions")])}
       AND r.voided_at IS NULL`,
    ),
    events: db.prepare(orderedRowsSql(EVENT_ORDER, columnsOf("session", "work_events").join(", "))),
    snapshots: db.prepare(orderedRowsSql(SNAPSHOT_ORDER, columnsOf("session", "raw_snapshots").join(", "))),
    knowledge: db.prepare(
      recordSql("sqlite_autoindex_knowledge_1", ["updated_at", ...columnsOf("knowledge", "knowledge")]),
    ),
  };
}

function contextsOf({ project_name: name, root_path: rootPath }: ProjectColumns): PathContext[] {
  return name === null || rootPath === null ? [] : [{ name, rootPath }];
}

function sessionDocument(reads: SearchFactReads, sessionId: string): SearchDocument | undefined {
  const row = reads.session.get(sessionId) as StoredRecord<"completed_at"> | undefined;
  if (!row) {
    return undefined;
  }
  const rowsOf = {
    work_events: reads.events.all(sessionId) as Array<Record<string, string>>,
    raw_snapshots: reads.snapshots.all(sessionId) as Array<Record<string, string>>,
  };
  const chunks = documentChunks("session", ({ table, column }) =>
    table === "work_events" || table === "raw_snapshots"
      ? rowsOf[table].map((stored) => stored[column] ?? null)
      : [row[column] ?? null],
  );
  const { files: changedFiles, unreadable: isListUnreadable } = readChangedFiles(row.changed_files_json);
  const contexts = contextsOf(row);
  return {
    projectId: row.project_id,
    project: row.project,
    walkSeq: row.walk_seq,
    date: row.completed_at,
    fileWeight: changedFilesWeight(changedFiles),
    isUnreadable:
      decode(CELLS.sessions.work_summary_json, row.work_summary_json).kind === "unreadable" ||
      readVerification(row.verification_json).kind === "unreadable" ||
      isListUnreadable,
    chunks,
    paths: storedPaths(changedFiles.map((path) => normalizePath(path, contexts)).filter(Boolean)),
  };
}

function knowledgeDocument(reads: SearchFactReads, knowledgeId: string): SearchDocument | undefined {
  const row = reads.knowledge.get(knowledgeId) as StoredRecord<"updated_at"> | undefined;
  if (!row) {
    return undefined;
  }
  const chunks = documentChunks("knowledge", ({ column }) => [row[column] ?? null]);
  const contexts = contextsOf(row);
  const paths = referencesOf(row.references_json)
    .flatMap((reference) => normalizeReference(reference, contexts))
    .filter((reference) => reference.kind === "path")
    .map((reference) => reference.value);
  return {
    projectId: row.project_id,
    project: row.project,
    walkSeq: row.walk_seq,
    date: row.updated_at,
    fileWeight: 1,
    isUnreadable:
      decode(CELLS.knowledge.tags_json, row.tags_json).kind === "unreadable" ||
      decode(CELLS.knowledge.references_json, row.references_json).kind === "unreadable",
    chunks,
    paths: storedPaths(paths),
  };
}

/** `undefined` for a document that should not be found: gone, or a voided Session. */
export function searchDocument(reads: SearchFactReads, type: DocType, id: string): SearchDocument | undefined {
  return type === "session" ? sessionDocument(reads, id) : knowledgeDocument(reads, id);
}

function columnSql({ table, column }: IndexedColumn): string {
  if (table === "work_events") return orderedRowsSql(EVENT_ORDER, column);
  if (table === "raw_snapshots") return orderedRowsSql(SNAPSHOT_ORDER, column);
  return `SELECT ${column} FROM ${table} WHERE id = ?`;
}

/**
 * The chunks `searchDocument` has of one column, reading that column alone. For a record a read of the index has found:
 * whether it should be found is not asked again.
 */
export function readColumnChunks(prepare: PrepareOnce, type: DocType, id: string, column: number): Chunks {
  const entry = SEARCH_INDEXED_COLUMNS[type][column]!;
  const rows = prepare(columnSql(entry)).all(id) as Array<Record<string, string | null>>;
  return columnChunks(
    type,
    column,
    rows.map((row) => row[entry.column] ?? null),
  );
}
