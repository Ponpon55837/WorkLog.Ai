/*
 * The rows one Search document should have, read from the facts: nothing here writes or touches an index table.
 * The search projection (`projector/search.ts`) keeps the tables equal to what these return.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { TIME_ORDERED_INDEX_SOURCES, type TimeOrderedIndexSource } from "@work-intelligence/core";
import type { RecallField } from "@work-intelligence/core";
import {
  normalizePath,
  normalizeReference,
  pathBasename,
  splitMarkdownSections,
  tokenize,
  type PathContext,
} from "./search-text.js";

export type DocType = "session" | "knowledge";
type ChunkField = Exclude<RecallField, "path">;

/** A chunk without a token has no row. */
interface SearchChunkRow {
  field: ChunkField;
  heading: string | null;
  content: string;
  weight: number;
  contentHash: string | null;
}

interface SearchPathRow {
  path: string;
  basename: string;
  weight: number;
}

/** One document's rows, in the order they are written, and what every row of it shares. */
export interface SearchDocument {
  projectId: string;
  /** Its row's `walk_seq`, which numbers its chunks. */
  walkSeq: number | null;
  date: string;
  chunks: SearchChunkRow[];
  paths: SearchPathRow[];
}

export interface SearchFactReads {
  session: StatementSync;
  events: StatementSync;
  snapshots: StatementSync;
  knowledge: StatementSync;
  project: StatementSync;
  contexts: Map<string, PathContext[]>;
}

/** A chunk of one column's text; `scale` multiplies the column's weight. */
interface Piece {
  heading?: string;
  content: string;
  scale?: number;
}

interface ChunkInput {
  field: ChunkField;
  heading?: string;
  content: string;
  weight: number;
}

interface IndexedColumn {
  table: "sessions" | "work_events" | "raw_snapshots" | "knowledge";
  column: string;
  field: ChunkField;
  weight: number;
  /** The chunks of the column's stored values: one value of the document's own row, or one per row in their order. */
  pieces(values: Array<string | null>): Piece[];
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
  return `SELECT ${column} FROM ${source.table} WHERE ${source.sessionKey} = ? ORDER BY ${source.column} ASC, rowid ASC`;
}

const EVENT_ORDER = orderedSource("work_events");
const SNAPSHOT_ORDER = orderedSource("raw_snapshots");

function parseStringArray(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function parseSections(value: string | null): Array<[string, string[]]> {
  if (!value) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") {
      return [];
    }
    return Object.entries(parsed as Record<string, unknown>).map(([key, items]) => [
      key,
      Array.isArray(items) ? items.filter((item): item is string => typeof item === "string") : [],
    ]);
  } catch {
    return [];
  }
}

function hashRawContent(content: string): string {
  const normalized = content.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
  return createHash("sha256").update(normalized).digest("hex");
}

function wholeText([value]: Array<string | null>): Piece[] {
  return value ? [{ content: value }] : [];
}

function workSummarySections([value]: Array<string | null>): Piece[] {
  return parseSections(value ?? null).flatMap(([heading, items]) =>
    items.length > 0 ? [{ heading, content: items.join("\n") }] : [],
  );
}

/** The stored verification's `gaps`, read as a work summary section is; nothing else of it is searched (#527). */
function verificationGaps(values: Array<string | null>): Piece[] {
  return workSummarySections(values).flatMap(({ heading, content }) => (heading === "gaps" ? [{ content }] : []));
}

/** A Session listing more than `CHANGED_FILES_NORMAL` files shares that many files' weight among them. */
function changedFilesScale(files: string[]): number {
  return Math.min(1, CHANGED_FILES_NORMAL / Math.max(files.length, 1));
}

function changedFilesList([value]: Array<string | null>): Piece[] {
  const files = parseStringArray(value);
  return files.length > 0 ? [{ content: files.join("\n"), scale: changedFilesScale(files) }] : [];
}

function stringList(separator: string): IndexedColumn["pieces"] {
  return ([value]) => {
    const items = parseStringArray(value);
    return items.length > 0 ? [{ content: items.join(separator) }] : [];
  };
}

function joinedRows(values: Array<string | null>): Piece[] {
  return values.length > 0 ? [{ content: values.join("\n") }] : [];
}

function markdownSections(values: Array<string | null>): Piece[] {
  return values.flatMap((value) => splitMarkdownSections(value ?? ""));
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
    { table: "sessions", column: "changed_files_json", field: "changedFiles", weight: 1, pieces: changedFilesList },
    { table: "sessions", column: "git_branch", field: "branch", weight: 1, pieces: wholeText },
    { table: "work_events", column: "summary", field: "event", weight: 1, pieces: joinedRows },
    { table: "raw_snapshots", column: "content", field: "raw", weight: 0.3, pieces: markdownSections },
  ],
  knowledge: [
    { table: "knowledge", column: "title", field: "title", weight: 3, pieces: wholeText },
    { table: "knowledge", column: "body", field: "body", weight: 1.5, pieces: wholeText },
    { table: "knowledge", column: "tags_json", field: "tags", weight: 2, pieces: stringList(" ") },
    { table: "knowledge", column: "references_json", field: "references", weight: 1, pieces: stringList("\n") },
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
    "knowledge_pages.update_requested_at",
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

/** The document's chunks in the order of `SEARCH_INDEXED_COLUMNS`, from each column's stored values. */
function documentChunks(type: DocType, valuesOf: (entry: IndexedColumn) => Array<string | null>): ChunkInput[] {
  return SEARCH_INDEXED_COLUMNS[type].flatMap((entry) =>
    entry.pieces(valuesOf(entry)).map(({ heading, content, scale = 1 }) => ({
      field: entry.field,
      ...(heading === undefined ? {} : { heading }),
      content,
      weight: entry.weight * scale,
    })),
  );
}

/** The text as SQLite stores it (a lone surrogate becomes U+FFFD), so that a row read back equals the one derived. */
function wellFormed(text: string): string {
  return text.replace(/\p{Surrogate}/gu, "\ufffd");
}

function chunkRows(chunks: ChunkInput[]): SearchChunkRow[] {
  return chunks.flatMap((chunk) => {
    const content = wellFormed(chunk.content);
    if (tokenize(content).length === 0) return [];
    return [
      {
        field: chunk.field,
        heading: chunk.heading === undefined ? null : wellFormed(chunk.heading),
        content,
        weight: chunk.weight,
        contentHash: chunk.field === "raw" ? hashRawContent(content) : null,
      },
    ];
  });
}

/**
 * One row per path: the key is the text as stored, so it is made well-formed before repeats are merged. Every path of a
 * document has the same weight.
 */
function pathRows(paths: string[], weight: number): SearchPathRow[] {
  return [...new Set(paths.map(wellFormed))].map((path) => ({
    path,
    basename: pathBasename(path),
    weight,
  }));
}

export function prepareSearchFactReads(db: DatabaseSync): SearchFactReads {
  return {
    session: db.prepare(
      `SELECT project_id, walk_seq, completed_at, ${columnsOf("session", "sessions").join(", ")}
       FROM sessions WHERE id = ? AND voided_at IS NULL`,
    ),
    events: db.prepare(orderedRowsSql(EVENT_ORDER, columnsOf("session", "work_events").join(", "))),
    snapshots: db.prepare(orderedRowsSql(SNAPSHOT_ORDER, columnsOf("session", "raw_snapshots").join(", "))),
    knowledge: db.prepare(
      `SELECT project_id, walk_seq, updated_at, ${columnsOf("knowledge", "knowledge").join(", ")}
       FROM knowledge WHERE id = ?`,
    ),
    project: db.prepare("SELECT name, root_path FROM projects WHERE id = ?"),
    contexts: new Map(),
  };
}

function projectContext(reads: SearchFactReads, projectId: string): PathContext[] {
  let contexts = reads.contexts.get(projectId);
  if (!contexts) {
    const row = reads.project.get(projectId) as { name: string; root_path: string } | undefined;
    contexts = row ? [{ name: row.name, rootPath: row.root_path }] : [];
    reads.contexts.set(projectId, contexts);
  }
  return contexts;
}

function sessionDocument(reads: SearchFactReads, sessionId: string): SearchDocument | undefined {
  const row = reads.session.get(sessionId) as
    (Record<string, string | null> & { project_id: string; walk_seq: number | null; completed_at: string }) | undefined;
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
  const changedFiles = parseStringArray(row.changed_files_json);
  const contexts = projectContext(reads, row.project_id);
  return {
    projectId: row.project_id,
    walkSeq: row.walk_seq,
    date: row.completed_at,
    chunks: chunkRows(chunks),
    paths: pathRows(
      changedFiles.map((path) => normalizePath(path, contexts)).filter(Boolean),
      changedFilesScale(changedFiles),
    ),
  };
}

function knowledgeDocument(reads: SearchFactReads, knowledgeId: string): SearchDocument | undefined {
  const row = reads.knowledge.get(knowledgeId) as
    (Record<string, string | null> & { project_id: string; walk_seq: number | null; updated_at: string }) | undefined;
  if (!row) {
    return undefined;
  }
  const chunks = documentChunks("knowledge", ({ column }) => [row[column] ?? null]);
  const contexts = projectContext(reads, row.project_id);
  const paths = parseStringArray(row.references_json)
    .flatMap((reference) => normalizeReference(reference, contexts))
    .filter((reference) => reference.kind === "path")
    .map((reference) => reference.value);
  return {
    projectId: row.project_id,
    walkSeq: row.walk_seq,
    date: row.updated_at,
    chunks: chunkRows(chunks),
    paths: pathRows(paths, 1),
  };
}

/** `undefined` for a document that should have no rows: gone, or a voided Session. */
export function searchDocument(reads: SearchFactReads, type: DocType, id: string): SearchDocument | undefined {
  return type === "session" ? sessionDocument(reads, id) : knowledgeDocument(reads, id);
}
