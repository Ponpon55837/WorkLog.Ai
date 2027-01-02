/*
 * The search projection (#659). `search_documents` holds a row for every Session and Knowledge record that has a chunk
 * or a path: a function of that record's own facts and of its project's name and root (`searchDocument`). `search_fts`
 * indexes the words of its chunks and `search_raw_chunks` the normalized text's hash of its raw ones, both kept from
 * the entries of `search_documents.chunks` (`search-entries.ts`); its paths are kept by `search-paths.ts`. No text of a
 * chunk is stored: an excerpt is cut again from the facts (`search-excerpts.ts`).
 *
 * A chunk's id is walk_seq(document) * 2^12 + its position, so the id alone decides its owner and the full-text table
 * needs no numbering of its own. A document with more than 2^12 chunks keeps the first
 * 2^12 and takes an `oversized` skip; one with a column nobody can read keeps the rest and takes an `invalid_json` skip.
 * Changing how words are cut, which columns are read or their weights means another
 * `version`.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "../database-schema.js";
import { rebound } from "../prepared-statements.js";
import {
  prepareSearchFactReads,
  searchDocument,
  type DocType,
  type SearchChunk,
  type SearchDocument,
} from "../search-documents.js";
import {
  chunkEntry,
  CHUNKS_PER_DOCUMENT,
  chunkKind,
  ENTRY_BYTES,
  ORDINAL_BITS,
  splitEntries,
} from "../search-entries.js";
import { tokenize } from "../search-text.js";
import { runFtsWrite, withFtsWrites } from "../sqlite-fts.js";
import {
  deletedIds,
  PROJECT_OF_RECORD,
  type Derived,
  type EntityRef,
  type OwnerBatch,
  type ProjectionDefinition,
  type ProjectionRow,
} from "./projector.js";
import { indexPaths, packPaths } from "./search-paths.js";

/** Above this a chunk id would not be an exact number. */
const WALK_SEQ_LIMIT = 2 ** (53 - ORDINAL_BITS);
const RAW_HASH_BYTES = 16;

const NO_ROWS = { search_documents: [] };

interface IndexedChunk extends SearchChunk {
  tokens: string;
}

interface IndexedText {
  chunks: readonly IndexedChunk[];
  paths: readonly string[];
}

/** What a derived `search_documents` row has entries of: `indexDocument` gets the row, which holds no text. */
const textOf = new WeakMap<ProjectionRow, IndexedText>();

/** The same for two raw sections that differ in letter case, width or white space only. */
function rawContentHash(content: string): Buffer {
  const normalized = content.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
  return createHash("sha256").update(normalized).digest().subarray(0, RAW_HASH_BYTES);
}

function documentRow(
  owner: EntityRef,
  document: SearchDocument,
  { walkSeq, project }: { walkSeq: number; project: number },
  chunks: readonly IndexedChunk[],
): ProjectionRow {
  const row = {
    walk_seq: walkSeq,
    doc_type: owner.type,
    doc_id: owner.id,
    project,
    doc_date: document.date,
    file_weight: document.fileWeight,
    chunks: Buffer.concat(chunks.map(chunkEntry)),
    paths: packPaths(document.paths),
  };
  textOf.set(row, { chunks, paths: document.paths });
  return row;
}

/** A voided Session and a record that is gone have no rows. */
function derive(db: DatabaseSync, owner: EntityRef): Derived {
  const document = searchDocument(prepareSearchFactReads(db), owner.type as DocType, owner.id);
  if (!document) return { rows: NO_ROWS };
  const { walkSeq, projectId, project } = document;
  // A committed row always has one (its stamp trigger runs in the same statement): anything else is a fault.
  if (walkSeq === null || project === null) throw new Error(`The ${owner.type} or its project has no walk_seq.`);
  const chunks = document.chunks.map((chunk) => ({ ...chunk, tokens: tokenize(chunk.content).join(" ") }));
  const oversized = { reason: "oversized" as const, projectId };
  // What can be read of it is found; the skip says that a word of the rest is not.
  const unreadable = document.isUnreadable ? [{ reason: "invalid_json" as const, projectId }] : [];
  if (walkSeq >= WALK_SEQ_LIMIT) return { rows: NO_ROWS, skips: [oversized, ...unreadable] };
  if (chunks.length === 0 && document.paths.length === 0) return { rows: NO_ROWS, skips: unreadable };
  const row = documentRow(owner, document, { walkSeq, project }, chunks.slice(0, CHUNKS_PER_DOCUMENT));
  return {
    rows: { search_documents: [row] },
    skips: [...(chunks.length > CHUNKS_PER_DOCUMENT ? [oversized] : []), ...unreadable],
  };
}

/**
 * The Sessions by `walk_seq`, then the Knowledge by `walk_seq`, of one project or of all. A position is the part and the
 * last `walk_seq` of it. One seek in the unique `walk_seq` index per call, then the rows of other projects up to the
 * next one of this project, so a whole walk reads each table once.
 */
function owners(db: DatabaseSync, after: string | null, limit: number, projectId?: string): OwnerBatch {
  let part = after?.[0] ?? "S";
  let from = after === null ? -1 : Number(after.slice(2));
  for (;;) {
    const [index, type] =
      part === "S" ? (["ux_sessions_walk_seq", "session"] as const) : (["ux_knowledge_walk_seq", "knowledge"] as const);
    const rows = db
      .prepare(
        `SELECT r.id, r.walk_seq FROM ${throughIndex(index, "r")}
         WHERE r.walk_seq > ? ${projectId === undefined ? "" : `AND r.project_id = ${rebound()}`} ORDER BY r.walk_seq LIMIT ${rebound()}`,
      )
      .all(from, ...(projectId === undefined ? [] : [projectId]), limit) as unknown as Array<{
      id: string;
      walk_seq: number;
    }>;
    if (rows.length > 0) {
      const done = part === "K" && rows.length < limit;
      return {
        owners: rows.map(({ id }) => ({ type, id })),
        next: done ? null : `${part}:${rows.at(-1)!.walk_seq}`,
      };
    }
    if (part === "K") return { owners: [], next: null };
    [part, from] = ["K", -1];
  }
}

interface ChunkChange {
  id: number;
  /** The entry it had, and the chunk it has now. */
  old?: Buffer;
  next?: IndexedChunk;
}

/** The chunks whose entry differs between a document's stored row and its derived one, in the order of their ids. */
function chunkChanges(removed: ProjectionRow | undefined, added: ProjectionRow | undefined): ChunkChange[] {
  if (removed && added && removed.walk_seq !== added.walk_seq) {
    return [...chunkChanges(removed, undefined), ...chunkChanges(undefined, added)];
  }
  const first = ((removed ?? added)!.walk_seq as number) * CHUNKS_PER_DOCUMENT;
  const old = removed ? splitEntries(removed.chunks as Uint8Array) : [];
  const next = added ? splitEntries(added.chunks as Uint8Array) : [];
  const chunks = added ? textOf.get(added)!.chunks : [];
  return Array.from({ length: Math.max(old.length, next.length) }, (_, position) => position)
    .filter((position) => !old[position] || !next[position]?.equals(old[position]))
    .map((position) => ({ id: first + position, old: old[position], next: chunks[position] }));
}

/** Writes what `search_fts` and `search_raw_chunks` hold of a document's changed chunks. */
function indexChunks(db: DatabaseSync, removed: ProjectionRow | undefined, added: ProjectionRow | undefined): void {
  const type = (removed ?? added)!.doc_type as DocType;
  const removeRaw = db.prepare("DELETE FROM search_raw_chunks WHERE id = ?");
  const insertRaw = db.prepare("INSERT INTO search_raw_chunks (id, content_hash) VALUES (?, ?)");
  const remove = db.prepare("DELETE FROM search_fts WHERE rowid = ?");
  const insert = db.prepare("INSERT INTO search_fts (rowid, tokens) VALUES (?, ?)");
  withFtsWrites(db, () => {
    for (const { id, old, next } of chunkChanges(removed, added)) {
      if (old) {
        runFtsWrite(remove, id);
        if (chunkKind(type, old[0]!).field === "raw") runFtsWrite(removeRaw, id);
      }
      if (next) {
        runFtsWrite(insert, id, next.tokens);
        if (next.field === "raw") runFtsWrite(insertRaw, id, rawContentHash(next.content));
      }
    }
  });
}

function indexDocument(
  db: DatabaseSync,
  _table: string,
  [removed]: readonly ProjectionRow[],
  [added]: readonly ProjectionRow[],
): void {
  indexChunks(db, removed, added);
  indexPaths(db, removed, added, added ? textOf.get(added)!.paths : []);
}

/** The ids of a document's chunks are walk_seq * 2^12 and the ones after it, one per entry of `chunks`. */
function forgetProject(db: DatabaseSync, project: number): void {
  const documents = `d.project = $project AND (
    (d.doc_type = 'session' AND d.doc_id IN ${deletedIds("session")})
    OR (d.doc_type = 'knowledge' AND d.doc_id IN ${deletedIds("knowledge")}))`;
  const chunkIds = `(WITH RECURSIVE chunk(id, past) AS (
      SELECT d.walk_seq << ${ORDINAL_BITS}, (d.walk_seq << ${ORDINAL_BITS}) + octet_length(d.chunks) / ${ENTRY_BYTES}
      FROM search_documents AS d WHERE ${documents} AND octet_length(d.chunks) > 0
      UNION ALL SELECT id + 1, past FROM chunk WHERE id + 1 < past)
    SELECT id FROM chunk)`;
  withFtsWrites(db, () => {
    db.prepare(`DELETE FROM search_fts WHERE rowid IN ${chunkIds}`).all({ $project: project });
    db.prepare(`DELETE FROM search_raw_chunks WHERE id IN ${chunkIds}`).all({ $project: project });
  });
  db.prepare("DELETE FROM search_path_refs WHERE knowledge IN (0, 1) AND project = ?").run(project);
  db.prepare("DELETE FROM search_paths WHERE project = ?").run(project);
  db.prepare(`DELETE FROM search_documents AS d WHERE ${documents}`).run({ $project: project });
}

export const SEARCH: ProjectionDefinition = {
  name: "search",
  version: 4,
  entityTypes: ["session", "knowledge", "project_path_inputs"],
  tables: ["search_documents"],
  aggregates: ["search_raw_chunks", "search_fts", "search_paths", "search_path_refs"],
  sourceKeys: { session: [{ type: "doc_type", id: "doc_id" }], knowledge: [{ type: "doc_type", id: "doc_id" }] },
  derive,
  projectOf: PROJECT_OF_RECORD,
  enumerate: (db, after, limit) => owners(db, after, limit),
  expand: (db, { id }, after, limit) => owners(db, after, limit, id),
  onDifference: indexDocument,
  forgetProject,
};
