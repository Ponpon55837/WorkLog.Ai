/*
 * The search projection (#659): `search_chunks` and `search_paths` hold the rows of every Session and Knowledge record,
 * a function of that record's own facts and of its project's name and root (`searchDocument`), and `search_fts` indexes
 * exactly the chunks: its rows are {(c.id, tokens(c.content)) | c in search_chunks}.
 *
 * A chunk's id is walk_seq(document) * 2^12 + its position, so the primary key alone decides its owner and the full-text
 * table needs no numbering of its own. A document with more than 2^12 chunks keeps the first 2^12 and takes an
 * `oversized` skip. Changing how words are cut, which columns are read or their weights means another `version`.
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "../database-schema.js";
import { prepareSearchFactReads, searchDocument, type DocType, type SearchDocument } from "../search-documents.js";
import { tokenize } from "../search-text.js";
import { runFtsWrite, withFtsWrites } from "../sqlite-fts.js";
import {
  PROJECT_OF_RECORD,
  type Derived,
  type EntityRef,
  type OwnerBatch,
  type ProjectionDefinition,
  type ProjectionRow,
} from "./projector.js";

const ORDINAL_BITS = 12;
const CHUNKS_PER_DOCUMENT = 2 ** ORDINAL_BITS;
/** Above this a chunk id would not be an exact number. */
const WALK_SEQ_LIMIT = 2 ** (53 - ORDINAL_BITS);

const NO_ROWS = { search_chunks: [], search_paths: [] };

function chunkRows(owner: EntityRef, document: SearchDocument, walkSeq: number): ProjectionRow[] {
  return document.chunks.slice(0, CHUNKS_PER_DOCUMENT).map((chunk, position) => ({
    id: walkSeq * CHUNKS_PER_DOCUMENT + position,
    doc_type: owner.type,
    doc_id: owner.id,
    project_id: document.projectId,
    field: chunk.field,
    heading: chunk.heading,
    content: chunk.content,
    weight: chunk.weight,
    doc_date: document.date,
    content_hash: chunk.contentHash,
  }));
}

function pathRows(owner: EntityRef, document: SearchDocument): ProjectionRow[] {
  return document.paths.map(({ path, basename, weight }) => ({
    doc_type: owner.type,
    doc_id: owner.id,
    path,
    project_id: document.projectId,
    basename,
    weight,
    doc_date: document.date,
  }));
}

/** A voided Session and a record that is gone have no rows. */
function derive(db: DatabaseSync, owner: EntityRef): Derived {
  const document = searchDocument(prepareSearchFactReads(db), owner.type as DocType, owner.id);
  if (!document) return { rows: NO_ROWS };
  const { walkSeq, projectId } = document;
  // A committed row always has one (its stamp trigger runs in the same statement): anything else is a fault.
  if (walkSeq === null) throw new Error(`The ${owner.type} has no walk_seq.`);
  const oversized = { reason: "oversized" as const, projectId };
  if (walkSeq >= WALK_SEQ_LIMIT) return { rows: NO_ROWS, skips: [oversized] };
  return {
    rows: { search_chunks: chunkRows(owner, document, walkSeq), search_paths: pathRows(owner, document) },
    ...(document.chunks.length > CHUNKS_PER_DOCUMENT ? { skips: [oversized] } : {}),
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
         WHERE r.walk_seq > ? ${projectId === undefined ? "" : "AND r.project_id = ?"} ORDER BY r.walk_seq LIMIT ?`,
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

/**
 * The full-text rows follow the chunks: by id ascending, each id that left is deleted and each that arrived inserted.
 * The tombstone pages of a delete leave a last insert rowid above 2^53, which `run()` of the framework rejects.
 */
function indexChunks(
  db: DatabaseSync,
  table: string,
  removed: readonly ProjectionRow[],
  added: readonly ProjectionRow[],
): void {
  if (table !== "search_chunks") return;
  const contents = new Map<number, string | undefined>();
  const gone = new Set<number>();
  for (const { id } of removed) {
    gone.add(id as number);
    contents.set(id as number, undefined);
  }
  for (const { id, content } of added) contents.set(id as number, content as string);
  const remove = db.prepare("DELETE FROM search_fts WHERE rowid = ?");
  const insert = db.prepare("INSERT INTO search_fts (rowid, tokens) VALUES (?, ?)");
  withFtsWrites(db, () => {
    for (const id of [...contents.keys()].sort((left, right) => left - right)) {
      if (gone.has(id)) runFtsWrite(remove, id);
      const content = contents.get(id);
      if (content !== undefined) runFtsWrite(insert, id, tokenize(content).join(" "));
    }
  });
}

/**
 * A delete only marks a full-text row as gone; its words stay until segments are merged. `optimize` merges them all, in
 * O(size of the index), on each permanent deletion (which already copies the whole database as its backup).
 */
function mergeIndex(db: DatabaseSync): void {
  withFtsWrites(db, () => runFtsWrite(db.prepare("INSERT INTO search_fts(search_fts) VALUES ('optimize')")));
}

export const SEARCH: ProjectionDefinition = {
  name: "search",
  version: 2,
  entityTypes: ["session", "knowledge", "project_path_inputs"],
  tables: ["search_chunks", "search_paths"],
  aggregates: ["search_fts"],
  sourceKeys: { session: [{ type: "doc_type", id: "doc_id" }], knowledge: [{ type: "doc_type", id: "doc_id" }] },
  derive,
  projectOf: PROJECT_OF_RECORD,
  enumerate: (db, after, limit) => owners(db, after, limit),
  expand: (db, { id }, after, limit) => owners(db, after, limit, id),
  onDifference: indexChunks,
  afterDeletions: mergeIndex,
};
