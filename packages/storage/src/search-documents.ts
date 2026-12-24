/*
 * The rows one Search document should have, read from the facts: nothing here writes or touches an index table.
 * `SearchRepository` writes what these return.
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

interface SearchChunkRow {
  field: ChunkField;
  heading: string | null;
  content: string;
  weight: number;
  contentHash: string | null;
  /** What the full-text table holds for this row; a chunk without a token has no row. */
  tokens: string[];
}

interface SearchPathRow {
  path: string;
  basename: string;
  weight: number;
}

/** One document's rows, in the order they are written, and what every row of it shares. */
export interface SearchDocument {
  projectId: string;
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

interface ChunkInput {
  field: ChunkField;
  heading?: string;
  content: string;
  weight: number;
}

const FIELD_WEIGHTS: Record<ChunkField, number> = {
  title: 3,
  tags: 2,
  summary: 1.5,
  workSummary: 1.5,
  body: 1.5,
  changedFiles: 1,
  branch: 1,
  event: 1,
  references: 1,
  raw: 0.3,
};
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

function chunkRows(chunks: ChunkInput[]): SearchChunkRow[] {
  return chunks.flatMap((chunk) => {
    const tokens = tokenize(chunk.content);
    if (tokens.length === 0) return [];
    return [
      {
        field: chunk.field,
        heading: chunk.heading ?? null,
        content: chunk.content,
        weight: chunk.weight,
        contentHash: chunk.field === "raw" ? hashRawContent(chunk.content) : null,
        tokens,
      },
    ];
  });
}

function pathRows(paths: string[], weight: number): SearchPathRow[] {
  return paths.map((path) => ({ path, basename: pathBasename(path), weight }));
}

export function prepareSearchFactReads(db: DatabaseSync): SearchFactReads {
  return {
    session: db.prepare(
      `SELECT project_id, title, summary, work_summary_json, completed_at, git_branch, changed_files_json
       FROM sessions WHERE id = ? AND voided_at IS NULL`,
    ),
    events: db.prepare(orderedRowsSql(EVENT_ORDER, "summary")),
    snapshots: db.prepare(orderedRowsSql(SNAPSHOT_ORDER, "content")),
    knowledge: db.prepare(
      "SELECT project_id, title, body, tags_json, references_json, updated_at FROM knowledge WHERE id = ?",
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
    | {
        project_id: string;
        title: string;
        summary: string;
        work_summary_json: string | null;
        completed_at: string;
        git_branch: string | null;
        changed_files_json: string;
      }
    | undefined;
  if (!row) {
    return undefined;
  }
  const chunks: ChunkInput[] = [
    { field: "title", content: row.title, weight: FIELD_WEIGHTS.title },
    { field: "summary", content: row.summary, weight: FIELD_WEIGHTS.summary },
  ];
  for (const [section, items] of parseSections(row.work_summary_json)) {
    if (items.length > 0) {
      chunks.push({
        field: "workSummary",
        heading: section,
        content: items.join("\n"),
        weight: FIELD_WEIGHTS.workSummary,
      });
    }
  }
  const changedFiles = parseStringArray(row.changed_files_json);
  const changedFilesWeight = Math.min(1, CHANGED_FILES_NORMAL / Math.max(changedFiles.length, 1));
  if (changedFiles.length > 0) {
    chunks.push({
      field: "changedFiles",
      content: changedFiles.join("\n"),
      weight: FIELD_WEIGHTS.changedFiles * changedFilesWeight,
    });
  }
  if (row.git_branch) {
    chunks.push({ field: "branch", content: row.git_branch, weight: FIELD_WEIGHTS.branch });
  }
  const events = reads.events.all(sessionId) as Array<{ summary: string }>;
  if (events.length > 0) {
    chunks.push({
      field: "event",
      content: events.map((event) => event.summary).join("\n"),
      weight: FIELD_WEIGHTS.event,
    });
  }
  const snapshots = reads.snapshots.all(sessionId) as Array<{ content: string }>;
  for (const snapshot of snapshots) {
    for (const section of splitMarkdownSections(snapshot.content)) {
      chunks.push({ field: "raw", heading: section.heading, content: section.content, weight: FIELD_WEIGHTS.raw });
    }
  }
  const contexts = projectContext(reads, row.project_id);
  return {
    projectId: row.project_id,
    date: row.completed_at,
    chunks: chunkRows(chunks),
    paths: pathRows(changedFiles.map((path) => normalizePath(path, contexts)).filter(Boolean), changedFilesWeight),
  };
}

function knowledgeDocument(reads: SearchFactReads, knowledgeId: string): SearchDocument | undefined {
  const row = reads.knowledge.get(knowledgeId) as
    | {
        project_id: string;
        title: string;
        body: string;
        tags_json: string;
        references_json: string;
        updated_at: string;
      }
    | undefined;
  if (!row) {
    return undefined;
  }
  const tags = parseStringArray(row.tags_json);
  const references = parseStringArray(row.references_json);
  const chunks: ChunkInput[] = [
    { field: "title", content: row.title, weight: FIELD_WEIGHTS.title },
    { field: "body", content: row.body, weight: FIELD_WEIGHTS.body },
  ];
  if (tags.length > 0) {
    chunks.push({ field: "tags", content: tags.join(" "), weight: FIELD_WEIGHTS.tags });
  }
  if (references.length > 0) {
    chunks.push({ field: "references", content: references.join("\n"), weight: FIELD_WEIGHTS.references });
  }
  const contexts = projectContext(reads, row.project_id);
  const paths = references
    .flatMap((reference) => normalizeReference(reference, contexts))
    .filter((reference) => reference.kind === "path")
    .map((reference) => reference.value);
  return { projectId: row.project_id, date: row.updated_at, chunks: chunkRows(chunks), paths: pathRows(paths, 1) };
}

/** `undefined` for a document that should have no rows: gone, or a voided Session. */
export function searchDocument(reads: SearchFactReads, type: DocType, id: string): SearchDocument | undefined {
  return type === "session" ? sessionDocument(reads, id) : knowledgeDocument(reads, id);
}
